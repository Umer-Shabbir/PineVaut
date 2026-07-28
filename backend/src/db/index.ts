// Drizzle client (backend/) — the PostgreSQL connection used by services (ARCHITECTURE.md §4).
// Plain `pg` Pool against Neon's connection string, exactly as ARCHITECTURE.md §9 describes
// ("a plain postgres:// connection string that Drizzle ... use[s] exactly as if it were any
// other Postgres") — no Neon-specific driver package.
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config } from '@/lib/config';
import * as schema from '@/db/schema';

/**
 * Tests get their own branch, so they can't assert against a dev database that has real Drives linked
 * (ARCHITECTURE.md §9 "Running the tests"). Gated on NODE_ENV so `TEST_DATABASE_URL` sitting in a
 * `.env` can never repoint `pnpm dev` or a deployed server — vitest sets NODE_ENV to `test`, and
 * nothing else does.
 *
 * A missing `TEST_DATABASE_URL` **refuses to connect** rather than falling back to `DATABASE_URL`.
 * The fallback was the dangerous half of this: it made "I haven't set the test branch up yet" and "run
 * the suite against the household's real pool" the same command. ARCHITECTURE.md §9 spells out both
 * consequences — the chunk allocator and the removal preflight read *pool-wide* state, so those tests
 * assert against the real linked Drives; and pg-boss shares this database, so a test that enqueues a
 * job leaves it for the next real job runner to drain against the real pool.
 *
 * `assertPoolIsolated` (src/lib/testFixtures.ts) catches the first of those, but only in the three
 * files that call it and only after connecting. Failing here is earlier and covers the whole suite —
 * AGENTS.md §12 "fail safe": on any uncertainty, choose the more restrictive behaviour.
 */
function resolveConnectionString(): string {
  if (config.nodeEnv !== 'test') return config.databaseUrl;
  if (config.testDatabaseUrl) return config.testDatabaseUrl;
  throw new Error(
    'TEST_DATABASE_URL is not set, and the test suite will not run against DATABASE_URL.\n' +
      'These are integration tests against a real Postgres, and some of them read pool-wide state, so\n' +
      'pointing them at the development database asserts against whatever Drives are really linked to\n' +
      'it — and leaves pg-boss jobs behind for the next real job runner to drain.\n' +
      'Create a separate Neon branch, migrate it, and set TEST_DATABASE_URL.\n' +
      'See ARCHITECTURE.md §9 "Running the tests".',
  );
}

const connectionString = resolveConnectionString();

/**
 * TLS comes from the connection string alone, deliberately.
 *
 * This used to also pass `ssl: { rejectUnauthorized: true }` when the string contained
 * `sslmode=require`, which read as the safeguard but was never one: `ConnectionParameters` (pg 8.22)
 * merges the parsed connection string **over** the options object, so that `ssl` was discarded before
 * it reached the socket. `config.databaseUrl` pins the mode in the string instead, where pg will
 * actually honour it (`pinSslMode`, src/lib/config.ts) — one mechanism rather than a real one and a
 * decorative one that disagree.
 */
export const pool = new Pool({ connectionString });

export const db = drizzle(pool, { schema });
