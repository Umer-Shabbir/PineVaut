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

const MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 500;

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

  const googleEmail = about.user?.emailAddress;
  if (!googleEmail) throw new UpstreamError("Google didn't say which account this Drive belongs to.");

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
 * Writes one encrypted chunk and returns the Drive file id, which is what `chunk_locations
 * .remote_path` stores (see the note on that table in src/db/schema.ts). The blob is already
 * ciphertext by the time it gets here — this module never sees plaintext.
 */
export async function uploadChunk(
  session: DriveSession,
  name: string,
  blob: Buffer,
  onTokensRefreshed?: OnTokensRefreshed,
): Promise<string> {
  const drive = driveFor(session, onTokensRefreshed);
  const parentId = await ensureAppFolder(drive, session.accountId);

  return withGoogleRetry('drive.files.create (chunk)', async () => {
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

// ── Rate limiting (golden rule §2 #8) ───────────────────────────────────────

/** Reads the bits of a googleapis error we can safely act on. Never returns the error itself. */
function safeErrorShape(err: unknown): { status?: number; reason?: string } {
  if (typeof err !== 'object' || err === null) return {};
  const candidate = err as { status?: unknown; code?: unknown; errors?: unknown };
  const rawStatus = typeof candidate.status === 'number' ? candidate.status : candidate.code;
  const status = typeof rawStatus === 'number' ? rawStatus : undefined;
  const firstError = Array.isArray(candidate.errors) ? (candidate.errors[0] as { reason?: unknown }) : undefined;
  const reason = typeof firstError?.reason === 'string' ? firstError.reason : undefined;
  return { status, reason };
}

// A 403 from Drive is ambiguous: it's either "slow down" or "you may not do that". Only the
// rate-limit reasons are worth retrying; a permissions 403 would just fail four times slower.
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']);

function isRetryable({ status, reason }: { status?: number; reason?: string }): boolean {
  if (status === 429) return true;
  if (status === 403) return reason !== undefined && RATE_LIMIT_REASONS.has(reason);
  return status !== undefined && status >= 500 && status < 600;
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
      if (attempt >= MAX_ATTEMPTS || !isRetryable(shape)) {
        // Status only — the error object itself is never logged, it can contain the token.
        console.warn(`Google ${operation} failed (status ${shape.status ?? 'unknown'}) after ${attempt} attempt(s).`);
        throw new UpstreamError();
      }
      // Full jitter, so two accounts linked back to back don't retry in lockstep.
      await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1) * (0.5 + Math.random() / 2));
    }
  }
}
