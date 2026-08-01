// The pool as a whole, rather than one Drive at a time (`GET /api/accounts/pool-report`,
// Architecture.md §8, Design.md §4.12). Admin-only, and read on the Overview.
//
// Hand-duplicated from the backend's own interfaces, like every other type in this folder — the two
// projects share no code (Agents.md §2 #10).

/**
 * The allocation guardrail (Design.md §4.4, §4.12).
 *
 * §4.4 deliberately permits promising members more storage than the pool has, on the argument that
 * a household is not a hosting company and blocking would be the wrong answer. What it never had was
 * the *warning* half of warn-don't-block: `state` is what the server says about the threshold an
 * admin set, so the browser doesn't need to know household policy to know when to speak up.
 */
export interface PoolAllocation {
  /** Everything the pooled Drives report, including their owners' own files. */
  capacityBytes: number;
  /** What the allocator can actually reach: allocatable Drives, less the headroom each keeps back. */
  usableFreeBytes: number;
  /** Every member's allowance added up. May legitimately exceed capacity. */
  promisedBytes: number;
  /** What members are really holding, counted from the file tree rather than from the Drives. */
  usedBytes: number;
  members: number;
  promisedPercent: number;
  /** The threshold an admin set (`allocationWarnPercent`), so the banner can say what it is measuring against. */
  warnAtPercent: number;
  state: 'ok' | 'warning' | 'over';
}

/**
 * Headroom — the free space PineVault deliberately leaves alone (Architecture.md §11, Design.md §4.12).
 *
 * `accountsWithRoom` against `replicaCount` is the pair that matters: it is the same expression the
 * allocator refuses on, so a pool this reports as short is a pool that will refuse the next upload.
 */
export interface PoolHeadroom {
  householdReserveBytes: number;
  /** Drives carrying their own reserve rather than following the household setting. */
  overriddenAccounts: number;
  reservedBytes: number;
  accountsWithRoom: number;
  replicaCount: number;
  pausedAccounts: number;
}

/**
 * Whether the pool's grants look like an OAuth consent screen still in *Testing* (Architecture.md §9).
 *
 * §9 calls that setting the most consequential one in the whole deployment and says plainly that
 * "nothing in the app can detect or compensate for it" — a refresh token issued by an unpublished app
 * expires after seven days and there is no API that reports the publishing status.
 *
 * The app can't read the setting. It *can* read the signature: grants that start and then lapse about a
 * week later, on more than one Drive. That is a **heuristic** and this type is shaped to keep it honest —
 * it reports what it saw (`suspiciousGrants`, `affectedAccounts`, `shortestLifetimeDays`) rather than only
 * a verdict, so the banner can show its working and name the setting to go and check.
 */
export interface ConsentScreenSignal {
  suspiciousGrants: number;
  affectedAccounts: number;
  /** True only once it has happened to two different Drives. One owner revoking access is ambiguous. */
  likelyTesting: boolean;
  shortestLifetimeDays: number | null;
}

/**
 * The two admin-set alert thresholds the Overview needs but has no other way to read
 * (`settings.accountNearFullPercent`, `settings.underReplicatedWarnCount`; Design.md §4.12 "the eyes").
 * `/api/settings` stays admin-only, so these travel here the same way `allocation.warnAtPercent` does.
 */
export interface PoolAlertThresholds {
  /** A pooled Drive's own usage, as a share of its own total capacity, before it is flagged. */
  accountNearFullPercent: number;
  /** Under-replicated files tolerated before the Overview raises a banner about them. */
  underReplicatedWarnCount: number;
}

export interface PoolReport {
  allocation: PoolAllocation;
  headroom: PoolHeadroom;
  consentScreen: ConsentScreenSignal;
  alerts: PoolAlertThresholds;
}

/**
 * What `POST /api/accounts/rebalance` reports. Nothing has moved yet — evening out the Drives is queue
 * work, so this is the job to watch it on plus the spread that justified starting it.
 */
export interface RebalanceStart {
  status: 'queued';
  jobId: string;
  /** Percentage points between the fullest and the emptiest allocatable Drive. */
  spreadPercent: number;
  tolerancePercent: number;
}
