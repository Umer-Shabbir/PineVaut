/**
 * `leaving` is a fourth state added beyond Screens.md Screen 10's three (noted in that file): the removal
 * has been started and this Drive's copies are still being re-replicated elsewhere. Without it, an admin
 * who reloads mid-removal sees a Drive that looks like any other.
 */
export type AccountStatus = 'active' | 'expired' | 'error' | 'leaving';

/** A linked Google Drive contributing storage to the pool (Architecture.md §4 `google_accounts`, admin-only). */
export interface PoolAccount {
  id: string;
  googleEmail: string;
  ownerName: string;
  /**
   * The member who linked it. Used to tell whether a Drive belongs to somebody being removed from the
   * household — a Drive still in the pool blocks that removal, and the confirmation has to say so
   * up front (Screens.md Screen 13/14, `RemoveMemberDialog`).
   */
  ownerUserId: string;
  totalBytes: number;
  usedBytes: number;
  status: AccountStatus;
  /**
   * When an admin paused this Drive, or null. **Beside the status, not one of its values** — mirroring the
   * database, where `paused_at` is its own column (Architecture.md §4). The two facts are independent: a
   * Drive whose permission has lapsed *and* which was paused is both things at once, and a card that could
   * only say one of them would hide whichever the admin needs.
   *
   * Paused means no new copies are written here. Everything already on it stays readable, so this is the
   * gentle version of removal — for a Drive that is nearly full, or whose owner is away.
   */
  pausedAt: string | null;
  /**
   * How much free space PineVault leaves alone on this Drive, or null to follow the household setting.
   *
   * Null is a real value and is different from holding the number that setting currently reads: it keeps
   * following it as the admin moves it (Architecture.md §11).
   */
  reserveBytes: number | null;
  linkedAt: string;
  /**
   * This Drive's planned end of life, or null when none is set (Architecture.md §7 "Drive lifecycle").
   *
   * A schedule, not a control: nothing about placement or access changes because this is set. It only
   * tells the scheduled maintenance when to start the same evacuation "Remove from pool" runs on demand,
   * far enough ahead that the Drive is empty by the date rather than on it.
   */
  eolAt: string | null;
  /**
   * How many files currently keep one of their copies on this account. Stands
   * in for aggregating Architecture.md §4's `chunk_locations` table, which
   * the frontend does not model directly.
   */
  filesWithCopyHere: number;
  /**
   * How much PineVault itself is storing on this Drive — the amount that has to
   * be rebuilt elsewhere before it can leave the pool (Screens.md Screen 12).
   *
   * Not the same as `usedBytes`, which is the Drive's *total* usage including
   * the owner's own files and so is always larger. Removal arithmetic uses this
   * figure; capacity arithmetic uses `usedBytes`.
   */
  storedBytes: number;
}

/**
 * The pool's redundancy state, for the admin overview (Screens.md Screen 9). Counted in files rather
 * than in chunks, because chunks are plumbing an admin never has to think about.
 */
export interface PoolHealth {
  /** Files with at least one piece down to a single copy — one Drive away from being lost. */
  underReplicatedFiles: number;
  /** Files with at least one piece that has no copy left anywhere. Worse, and separately counted. */
  unrecoverableFiles: number;
}

/**
 * What `DELETE /accounts/:id` reports. A Drive holding nothing leaves at once;
 * one holding copies is handed to the background worker, which re-replicates
 * them elsewhere first, so it stays listed until that finishes.
 */
export type AccountRemoval =
  | { status: 'removed' }
  | { status: 'evacuating'; copies: number; storedBytes: number };

/**
 * How an attempt to add a Drive to the pool ended (Architecture.md §8
 * `/api/accounts/*`). Everything but `success` is a distinct, plain-language
 * dead end the wizard has to explain — see Screens.md Screen 11, "name the
 * plausible causes separately".
 */
export type AccountLinkOutcome =
  | 'success'
  /** Consent refused, or the Drive permission was unticked at Google's screen. */
  | 'declined'
  /** That Google account is already one of the pooled Drives. */
  | 'already_linked'
  /**
   * A *renewal* was completed as a different Google account than the one being renewed. Only reachable
   * when renewing: adding a Drive has no expected address to compare against.
   */
  | 'wrong_account'
  /** Consent went through but Google issued nothing that keeps working offline. */
  | 'no_offline_access'
  /** Google reports no storage limit for this Drive, so it can't contribute capacity. */
  | 'unreadable_quota'
  /** The attempt sat unfinished for too long and has to be started again. */
  | 'expired'
  | 'error';

/** What the backend hands back to open Google's consent screen. Carries no credentials. */
export interface StartedAccountLink {
  authUrl: string;
  /**
   * Origin the popup will post its result from — the backend's own, which is not
   * the app's origin in either dev or production. Used to reject messages from
   * anywhere else.
   */
  callbackOrigin: string;
}
