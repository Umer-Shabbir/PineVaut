import type { UserRole } from '@/types/session';

/**
 * A person in the household roster, as shown on the admin's Members page
 * (Screens.md Screen 13). A superset of `CurrentUser` (`@/types/session`),
 * adding the fields that page needs beyond a single logged-in session.
 */
export interface HouseholdMember {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  quotaBytes: number;
  usedBytes: number;
  /** ISO timestamp of last activity, or null if this member has never logged in yet. */
  lastActiveAt: string | null;
  /**
   * When an admin suspended them, or null. They cannot sign in; every file they have is kept.
   *
   * **This is PineVault's own concept, not Better Auth's ban.** That plugin's whole HTTP surface is closed
   * with a 404 on purpose (Architecture.md §5), and suspension is enforced in our own session middleware
   * instead — so this field reflects a real gate rather than describing one.
   *
   * Distinct from removal, which is irreversible and destroys everything they own. This is the reversible
   * answer to somebody who should not be signing in *for now*.
   */
  suspendedAt: string | null;
  /**
   * When an admin made them read-only, or null. They can browse, search, preview and download; uploading,
   * copying and deleting are refused.
   *
   * The line is drawn at *bytes* — renaming, moving, starring and organising spaces all still work, because
   * none of them changes what the pool is storing (Design.md §4.12).
   */
  readOnlyAt: string | null;
  /** Largest single file they may upload, or null for no limit. Distinct from the allowance, which is a total. */
  maxUploadBytes: number | null;
  /**
   * Where warnings start, short of the allowance, or null for none.
   *
   * Advisory only: nothing is ever refused for passing it. The allowance used to be binary — allowed, then
   * refused mid-upload — and this is the "tell them before they hit the wall" half.
   */
  softQuotaBytes: number | null;
  /** They will be asked to choose a new password next time they sign in. */
  mustChangePassword: boolean;
}

/** The two limits that are not the allowance. `null` is a real value in both and means "no limit"/"unset". */
export interface MemberLimits {
  maxUploadBytes: number | null;
  softQuotaBytes: number | null;
}

/**
 * What handing one member's whole tree to another reports (`POST /api/members/:id/transfer`).
 *
 * The report *is* the point, which is why this endpoint answers with a body rather than a bare success: an
 * admin doing this is usually about to remove somebody, and "it worked" is not enough to act on. Counts and
 * bytes only — never a file or folder name, per Screens.md Screen 14.
 */
export interface TreeTransfer {
  spaces: number;
  files: number;
  bytes: number;
  /** How far past their allowance this leaves the recipient, or 0. Warned about, never refused (§4.4). */
  overBytes: number;
  /** Spaces renamed because the recipient already had one by that name. Their own names, which they chose. */
  renamed: { from: string; to: string }[];
  /** Transferred spaces that were carrying a sub-allowance, which is dropped on arrival. */
  allowancesCleared: number;
  /**
   * The background job re-keying the transferred files onto their new owner's own data key
   * (Architecture.md §6 "Per-user data keys"), or null when there was nothing to re-key.
   *
   * Ownership above is already real and final the moment this response arrives — the recipient owns
   * these files, they count against their allowance. What this id tracks is a separate, slower fact:
   * whether the *ciphertext* on Drive has caught up. Until it finishes, the recipient's own download of
   * one of these files fails its integrity check, which is why the dialog shows progress before the
   * report rather than treating this response as the end of the story.
   */
  rekeyJobId: string | null;
}

/** Progress on a tree transfer's background re-key (`GET /api/members/:id/transfer-status`). */
export interface TreeTransferRekeyProgress {
  status: 'queued' | 'active' | 'completed' | 'failed';
  /** Files still waiting to be re-keyed. 0 once the job is done. */
  remaining: number;
  error: string | null;
}

/**
 * The single-use link an admin hands to a new member, or re-issues when somebody has lost their way in
 * (ARCHITECTURE.md §5 "Invite links").
 *
 * *This is what replaced the temporary password* the API used to return. Both endpoints that produced one
 * — `POST /members` and `POST /members/:id/reset-password` — return this instead, and no password ever
 * crosses the wire in either direction.
 */
export interface MemberInvite {
  url: string;
  /** ISO date the link stops working, if it hasn't been used or replaced first. */
  expiresAt: string;
}

export type MemberActivityAction = 'upload' | 'delete';
export type MemberActivityStatus = 'done' | 'failed';

/**
 * One row in the read-only activity list on the One member page (Screens.md
 * Screen 14). Deliberately has no file name, type or path — that page must
 * never reveal what a member has stored, only that something happened.
 */
export interface MemberActivityEntry {
  id: string;
  action: MemberActivityAction;
  status: MemberActivityStatus;
  occurredAt: string;
}
