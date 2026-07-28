export type UserRole = 'admin' | 'member';

export interface CurrentUser {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  quotaBytes: number;
  usedBytes: number;
  /**
   * Their password was set by the admin and hasn't been replaced yet. While this is true the app shows
   * Screens.md Screen 3 and nothing else — and the backend refuses every other route, so this is a
   * reflection of the real gate rather than the gate itself.
   */
  mustChangePassword: boolean;
  /**
   * The largest file the app will open in a preview rather than download (DESIGN.md §4.8). A household
   * setting the server sends down, rather than a constant here, so it can't go stale behind an admin who
   * changes it. The server enforces the same limit regardless.
   */
  previewMaxBytes: number;
}

/**
 * One place the member is signed in (DESIGN.md §4.9).
 *
 * Deliberately carries **no session token** — the backend never sends one (golden rule §2 #5), and `id`
 * is an opaque row id whose only use is asking the server to end that session.
 */
export interface OwnSession {
  id: string;
  /** The one asking. Never offered in "sign out everywhere else". */
  current: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
}
