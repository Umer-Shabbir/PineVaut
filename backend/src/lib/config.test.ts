// Port resolution (AGENTS.md §9, ARCHITECTURE.md §9). Pure unit test — no database, no server.
//
// `config.ts` reads the environment once at module evaluation and calls `process.loadEnvFile()` on the
// way in, so each case has to re-import it with a controlled environment. Two things make that work:
// `vi.resetModules()` so the import is genuinely re-evaluated, and a stubbed `loadEnvFile` so the
// developer's own `backend/.env` (which sets `API_PORT=3000`) cannot decide the outcome — without that
// stub, the `PORT` cases below would pass or fail depending on whose machine ran them.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The variables `config` requires at boot, so importing it in isolation succeeds. Values are
// syntactically valid and otherwise meaningless — nothing here connects to anything.
const REQUIRED_ENV = {
  APP_URL: 'http://localhost:3000',
  FRONTEND_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgres://user:pass@example.invalid/db',
  BETTER_AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:3000',
  GOOGLE_OAUTH_REDIRECT_URI: 'http://localhost:3000/api/accounts/oauth/callback',
  MASTER_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
} as const;

/** Re-imports `config` with exactly `env` set for the port variables. */
async function loadConfigWith(env: { API_PORT?: string; PORT?: string }) {
  vi.resetModules();
  // Prevent the real backend/.env from leaking API_PORT into these cases.
  vi.spyOn(process, 'loadEnvFile').mockImplementation(() => {});
  for (const [key, value] of Object.entries(REQUIRED_ENV)) vi.stubEnv(key, value);
  // `stubEnv(name, undefined)` deletes the variable, which is what "not set by the host" means.
  vi.stubEnv('API_PORT', env.API_PORT as string | undefined);
  vi.stubEnv('PORT', env.PORT as string | undefined);
  return (await import('@/lib/config')).config;
}

/** Re-imports `config` with exactly `env` overlaid on the required set. */
async function loadConfigWithEnv(env: Record<string, string | undefined>) {
  vi.resetModules();
  vi.spyOn(process, 'loadEnvFile').mockImplementation(() => {});
  for (const [key, value] of Object.entries(REQUIRED_ENV)) vi.stubEnv(key, value);
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string | undefined);
  return (await import('@/lib/config')).config;
}

// `sslmode=require` means verify-full in pg 8 and will mean "encrypt but don't check the certificate"
// in pg 9 — so leaving Neon's own string as issued is a silent downgrade waiting on a dependency bump
// (AGENTS.md §12 "fail safe"). It has to be fixed in the string: `ConnectionParameters` parses the
// connection string *over* the options object, so pg discards an explicit `ssl` that sits beside one.
describe('config database URLs pin the TLS mode', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('rewrites the mode Neon issues to the semantics it currently has', async () => {
    const config = await loadConfigWithEnv({
      DATABASE_URL: 'postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/neondb?sslmode=require',
    });

    expect(config.databaseUrl).toBe(
      'postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/neondb?sslmode=verify-full',
    );
  });

  it('does the same for the test branch, which is another Neon string', async () => {
    const config = await loadConfigWithEnv({
      TEST_DATABASE_URL: 'postgresql://u:p@ep-y.aws.neon.tech/test?sslmode=require',
    });

    expect(config.testDatabaseUrl).toBe('postgresql://u:p@ep-y.aws.neon.tech/test?sslmode=verify-full');
  });

  it('leaves an unset test branch unset rather than turning it into a string', async () => {
    const config = await loadConfigWithEnv({ TEST_DATABASE_URL: undefined });

    expect(config.testDatabaseUrl).toBeUndefined();
  });

  // A local Postgres has no sslmode at all (AGENTS.md §5), and a mode somebody chose deliberately is
  // theirs. Only the one Neon hands out is rewritten.
  it.each([
    ['a local database with no query string', 'postgres://localhost:5432/pinevault'],
    ['a mode that was chosen on purpose', 'postgres://localhost/db?sslmode=disable'],
    ['a mode that already verifies', 'postgres://u:p@host/db?sslmode=verify-full'],
    ['other parameters beside it', 'postgres://u:p@host/db?application_name=pinevault'],
  ])('leaves %s alone', async (_label, url) => {
    const config = await loadConfigWithEnv({ DATABASE_URL: url });

    expect(config.databaseUrl).toBe(url);
  });

  // The credentials are the part that must survive byte-for-byte: re-serialising a parsed URL is how a
  // password containing reserved characters gets re-encoded and stops working.
  it('touches nothing outside the query string', async () => {
    const url = "postgres://user:p%40ss%3Fword!@host:5432/db?sslmode=require&application_name=pv";
    const config = await loadConfigWithEnv({ DATABASE_URL: url });

    expect(config.databaseUrl).toBe(
      "postgres://user:p%40ss%3Fword!@host:5432/db?sslmode=verify-full&application_name=pv",
    );
  });
});

describe('config.apiPort', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('defaults to 3000 when neither variable is set', async () => {
    const config = await loadConfigWith({});
    expect(config.apiPort).toBe(3000);
  });

  it('uses API_PORT when only API_PORT is set', async () => {
    const config = await loadConfigWith({ API_PORT: '4100' });
    expect(config.apiPort).toBe(4100);
  });

  // The reason the fallback exists: a host that assigns a port per deploy sets PORT and nothing else.
  it('falls back to PORT when API_PORT is absent', async () => {
    const config = await loadConfigWith({ PORT: '10000' });
    expect(config.apiPort).toBe(10000);
  });

  // API_PORT is ours, so a local .env keeps deciding during development even on a host that sets PORT.
  it('prefers API_PORT over PORT when both are set', async () => {
    const config = await loadConfigWith({ API_PORT: '3000', PORT: '10000' });
    expect(config.apiPort).toBe(3000);
  });

  // The bug this file exists for. An empty value must read as "unset", the convention `optional()`
  // already applies to every other variable here. Left to `??`, `''` survives, `Number('')` is 0, and
  // `listen(0)` binds a random ephemeral port: the service reports success and fails its health check
  // with nothing in the log pointing at the cause.
  it('treats an empty API_PORT as unset and falls through to PORT', async () => {
    const config = await loadConfigWith({ API_PORT: '', PORT: '10000' });
    expect(config.apiPort).toBe(10000);
  });

  it('treats both being empty as unset and uses the default', async () => {
    const config = await loadConfigWith({ API_PORT: '', PORT: '' });
    expect(config.apiPort).toBe(3000);
  });

  it('never resolves to 0, which would bind an arbitrary port', async () => {
    for (const env of [{ API_PORT: '' }, { PORT: '' }, {}, { API_PORT: '', PORT: '' }]) {
      const config = await loadConfigWith(env);
      expect(config.apiPort).not.toBe(0);
    }
  });

  // Failing at boot is the safe direction: a misconfigured port that starts anyway is the failure
  // mode with no symptom (AGENTS.md §12 "fail safe").
  it.each([
    ['not a number', 'abc'],
    ['a float', '3000.5'],
    ['zero', '0'],
    ['negative', '-1'],
    ['above the maximum', '70000'],
  ])('refuses to boot when API_PORT is %s', async (_label, value) => {
    await expect(loadConfigWith({ API_PORT: value })).rejects.toThrow(/API_PORT must be a port/);
  });

  it('names PORT rather than API_PORT when PORT is the unusable one', async () => {
    await expect(loadConfigWith({ PORT: 'abc' })).rejects.toThrow(/PORT must be a port/);
  });
});
