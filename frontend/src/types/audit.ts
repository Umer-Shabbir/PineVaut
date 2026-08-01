// What the admin did (`GET /api/audit`, Architecture.md §8, Design.md §4.12).
//
// Not to be confused with `types/activity.ts`, which is the member's own upload tray, or with
// `MemberActivityEntry` in `types/members.ts`, which is what one member did with their files. This is the
// other direction and it did not exist before: who linked or removed a Drive, changed an allowance, reset a
// password, suspended somebody, moved a household setting.
//
// **It does not run against Screens.md Screen 14.** That rule is about a member's *files* — the admin's
// interface must never reveal their names, types, structure or count. The subject of a row here is an action
// the admin themselves took, and `subject` carries only a label they were already looking at when they took
// it: a member's display name, a pooled Drive's address, a setting's label.

/**
 * The actions worth recording, as the server writes them.
 *
 * A string union rather than an enum-backed column on the server side too, so adding an action costs no
 * migration. That means a client on an older bundle can meet an `action` it has never heard of — the type
 * admits it (`(string & {})`) and the screen falls back to showing the raw value rather than rendering
 * nothing, which is the honest failure for a log.
 */
export type AuditAction =
  | 'drive.linked'
  | 'drive.renewed'
  | 'drive.removal-started'
  | 'drive.paused'
  | 'drive.resumed'
  | 'drive.headroom-changed'
  | 'pool.rebalance-started'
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
  | 'setting.changed'
  | 'setting.reset'
  | 'maintenance.run'
  | 'maintenance.drill-run'
  | 'backup.downloaded'
  | 'job.cancelled'
  | 'job.retried'
  // `string & {}` keeps the union's autocomplete while still admitting an action this bundle has not heard
  // of — which is the whole point above, since the server can add one without a migration.
  | (string & NonNullable<unknown>);

export interface AuditEntry {
  id: string;
  /** Null once the admin who did it has been removed from the household — which reads as the truth. */
  actorUserId: string | null;
  actorName: string | null;
  action: AuditAction;
  subject: string | null;
  /** One already-worded sentence from the server. Displayed as-is; the client composes no prose from it. */
  detail: string | null;
  occurredAt: string;
}

/** One page of the log. `total` is separate so the screen can say "50 of 214" rather than implying 50. */
export interface AuditPage {
  total: number;
  limit: number;
  offset: number;
  entries: AuditEntry[];
}
