// What the admin did (ARCHITECTURE.md §4 `admin_audit_log`, §8 `/api/audit`, DESIGN.md §4.12).
//
// `activity_log` records a *member's* uploads and deletions and is read by the admin on Screen 14. This is
// the other direction, and until now it did not exist: who linked or removed a Drive, changed an allowance,
// reset a password, suspended somebody, moved a household setting. Several of those are irreversible and the
// only previous record of any of them was whatever the admin remembered.
//
// **The subject rule, which is the one thing in this file that is a security property rather than a
// feature.** Screens.md Screen 14 forbids the admin's interface from revealing what a member has stored —
// "not their names, not their types, not their folder structure, not a count". Nothing here is about that:
// the subject of a row is an *admin action*, and `subject` carries only a label the admin was already
// looking at when they took it (a member's display name, a pooled Drive's address, a setting's label).
// Never a file name, never a node id, never a token, never a key or a key label.
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { adminAuditLog, user, users } from '@/db/schema';

/**
 * Every action worth a row.
 *
 * A TypeScript union against a `text` column rather than a `pgEnum`, following `maintenance_runs.task` and
 * for the registry's reason (ARCHITECTURE.md §11): the set of things an admin can do changes more often
 * than the shape of a table should, and a migration per new action is how an audit log stops being
 * extended the moment extending it costs anything.
 */
export type AdminAuditAction =
  // The pool
  | 'drive.linked'
  | 'drive.renewed'
  | 'drive.removal-started'
  | 'drive.paused'
  | 'drive.resumed'
  | 'drive.headroom-changed'
  | 'drive.eol-changed'
  | 'pool.rebalance-started'
  // The roster
  | 'member.created'
  | 'member.removed'
  | 'member.allowance-changed'
  | 'member.password-reset'
  | 'member.password-change-required'
  | 'member.suspended'
  | 'member.reinstated'
  | 'member.read-only-on'
  | 'member.read-only-off'
  | 'member.limits-changed'
  | 'member.tree-transferred'
  // Household policy and operations
  | 'setting.changed'
  | 'setting.reset'
  | 'maintenance.run'
  | 'maintenance.drill-run'
  | 'backup.downloaded'
  | 'job.cancelled'
  | 'job.retried';

/** Who took the action, as the route already has them on `req.authUser`. */
export interface AuditActor {
  id: string;
  displayName: string;
}

export interface AuditEntry {
  action: AdminAuditAction;
  /** A label the admin already sees on the screen where they did it. Never a file, never a secret. */
  subject?: string | null;
  /** One already-worded sentence about what changed. Same rule. */
  detail?: string | null;
}

/**
 * Records one admin action. **Never throws.**
 *
 * That is a deliberate trade and it goes the way it does because of *when* this is called: always after
 * the action it describes has already succeeded. Letting a failed insert propagate would turn "the member
 * was removed and the audit row could not be written" into "the member was removed and the admin was told
 * it failed" — a false report about an irreversible act, which is worse than a gap in a log. So the row is
 * best-effort and a failure is logged loudly enough to notice (AGENTS.md §12 "fail safe" applied to the
 * thing actually at stake).
 *
 * `actorName` is stored beside the id rather than only joined, because `actor_user_id` is `ON DELETE SET
 * NULL` (schema.ts) — a record of an action has to outlive whoever took it, and a row that says
 * "somebody removed Alex" is not an audit entry.
 */
export async function recordAdminAction(actor: AuditActor, entry: AuditEntry): Promise<void> {
  try {
    await db.insert(adminAuditLog).values({
      actorUserId: actor.id,
      actorName: actor.displayName,
      action: entry.action,
      subject: entry.subject ?? null,
      detail: entry.detail ?? null,
    });
  } catch {
    // Nothing from the error is interpolated: the values it would carry are exactly the ones this table
    // exists to hold safely, and a log line is the one place they would escape unredacted.
    console.warn(`Could not record an admin action (${entry.action}) in the audit log.`);
  }
}

export interface AuditRow {
  id: string;
  /** Null once the admin who did it has been removed from the household — which reads as the truth. */
  actorUserId: string | null;
  actorName: string | null;
  action: string;
  subject: string | null;
  detail: string | null;
  occurredAt: Date;
}

/**
 * The log, newest first (`GET /api/audit`).
 *
 * Paged rather than capped, because the reason to read an audit log is usually to find one thing that
 * happened a while ago. `total` is reported separately so the screen can say "showing 50 of 214" instead
 * of implying there are fifty — the same argument `GET /api/nodes/search` makes.
 *
 * The actor's *current* display name is joined in as well as the stored one, so a row keeps up with a
 * rename while still reading correctly after a removal: the stored name is the fallback, not the answer.
 */
export async function listAdminActions(limit = 50, offset = 0): Promise<{ total: number; rows: AuditRow[] }> {
  const [count] = await db.select({ total: sql<string>`count(*)` }).from(adminAuditLog);

  const rows = await db
    .select({
      id: adminAuditLog.id,
      actorUserId: adminAuditLog.actorUserId,
      storedName: adminAuditLog.actorName,
      currentName: user.name,
      action: adminAuditLog.action,
      subject: adminAuditLog.subject,
      detail: adminAuditLog.detail,
      occurredAt: adminAuditLog.occurredAt,
    })
    .from(adminAuditLog)
    .leftJoin(users, eq(users.id, adminAuditLog.actorUserId))
    .leftJoin(user, eq(user.id, users.id))
    .orderBy(desc(adminAuditLog.occurredAt))
    .limit(limit)
    .offset(offset);

  return {
    total: Number(count?.total ?? 0),
    rows: rows.map(({ storedName, currentName, ...rest }) => ({
      ...rest,
      actorName: currentName ?? storedName,
    })),
  };
}

/**
 * Keeps the table bounded, the same way `trimRunHistory` keeps `maintenance_runs` bounded and for the same
 * reason: this is metadata about administering the vault and must never become the largest thing in a
 * free-tier database.
 *
 * The depth is generous compared with the maintenance history's fifty-per-task, because the rows are far
 * rarer — a household of two to six people takes a handful of admin actions a week — and because the value
 * of an audit entry goes *up* with age in a way a maintenance pass's does not.
 */
export async function trimAuditLog(keep = 2000): Promise<void> {
  await db.execute(sql`
    delete from ${adminAuditLog}
    where ${adminAuditLog.id} in (
      select id from (
        select ${adminAuditLog.id} as id,
               row_number() over (order by ${adminAuditLog.occurredAt} desc) as rn
        from ${adminAuditLog}
      ) ranked
      where ranked.rn > ${keep}
    )
  `);
}
