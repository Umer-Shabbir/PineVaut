// /api/me/* (backend/src/routes/me.ts, ARCHITECTURE.md §8) — the logged-in user's own profile, and the
// self-service account management on top of it (DESIGN.md §4.9).
//
// Every route here is scoped to the session by construction: none of them takes a user id, so none of them
// can be pointed at anyone else. That is deliberately *not* the same shape as the admin's member routes,
// and it is why session management lives here rather than reusing anything under `/api/auth/admin/*`,
// which ARCHITECTURE.md §5 closes entirely.
import { api } from '@/api/client';
import type { CurrentUser, OwnSession } from '@/types/session';

export function getMe(): Promise<CurrentUser> {
  return api.get<{ user: CurrentUser }>('/me').then((res) => res.user);
}

/**
 * Replaces the caller's own password — the forced change on Screens.md Screen 3, and, since 2026-07-28,
 * the voluntary one from the account screen too (DESIGN.md §4.9). Same endpoint either way: it already
 * required the current password and already ended the member's other sessions.
 */
export function changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
  return api.post('/me/password', { currentPassword, newPassword });
}

/**
 * Changes the caller's own display name. The email is deliberately not editable — it is the sign-in
 * identity, and changing it needs a verification email this app cannot send.
 */
export function changeOwnDisplayName(displayName: string): Promise<string> {
  return api
    .patch<{ user: { displayName: string } }>('/me', { displayName })
    .then((res) => res.user.displayName);
}

export function listOwnSessions(): Promise<OwnSession[]> {
  return api.get<{ sessions: OwnSession[] }>('/me/sessions').then((res) => res.sessions);
}

export function revokeOwnSession(id: string): Promise<void> {
  return api.delete(`/me/sessions/${id}`);
}

/** Signs the member out everywhere except here. Returns how many sessions ended. */
export function revokeOtherOwnSessions(): Promise<number> {
  return api.post<{ ended: number }>('/me/sessions/revoke-others').then((res) => res.ended);
}
