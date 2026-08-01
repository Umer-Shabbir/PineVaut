// Linked Google Drive accounts (ARCHITECTURE.md §4 `google_accounts`, §8 `/api/accounts/*`) —
// reading the pool and taking a Drive back out of it. Admin-only (AGENTS.md §2 #11).
//
// Rows are created next door in src/services/accountLinks.ts, which owns the OAuth consent flow
// (ARCHITECTURE.md §5 "Resource OAuth"); no token is opened in this file — removal delegates the
// revoke back to that module so the refresh token stays readable in exactly one place.
import { and, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, chunks, googleAccounts, nodes, user, users } from '@/db/schema';
import { CHUNK_OVERHEAD_BYTES } from '@/lib/chunkCrypto';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/errors';
import { QUEUE_ACCOUNT_EVACUATION, QUEUE_POOL_REBALANCE, enqueue } from '@/jobs/queue';
import { revokeAccountGrant } from '@/services/accountLinks';
import { failPoolJob, openPoolJob } from '@/services/poolJobs';
import { SETTING_DEFINITIONS, getSetting } from '@/services/settings';
import {
  allocatableAccount,
  driveReserveBytes,
  effectiveReserveBytes,
  measureAccountLoad,
  replicaCount,
  usableFreeBytes,
} from '@/services/storage';

const accountColumns = {
  id: googleAccounts.id,
  googleEmail: googleAccounts.googleEmail,
  ownerName: user.name,
  // Which member linked it. Needed because removing a member has to know whether one of these is
  // theirs — a Drive still in the pool blocks that removal (src/services/members.ts), and the
  // confirmation has to say so before the admin types anything rather than failing afterwards.
  ownerUserId: googleAccounts.ownerUserId,
  totalBytes: googleAccounts.totalBytes,
  usedBytes: googleAccounts.usedBytes,
  status: googleAccounts.status,
  // Orthogonal to `status` on purpose (schema.ts): a pause is a decision the admin made and has to
  // survive a grant lapsing and being renewed, which a fifth enum value would not.
  pausedAt: googleAccounts.pausedAt,
  /** This Drive's own headroom override, or null when it follows the household setting. */
  reserveBytes: googleAccounts.reserveBytes,
  linkedAt: googleAccounts.linkedAt,
  /** This Drive's planned end of life, or null when none is set (ARCHITECTURE.md §7 "Drive lifecycle"). */
  eolAt: googleAccounts.eolAt,
  // Files with at least one copy on this account — what Screen 12 has to state before the admin
  // removes it, and what makes the removal consequential rather than administrative.
  filesWithCopyHere: sql<string>`coalesce((
    select count(distinct ${chunks.nodeId}) from ${chunkLocations}
    join ${chunks} on ${chunks.id} = ${chunkLocations.chunkId}
    where ${chunkLocations.googleAccountId} = ${googleAccounts.id}
  ), 0)`,
  // What PineVault itself keeps here, in ciphertext bytes — the figure that has to be rebuilt
  // elsewhere before this Drive can leave. Deliberately not `used_bytes`: that column starts from
  // Drive's own `about.get` at link time (ARCHITECTURE.md §4) and so counts the owner's personal
  // files, which no removal ever has to rebuild.
  storedBytes: sql<string>`coalesce((
    select sum(${chunks.sizeBytes}) + count(*) * ${CHUNK_OVERHEAD_BYTES} from ${chunkLocations}
    join ${chunks} on ${chunks.id} = ${chunkLocations.chunkId}
    where ${chunkLocations.googleAccountId} = ${googleAccounts.id}
  ), 0)`,
} as const;

function withOwnerJoin() {
  return db
    .select(accountColumns)
    .from(googleAccounts)
    .innerJoin(users, eq(users.id, googleAccounts.ownerUserId))
    .innerJoin(user, eq(user.id, users.id));
}

function toRow<T extends { filesWithCopyHere: string; storedBytes: string }>(row: T) {
  return {
    ...row,
    filesWithCopyHere: Number(row.filesWithCopyHere),
    storedBytes: Number(row.storedBytes),
  };
}

export async function listAccounts() {
  const rows = await withOwnerJoin().orderBy(desc(googleAccounts.linkedAt));
  return rows.map(toRow);
}

/**
 * The bare row an evacuation pass needs to decide whether to run at all.
 *
 * Deliberately not {@link getAccount}: that one throws a `404` for a Drive that isn't there and computes two
 * correlated subqueries over `chunk_locations` on the way past. A pass wants neither — a Drive that has
 * already left is the *successful* end of an evacuation, not an error, and this runs before every batch.
 */
export async function findAccountForEvacuation(id: string) {
  const [row] = await db
    .select({ id: googleAccounts.id, status: googleAccounts.status, googleEmail: googleAccounts.googleEmail })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * The Drive with that address, or null.
 *
 * `google_accounts.google_email` carries a unique index whose whole purpose is that one Google Drive is one
 * member of the pool (§4), and the value is case-folded once at the only place it enters the system
 * (`readDriveSnapshot`) — so an address is a legitimate key here rather than a display string being pressed
 * into service as one. The admin queue view relies on it: a job row names the Drive it is about by address
 * (`jobs.subject`), which is what lets a failed evacuation be retried without a polymorphic id column on a
 * table whose whole job is mirroring queue state.
 */
export async function findAccountByEmail(googleEmail: string) {
  const [row] = await db
    .select({ id: googleAccounts.id, status: googleAccounts.status, googleEmail: googleAccounts.googleEmail })
    .from(googleAccounts)
    .where(eq(googleAccounts.googleEmail, googleEmail.trim().toLowerCase()))
    .limit(1);
  return row ?? null;
}

/**
 * Calls off a departure that hasn't finished, putting the Drive back in the pool.
 *
 * **A thing this product could not previously do at all.** Once `beginAccountRemoval` had marked a Drive
 * `leaving`, the only ways out were for the evacuation to finish — deleting the Drive — or for it to fail
 * forever, leaving the Drive excluded from the allocator with no way to bring it back. An admin who pressed
 * Remove by mistake, or who found out that the pool needed that Drive after all, had nothing to press.
 *
 * Safe because the evacuation is cooperative: the processor re-reads this status before every batch and
 * stops when it is no longer `leaving` (`src/jobs/accountEvacuation.ts`), so the pass in flight finishes and
 * nothing further is moved. The copies already relocated stay where they went, which costs the pool nothing
 * — they are on Drives that had room, and `rebuild-scan` never had a problem with a chunk being somewhere
 * different from where it started.
 */
export async function callOffAccountRemoval(id: string): Promise<boolean> {
  const [changed] = await db
    .update(googleAccounts)
    .set({ status: 'active' })
    .where(and(eq(googleAccounts.id, id), eq(googleAccounts.status, 'leaving')))
    .returning({ id: googleAccounts.id });
  return Boolean(changed);
}

export async function getAccount(id: string) {
  const [account] = await withOwnerJoin().where(eq(googleAccounts.id, id)).limit(1);
  if (!account) throw new NotFoundError('Account not found.');
  return toRow(account);
}

export interface RemovalPreflight {
  /** Chunk copies physically on this account; zero means removal costs the pool nothing. */
  copies: number;
  /** Ciphertext bytes to re-replicate elsewhere first. */
  storedBytes: number;
  otherActiveAccounts: number;
  otherFreeBytes: number;
  hasRoom: boolean;
}

/**
 * Whether the rest of the pool could take on what this Drive is holding — the question Screen 12
 * answers before it will let the admin near the destructive button.
 *
 * Two conditions, and the account-count one is the easy half to miss: a chunk's copies have to sit
 * on {@link replicaCount} *different* Drives (ARCHITECTURE.md §7), and the outgoing one can't be one
 * of them, so there have to be that many others still active. Removing a Drive from a two-Drive pool
 * therefore cannot preserve redundancy no matter how much free space the survivor has.
 */
export async function preflightRemoval(id: string): Promise<RemovalPreflight> {
  const load = await measureAccountLoad(id);
  const wanted = await replicaCount();

  // The same expression the allocator uses, reserve and all (`usableFreeBytes`,
  // src/services/storage.ts). Computing "free" differently here is how a removal gets approved against
  // room the allocator will then refuse to use — the evacuation would stall part-way with the Drive
  // already marked `leaving`, which is worse than refusing up front.
  const freeBytes = usableFreeBytes(await driveReserveBytes());
  // `allocatableAccount()`, not `status = 'active'`: a **paused** Drive will not be written to, so
  // counting it here would approve a removal whose evacuation then finds nowhere to put the copies —
  // exactly the stall this shared expression exists to prevent (src/services/storage.ts).
  const [others] = await db
    .select({
      accounts: sql<string>`count(*)`,
      freeBytes: sql<string>`coalesce(sum(${freeBytes}), 0)`,
    })
    .from(googleAccounts)
    .where(and(ne(googleAccounts.id, id), allocatableAccount()));

  const otherActiveAccounts = Number(others?.accounts ?? 0);
  const otherFreeBytes = Number(others?.freeBytes ?? 0);

  return {
    copies: load.copies,
    storedBytes: load.storedBytes,
    otherActiveAccounts,
    otherFreeBytes,
    hasRoom: load.copies === 0 || (otherActiveAccounts >= wanted && otherFreeBytes >= load.storedBytes),
  };
}

export type RemovalOutcome =
  | { status: 'removed' }
  | { status: 'evacuating'; copies: number; storedBytes: number };

/**
 * Starts taking a Drive out of the pool (`DELETE /api/accounts/:id`, Screens.md Screen 12).
 *
 * An account holding nothing goes immediately — the common case of a Drive linked by mistake, which
 * an admin must be able to undo even in a two-account pool. An account holding copies is refused
 * outright when the rest of the pool couldn't rebuild them, and otherwise handed to the queue:
 * moving bytes between Drives is exactly the work golden rule §2 #7 keeps out of an HTTP handler.
 *
 * The row is not deleted here. `chunk_locations.google_account_id` is `ON DELETE RESTRICT`
 * (ARCHITECTURE.md §4), so the account stays in the pool — visibly, honestly, and marked `leaving` —
 * until the last copy has been re-replicated and {@link finalizeAccountRemoval} can drop it.
 *
 * Safe to call again on an account that is already `leaving`, which is also the only way back if an
 * evacuation gave up: the preflight re-measures what is left, and an account that turns out to be empty
 * already is finalized on the spot. So "Remove from pool" doubles as "carry on removing it".
 */
export async function beginAccountRemoval(id: string): Promise<RemovalOutcome> {
  await getAccount(id);
  const preflight = await preflightRemoval(id);

  if (preflight.copies === 0) {
    await finalizeAccountRemoval(id);
    return { status: 'removed' };
  }

  const wanted = await replicaCount();
  if (preflight.otherActiveAccounts < wanted) {
    throw new ConflictError(
      `Removing this Drive would leave the pool with ${preflight.otherActiveAccounts} working ` +
        `${preflight.otherActiveAccounts === 1 ? 'account' : 'accounts'}, and every file needs a copy on ` +
        `${wanted} different ones. Add another Drive to the pool first, or resume a paused one.`,
    );
  }

  if (preflight.otherFreeBytes < preflight.storedBytes) {
    throw new ConflictError(
      'The rest of the pool does not have room to rebuild what this Drive is holding, so it cannot be removed yet.',
    );
  }

  // Marked before the job is queued, and for two reasons. The visible one is that Screen 10 shows a
  // "leaving" pill from now on, so an admin who reloads still sees the truth instead of a Drive that looks
  // like any other. The load-bearing one is that the allocator only writes to `active` accounts
  // (`chooseTargets`, src/services/storage.ts), so this is what stops new copies landing on a Drive while
  // it is being emptied — otherwise the evacuation would be handed fresh work by every upload that chose
  // it, and could chase its own tail.
  await db.update(googleAccounts).set({ status: 'leaving' }).where(eq(googleAccounts.id, id));

  // A row for the admin queue view, opened before the work and named after the Drive (§4 `jobs.subject`).
  // Until this existed an evacuation that failed hours later had no interface anywhere — the Drive simply
  // kept its `leaving` pill with no reason attached and nothing to press.
  const account = await getAccount(id);
  const jobId = await openPoolJob('account-evacuation', account.googleEmail);

  const queued = await enqueue(QUEUE_ACCOUNT_EVACUATION, { googleAccountId: id, jobId });
  if (queued === null) {
    // Put it back: without the runner nothing would ever move the copies, and a Drive left marked
    // "leaving" would be both a lie and quietly excluded from the pool it is still part of.
    await db.update(googleAccounts).set({ status: 'active' }).where(eq(googleAccounts.id, id));
    await failPoolJob(jobId, "The background worker wasn't running, so the departure never started.");
    throw new ConflictError(
      "The background worker isn't running, so this Drive's files can't be rebuilt elsewhere yet. Try again shortly.",
    );
  }

  return { status: 'evacuating', copies: preflight.copies, storedBytes: preflight.storedBytes };
}

/**
 * Drops the row once the account holds nothing, and hands the grant back to Google.
 *
 * The emptiness check is re-run here rather than trusted from the caller: an upload that landed on
 * this Drive while it was being evacuated would otherwise have a copy deleted out from under it. The
 * `ON DELETE RESTRICT` on `chunk_locations` is the backstop if one slips in between the check and the
 * delete — the statement fails, the job retries, and the new copy is evacuated on the next pass.
 */
export async function finalizeAccountRemoval(id: string): Promise<void> {
  const [remaining] = await db
    .select({ copies: sql<string>`count(*)` })
    .from(chunkLocations)
    .where(eq(chunkLocations.googleAccountId, id));

  if (Number(remaining?.copies ?? 0) > 0) {
    throw new ConflictError('That Drive still holds copies, so it cannot leave the pool yet.');
  }

  // Revoked before the row goes, because the row is where the token is.
  await revokeAccountGrant(id);
  await db.delete(googleAccounts).where(eq(googleAccounts.id, id));
}

// ── Pausing a Drive (ARCHITECTURE.md §7 "pausing", DESIGN.md §4.12) ─────────

/**
 * Stops new copies going to a Drive, without moving anything off it.
 *
 * **The far less drastic sibling of removal.** Until now the only way to stop PineVault writing to a
 * Drive was to take it out of the pool — which re-replicates everything it holds onto the other Drives,
 * can be refused outright for lack of room, and cannot even be attempted in a two-Drive pool
 * (§7 "departure"). For "this Drive is nearly full" or "the owner is travelling and I would rather leave
 * their laptop's uploads alone this week", that is wildly out of proportion.
 *
 * A pause costs nothing and undoes instantly, because the mechanism was already there: the allocator
 * writes only to accounts it can allocate to (`allocatableAccount`, src/services/storage.ts), which is
 * exactly why `leaving` works. Reads are untouched — the Drive is still holding the household's files.
 *
 * Refused for a Drive on its way out, because the two mean opposite things: an evacuation is trying to
 * finish, and pausing it would look like it had been called off.
 */
export async function pauseAccount(id: string): Promise<void> {
  const account = await getAccount(id);
  if (account.status === 'leaving') {
    throw new ConflictError('This Drive is already leaving the pool, so pausing it would not change anything.');
  }
  if (account.pausedAt) return;

  // Refused rather than allowed-with-a-warning, and this is the one guard a pause needs. Every chunk has
  // to sit on `replicaCount` different Drives the allocator can write to (§7); pausing the Drive that
  // takes the pool below that count stops every upload in the household, and it would do it quietly —
  // the member's tray would say the pool has no room while the Accounts screen showed gigabytes free.
  const wanted = await replicaCount();
  const [{ remaining }] = await db
    .select({ remaining: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(and(ne(googleAccounts.id, id), allocatableAccount()));
  if (Number(remaining) < wanted) {
    throw new ConflictError(
      `Pausing this Drive would leave ${Number(remaining)} the pool can write to, and every file needs a copy ` +
        `on ${wanted} different ones — so uploads would start being refused. Add another Drive first.`,
    );
  }

  await db.update(googleAccounts).set({ pausedAt: new Date() }).where(eq(googleAccounts.id, id));
}

/** Puts a paused Drive back in the allocator's reach. Idempotent, and never touches `status`. */
export async function resumeAccount(id: string): Promise<void> {
  await getAccount(id);
  await db.update(googleAccounts).set({ pausedAt: null }).where(eq(googleAccounts.id, id));
}

/**
 * Sets or clears this Drive's own headroom (`google_accounts.reserve_bytes`, ARCHITECTURE.md §11).
 *
 * `null` clears the override and puts the Drive back on the household setting — which is a different
 * thing from setting it to whatever that setting currently says, because it keeps following the setting
 * as the setting moves.
 *
 * Bounded to the same range as the household setting rather than to this Drive's size: reserving more
 * than a Drive has left is a legitimate way of saying "take nothing more from here for now", and it
 * produces the same plain-language refusal a genuinely full Drive already gives (`placeChunk`).
 */
export async function setAccountReserve(id: string, reserveBytes: number | null): Promise<void> {
  await getAccount(id);
  if (reserveBytes !== null) {
    // The household setting's own bounds, read from the registry rather than restated — one definition of
    // what a legal reserve is, however it was set (ARCHITECTURE.md §11's first property).
    const { min, max } = SETTING_DEFINITIONS.driveReserveBytes;
    if (!Number.isInteger(reserveBytes) || reserveBytes < min || reserveBytes > max) {
      throw new BadRequestError(`Headroom has to be a whole number of bytes between ${min} and ${max}.`);
    }
  }
  await db.update(googleAccounts).set({ reserveBytes }).where(eq(googleAccounts.id, id));
}

// ── Drive lifecycle: a planned end of life (ARCHITECTURE.md §7 "Drive lifecycle") ───────────

/**
 * Sets or clears this Drive's planned end of life.
 *
 * `null` clears it — the Drive goes back to having no schedule, exactly like one that never had a date
 * set. Unlike {@link setAccountReserve} there is no lower bound to enforce against a registry range: any
 * date is a legitimate thing for an admin to record, including one in the past. A past date is not an
 * error to refuse, it is a fact the lifecycle task below will act on at its very next pass — the same
 * posture `DESIGN.md` §4.4 already takes toward over-allocation, applied to a date instead of a byte
 * count.
 *
 * Refused only for a Drive already leaving the pool: an evacuation in progress already means "this Drive
 * is going", and setting an EOL date on top of that would describe a schedule for something already
 * under way, which is confusing rather than informative.
 */
export async function setAccountEol(id: string, eolAt: Date | null): Promise<void> {
  const account = await getAccount(id);
  if (account.status === 'leaving' && eolAt !== null) {
    throw new ConflictError('This Drive is already leaving the pool, so an end-of-life date would not change anything.');
  }
  await db.update(googleAccounts).set({ eolAt }).where(eq(googleAccounts.id, id));
}

export interface EolLifecycleReport {
  /** Drives with an EOL date close enough that this pass started (or continued) evacuating them. */
  started: number;
  /** Drives whose evacuation finished this pass and have left the pool. */
  finished: number;
  /** Drives due but which the pool could not yet rebuild elsewhere — not an error, just not yet. */
  deferred: number;
}

/**
 * The scheduled half of a Drive's lifecycle (ARCHITECTURE.md §8 `eol-lifecycle`, driven by the cron
 * ping in §9). Finds every Drive whose end-of-life date is within `driveEolLeadDays` and is not already
 * leaving, and starts it on exactly the path `beginAccountRemoval` already runs for a manual removal —
 * this task's whole job is deciding *when* to press that button, not reimplementing what it does.
 *
 * **Deliberately swallows the refusal a full pool gives.** `beginAccountRemoval` throws a `ConflictError`
 * when the rest of the pool has nowhere to put this Drive's copies, which is the right thing for an admin
 * pressing a button to see immediately. A scheduled task has nobody watching it fail synchronously, so the
 * refusal is counted as `deferred` instead and the pass moves on — the Drive stays in the pool, exactly as
 * it was, and the next pass tries again. A Drive that stays deferred past its own EOL date is exactly the
 * condition the Overview's headroom reporting (`summarizeHeadroom`) already exists to make visible, so
 * this task does not duplicate that warning.
 */
export async function runEolLifecycle(): Promise<EolLifecycleReport> {
  const leadDays = await getSetting('driveEolLeadDays');
  const dueBy = new Date(Date.now() + leadDays * 24 * 60 * 60 * 1000);

  const due = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(and(isNotNull(googleAccounts.eolAt), ne(googleAccounts.status, 'leaving'), sql`${googleAccounts.eolAt} <= ${dueBy}`));

  const report: EolLifecycleReport = { started: 0, finished: 0, deferred: 0 };

  for (const { id } of due) {
    try {
      const outcome = await beginAccountRemoval(id);
      if (outcome.status === 'removed') report.finished += 1;
      else report.started += 1;
    } catch (err) {
      if (err instanceof ConflictError) {
        report.deferred += 1;
        continue;
      }
      throw err;
    }
  }

  return report;
}

// ── What the admin overview cannot work out for itself ───────────────────────

export interface AllocationSummary {
  /** Everything the pooled Drives report, including their owners' own files. */
  capacityBytes: number;
  /** What the allocator can actually reach: allocatable Drives, less the headroom each keeps. */
  usableFreeBytes: number;
  /** Sum of every member's allowance. May exceed capacity — DESIGN.md §4.4 permits it. */
  promisedBytes: number;
  /** What members are really holding, from the tree rather than from the Drives. */
  usedBytes: number;
  members: number;
  /** Promised as a share of capacity, rounded. 0 when there is no capacity to measure against. */
  promisedPercent: number;
  warnAtPercent: number;
  /** `over` once promises exceed capacity; `warning` once they pass the threshold on the way there. */
  state: 'ok' | 'warning' | 'over';
}

/**
 * The allocation guardrail (DESIGN.md §4.4, §4.12).
 *
 * §4.4 has always permitted over-allocation and the Overview has always said so *once it had happened*.
 * What was missing is the part that makes it a guardrail rather than an epitaph: a threshold, set by the
 * admin (`settings.allocationWarnPercent`), that says so on the way there.
 *
 * Computed here rather than in the browser even though the browser has the roster and the account list,
 * for one reason: the threshold is household policy and `/api/settings` is admin-only, so a client
 * deciding when to warn would either need policy it cannot read or a constant compiled into the bundle
 * that goes stale the moment an admin moves the setting — the same argument §8 makes for
 * `previewMaxBytes`. The arithmetic being in one place is the smaller half of it.
 *
 * It never refuses anything, at any threshold. That is §4.4's warn-don't-block, and a guardrail that
 * blocked would be a different product decision.
 */
export async function summarizeAllocation(): Promise<AllocationSummary> {
  const warnAtPercent = await getSetting('allocationWarnPercent');
  const freeBytes = usableFreeBytes(await driveReserveBytes());

  const [pool] = await db
    .select({
      capacityBytes: sql<string>`coalesce(sum(${googleAccounts.totalBytes}), 0)`,
      usableFreeBytes: sql<string>`coalesce(sum(case when ${allocatableAccount()} then ${freeBytes} else 0 end), 0)`,
    })
    .from(googleAccounts);

  const [roster] = await db
    .select({
      members: sql<string>`count(*)`,
      promisedBytes: sql<string>`coalesce(sum(${users.quotaBytes}), 0)`,
    })
    .from(users);

  // The same derivation `listMembers` and `getUsedBytes` use — file nodes only, `ready` and `pending`,
  // trashed rows and versions deliberately included because those bytes really are on the Drives
  // (ARCHITECTURE.md §3 "Delete", §4 `nodes`).
  const [held] = await db
    .select({ usedBytes: sql<string>`coalesce(sum(${nodes.sizeBytes}), 0)` })
    .from(nodes)
    .where(and(eq(nodes.type, 'file'), sql`${nodes.state} in ('ready', 'pending')`));

  const capacityBytes = Number(pool?.capacityBytes ?? 0);
  const promisedBytes = Number(roster?.promisedBytes ?? 0);
  const promisedPercent = capacityBytes > 0 ? Math.round((promisedBytes / capacityBytes) * 100) : 0;

  return {
    capacityBytes,
    usableFreeBytes: Number(pool?.usableFreeBytes ?? 0),
    promisedBytes,
    usedBytes: Number(held?.usedBytes ?? 0),
    members: Number(roster?.members ?? 0),
    promisedPercent,
    warnAtPercent,
    state:
      capacityBytes === 0
        ? 'ok'
        : promisedBytes > capacityBytes
          ? 'over'
          : promisedPercent >= warnAtPercent
            ? 'warning'
            : 'ok',
  };
}

export interface AlertThresholds {
  /** `settings.accountNearFullPercent` — a Drive's own usage, as a share of its own capacity. */
  accountNearFullPercent: number;
  /**
   * `settings.underReplicatedWarnCount` — files down to one copy tolerated before the Overview raises a
   * banner. Never applies to files with *no* copy left anywhere — those are always reported.
   */
  underReplicatedWarnCount: number;
}

/**
 * The two admin-set alert thresholds the Overview needs but cannot read for itself
 * (`settings.accountNearFullPercent`, `settings.underReplicatedWarnCount`; DESIGN.md §4.12 "the eyes").
 *
 * Same reasoning as `summarizeAllocation`'s own comment: `/api/settings` is admin-only, so a client
 * deciding when to raise a banner needs either policy it cannot read or a bundled constant that goes
 * stale the moment an admin moves it. Bundled into `PoolReport` rather than a route of its own, for the
 * same reason `getPoolReport` already bundles three unrelated things — one screen, read in one breath.
 */
export async function summarizeAlertThresholds(): Promise<AlertThresholds> {
  const [accountNearFullPercent, underReplicatedWarnCount] = await Promise.all([
    getSetting('accountNearFullPercent'),
    getSetting('underReplicatedWarnCount'),
  ]);
  return { accountNearFullPercent, underReplicatedWarnCount };
}

export interface HeadroomSummary {
  /** The household default, for the Drives that have no override of their own. */
  householdReserveBytes: number;
  /** Drives carrying their own reserve rather than following the setting. */
  overriddenAccounts: number;
  /** Bytes the pool is deliberately holding back across every Drive — capacity minus what we may use. */
  reservedBytes: number;
  /** Allocatable Drives with room for one more chunk at the current piece size. */
  accountsWithRoom: number;
  /** Copies each chunk needs, so "with room" can be read against the number that matters. */
  replicaCount: number;
  /** Drives paused by an admin — capacity that is present and deliberately not being written to. */
  pausedAccounts: number;
}

/**
 * Headroom, per Drive and pool-wide (ARCHITECTURE.md §11, DESIGN.md §4.12).
 *
 * The reserve was a single household number with no reporting at all: an admin could set it and had no
 * way to see what it was costing, and no way to see that the pool was one Drive short of being able to
 * accept an upload. `accountsWithRoom` against `replicaCount` is the pair that answers the question
 * `placeChunk` refuses on — and it is the same expression the allocator uses, so it cannot say yes to
 * something the allocator then says no to.
 */
export async function summarizeHeadroom(): Promise<HeadroomSummary> {
  const householdReserveBytes = await driveReserveBytes();
  const reserve = effectiveReserveBytes(householdReserveBytes);

  const [row] = await db
    .select({
      overridden: sql<string>`count(*) filter (where ${googleAccounts.reserveBytes} is not null)`,
      // Bounded by what the Drive has left, because a reserve larger than the free space is not holding
      // back bytes that exist — it is refusing to use bytes that are already the owner's.
      reservedBytes: sql<string>`coalesce(sum(least(${reserve}, greatest(${googleAccounts.totalBytes} - ${googleAccounts.usedBytes}, 0))), 0)`,
      paused: sql<string>`count(*) filter (where ${googleAccounts.pausedAt} is not null)`,
    })
    .from(googleAccounts);

  const chunkSizeBytes = await getSetting('chunkSizeBytes');
  const freeBytes = usableFreeBytes(householdReserveBytes);
  const [withRoom] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(and(allocatableAccount(), sql`${freeBytes} >= ${chunkSizeBytes}`));

  return {
    householdReserveBytes,
    overriddenAccounts: Number(row?.overridden ?? 0),
    reservedBytes: Number(row?.reservedBytes ?? 0),
    accountsWithRoom: Number(withRoom?.count ?? 0),
    replicaCount: await replicaCount(),
    pausedAccounts: Number(row?.paused ?? 0),
  };
}

/**
 * How long a refresh token has to live before this looks like the *Testing* consent screen
 * (ARCHITECTURE.md §5 "Google OAuth gotchas", §9).
 *
 * Google expires refresh tokens after **seven days** under that publishing status. The window is
 * deliberately wide on both sides — a grant is only observed as lapsed on the next `token-check` pass,
 * and a pool whose instance idle-sleeps (§9) can be a few hours late noticing — and deliberately not a
 * setting: it is a property of Google's behaviour, not of this household.
 */
const TESTING_LAPSE_MIN_DAYS = 4;
const TESTING_LAPSE_MAX_DAYS = 10;

export interface ConsentScreenWarning {
  /** Grants that started and then lapsed inside the seven-day window. */
  suspiciousGrants: number;
  /** Distinct Drives that has happened to. Two is the signal; one is a coincidence. */
  affectedAccounts: number;
  /** Whether it has happened often enough to say so. */
  likelyTesting: boolean;
  /** How long the shortest of those grants lasted, in days — the number that makes the case. */
  shortestLifetimeDays: number | null;
}

/**
 * Looks for the signature of an OAuth consent screen left in *Testing* publishing status.
 *
 * ARCHITECTURE.md §9 calls that setting "the single most consequential setting on this list" and says
 * plainly that "nothing in the app can detect or compensate for it". Both halves of that are still true:
 * the app cannot read Google's publishing status, and it cannot compensate — only a human changing the
 * setting in Google Cloud fixes it.
 *
 * What it *can* do is recognise the shape. Under Testing, every refresh token expires seven days after it
 * is granted, so the pool shows a specific and otherwise very unusual pattern: grants dying roughly a week
 * after they were obtained, on Drive after Drive, indefinitely. That is what {@link grantStartedAt} and
 * `grant_lapsed_at` exist to record, and it is the difference between a household discovering this in
 * month three and discovering it in week two.
 *
 * **Two Drives, not one**, because one is genuinely ambiguous: an owner can revoke access from their own
 * Google account settings a week after granting it, and that is not this. Two independent Drives doing it
 * is not a coincidence anybody should have to rule out for themselves.
 *
 * A **heuristic, and it says so** wherever it is shown. It cannot be certain, so the banner it raises
 * names what to go and check rather than asserting what is wrong (DESIGN.md §6.5).
 */
export async function detectConsentScreenProblem(): Promise<ConsentScreenWarning> {
  const lifetimeDays = sql<number>`extract(epoch from (${googleAccounts.grantLapsedAt} - ${googleAccounts.grantStartedAt})) / 86400`;

  const rows = await db
    .select({ id: googleAccounts.id, lifetimeDays })
    .from(googleAccounts)
    .where(
      and(
        isNotNull(googleAccounts.grantLapsedAt),
        sql`${lifetimeDays} between ${TESTING_LAPSE_MIN_DAYS} and ${TESTING_LAPSE_MAX_DAYS}`,
      ),
    );

  const lifetimes = rows.map((row) => Number(row.lifetimeDays));
  const affectedAccounts = new Set(rows.map((row) => row.id)).size;

  return {
    suspiciousGrants: rows.length,
    affectedAccounts,
    likelyTesting: affectedAccounts >= 2,
    shortestLifetimeDays: lifetimes.length > 0 ? Math.round(Math.min(...lifetimes) * 10) / 10 : null,
  };
}

export interface PoolReport {
  allocation: AllocationSummary;
  headroom: HeadroomSummary;
  consentScreen: ConsentScreenWarning;
  alerts: AlertThresholds;
}

/**
 * The four facts the admin overview cannot derive from the account list and the roster, read together
 * because they are read on one screen in one breath.
 *
 * Bundled for the same reason `GET /api/maintenance` carries the rotation, the drill and the backup
 * subject rather than splitting them across three routes: on a free-tier database whose first query
 * after a quiet period is already slow (§10), four requests to draw one card is the wrong shape.
 * `GET /api/accounts/pool-health` stays exactly as it was — its two counts are documented in §8 and read
 * by the same screen, and widening it would change a contract for no reason.
 */
export async function getPoolReport(): Promise<PoolReport> {
  const [allocation, headroom, consentScreen, alerts] = await Promise.all([
    summarizeAllocation(),
    summarizeHeadroom(),
    detectConsentScreenProblem(),
    summarizeAlertThresholds(),
  ]);
  return { allocation, headroom, consentScreen, alerts };
}

// ── Starting a rebalance (ARCHITECTURE.md §7 "rebalancing") ─────────────────

export interface RebalanceStart {
  status: 'queued';
  /** The `jobs` row to watch it on, and to cancel it from (`src/services/poolJobs.ts`). */
  jobId: string;
  /** Percentage points between the fullest and emptiest allocatable Drive right now. */
  spreadPercent: number;
  tolerancePercent: number;
}

/**
 * Hands a rebalance to the queue (`POST /api/accounts/rebalance`).
 *
 * Refused up front in the two cases where the work could not do anything, because both are cheap to
 * check and expensive to discover afterwards: a pool with fewer than two Drives the allocator can write
 * to, and a pool already inside its tolerance. Moving bytes between Drives is exactly the work golden
 * rule §2 #7 keeps out of an HTTP handler, so nothing here touches Google.
 */
export async function beginPoolRebalance(): Promise<RebalanceStart> {
  const tolerancePercent = await getSetting('rebalanceTolerancePercent');

  const rows = await db
    .select({
      fill: sql<number>`case when ${googleAccounts.totalBytes} > 0
        then (${googleAccounts.usedBytes}::numeric / ${googleAccounts.totalBytes}) * 100 else 100 end`,
    })
    .from(googleAccounts)
    .where(allocatableAccount());

  if (rows.length < 2) {
    throw new ConflictError(
      'Rebalancing needs at least two Drives the pool can write to. Add another, or resume a paused one.',
    );
  }

  const fills = rows.map((row) => Number(row.fill));
  const spreadPercent = Math.round(Math.max(...fills) - Math.min(...fills));
  if (spreadPercent <= tolerancePercent) {
    throw new ConflictError(
      `The Drives are already within ${tolerancePercent}% of each other, so there is nothing worth moving.`,
    );
  }

  const jobId = await openPoolJob('pool-rebalance', 'the pool');
  const queued = await enqueue(QUEUE_POOL_REBALANCE, { jobId });
  if (queued === null) {
    await failPoolJob(jobId, "The background worker wasn't running, so the rebalance never started.");
    throw new ConflictError("The background worker isn't running, so a rebalance can't be started right now.");
  }

  return { status: 'queued', jobId, spreadPercent, tolerancePercent };
}
