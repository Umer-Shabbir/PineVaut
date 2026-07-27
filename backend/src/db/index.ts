// Drizzle client (backend/) — the PostgreSQL connection used by services (ARCHITECTURE.md §4).
// Plain `pg` Pool against Neon's connection string, exactly as ARCHITECTURE.md §9 describes
// ("a plain postgres:// connection string that Drizzle ... use[s] exactly as if it were any
// other Postgres") — no Neon-specific driver package.
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config } from '@/lib/config';
import * as schema from '@/db/schema';

// Tests get their own branch when one is configured, so they can't assert against a dev database that
// has real Drives linked (ARCHITECTURE.md §9). Gated on NODE_ENV so `TEST_DATABASE_URL` sitting in a
// `.env` can never repoint `pnpm dev` or a deployed server — vitest sets NODE_ENV to `test`, and
// nothing else does.
const connectionString =
  config.nodeEnv === 'test' && config.testDatabaseUrl ? config.testDatabaseUrl : config.databaseUrl;

export const pool = new Pool({
  connectionString,
  ssl: connectionString.includes('sslmode=require') ? { rejectUnauthorized: true } : undefined,
});

export const db = drizzle(pool, { schema });
