// GET /api/health (ARCHITECTURE.md §2, §9) — liveness plus readiness, the operator-facing probe this
// product didn't have. §2 already states the gap: "a queue that fails to start doesn't stop the API
// serving... uploads report the reason instead of hanging" — correct behaviour for a member in the
// product, and also the reason nothing *external* (a host's health check, an uptime monitor, a person
// SSHing in during an incident) could tell "queue never started" from "queue is fine and just quiet".
//
// Liveness is "is the process able to answer at all" — this route existing and returning is most of
// that. Readiness is the four things worth checking before calling the deployment healthy:
//   - the database is reachable (everything in the app depends on it)
//   - pg-boss actually started (§2's own gap)
//   - the master key is present (nothing can be encrypted or decrypted without it — AGENTS.md §2 #6)
//   - at least two active pooled accounts exist (§8's "Operational note": uploads categorically cannot
//     succeed below replicaCount's floor of 2, so a pool with fewer than two active Drives is not ready
//     to take traffic even though the API itself is up)
//
// No session (AGENTS.md §2 #4 doesn't apply — this exposes no user data, no node, no token, nothing
// scoped to a person) so a host's health-check probe or an uptime monitor can call it without a cookie.
// It answers only counts and booleans, never a Drive's address, a member's name, or anything from
// golden rule §2 #5's list.
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import { googleAccounts } from '@/db/schema';
import { config } from '@/lib/config';
import { isJobRunnerAttached } from '@/jobs/queue';

export interface HealthCheck {
  ok: boolean;
  detail?: string;
}

export interface HealthReport {
  /** Overall verdict for a simple threshold on a monitor: every check passed. */
  ok: boolean;
  checks: {
    database: HealthCheck;
    jobRunner: HealthCheck;
    masterKey: HealthCheck;
    /** At least two active accounts — the floor `replicaCount` never goes below (§8). */
    activeAccounts: HealthCheck;
  };
}

async function checkDatabase(): Promise<HealthCheck> {
  try {
    await db.execute(sql`select 1`);
    return { ok: true };
  } catch {
    // Never the underlying error text: a connection failure can carry a hostname, and a health probe is
    // deliberately unauthenticated (golden rule §2 #5 — never leak internals to an unauthenticated caller).
    return { ok: false, detail: 'Could not reach the database.' };
  }
}

function checkJobRunner(): HealthCheck {
  if (isJobRunnerAttached()) return { ok: true };
  return {
    ok: false,
    detail: "The background job runner isn't attached. Uploads and maintenance will be refused.",
  };
}

function checkMasterKey(): HealthCheck {
  // config.ts already throws at boot if MASTER_ENCRYPTION_KEY is unset (`required(...)`), so this can
  // only ever read true while the process is up — it exists as an explicit line in the report rather
  // than an assumption, since the checklist this route exists to serve asks for it by name.
  return { ok: Boolean(config.masterEncryptionKey), detail: config.masterEncryptionKey ? undefined : 'Not set.' };
}

async function checkActiveAccounts(): Promise<HealthCheck> {
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(sql`${googleAccounts.status} = 'active' and ${googleAccounts.pausedAt} is null`);
  const count = Number(row?.count ?? 0);
  // 2 rather than `replicaCount`: a household that has raised the setting above 2 still has a pool that
  // *can* serve some traffic below the new floor while `rebuild-scan` fills in the extra copies, and the
  // absolute floor this app will ever refuse every upload below is 2 (§8's "Operational note", and the
  // registry's own `min: 2` on `replicaCount`). This is a liveness-adjacent check, not a restatement of
  // the setting.
  if (count >= 2) return { ok: true };
  return { ok: false, detail: `Only ${count} active Drive${count === 1 ? '' : 's'} in the pool; uploads need at least 2.` };
}

export async function getHealthReport(): Promise<HealthReport> {
  const [database, activeAccounts] = await Promise.all([checkDatabase(), checkActiveAccounts()]);
  const jobRunner = checkJobRunner();
  const masterKey = checkMasterKey();

  return {
    ok: database.ok && jobRunner.ok && masterKey.ok && activeAccounts.ok,
    checks: { database, jobRunner, masterKey, activeAccounts },
  };
}
