// /api/members/* (ARCHITECTURE.md §8, DESIGN.md §4.4) — admin-only household roster management.
import { api } from '@/api/client';
import type {
  HouseholdMember,
  MemberActivityEntry,
  MemberInvite,
  MemberLimits,
  TreeTransfer,
  TreeTransferRekeyProgress,
} from '@/types/members';
import type { UserRole } from '@/types/session';

export function listMembers(): Promise<HouseholdMember[]> {
  return api.get<{ members: HouseholdMember[] }>('/members').then((res) => res.members);
}

export interface CreateMemberInput {
  displayName: string;
  email: string;
  role: UserRole;
  quotaBytes: number;
}

export interface CreateMemberResult {
  member: { id: string; role: UserRole; quotaBytes: number };
  /** The handover — a single-use link, not a password (ARCHITECTURE.md §5 "Invite links"). */
  invite: MemberInvite;
}

export function createMember(input: CreateMemberInput): Promise<CreateMemberResult> {
  return api.post<CreateMemberResult>('/members', input);
}

export function updateQuota(id: string, quotaBytes: number): Promise<{ id: string; role: UserRole; quotaBytes: number }> {
  return api
    .patch<{ member: { id: string; role: UserRole; quotaBytes: number } }>(`/members/${id}/quota`, { quotaBytes })
    .then((res) => res.member);
}

/**
 * Keeps its name because that is still what it does from the admin's side — the member's password stops
 * working immediately. What comes back is a fresh invite link rather than a password, and issuing it also
 * cancels any link that was already outstanding.
 */
export function resetMemberPassword(id: string): Promise<MemberInvite> {
  return api.post<{ invite: MemberInvite }>(`/members/${id}/reset-password`).then((res) => res.invite);
}

/**
 * Suspends or reinstates a member (Design.md §4.12). Suspended, they cannot sign in and every file they have
 * is kept — the reversible answer, as distinct from removal, which destroys everything they own.
 *
 * Refused for the admin's own account, and for the last admin who isn't already suspended: a household that
 * suspended its way out of having an administrator would have no way back in.
 */
export function setMemberSuspended(id: string, suspended: boolean): Promise<{ suspendedAt: string | null }> {
  return api
    .post<{ member: { id: string; suspendedAt: string | null } }>(`/members/${id}/suspend`, { suspended })
    .then((res) => res.member);
}

/**
 * Makes a member read-only, or lifts it. They keep browsing, searching, previewing and downloading;
 * uploading, copying and deleting are refused. Renaming and organising still work — the line is at bytes.
 */
export function setMemberReadOnly(id: string, readOnly: boolean): Promise<{ readOnlyAt: string | null }> {
  return api
    .post<{ member: { id: string; readOnlyAt: string | null } }>(`/members/${id}/read-only`, { readOnly })
    .then((res) => res.member);
}

/**
 * Asks a member to choose a new password next time they sign in, **without generating one**.
 *
 * The light version of {@link resetMemberPassword}: their current password keeps working, so they can be
 * asked for it and choose a replacement unaided, and no link has to be handed over.
 */
export function requirePasswordChange(id: string): Promise<void> {
  return api.post(`/members/${id}/require-password-change`);
}

/** The two limits that are not the allowance. `null` in either field means no limit / no threshold. */
export function setMemberLimits(id: string, limits: MemberLimits): Promise<MemberLimits> {
  return api
    .patch<{ member: { id: string } & MemberLimits }>(`/members/${id}/limits`, limits)
    .then(({ member: { maxUploadBytes, softQuotaBytes } }) => ({ maxUploadBytes, softQuotaBytes }));
}

/**
 * Hands this member's whole tree to another member, before removing them.
 *
 * Whole spaces move, keeping the departing member's own structure intact. Answers with a report rather than a
 * bare success because an admin is usually about to remove somebody and needs to know what arrived: how many
 * spaces and files, which had to be renamed, and whether it puts the recipient over their allowance (which is
 * warned about, never refused).
 */
export function transferMemberTree(id: string, toUserId: string): Promise<TreeTransfer> {
  return api.post<{ transfer: TreeTransfer }>(`/members/${id}/transfer`, { toUserId }).then((res) => res.transfer);
}

/**
 * Polls the background re-key a transfer started (`transfer.rekeyJobId`). The dialog calls this on an
 * interval until `status` is `completed` or `failed` — the ownership move already happened synchronously,
 * this is only tracking whether the ciphertext has caught up (Architecture.md §6 "Per-user data keys").
 */
export function getTransferRekeyProgress(
  fromUserId: string,
  jobId: string,
  toUserId: string,
): Promise<TreeTransferRekeyProgress> {
  return api
    .get<{ progress: TreeTransferRekeyProgress }>(
      `/members/${fromUserId}/transfer-status?jobId=${encodeURIComponent(jobId)}&toUserId=${encodeURIComponent(toUserId)}`,
    )
    .then((res) => res.progress);
}

export function removeMember(id: string): Promise<void> {
  return api.delete(`/members/${id}`);
}

export function getMemberActivity(id: string): Promise<MemberActivityEntry[]> {
  return api.get<{ activity: MemberActivityEntry[] }>(`/members/${id}/activity`).then((res) => res.activity);
}
