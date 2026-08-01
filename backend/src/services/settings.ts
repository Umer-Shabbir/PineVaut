// Operator-tunable settings (ARCHITECTURE.md §11, DESIGN.md §4.6) — the registry, the cache, and the
// only writer.
//
// Before this existed, every knob in the system was a constant in a source file or an environment
// variable: the replica count, the chunk size, how long an abandoned upload holds a member's quota,
// what a self-signed-up member starts with, how hard the Drive client retries, how fast a password can
// be guessed at. The admin's levers were per-member quota and four account actions, and nothing else.
//
// Three properties this module exists to hold:
//
//   1. **The registry is the source of truth for what is tunable.** Names, types, bounds, units and
//      defaults live here in one table, so a new knob is one entry rather than a column, a migration
//      and a validator. `src/db/schema.ts` `settings` stores only the values moved off default.
//   2. **A bad value can never reach a consumer.** Every read goes through the same clamp/parse as
//      every write, so a row hand-edited in the database can't make the allocator ask for -1 replicas.
//      Out-of-range is treated as absent (AGENTS.md §12 "fail safe"), not coerced silently.
//   3. **No secret is ever a setting.** Keys, tokens and connection strings stay in the environment
//      (AGENTS.md §2 #6). What lives here is operational policy — all of it safe to show an admin.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { settings } from '@/db/schema';
import { BadRequestError, summarizeError } from '@/lib/errors';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const HOUR_MS = 60 * 60 * 1000;

/**
 * How a value is presented and edited. The frontend renders by this rather than by guessing from the
 * key name, so a new setting needs no frontend change to become editable.
 */
export type SettingUnit = 'bytes' | 'milliseconds' | 'minutes' | 'days' | 'count' | 'percent';

export interface SettingDefinition {
  /** Which card it appears under on the admin Settings screen. */
  group: 'redundancy' | 'uploads' | 'members' | 'maintenance' | 'security';
  label: string;
  /** One sentence stating the consequence of moving it, shown under the field. */
  help: string;
  unit: SettingUnit;
  default: number;
  min: number;
  max: number;
  /**
   * Set when a change only affects work that starts after it. Surfaced in the UI so nobody expects a
   * chunk-size change to reshape files already in the pool.
   */
  appliesToNewWorkOnly?: boolean;
}

/**
 * Every tunable in the system, and the only place the numbers live.
 *
 * The bounds are not decoration — each one is a documented constraint from the three docs, and the
 * comment says which. A setting whose range is unbounded is a setting that can take the pool down.
 */
export const SETTING_DEFINITIONS = {
  /**
   * ARCHITECTURE.md §7 phase 1: each chunk on that many *different* Google accounts.
   *
   * **The floor is 2 and stays 2.** §7's guarantee is that losing one whole account is survivable; at
   * 1 a file is stored but not survivable, which is precisely the "looks stored but isn't" state
   * `placeChunk` refuses to create. Making that reachable from a text field would void the guarantee
   * from the admin screen rather than from a code change, which is worse, not better. Raising it is
   * safe and gradual: `rebuild-scan` fills the new copies in over subsequent passes.
   */
  replicaCount: {
    group: 'redundancy',
    label: 'Copies of every file',
    help: 'Each piece of every file is kept on this many different Drives. Raising it takes effect gradually, as maintenance fills in the extra copies. The pool needs at least this many Drives with room or uploads are refused.',
    unit: 'count',
    default: 2,
    min: 2,
    max: 6,
  },

  /**
   * **Headroom left on every pooled Drive** (ARCHITECTURE.md §4 `google_accounts`, §7).
   *
   * A pooled Drive is usually somebody's *own* Drive — `used_bytes` starts at their photos and their
   * documents, read from `about.get` at link time, and grows from there as we charge chunk copies to it
   * (§4 states this outright). Without a reserve the allocator will happily fill a family member's
   * personal Drive to its last byte, at which point their own Google account stops working: no Gmail
   * attachments, no Docs, no photo backup. PineVault would have wedged a Drive it was only ever lent.
   *
   * Absolute bytes rather than a percentage, deliberately: a percentage of a 15 GiB Drive and of a 2 TiB
   * Drive mean wildly different things, and what an owner actually means is "leave me a couple of gigs".
   *
   * The default is **0**, which is the behaviour every deployment has today — the registry's rule is
   * that every default is the value the code already used (§11), so switching this on is the admin's
   * choice rather than something a deploy changes underneath a full pool. The ceiling is deliberately
   * generous: reserving more than the pool has simply means uploads are refused, which is the same
   * plain-language refusal a genuinely full pool already gives.
   */
  driveReserveBytes: {
    group: 'redundancy',
    label: 'Leave free on every Drive',
    help: "Space PineVault will never use on any pooled Drive, so a member's own Google account keeps room to work. It applies to each Drive separately. Raising it above what a Drive has left simply stops new copies going there.",
    unit: 'bytes',
    default: 0,
    min: 0,
    max: 512 * GiB,
  },

  /**
   * **How far apart Drive fill levels may drift before a rebalance moves anything**
   * (ARCHITECTURE.md §7 "rebalancing").
   *
   * The allocator already prefers the emptiest Drive for every new chunk, so a pool that grew evenly stays
   * even on its own. What it cannot fix is a pool that grew *unevenly* — a Drive added late, a Drive paused
   * for a month, an evacuation that piled one Drive's contents onto its neighbour — because nothing ever
   * revisits a copy once it has been placed.
   *
   * A tolerance rather than "make them equal", and this is the load-bearing part: every move is a download
   * plus an upload plus a delete against Google, so chasing the last percent would spend real bandwidth
   * forever and never converge, since each move changes the average it is measured against. Ten points is
   * wide enough that ordinary uploads never trigger it and narrow enough to notice a Drive carrying twice
   * its share. The floor is 2 because below that the arithmetic is inside the noise of one 8 MiB chunk on a
   * small Drive.
   */
  rebalanceTolerancePercent: {
    group: 'redundancy',
    label: 'Rebalance when Drives differ by',
    help: 'How unevenly full the pooled Drives may become before a rebalance moves copies from the fullest to the emptiest. Lower means more even and more traffic to Google. Rebalancing never changes how many copies a file has.',
    unit: 'percent',
    default: 10,
    min: 2,
    max: 50,
  },

  /**
   * **When the household is warned that it has promised more than it holds** (DESIGN.md §4.4's
   * warn-don't-block, made into something that actually warns).
   *
   * §4.4 has always permitted over-allocation — "the pool total can be over- or under-allocated at the
   * admin's discretion" — and the Overview has always said so once promises passed capacity. What neither had
   * was a *threshold*: the warning arrived at the moment the pool was already over-promised, which is the
   * moment it stops being useful. This is the number that moves it earlier.
   *
   * **Defaults to 100, which is exactly what the product did before it existed** — the registry's own rule
   * (§11) that no deployment's behaviour changes by being upgraded. An admin who wants a margin sets 90; one
   * who deliberately over-allocates and does not want to be told sets 150. It never blocks anything, at any
   * value: that is §4.4, and a guardrail that refused would be a different decision.
   */
  allocationWarnPercent: {
    group: 'members',
    label: 'Warn when allowances reach',
    help: 'The Overview raises a caution once everything promised to members reaches this share of what the pool actually holds. Over-allocating is allowed — this only decides when you are told. It never refuses an allowance.',
    unit: 'percent',
    default: 100,
    min: 50,
    max: 300,
  },

  /**
   * **How often a pooled Drive's real capacity is re-read from Google** (ARCHITECTURE.md §5, §8
   * `capacity-refresh`).
   *
   * Capacity was read at link time and at renewal and nowhere else, so a member who upgraded to Google One
   * contributed nothing extra to the pool until somebody re-linked their Drive — and a member whose own files
   * had grown was over-counted as having room the allocator would then fail to use. Both are silent.
   *
   * A window rather than "every ping", because the ping arrives every few minutes (§9) and this is one
   * `about.get` per Drive: at six hours a household of six Drives spends twenty-four Google calls a day on
   * it. The floor of 15 minutes exists so an admin who has just changed a plan can see it without waiting,
   * by pressing Run now on the task.
   */
  capacityRefreshMinutes: {
    group: 'maintenance',
    label: 'Re-check Drive capacity every',
    help: "How often maintenance asks Google how large each pooled Drive is now, so a member upgrading their Google storage shows up in the pool without re-linking. It also records the reading, which is what the storage report's history is drawn from.",
    unit: 'minutes',
    default: 6 * 60,
    min: 15,
    max: 7 * 24 * 60,
  },

  /**
   * ARCHITECTURE.md §6: "large enough that a big file isn't thousands of Drive round-trips, small
   * enough that a few in flight still fit the 512 MB the free web tier gives us".
   *
   * The ceiling is that sentence, not a guess: the upload job holds one chunk's plaintext and its
   * ciphertext at once, in the same process that is serving HTTP (§9). Existing chunks keep their own
   * size — `chunks.size_bytes` is per row — so this only shapes future uploads.
   */
  chunkSizeBytes: {
    group: 'uploads',
    label: 'Piece size',
    help: 'How much of a file goes into each encrypted piece. Larger means fewer round trips to Google and more memory per upload. Files already stored keep the size they were split at.',
    unit: 'bytes',
    default: 8 * MiB,
    min: 1 * MiB,
    max: 32 * MiB,
    appliesToNewWorkOnly: true,
  },

  /**
   * ARCHITECTURE.md §8 `reservation-sweep`: "long enough not to punish the case tus exists for, short
   * enough that an abandoned upload doesn't quietly hold someone's quota for a week". Both ends of
   * that sentence are now the admin's to choose between.
   */
  uploadExpiryMs: {
    group: 'uploads',
    label: 'Give up on an unfinished upload after',
    help: "An upload that stops partway keeps holding room in the member's allowance until this passes. Longer is kinder to bad connections; shorter frees the space sooner.",
    unit: 'milliseconds',
    default: 24 * HOUR_MS,
    min: 1 * HOUR_MS,
    max: 14 * 24 * HOUR_MS,
  },

  /**
   * **How many previous versions of a file are kept** (DESIGN.md §4.7 "Versions", ARCHITECTURE.md §3
   * "Replace").
   *
   * Replacing a file used to move the old one to the trash, which made "I edited this document" a
   * recoverable act but a *destructive-looking* one: the previous copy left the folder, landed in a
   * screen the member visits to delete things, and disappeared for good on the trash's clock rather
   * than when a newer version replaced it. Versions are the same promise expressed the way somebody
   * editing a document means it — the file stays where it is, and the last few of what it used to be
   * stay attached to it.
   *
   * **Versions count against the allowance**, exactly as trashed files do (§4.6) and for the same
   * reason: the bytes are genuinely on the pooled Drives, and a usage bar that said otherwise would be
   * lying. That is what makes this number a real cost and worth an admin's control.
   *
   * **0 restores the pre-versions behaviour exactly** — a Replace puts the previous file in the trash,
   * which is what DESIGN.md §4.6 shipped and what a household that would rather have one clock than
   * two can keep. The ceiling is 20 because every version is a whole extra copy of a file: at 20, one
   * frequently-edited document can quietly eat twenty times its own size.
   */
  fileVersionsKept: {
    group: 'uploads',
    label: 'Previous versions kept per file',
    help: 'When a file is replaced, this many older versions stay attached to it and can be restored. They use the allowance, because they are really stored. Zero sends the previous file to Trash instead, as it did before.',
    unit: 'count',
    default: 3,
    min: 0,
    max: 20,
    appliesToNewWorkOnly: true,
  },

  /**
   * **The largest file the app will open in the browser rather than download** (DESIGN.md §4.8
   * "Preview", ARCHITECTURE.md §8 `/api/download/:nodeId?disposition=inline`).
   *
   * A preview is a whole ordinary download: every chunk pulled back from Google, decrypted and streamed
   * (§3 "Read"), by a 512 MB process that is also serving HTTP (§9). The difference is that a member
   * clicks a file name to get one, so it can happen by accident on a 4 GB video in a way pressing
   * Download cannot. The cap is what makes clicking a large file offer the download instead of quietly
   * spending several minutes of Drive traffic.
   *
   * It bounds nothing about correctness — the download route has no cap and needs none, because it
   * streams with backpressure and never holds a file in memory.
   */
  previewMaxBytes: {
    group: 'uploads',
    label: 'Preview files up to',
    help: 'Files this size or smaller open in the app when clicked. Larger ones offer a download instead, since a preview has to pull the whole file back from Google first.',
    unit: 'bytes',
    default: 25 * MiB,
    min: 1 * MiB,
    max: 256 * MiB,
  },

  /**
   * DESIGN.md §8: what a self-signed-up member starts with. Decided as 5 GiB on 2026-07-27 and stated
   * there to be the admin's to change "at any time from Screen 13 or 14" — which was true only for a
   * member who already existed. This is the same decision for the ones who don't yet.
   *
   * A floor of 0 is deliberate and useful: it makes public signup effectively read-only until the
   * admin grants an allowance, without closing `/signup` (which §8 decided to keep).
   */
  defaultMemberQuotaBytes: {
    group: 'members',
    label: 'Allowance for a new member',
    help: 'What someone who signs themselves up starts with. Set it to zero to make new signups wait for you to grant an allowance. Existing members are unaffected.',
    unit: 'bytes',
    default: 5 * GiB,
    min: 0,
    max: 2048 * GiB,
    appliesToNewWorkOnly: true,
  },

  /**
   * Golden rule §2 #8: every Google-bound call tolerates rate limiting with backoff + retry. How many
   * attempts that is was 4 in `src/drive/client.ts`. The backoff is exponential from 500 ms, so 8
   * attempts is roughly a minute of patience on one call — the ceiling is there because the upload
   * queue runs one job at a time (§9) and a stuck call blocks the ones behind it.
   */
  driveRetryMaxAttempts: {
    group: 'maintenance',
    label: 'Retries when Google is busy',
    help: 'How many times a single call to Google is retried before giving up. Each retry waits about twice as long as the one before it.',
    unit: 'count',
    default: 4,
    min: 1,
    max: 8,
  },

  /**
   * ARCHITECTURE.md §5 "Brute-force limits": 10 attempts per 60 s on `/sign-in/email` and
   * `/sign-up/email`, chosen against a household of 2–6 people where nobody legitimately types a
   * password ten times a minute.
   *
   * The ceiling is 100 because that is better-auth's own blanket default, and a household that needs
   * more than that has a different problem than a rate limit.
   */
  signInAttemptsPerMinute: {
    group: 'security',
    label: 'Sign-in attempts allowed per minute',
    help: 'How many times a password can be tried from one address each minute before it starts refusing. Counts sign-ups too. Lower is safer; too low locks out someone with a typo.',
    unit: 'count',
    default: 10,
    min: 3,
    max: 100,
  },

  /**
   * DESIGN.md §4.6: how long a deleted file stays recoverable before `trash-purge` removes it for good.
   *
   * Trashed files keep counting against the member's allowance (that decision is recorded in §4.6), so
   * this is a trade between "how long is undo" and "how long does a delete take to give space back".
   * The member can always empty their own trash to have it back immediately.
   */
  trashRetentionDays: {
    group: 'uploads',
    label: 'Keep deleted files for',
    help: 'A deleted file waits in Trash for this long and can be restored at any time. After that maintenance removes it for good. Deleted files keep using the allowance until then.',
    unit: 'days',
    default: 30,
    min: 1,
    max: 365,
  },

  /**
   * **How many chunks each integrity pass reads back and checks properly** (ARCHITECTURE.md §8
   * `integrity-scan`).
   *
   * The presence check asks Google whether a file exists, which is cheap and covers the failure it was
   * built for. It cannot see a copy that is *present and unreadable*, and every redundancy figure in the
   * product would keep reporting that file as healthy — so a sample per pass is downloaded, decrypted and
   * checked against `chunks.checksum`.
   *
   * This is the one maintenance task that spends real bandwidth: each chunk is up to `chunkSizeBytes`
   * pulled from Google on a 512 MB instance that is also serving HTTP (§9). Hence a small default — a
   * few chunks every few minutes still works through an entire household's vault in days, and the pool
   * is checked continuously rather than never. **0 turns it off** and leaves the presence check running.
   */
  integrityDeepVerifyPerRun: {
    group: 'maintenance',
    label: 'Files fully checked each pass',
    help: 'How many pieces maintenance downloads and checks byte for byte each time it runs, rather than just asking Google whether they are still there. Higher is more thorough and uses more bandwidth. Zero checks only that pieces exist.',
    unit: 'count',
    default: 2,
    min: 0,
    max: 25,
  },

  /**
   * **Dated copies of the metadata backup to keep in each pooled Drive** (ARCHITECTURE.md §6 "Backing
   * up the other half of the key", §9 "Restoring from a metadata backup").
   *
   * Losing the Neon database loses every file even with `MASTER_ENCRYPTION_KEY` safely backed up, because
   * each chunk's IV and HKDF salt live in `chunks` (§6). The backup closes that, and it is downloadable
   * by the admin at any time regardless of this setting.
   *
   * **0 — the default — means nothing is ever written into the pool**, and that is deliberate rather
   * than timid. A dump sealed under the master key and stored on the Drives makes "the master key plus
   * Drive access" sufficient to reconstruct the whole vault, which it is not today: §6's promise is that
   * a leaked Drive token, or Google itself, is a non-event *because the rows are elsewhere*. Turning this
   * on trades that for a recovery path that needs nobody to remember anything. It is the household's
   * trade to make knowingly, which is why it is off until an admin sets it (decided with the user,
   * 2026-07-28).
   */
  metadataBackupCopies: {
    group: 'maintenance',
    label: 'Backup copies kept in the pool',
    help: 'How many dated copies of the recovery file to keep on each pooled Drive, so the vault can be rebuilt from the Drives and your master key alone. Zero keeps it out of the pool entirely — you download it yourself instead. Anything above zero means your master key plus access to a Drive is enough to read everything.',
    unit: 'count',
    default: 0,
    min: 0,
    max: 10,
  },

  /**
   * How long maintenance may go unheard from before the Overview says so (ARCHITECTURE.md §8).
   *
   * The pinger runs "every few minutes" (§9) but the instance idle-sleeps and the free scheduler is
   * best-effort, so this has to tolerate a gap without crying wolf. The default of 6 hours is well
   * inside the window in which anything here matters — nothing on this queue is urgent — while still
   * catching the case this setting exists for, which is a pinger that was never set up or has been
   * quietly failing for weeks.
   */
  maintenanceStaleAfterMinutes: {
    group: 'maintenance',
    label: 'Warn if maintenance goes quiet for',
    help: 'The Overview raises a warning when the scheduled maintenance has not reported in for this long. It does not make maintenance run — that is the external scheduler’s job.',
    unit: 'minutes',
    default: 6 * 60,
    min: 15,
    max: 30 * 24 * 60,
  },

  /**
   * **How long before a Drive's end-of-life date its evacuation actually starts**
   * (ARCHITECTURE.md §7 "Drive lifecycle", `google_accounts.eol_at`).
   *
   * An EOL date on its own is just a fact an admin recorded — nothing moves until housekeeping's
   * `eol-lifecycle` task decides the date is close enough to act on, and this is the number that
   * decides "close enough". Long enough that the evacuation this triggers (the same one
   * `beginAccountRemoval` runs for a manual removal) has time to finish before the deadline even on a
   * pool with little spare room, since re-replicating a full Drive is real Google traffic spread across
   * many housekeeping passes; short enough that a household setting an EOL date months out doesn't start
   * moving bytes long before anyone would expect the Drive to feel any different.
   *
   * A single household-wide number rather than a per-Drive lead time, on the same reasoning every other
   * lead time in this registry uses: it is one more thing an admin would otherwise have to decide per
   * Drive, and the difference between 10 and 20 days of lead time is not something most households have
   * an opinion about — they have an opinion about the EOL date itself.
   */
  driveEolLeadDays: {
    group: 'redundancy',
    label: 'Start emptying a Drive this long before its end-of-life date',
    help: 'Once a Drive is this close to its end-of-life date, maintenance starts moving its files to other Drives automatically — the same process as a manual removal. The Drive stays in the pool, readable, until every file is safely elsewhere.',
    unit: 'days',
    default: 14,
    min: 1,
    max: 90,
  },

  /**
   * **Whether `/signup` accepts a new registration** (DESIGN.md §8 "`/signup` stays public").
   *
   * §8 decided to keep public signup open by default — "it costs nothing to keep" — while noting the
   * decision was the admin's to revisit, not a permanent fact about the product. This is that reversal,
   * modelled as a `count` of 0 or 1 rather than a new `SettingUnit` for booleans: every other setting in
   * this registry is a bounded number, and a fifth unit for one on/off switch would be a second pattern
   * for something a 0–1 range already expresses exactly.
   *
   * Closing it does **not** touch the admin-created-member path (`services/members.ts`) or the invite
   * flow (§4.7) — both go through a different route entirely and neither is a "self" signup. It also
   * never demotes or removes anyone already registered; it only stops `POST /api/auth/sign-up/email`
   * from creating a new account (`auth/index.ts`).
   */
  allowSelfSignup: {
    group: 'members',
    label: 'Allow signing up without an invite',
    help: 'Whether the public sign-up page creates a new account. Turning this off does not affect anyone already registered — it only stops new self-service signups. Members added by an admin or an invite link are unaffected either way.',
    unit: 'count',
    default: 1,
    min: 0,
    max: 1,
  },

  /**
   * **Where a Drive's own fullness starts raising a warning on the Overview** (DESIGN.md §4.4, §5 "admin
   * surfaces are diagnostic"). Was a bare `0.9` in `frontend/src/pages/Overview.tsx`, checked twice —
   * once to colour a Drive's meter and once to raise the attention-list item — so both had to move
   * together or the two could disagree about which Drives are "nearly full".
   *
   * A percentage of that Drive's own total capacity, not of the pool: two Drives at the same absolute
   * free space mean different things depending on their size, which is the same argument
   * `driveReserveBytes` makes in the other direction (bytes, not a percentage, for headroom).
   */
  accountNearFullPercent: {
    group: 'redundancy',
    label: 'Warn when a Drive is this full',
    help: "The Overview flags a pooled Drive once it passes this share of its own total capacity. Uploads stop routing to a Drive once it's actually full, regardless of this setting — it only decides when you're told in advance.",
    unit: 'percent',
    default: 90,
    min: 50,
    max: 99,
  },

  /**
   * **Where a member's own usage starts turning their allowance bar amber** (DESIGN.md §4.10
   * `notifyNearQuota`, `frontend/src/components/QuotaBar.tsx`). Was a bare `0.85` in that component, and
   * `preferenceRegistry.ts`'s `notifyNearQuota` help text already promised this is "the same point the
   * allowance bar changes colour" — so moving one without the other would make that sentence false.
   *
   * This is the household-wide **default**. A member with `users.soft_quota_bytes` set (DESIGN.md
   * §4.12's per-member, admin-set warning threshold) is warned at that figure instead, because it is
   * strictly more specific — one member's own number rather than a share every member is measured
   * against. Exposed to a member's own browser via `GET /api/me` (`previewMaxBytes` already crosses that
   * line for the same reason: the client has to decide what colour to draw, and a constant compiled into
   * the bundle would go stale the moment an admin moved this).
   */
  memberNearQuotaPercent: {
    group: 'members',
    label: "Warn when a member's allowance is this full",
    help: "The default point at which a member's usage bar turns amber, for anyone without their own warning threshold set on their account. Advisory only — nothing is ever refused because of it.",
    unit: 'percent',
    default: 85,
    min: 50,
    max: 99,
  },

  /**
   * **How many files down to one copy it takes before the Overview raises a banner about them**
   * (ARCHITECTURE.md §4 `chunk_locations`, DESIGN.md §4.12 "the eyes").
   *
   * Until now any count above zero raised the banner immediately — the same "arrives at the worst
   * possible moment" shape `allocationWarnPercent` was built to fix on the allocation side, just never
   * carried over to redundancy. `rebuild-scan` (ARCHITECTURE.md §8) is already working to close the gap
   * on its own schedule between passes; this is how much of a backlog is tolerated before an admin is
   * interrupted about it. **0 — the default — keeps today's behaviour**: any gap at all is shown.
   *
   * **Deliberately does not touch the unrecoverable-files line.** A file with *no* copy left anywhere is
   * not "one Drive away from gone", it is already gone — the same distinction `ARCHITECTURE.md` §4 draws
   * between the two counts, and `storageReport.ts` keeps them in separate columns for. Gating that one
   * behind a tolerance would let real data loss sit unreported up to the threshold, which is a different
   * and much worse thing than easing off on an early warning. It also does not change what counts as
   * under-replicated, only when the Overview speaks up about it — `rebuild-scan` still targets every
   * chunk below `replicaCount`, at any value of this setting.
   */
  underReplicatedWarnCount: {
    group: 'redundancy',
    label: 'Warn once files at one copy reach',
    help: 'The Overview raises a banner once this many files are down to exactly one copy. Zero — the default — flags any file with a gap at all. Files with no copy left anywhere are always reported, regardless of this setting.',
    unit: 'count',
    default: 0,
    min: 0,
    max: 1000,
  },

  /**
   * **Whole-app maintenance / read-only mode.** Not in any of the three docs before this — it is a new,
   * cross-cutting control, distinct from `users.read_only_at` (§4.12), which is per-member. This is the
   * household-wide sibling: every member, admin included, is refused the same acts a read-only member
   * already is (upload, copy, delete, purge, empty the trash — "the line is drawn at bytes", exactly as
   * `ReadOnlyError`'s own comment states), for the duration of a large evacuation or a key rotation an
   * admin wants nothing else writing during.
   *
   * A `count` of 0/1 rather than a new `SettingUnit`, following `allowSelfSignup`'s own precedent
   * exactly — one more boolean-shaped setting doesn't earn a second unit when 0–1 already expresses it.
   * **Defaults to 0 (off)**, the registry's own rule: no deployment's behaviour changes by being
   * upgraded, and turning the whole app read-only is the admin's decision to make knowingly, not
   * something a migration ships silently on.
   *
   * Enforced in its own `denyWhenMaintenanceMode` (src/auth/middleware.ts), mounted beside
   * `denyWhenReadOnly` on the same routes, rather than folded into `users.read_only_at` itself: the two
   * are different facts (one member's account vs. the whole household) and conflating them would make
   * "why can't I upload" unanswerable from the flag alone.
   * Browsing, downloading, renaming, moving, starring and organising spaces are all untouched, for the
   * same reason they are untouched by per-member read-only — none of them changes what the pool holds.
   */
  maintenanceMode: {
    group: 'security',
    label: 'Maintenance mode (read-only for everyone)',
    help: 'While on, nobody — including admins — can upload, copy, delete or empty the trash. Browsing and downloading still work. Use this during a large evacuation or a key rotation when nothing else should be writing to the pool.',
    unit: 'count',
    default: 0,
    min: 0,
    max: 1,
  },

  /**
   * **Self-attested: the consent screen has been published to Production** (`services/setup.ts`
   * checklist, ARCHITECTURE.md §9 step 3). The app cannot read Google's own publishing status — §9
   * says so plainly, "nothing in the app can detect or compensate for it" — so this is deliberately an
   * admin's word for it rather than a real check, exactly like `metadataBackedUp` below. The consent
   * screen heuristic (`accounts.detectConsentScreenProblem`) is the closest this product gets to a real
   * signal, and it stays a separate, unrelated banner; this checkbox is not a substitute for it.
   */
  consentScreenPublished: {
    group: 'security',
    label: 'Consent screen published to Production (self-attested)',
    help: "Confirms you've published the Google OAuth consent screen to Production rather than leaving it in Testing, where refresh tokens expire every 7 days. PineVault cannot verify this itself — Google exposes no API for it.",
    unit: 'count',
    default: 0,
    min: 0,
    max: 1,
  },

  /**
   * **Self-attested: the master key has been backed up somewhere the admin controls** (ARCHITECTURE.md
   * §9 step 1, §6). Losing `MASTER_ENCRYPTION_KEY` makes every stored file undecryptable — nothing in
   * the app can verify a backup exists outside the process's own environment, so this is the admin's
   * word for it, the same shape as `consentScreenPublished` above.
   */
  masterKeyBackedUp: {
    group: 'security',
    label: 'Master key backed up (self-attested)',
    help: 'Confirms MASTER_ENCRYPTION_KEY is saved somewhere you control, outside this server — a password manager entry, for instance. Losing it makes every stored file undecryptable. PineVault cannot verify this itself; the key never leaves the environment it was set in.',
    unit: 'count',
    default: 0,
    min: 0,
    max: 1,
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTING_DEFINITIONS;

export const SETTING_KEYS = Object.keys(SETTING_DEFINITIONS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFINITIONS, key);
}

/**
 * In-process cache of what has been written.
 *
 * A cache is worth having because these are read on hot paths — `replicaCount` is consulted per chunk
 * placement and per rebuild candidate — and this is a single process (ARCHITECTURE.md §9), so there is
 * no second instance whose cache could go stale behind this one's. It is invalidated on write and
 * rebuilt from one query; a cold start (which this tier does often) simply reloads it.
 */
let cache: Map<SettingKey, number> | null = null;

/** Drops the cache. Exported for the tests, which change settings underneath a running module. */
export function invalidateSettingsCache(): void {
  cache = null;
}

/**
 * Reads a stored value, or `null` if it isn't usable.
 *
 * Out-of-range and unparseable are both treated as absent rather than clamped. Clamping would let a
 * row that says 40 quietly behave as 6 with nothing to indicate the disagreement; falling back to the
 * documented default at least behaves the way the docs say it does (AGENTS.md §12 "fail safe").
 */
function parseStored(key: SettingKey, raw: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return null;
  return withinBounds(key, parsed) ? parsed : null;
}

function withinBounds(key: SettingKey, value: number): boolean {
  const definition = SETTING_DEFINITIONS[key];
  return Number.isInteger(value) && value >= definition.min && value <= definition.max;
}

async function load(): Promise<Map<SettingKey, number>> {
  if (cache) return cache;

  const next = new Map<SettingKey, number>();
  try {
    for (const row of await db.select().from(settings)) {
      if (!isSettingKey(row.key)) continue;
      const value = parseStored(row.key, row.value);
      if (value !== null) next.set(row.key, value);
    }
  } catch (err) {
    // Every consumer of this module has a documented default, so a database that can't answer must not
    // take the upload path down with it — it degrades to the defaults, which is what the system did
    // before this table existed. Logged once per cold cache rather than per read.
    // `summarizeError` rather than the message alone: Drizzle's own message is only ever
    // "Failed query: …", and the reason — an unapplied migration, a refused connection — is on `cause`
    // (src/lib/errors.ts). Without the chain this warning named the symptom and never the cause.
    console.warn('Could not read settings; using defaults.', summarizeError(err));
    return next;
  }

  cache = next;
  return next;
}

/** One setting, honouring the stored value if there is a usable one and the default otherwise. */
export async function getSetting(key: SettingKey): Promise<number> {
  return (await load()).get(key) ?? SETTING_DEFINITIONS[key].default;
}

export interface SettingView {
  key: SettingKey;
  value: number;
  isDefault: boolean;
  definition: SettingDefinition;
}

/** Every setting with its current value — what the admin Settings screen renders. */
export async function listSettings(): Promise<SettingView[]> {
  const stored = await load();
  return SETTING_KEYS.map((key) => {
    const value = stored.get(key);
    return {
      key,
      value: value ?? SETTING_DEFINITIONS[key].default,
      isDefault: value === undefined,
      definition: SETTING_DEFINITIONS[key],
    };
  });
}

/**
 * Writes one or more settings, all or nothing.
 *
 * Validated against the registry before anything is written, and rejected — rather than clamped — when
 * out of range, so the number the admin is shown afterwards is always the number they typed. The
 * message names the bounds, because a refusal that doesn't say what would have been accepted is a dead
 * end (DESIGN.md §6.5).
 */
export async function updateSettings(
  changes: Partial<Record<SettingKey, number>>,
  updatedBy: string,
): Promise<SettingView[]> {
  const entries = Object.entries(changes) as [SettingKey, number][];

  for (const [key, value] of entries) {
    if (!isSettingKey(key)) throw new BadRequestError(`There is no setting called "${key}".`);
    if (!withinBounds(key, value)) {
      const { label, min, max } = SETTING_DEFINITIONS[key];
      throw new BadRequestError(`"${label}" has to be a whole number between ${min} and ${max}.`);
    }
  }

  if (entries.length > 0) {
    await db.transaction(async (tx) => {
      for (const [key, value] of entries) {
        await tx
          .insert(settings)
          .values({ key, value: JSON.stringify(value), updatedBy, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: JSON.stringify(value), updatedBy, updatedAt: new Date() },
          });
      }
    });
    invalidateSettingsCache();
  }

  return listSettings();
}

/**
 * Puts a setting back to the registry's default by deleting its row rather than writing the default
 * into it. That is what keeps a default changeable in code later without a data migration hunting for
 * rows that happen to equal the old one.
 */
export async function resetSetting(key: SettingKey): Promise<SettingView[]> {
  await db.delete(settings).where(eq(settings.key, key));
  invalidateSettingsCache();
  return listSettings();
}
