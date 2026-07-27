// Shared with App.tsx's route guards (RequireAuth/RequireAdmin) — split out so pages can import
// the hook without a circular import back into App.tsx.
import { useOutletContext } from 'react-router';
import type { CurrentUser } from '@/types/session';

export interface AuthOutletContext {
  user: CurrentUser;
  refreshUser: () => void;
}

/** Pages rendered under RequireAuth/RequireAdmin read the session this way instead of a mock import. */
export function useAuthOutletContext(): AuthOutletContext {
  return useOutletContext<AuthOutletContext>();
}
