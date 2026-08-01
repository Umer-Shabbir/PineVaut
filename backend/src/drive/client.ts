// Google Drive client (ARCHITECTURE.md §2 "Google Drive client") — the one place that talks to
// Google. Built on the official `googleapis` client, called in-process, no daemon and no rclone.
//
// Two responsibilities beyond wrapping the SDK:
//   1. Rate-limit tolerance. Every Google-bound call goes through `withGoogleRetry` (exponential
//      backoff + jitter) — golden rule §2 #8 puts that here rather than at each call site.
//   2. Error sanitisation. A raw googleapis error carries the whole request config, including the
//      bearer token. Nothing raw escapes this module: failures are re-thrown as UpstreamError
//      with a safe message, so no caller can accidentally log a token (§2 #5).
//
// It covers both halves of the system's contact with Google: the consent leg of the token broker
// (ARCHITECTURE.md §5), and the chunk transfer the job runner drives (§3 steps 4-5). It never
// touches the database — callers hand it decrypted tokens and take back whatever needs persisting,
// which is what keeps `db` out of the one module that handles bearer tokens.
import { Readable } from 'node:stream';
import { google, type drive_v3 } from 'googleapis';
import { config } from '@/lib/config';
import { UpstreamError } from '@/lib/errors';

/**
 * Least privilege, deliberately (ARCHITECTURE.md §5 "Scopes: request only the Drive scopes
 * actually needed"):
 *   - `drive.file` grants access only to files this app itself creates. PineVault only ever reads
 *     back its own encrypted chunks, so it never needs — and with this scope, never gets — sight
 *     of the owner's personal Drive files. That is the technical guarantee behind the promise the
 *     linking wizard makes to the Drive's owner. It still permits `about.get`, which is where
 *     pool capacity comes from.
 *   - `userinfo.email` identifies which Google account was linked, for `google_accounts.google_email`.
 * Both are non-sensitive scopes, so the consent screen needs no Google app verification.
 */
export const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

/**
 * How many times one Google-bound call is tried before giving up (golden rule §2 #8).
 *
 * **The default, not the setting.** Admin-tunable via `settings.driveRetryMaxAttempts`, resolved by
 * {@link setDriveRetryAttempts} rather than read here: this module never touches the database — that
 * is what keeps `db` out of the one file that handles bearer tokens (ARCHITECTURE.md §2) — so the
 * value is pushed in from the entrypoint instead of pulled.
 */
const DEFAULT_MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 500;

let maxAttempts = DEFAULT_MAX_ATTEMPTS;

/**
 * Sets the retry ceiling. Called at boot and whenever an admin saves the setting (src/index.ts,
 * src/routes/settings.ts).
 *
 * Deliberately a setter rather than an import of `getSetting`. The inversion is the whole point: a
 * `db` import here would put database access in the module that decrypts and carries Google
 * credentials, and the comment at the top of this file exists to keep that from happening.
 */
export function setDriveRetryAttempts(attempts: number): void {
  maxAttempts = attempts;
}

export interface GrantedTokens {
  /** Absent when Google didn't issue one — offline access wasn't granted (ARCHITECTURE.md §5). */
  refreshToken: string | null;
  accessToken: string | null;
  accessTokenExpiresAt: Date | null;
  grantedScopes: string[];
}

export interface DriveSnapshot {
  googleEmail: string;
  /** Null when this Drive reports no storage limit (e.g. Workspace pooled storage). */
  totalBytes: number | null;
  usedBytes: number;
}

function oauthClient() {
  return new google.auth.OAuth2(config.google.clientId, config.google.clientSecret, config.google.redirectUri);
}

/** The URL the Drive's owner completes at Google. `loginHint` pre-selects an account, nothing more. */
export function buildConsentUrl(state: string, loginHint?: string): string {
  return oauthClient().generateAuthUrl({
    // Offline access + a forced consent prompt are both required to reliably receive a refresh
    // token (ARCHITECTURE.md §5 "Google OAuth gotchas").
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: false,
    scope: [...DRIVE_SCOPES],
    state,
    login_hint: loginHint,
  });
}

export async function exchangeConsentCode(code: string): Promise<GrantedTokens> {
  const tokens = await withGoogleRetry('oauth token exchange', async () => {
    const { tokens: issued } = await oauthClient().getToken(code);
    return issued;
  });

  return {
    refreshToken: tokens.refresh_token ?? null,
    accessToken: tokens.access_token ?? null,
    accessTokenExpiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
    grantedScopes: tokens.scope ? tokens.scope.split(' ').filter(Boolean) : [],
  };
}

/** Reads who this Drive belongs to and how much space it has — the two things the pool needs. */
export async function readDriveSnapshot(tokens: {
  accessToken: string | null;
  refreshToken: string;
}): Promise<DriveSnapshot> {
  const auth = oauthClient();
  auth.setCredentials({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken });
  const drive = google.drive({ version: 'v3', auth });

  const about = await withGoogleRetry('drive.about.get', async () => {
    const response = await drive.about.get({ fields: 'user(emailAddress),storageQuota(limit,usage)' });
    return response.data;
  });

  const rawEmail = about.user?.emailAddress;
  if (!rawEmail) throw new UpstreamError("Google didn't say which account this Drive belongs to.");
  /**
   * Case-folded here, once, at the only place a Google address enters this system.
   *
   * It is an identity, not display text: `google_accounts.google_email` carries a unique index whose
   * whole job is that one Drive can only be one member of the pool, and a plain btree index over raw
   * text does not consider `Owner@x.com` and `owner@x.com` the same string. So a Drive re-linked after
   * Google reported a differently-cased address got a *second* row — two ids for one physical disk.
   * `chooseTargets` (src/services/storage.ts) excludes candidates by account id, so it would then
   * cheerfully choose both as the two targets for one chunk and write both replicas to the same Drive,
   * double-counting the pool's capacity on the way. That is the failure ARCHITECTURE.md §7 exists to
   * prevent, and the note on the index in src/db/schema.ts already names it as the consequence.
   *
   * Folding at the boundary rather than at each comparison is deliberate: the renewal path folded case
   * and the add path did not, which is exactly the kind of divergence that survives review. With every
   * stored value canonical, the existing unique index becomes a real backstop and the comparison in
   * `completeAccountRenewal` becomes belt-and-braces instead of load-bearing.
   */
  const googleEmail = rawEmail.trim().toLowerCase();

  const limit = about.storageQuota?.limit;
  return {
    googleEmail,
    totalBytes: limit ? Number(limit) : null,
    usedBytes: Number(about.storageQuota?.usage ?? 0),
  };
}

/**
 * Hands a grant back to Google. Used when a consent completes but the account can't join the pool
 * after all, so we don't leave an authorization we never stored. Best-effort by design: the link
 * has already failed, and a failed revoke must not change what the admin is told.
 */
export async function revokeGrant(refreshToken: string): Promise<void> {
  try {
    await oauthClient().revokeToken(refreshToken);
  } catch {
    console.warn('Could not revoke an unused Google grant; it will lapse on its own.');
  }
}

/**
 * Whether a stored grant still works — the check behind the scheduled token-expiry sweep
 * (ARCHITECTURE.md §8) and behind Screen 10's "permission expired" pill.
 *
 * Reports rather than throws, and reports three states rather than two, because the difference
 * matters: an account must never be marked lapsed just because Google was briefly unreachable. Only
 * an answer that positively identifies a dead grant returns `revoked`; anything unclassifiable is
 * `unreachable`, which changes nothing (AGENTS.md §12 "fail safe"). This is also why it can't go
 * through `withGoogleRetry` — that flattens every failure into one UpstreamError, which is exactly
 * the distinction being made here.
 */
export type GrantHealth = 'ok' | 'revoked' | 'unreachable';

export async function checkGrant(refreshToken: string): Promise<GrantHealth> {
  const auth = oauthClient();
  auth.setCredentials({ refresh_token: refreshToken });

  try {
    // The cheapest call that can't succeed without a working grant. Permitted under `drive.file`
    // (see DRIVE_SCOPES), and it reads nothing about the owner's own files.
    await google.drive({ version: 'v3', auth }).about.get({ fields: 'user(emailAddress)' });
    return 'ok';
  } catch (err) {
    const { status } = safeErrorShape(err);
    // Google answers a withdrawn or expired refresh token with 400 `invalid_grant`, and a token
    // whose scopes no longer cover the call with 401. Everything else — 5xx, rate limits, DNS,
    // a timeout — says nothing about the grant itself.
    if (status === 400 || status === 401) return 'revoked';
    console.warn(`Google grant check was inconclusive (status ${status ?? 'unknown'}).`);
    return 'unreachable';
  }
}

// ── Chunk transfer (ARCHITECTURE.md §3 steps 4-5) ───────────────────────────

/**
 * Everything this module needs to act as one pooled account. `accountId` is used only as a cache
 * key for that Drive's app folder — no database access happens here.
 */
export interface DriveSession {
  accountId: string;
  refreshToken: string;
  accessToken: string | null;
  accessTokenExpiresAt: Date | null;
}

/** Handed back whenever Google issues a fresh access token, so the caller can re-seal and store it. */
export type OnTokensRefreshed = (tokens: { accessToken: string; expiresAt: Date | null }) => void;

/**
 * The one folder PineVault creates in each pooled Drive. Under the `drive.file` scope the app can
 * only ever see files it created itself, so this folder — and the search that finds it — cannot
 * reach the owner's own documents. That is the technical backing for the promise the linking wizard
 * makes (ARCHITECTURE.md §5 "Scopes").
 */
const APP_FOLDER_NAME = 'PineVault';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

// One lookup per account per process, not one per chunk. A cold start just re-learns it.
const appFolderIdByAccount = new Map<string, string>();

function driveFor(session: DriveSession, onTokensRefreshed?: OnTokensRefreshed): drive_v3.Drive {
  const auth = oauthClient();
  auth.setCredentials({
    refresh_token: session.refreshToken,
    access_token: session.accessToken ?? undefined,
    expiry_date: session.accessTokenExpiresAt?.getTime(),
  });
  // googleapis mints a new access token on its own when this one is stale; this is the only hook
  // that tells us it happened, so the encrypted copy in `google_accounts` can keep up.
  if (onTokensRefreshed) {
    auth.on('tokens', (tokens) => {
      if (!tokens.access_token) return;
      onTokensRefreshed({
        accessToken: tokens.access_token,
        expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      });
    });
  }
  return google.drive({ version: 'v3', auth });
}

async function ensureAppFolder(drive: drive_v3.Drive, accountId: string): Promise<string> {
  const cached = appFolderIdByAccount.get(accountId);
  if (cached) return cached;

  const existing = await withGoogleRetry('drive.files.list (app folder)', async () => {
    const response = await drive.files.list({
      q: `name = '${APP_FOLDER_NAME}' and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
      fields: 'files(id)',
      spaces: 'drive',
      pageSize: 1,
    });
    return response.data.files?.[0]?.id ?? null;
  });

  const folderId =
    existing ??
    (await withGoogleRetry('drive.files.create (app folder)', async () => {
      const response = await drive.files.create({
        requestBody: { name: APP_FOLDER_NAME, mimeType: FOLDER_MIME_TYPE },
        fields: 'id',
      });
      return response.data.id ?? null;
    }));

  if (!folderId) throw new UpstreamError("Couldn't prepare storage on one of the pooled Drives.");
  appFolderIdByAccount.set(accountId, folderId);
  return folderId;
}

/**
 * Puts one opaque blob in this Drive's `PineVault` folder and returns its file id.
 *
 * Shared by the two things PineVault ever writes to a Drive — an encrypted chunk and a sealed metadata
 * backup (src/services/metadataBackup.ts) — because they are the same Drive operation and the retry,
 * folder and mime-type decisions below should not be made twice. Both are ciphertext by the time they
 * arrive: this module never sees plaintext.
 */
async function putAppFile(
  session: DriveSession,
  operation: string,
  name: string,
  blob: Buffer,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<string> {
  const drive = driveFor(session, onTokensRefreshed);
  const parentId = await ensureAppFolder(drive, session.accountId);

  return withGoogleRetry(operation, async () => {
    const response = await drive.files.create({
      requestBody: { name, parents: [parentId] },
      // Opaque bytes on purpose: nothing about the file's real type is disclosed to Google.
      media: { mimeType: 'application/octet-stream', body: Readable.from(blob) },
      fields: 'id',
    });
    const fileId = response.data.id;
    if (!fileId) throw new UpstreamError();
    return fileId;
  });
}

/**
 * Writes one encrypted chunk and returns the Drive file id, which is what `chunk_locations
 * .remote_path` stores (see the note on that table in src/db/schema.ts).
 */
export async function uploadChunk(
  session: DriveSession,
  name: string,
  blob: Buffer,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<string> {
  return putAppFile(session, 'drive.files.create (chunk)', name, blob, onTokensRefreshed);
}

/**
 * Writes a sealed metadata backup (ARCHITECTURE.md §6 "Backing up the other half of the key"). Same
 * folder, same opaque bytes; a different name, and nothing in the database points at it — it is found by
 * listing, because the situation it exists for is the one where the database is gone.
 */
export async function uploadBackupFile(
  session: DriveSession,
  name: string,
  blob: Buffer,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<string> {
  return putAppFile(session, 'drive.files.create (backup)', name, blob, onTokensRefreshed);
}

export interface AppFileRef {
  id: string;
  name: string;
}

/**
 * Lists this app's own files in the Drive's `PineVault` folder whose name starts with `namePrefix` —
 * used to prune old metadata backups.
 *
 * `namePrefix` is a **constant supplied by our own code**, never anything a user typed: it is
 * interpolated into Drive's query syntax, where a stray apostrophe would change the query's meaning.
 * The single caller passes `BACKUP_NAME_PREFIX`, and the guard below keeps that true if a second one
 * ever appears.
 */
export async function listAppFiles(
  session: DriveSession,
  namePrefix: string,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<AppFileRef[]> {
  if (!/^[A-Za-z0-9._-]+$/.test(namePrefix)) {
    throw new UpstreamError();
  }

  const drive = driveFor(session, onTokensRefreshed);
  const parentId = await ensureAppFolder(drive, session.accountId);

  return withGoogleRetry('drive.files.list (app files)', async () => {
    const response = await drive.files.list({
      q: `'${parentId}' in parents and name contains '${namePrefix}' and trashed = false`,
      fields: 'files(id,name)',
      spaces: 'drive',
      pageSize: 100,
    });
    return (response.data.files ?? [])
      .filter((file): file is { id: string; name: string } => Boolean(file.id && file.name))
      // Drive's `contains` is a prefix-ish match rather than a true one, so the real test is applied
      // here — this list is used to *delete* things, and a loose match is not something to delete on.
      .filter((file) => file.name.startsWith(namePrefix))
      .map((file) => ({ id: file.id, name: file.name }));
  });
}

export async function downloadChunk(
  session: DriveSession,
  fileId: string,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<Buffer> {
  const drive = driveFor(session, onTokensRefreshed);

  return withGoogleRetry('drive.files.get (chunk)', async () => {
    const response = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
    const data: unknown = response.data;
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    throw new UpstreamError();
  });
}

/**
 * Whether a stored chunk copy is still really there — the check behind the scheduled `integrity-scan`
 * (ARCHITECTURE.md §8).
 *
 * ARCHITECTURE.md §9 records the gap this closes, found during the 2026-07-27 restore test: "Nothing
 * in the system verifies that a Drive file still exists — worth knowing, and arguably worth a job one
 * day." The rebuild scan counts `chunk_locations` rows, so a copy deleted at Google — by the Drive's
 * owner tidying up, by a Google-side loss — leaves a row that still reads as a healthy copy. The pool
 * then reports full redundancy over a file that has one real copy, or none.
 *
 * Reports three states rather than two, for exactly the reason {@link checkGrant} does: only a
 * positive `404` is evidence of absence. A rate limit, an outage, or a lapsed token says nothing about
 * the file, and treating it as `gone` would have the scan delete good location rows during a Google
 * blip — turning a monitoring job into the thing that destroys the redundancy it is checking
 * (AGENTS.md §12 "fail safe").
 *
 * Not wrapped in {@link withGoogleRetry}: that flattens every failure into one `UpstreamError`, which
 * is precisely the distinction being drawn here. A retryable status simply comes back `unknown` and
 * the next pass asks again.
 */
export type CopyPresence = 'present' | 'gone' | 'unknown';

export async function checkChunkPresence(
  session: DriveSession,
  fileId: string,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<CopyPresence> {
  try {
    // `id, trashed` and nothing else: the cheapest answer, and it reads no content. A file the owner
    // moved to their Drive's own trash is `gone` for our purposes — it is on its way to deletion and
    // is not a copy anything should be counting on.
    const response = await driveFor(session, onTokensRefreshed).files.get({ fileId, fields: 'id,trashed' });
    return response.data.trashed ? 'gone' : 'present';
  } catch (err) {
    const { status } = safeErrorShape(err);
    if (status === 404) return 'gone';
    return 'unknown';
  }
}

/**
 * Best-effort removal of a chunk copy. A failure here leaks storage on that Drive but is never
 * worth failing a user-facing delete over — the file is already gone from the member's tree, and
 * the bytes are unreadable ciphertext with no key anywhere.
 */
export async function deleteChunk(
  session: DriveSession,
  fileId: string,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<void> {
  const drive = driveFor(session, onTokensRefreshed);
  await withGoogleRetry('drive.files.delete (chunk)', async () => {
    await drive.files.delete({ fileId });
  });
}

/**
 * Removes any file this app created — used to prune superseded metadata backups. Distinct from
 * {@link deleteChunk} only in what it says in the log, which is the whole reason it exists: "a chunk
 * copy failed to delete" and "an old backup failed to delete" are very different things to read.
 */
export async function deleteAppFile(
  session: DriveSession,
  fileId: string,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<void> {
  const drive = driveFor(session, onTokensRefreshed);
  await withGoogleRetry('drive.files.delete (app file)', async () => {
    await drive.files.delete({ fileId });
  });
}

// ── Rate limiting (golden rule §2 #8) ───────────────────────────────────────

/**
 * Network-transport failure codes: the request never got a response to classify, so there is no
 * HTTP status at all. These come from Node's socket/TLS/DNS layer (and undici under the hood of
 * gaxios), not from Drive's API surface — a blip here says nothing about whether the request was
 * valid, so it is always worth a second attempt.
 */
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * Reads the bits of a googleapis error we can safely act on. Never returns the error itself.
 * Exported for the classification unit tests only — every other caller goes through
 * {@link withGoogleRetry}, which is the one that actually needs a live Google call to exercise.
 */
export function safeErrorShape(err: unknown): { status?: number; reason?: string; networkCode?: string } {
  if (typeof err !== 'object' || err === null) return {};
  const candidate = err as {
    status?: unknown;
    code?: unknown;
    errors?: unknown;
    response?: { status?: unknown; data?: { error?: { code?: unknown; errors?: unknown } } };
    cause?: { code?: unknown };
  };

  // googleapis/gaxios usually attaches the real HTTP status directly, but on some error shapes
  // (and always on a thrown gaxios response error) it only lives one level down at `.response`.
  const rawStatus =
    (typeof candidate.status === 'number' ? candidate.status : undefined) ??
    (typeof candidate.code === 'number' ? candidate.code : undefined) ??
    (typeof candidate.response?.status === 'number' ? candidate.response.status : undefined) ??
    (typeof candidate.response?.data?.error?.code === 'number' ? candidate.response.data.error.code : undefined);
  const status = rawStatus;

  const firstError =
    (Array.isArray(candidate.errors) ? (candidate.errors[0] as { reason?: unknown }) : undefined) ??
    (Array.isArray(candidate.response?.data?.error?.errors)
      ? (candidate.response.data.error.errors[0] as { reason?: unknown })
      : undefined);
  const reason = typeof firstError?.reason === 'string' ? firstError.reason : undefined;

  // A network error's code is a string (e.g. 'ETIMEDOUT'), sometimes on the error itself and
  // sometimes on the `cause` a fetch/undici wrapper attaches it to.
  const rawNetworkCode =
    (typeof candidate.code === 'string' ? candidate.code : undefined) ??
    (typeof candidate.cause?.code === 'string' ? candidate.cause.code : undefined);
  const networkCode = rawNetworkCode !== undefined && TRANSIENT_NETWORK_CODES.has(rawNetworkCode) ? rawNetworkCode : undefined;

  return { status, reason, networkCode };
}

// A 403 from Drive is ambiguous: it's either "slow down" or "you may not do that". Only the
// rate-limit reasons are worth retrying; a permissions 403 would just fail four times slower.
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']);

/** Exported for the classification unit tests only — see {@link safeErrorShape}. */
export function isRetryable({
  status,
  reason,
  networkCode,
}: {
  status?: number;
  reason?: string;
  networkCode?: string;
}): boolean {
  // No HTTP status at all means the request never reached Drive's API to be classified — a
  // transport-layer blip, not a rejection. Worth a second try precisely when it matches a known
  // transient code; an unrecognised statusless error still fails fast rather than looping blind.
  if (status === undefined) return networkCode !== undefined;
  if (status === 429) return true;
  if (status === 403) return reason !== undefined && RATE_LIMIT_REASONS.has(reason);
  return status >= 500 && status < 600;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withGoogleRetry<T>(operation: string, call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (err) {
      const shape = safeErrorShape(err);
      if (attempt >= maxAttempts || !isRetryable(shape)) {
        // Status only — the error object itself is never logged, it can contain the token.
        const label = shape.networkCode ?? shape.status ?? 'unknown';
        console.warn(`Google ${operation} failed (status ${label}) after ${attempt} attempt(s).`);
        throw new UpstreamError();
      }
      // Full jitter, so two accounts linked back to back don't retry in lockstep.
      await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1) * (0.5 + Math.random() / 2));
    }
  }
}
