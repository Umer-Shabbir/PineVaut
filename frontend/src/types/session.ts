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
   * An admin has suspended this account. **This route is the only one a suspended session can reach**, so
   * this field is how the app learns why everything else answers 403 — the same footing as
   * `mustChangePassword` above.
   */
  suspended: boolean;
  /**
   * An admin has made this member read-only. They can browse, search, preview and download; uploading,
   * copying and deleting are refused.
   *
   * Used to decide what to *offer* — a read-only member should not be shown an upload button that will be
   * refused. The server enforces it regardless of what the client believes.
   */
  readOnly: boolean;
  /**
   * The largest single file this member may upload, or null for no limit. Checked in the tray so an
   * oversized file is turned away before a transfer rather than after one. Enforced on the server too.
   */
  maxUploadBytes: number | null;
  /**
   * Where their own storage warnings start, short of the allowance, or null for none.
   *
   * Advisory by construction: nothing is ever refused for passing it, so telling the member is the entire
   * point of the field.
   */
  softQuotaBytes: number | null;
  /**
   * The largest file the app will open in a preview rather than download (DESIGN.md §4.8). A household
   * setting the server sends down, rather than a constant here, so it can't go stale behind an admin who
   * changes it. The server enforces the same limit regardless.
   */
  previewMaxBytes: number;
  /**
   * The household default for where this member's allowance bar turns amber, unless `softQuotaBytes`
   * above is set — a member's own threshold is more specific and takes precedence over this one
   * (`components/UserMenu.tsx`, `components/QuotaBar.tsx`).
   */
  memberNearQuotaPercent: number;
  /**
   * Whole-app maintenance mode (`settings.maintenanceMode`) — told to every member, admin included, for
   * the same reason `suspended` is: it is the reason upload/copy/delete are about to be refused, and a
   * member who cannot be told why gets a blank-feeling app rather than an explanation (DESIGN.md §6.5).
   * The server enforces the refusal regardless of what this says; this only lets the app show a banner
   * and disable the affected buttons up front.
   */
  maintenanceMode: boolean;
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
