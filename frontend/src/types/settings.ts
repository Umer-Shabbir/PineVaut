// DTOs for /api/settings (ARCHITECTURE.md §8, §11) and /api/maintenance (§8).
//
// Defined here, independently of the backend's own types — the two projects share no code and the
// only contract between them is the HTTP API documented in ARCHITECTURE.md (golden rule §2 #10). Kept
// in step with `backend/src/services/settings.ts` and `backend/src/services/maintenance.ts` by hand.

/**
 * How a value is rendered and edited. The Settings screen switches on this rather than on the key, so
 * a setting added on the backend appears here with the right control and no frontend change.
 */
export type SettingUnit = 'bytes' | 'milliseconds' | 'minutes' | 'days' | 'count' | 'percent';

export type SettingGroup = 'redundancy' | 'uploads' | 'members' | 'maintenance' | 'security';

export interface Setting {
  key: string;
  value: number;
  /** No row on the server — it is sitting at the built-in default. Shown as a pill, not a warning. */
  isDefault: boolean;
  label: string;
  /** One sentence stating the consequence of moving it (DESIGN.md §6.5). */
  help: string;
  group: SettingGroup;
  unit: SettingUnit;
  default: number;
  min: number;
  max: number;
  /** Only shapes work that starts after the change — said out loud so nobody expects it to be retroactive. */
  appliesToNewWorkOnly: boolean;
}

/** The scheduled tasks (`backend/src/jobs/queue.ts` `HousekeepingTask`). */
export type MaintenanceTask =
  | 'rebuild-scan'
  | 'token-check'
  | 'eol-lifecycle'
  | 'reservation-sweep'
  | 'trash-purge'
  | 'metadata-backup'
  | 'integrity-scan'
  | 'token-rewrap';

/**
 * `partial` is a pass that finished and still left work undone — a pool with no room, a Drive that
 * wouldn't answer. It is not a failure and it is not a success, and collapsing it into either is how
 * a pool stops repairing itself while this screen keeps saying it is fine.
 */
export type MaintenanceOutcome = 'ok' | 'partial' | 'failed';

export interface MaintenanceTaskStatus {
  task: MaintenanceTask;
  /** null when this has never run — which is where a household with no cron pinger sits. */
  lastRunAt: string | null;
  lastOutcome: MaintenanceOutcome | null;
  lastSummary: string | null;
  lastError: string | null;
  /** Started and never came back: the process was put to sleep, or the pass hung. */
  lastRunUnfinished: boolean;
}

/**
 * Master-key rotation progress. File-chunk keys never rotate at all (each member's own data key is
 * generated once at signup) — this is only ever about the two kinds of secret still sealed under the
 * master key: a pooled Drive's OAuth tokens, and a member's own sealed data key.
 */
export interface KeyRotationStatus {
  /** A label, never key material. */
  activeKeyId: string;
  accountsOnOldKeys: number;
  userKeysOnOldKeys: number;
  inProgress: boolean;
}

/**
 * The last restore drill (ARCHITECTURE.md §7, §9 step 9).
 *
 * `outcome` is null while `running` is true — a drill's row is opened before the work and closed after, so
 * "started and not finished" is a real state rather than a gap between two timestamps.
 */
export interface RestoreDrillStatus {
  lastRunAt: string | null;
  outcome: MaintenanceOutcome | null;
  summary: string | null;
  running: boolean;
}

/**
 * What a metadata backup would contain right now (ARCHITECTURE.md §6 "Backing up the other half of the
 * key"). Row counts rather than bytes, because those are the numbers an admin can judge: losing the
 * database loses every file, and this says how many.
 */
export interface MetadataBackupStatus {
  nodes: number;
  chunks: number;
  copies: number;
  /** Dated copies kept on each pooled Drive. 0 — the default — means the pool holds none. */
  poolCopies: number;
}

export interface MaintenanceStatus {
  tasks: MaintenanceTaskStatus[];
  lastActivityAt: string | null;
  /** Nothing has reported in for longer than the configured window — or ever. */
  stale: boolean;
  neverRun: boolean;
  staleAfterMinutes: number;
  rotation: KeyRotationStatus;
  drill: RestoreDrillStatus;
  backup: MetadataBackupStatus;
}
