// /api/members/* (ARCHITECTURE.md §8, DESIGN.md §4.4) — admin-only household roster management.
import { api } from '@/api/client';
import type { HouseholdMember, MemberActivityEntry, MemberInvite } from '@/types/members';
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

export function removeMember(id: string): Promise<void> {
  return api.delete(`/members/${id}`);
}

export function getMemberActivity(id: string): Promise<MemberActivityEntry[]> {
  return api.get<{ activity: MemberActivityEntry[] }>(`/members/${id}/activity`).then((res) => res.activity);
}
