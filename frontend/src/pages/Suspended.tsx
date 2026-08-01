import { DeadEndState } from '@/components/DeadEndState';
import { signOut } from '@/api/auth';

function PausedIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="20" r="13" stroke="currentColor" strokeWidth="1.4" />
      <path d="M17 15.5v9M23 15.5v9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Screens.md Screen 15's fourth state — the account has been suspended (Design.md §4.12).
 *
 * **The one dead end that is nobody's mistake**, and it is shaped by that. The member signed in
 * successfully; it is the account itself that is switched off, so this is not a mislaid file, not a page
 * they should not have reached, and not a fault. Three sentences in this order: they are suspended, nothing
 * they have stored has been touched, an admin can reinstate it. The second matters most and is the easiest
 * to leave out — without it "suspended" reads as a soft delete.
 *
 * **No "try again".** There is nothing the member can do here, so offering a retry would be actively
 * misleading; signing out is the only honest action. That is why it does not reuse `Forbidden`, whose whole
 * offer is a way back to your own files.
 *
 * Rendered *instead of* the route the member asked for rather than layered over it, exactly as Screen 3 is
 * (`RequireAuth`, `App.tsx`) — so the app shell is not visible behind it and there is nothing to navigate
 * back to. It mirrors a real gate rather than being one: the server refuses every route but `/api/me` while
 * `suspended_at` is set, which is also the only reason the app can find out to show this at all.
 */
export default function Suspended() {
  return (
    <DeadEndState
      icon={<PausedIcon />}
      title="This account has been suspended"
      description="You can't sign in to the vault for now. Nothing you have stored has been touched or deleted — ask an admin in your household to reinstate the account and everything will be exactly where you left it."
      actionLabel="Sign out"
      onAction={() => {
        void signOut().finally(() => {
          window.location.assign('/login');
        });
      }}
    />
  );
}
