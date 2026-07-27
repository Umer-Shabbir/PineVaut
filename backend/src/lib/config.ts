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
  databaseUrl: required('DATABASE_URL'),
  // A separate Neon branch for the database-backed tests (ARCHITECTURE.md §9). Consulted **only**
  // when NODE_ENV is `test`, which vitest sets and `process.loadEnvFile()` cannot overwrite (it never
  // overrides an already-set variable), so leaving this in a `.env` can't repoint the running app at
  // the test branch. It exists because some of the suite legitimately reads *pool-wide* state — the
  // chunk allocator chooses from every active `google_accounts` row — so a dev database with real
  // Drives linked makes those tests assert against the household's actual pool. See
  // `assertPoolIsolated` in src/lib/testFixtures.ts.
  testDatabaseUrl: optional('TEST_DATABASE_URL'),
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
  // validated where it's turned into a key, not here (src/lib/crypto.ts, src/lib/chunkCrypto.ts).
  masterEncryptionKey: required('MASTER_ENCRYPTION_KEY'),
  // Shared secret the external cron pinger authenticates with (ARCHITECTURE.md §9 — there is no
  // cron product, just a free pinger calling one endpoint). Optional at boot on purpose: a server
  // without it still runs, and src/routes/cron.ts refuses the endpoint rather than leaving it open.
  cronSecret: optional('CRON_SECRET'),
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
