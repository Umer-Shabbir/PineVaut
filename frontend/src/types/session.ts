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
}
