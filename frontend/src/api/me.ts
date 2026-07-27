// GET /api/me (backend/src/routes/me.ts, ARCHITECTURE.md §8) — the logged-in user's own profile.
import { api } from '@/api/client';
import type { CurrentUser } from '@/types/session';

export function getMe(): Promise<CurrentUser> {
  return api.get<{ user: CurrentUser }>('/me').then((res) => res.user);
}

/**
 * Replaces the caller's own password (Screens.md Screen 3), which is also what clears
 * `mustChangePassword`. Scoped to the session by construction — there is no user id to pass.
 */
export function changeOwnPassword(currentPassword: string, newPassword: string): Promise<void> {
  return api.post('/me/password', { currentPassword, newPassword });
}
