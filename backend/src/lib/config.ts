// Typed env config (backend/) — secrets/config are read from process.env exactly once, here
// (AGENTS.md §7). Everything else in the app imports `config`, never `process.env` directly.

// Loads backend/.env into process.env for local dev (Node 20.6+ built-in — no dotenv
// dependency needed). In production, the host injects env vars directly and no .env file
// exists, so a missing file is expected and silently ignored.
try {
  process.loadEnvFile();
} catch {
  // No .env file present — fine in production (ARCHITECTURE.md §9).
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name];
  return value ? value : undefined;
}

/**
 * Pins `sslmode=require` to the semantics it has *today*, which are `verify-full`.
 *
 * Neon hands out a connection string ending `?sslmode=require`, and `pg-connection-string` warns on
 * every boot that in pg v9 that mode will adopt libpq semantics: encrypt the connection, but do
 * **not** verify the server's certificate. Today it verifies, which is what this app has always run
 * with — so writing the mode out explicitly changes nothing now and stops a dependency bump from
 * silently downgrading the database connection later (AGENTS.md §12 "fail safe").
 *
 * It has to be done to the *string* rather than to `pg`'s `ssl` option. `ConnectionParameters`
 * (pg 8.22) parses the connection string **over** the options it was given —
 * `Object.assign({}, config, parse(config.connectionString))` — so an explicit `ssl` sitting beside a
 * `connectionString` that carries `sslmode` is discarded before it reaches the socket. src/db/index.ts
 * passed one for exactly this purpose and it never applied.
 *
 * Only the query string is touched, byte-for-byte, so a password containing anything at all is left
 * alone; a URL this can't recognise is returned unchanged rather than guessed at.
 */
function pinSslMode(url: string): string {
  const start = url.indexOf('?');
  if (start === -1) return url;
  const query = url
    .slice(start + 1)
    .split('&')
    .map((param) => (param === 'sslmode=require' ? 'sslmode=verify-full' : param))
    .join('&');
  return `${url.slice(0, start + 1)}${query}`;
}

// Origin Google will send the browser back to after consent. Derived rather than configured
// separately so there's only one place to get wrong, and handed to the frontend so it can
// verify the origin of the popup's postMessage (src/lib/oauthBridge.ts).
function originOf(name: string, url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    throw new Error(`Environment variable ${name} must be an absolute URL`);
  }
}

// `API_PORT` is ours and wins, so a local `.env` always decides during development. `PORT` is the
// near-universal convention among hosts that assign a port per deploy (ARCHITECTURE.md §9).
//
// Both go through `optional`, which treats an empty value as unset — the convention everywhere else
// in this file, and `.env.example` ships empty lines on purpose (GOOGLE_CLIENT_ID). Without that,
// `API_PORT=` would survive `??` as `''`, `Number('')` is `0`, and `listen(0)` binds a *random* port:
// the service starts, claims success, and fails its health check with nothing in the log to explain
// it. Anything unusable fails loudly at boot instead, for the same reason.
function resolvePort(): number {
  const name = optional('API_PORT') ? 'API_PORT' : 'PORT';
  const raw = optional('API_PORT') ?? optional('PORT');
  if (raw === undefined) return 3000;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Environment variable ${name} must be a port between 1 and 65535, got: ${raw}`);
  }
  return port;
}

const googleRedirectUri = required('GOOGLE_OAUTH_REDIRECT_URI');
const googleClientId = optional('GOOGLE_CLIENT_ID');
const googleClientSecret = optional('GOOGLE_CLIENT_SECRET');

// Credentials for the seeded admin account (DESIGN.md §8 — resolves "first admin bootstrap":
// the first admin comes from the environment via `pnpm db:seed`, not from self-signup). Only
// src/db/seed.ts reads this, so it stays optional — the API itself must boot without it.
const adminEmail = optional('ADMIN_EMAIL');
const adminPassword = optional('ADMIN_PASSWORD');
const adminName = optional('ADMIN_NAME');
const adminQuotaBytes = optional('ADMIN_QUOTA_BYTES');

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProduction: process.env.NODE_ENV === 'production',
  // API_PORT → PORT → 3000, empty treated as unset. See `resolvePort` above.
  apiPort: resolvePort(),
  appUrl: required('APP_URL'),
  frontendOrigin: required('FRONTEND_ORIGIN'),
  // Both database URLs go through `pinSslMode` (above) so every consumer — the Drizzle pool, pg-boss
  // (src/jobs/queue.ts) — gets the same verified TLS, from the one place the environment is read.
  databaseUrl: pinSslMode(required('DATABASE_URL')),
  // A separate Neon branch for the database-backed tests (ARCHITECTURE.md §9). Consulted **only**
  // when NODE_ENV is `test`, which vitest sets and `process.loadEnvFile()` cannot overwrite (it never
  // overrides an already-set variable), so leaving this in a `.env` can't repoint the running app at
  // the test branch. It exists because some of the suite legitimately reads *pool-wide* state — the
  // chunk allocator chooses from every active `google_accounts` row — so a dev database with real
  // Drives linked makes those tests assert against the household's actual pool. See
  // `assertPoolIsolated` in src/lib/testFixtures.ts.
  testDatabaseUrl: (() => {
    const url = optional('TEST_DATABASE_URL');
    return url ? pinSslMode(url) : undefined;
  })(),
  betterAuth: {
    secret: required('BETTER_AUTH_SECRET'),
    url: required('BETTER_AUTH_URL'),
  },
  // Resource OAuth — the Drive token broker (ARCHITECTURE.md §5). Client id/secret are optional
  // at boot so a fresh checkout starts before a Google Cloud project exists; `configured` gates
  // the linking routes with a plain-language error instead of bouncing the admin to a Google
  // error page (src/services/accountLinks.ts).
  google: {
    clientId: googleClientId ?? '',
    clientSecret: googleClientSecret ?? '',
    redirectUri: googleRedirectUri,
    callbackOrigin: originOf('GOOGLE_OAUTH_REDIRECT_URI', googleRedirectUri),
    configured: Boolean(googleClientId && googleClientSecret),
  },
  // Master key for AES-256-GCM at rest (ARCHITECTURE.md §6, AGENTS.md §2 #6). Format is
  // validated where it's turned into a key, not here (src/lib/keyring.ts).
  masterEncryptionKey: required('MASTER_ENCRYPTION_KEY'),
  /**
   * Which keyring entry {@link masterEncryptionKey} *is* — the label written onto every newly sealed
   * secret this key protects: a pooled Drive's OAuth token, and a member's own data key
   * (`users.data_key_sealed`, ARCHITECTURE.md §6 "Per-user data keys"). File-chunk content is never
   * sealed under this key directly and carries no such label — each member's own data key derives
   * every one of their chunk keys, and that key is generated once at signup and never rotates.
   *
   * Defaults to `k1`, which is what every deployment that predates rotation was implicitly using.
   * Rotating means: pick a new label, put the old key under it in `MASTER_ENCRYPTION_KEYS_RETIRED`,
   * set the new key here, then run the `token-rewrap` housekeeping task.
   */
  masterEncryptionKeyId: optional('MASTER_ENCRYPTION_KEY_ID') ?? 'k1',
  /**
   * Keys that no longer seal anything but must still *open* what they sealed, as
   * `label:base64,label:base64`. Empty until the first rotation.
   *
   * This is the whole reason rotation is possible at all for the two secrets it protects — a pooled
   * Drive's token and a member's own data key — without somewhere to keep the previous master,
   * replacing it makes both undecryptable the instant it changes. An entry can be dropped once nothing
   * in `google_accounts` or `users.data_key_sealed` is still labelled with it, which is what
   * `getRotationStatus` (`src/services/keyRotation.ts`) reports.
   */
  retiredEncryptionKeys: optional('MASTER_ENCRYPTION_KEYS_RETIRED') ?? '',
  // Shared secret the external cron pinger authenticates with (ARCHITECTURE.md §9 — there is no
  // cron product, just a free pinger calling one endpoint). Optional at boot on purpose: a server
  // without it still runs, and src/routes/cron.ts refuses the endpoint rather than leaving it open.
  cronSecret: optional('CRON_SECRET'),
  // Outgoing alert webhook (src/services/alerts.ts) — Discord/Slack/ntfy-compatible, plain `fetch`, no
  // new dependency. Optional: a server without it runs exactly as before, just without that channel.
  alertWebhookUrl: optional('ALERT_WEBHOOK_URL'),
  // Scratch space for in-progress resumable uploads (@tus/file-store). Deliberately local and
  // disposable: on the free tier this disk is wiped on every redeploy (ARCHITECTURE.md §9), which
  // is safe precisely because the job runner moves finished uploads into Drive immediately rather
  // than leaving them parked here.
  tusUploadDir: process.env.TUS_UPLOAD_DIR ?? '.tus-uploads',
  adminSeed:
    adminEmail && adminPassword && adminName
      ? {
          email: adminEmail,
          password: adminPassword,
          name: adminName,
          // Omitted → the seed leaves whatever default allowance the user row was created with.
          quotaBytes: adminQuotaBytes ? Number(adminQuotaBytes) : undefined,
        }
      : null,
} as const;
