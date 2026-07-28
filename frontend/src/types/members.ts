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
