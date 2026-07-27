// /api/members/* (ARCHITECTURE.md §8, DESIGN.md §4.4) — admin-only household roster management.
import { api } from '@/api/client';
import type { HouseholdMember, MemberActivityEntry } from '@/types/members';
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
  tempPassword: string;
}

export function createMember(input: CreateMemberInput): Promise<CreateMemberResult> {
  return api.post<CreateMemberResult>('/members', input);
}

export function updateQuota(id: string, quotaBytes: number): Promise<{ id: string; role: UserRole; quotaBytes: number }> {
  return api
    .patch<{ member: { id: string; role: UserRole; quotaBytes: number } }>(`/members/${id}/quota`, { quotaBytes })
    .then((res) => res.member);
}

export function resetMemberPassword(id: string): Promise<string> {
  return api.post<{ tempPassword: string }>(`/members/${id}/reset-password`).then((res) => res.tempPassword);
}

export function removeMember(id: string): Promise<void> {
  return api.delete(`/members/${id}`);
}

export function getMemberActivity(id: string): Promise<MemberActivityEntry[]> {
  return api.get<{ activity: MemberActivityEntry[] }>(`/members/${id}/activity`).then((res) => res.activity);
}
