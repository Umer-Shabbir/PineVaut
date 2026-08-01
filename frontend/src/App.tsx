import { useEffect } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router';
import Login from '@/pages/Login';
import Signup from '@/pages/Signup';
import SetPassword from '@/pages/SetPassword';
import Suspended from '@/pages/Suspended';
import AcceptInvite from '@/pages/AcceptInvite';
import Files from '@/pages/Files';
import Search from '@/pages/Search';
import Account from '@/pages/Account';
import Preferences from '@/pages/Preferences';
import Trash from '@/pages/Trash';
import Overview from '@/pages/Overview';
import Settings from '@/pages/Settings';
import Members from '@/pages/Members';
import MemberDetail from '@/pages/MemberDetail';
import Accounts from '@/pages/Accounts';
import AddAccount from '@/pages/AddAccount';
import Activity from '@/pages/Activity';
import Forbidden from '@/pages/Forbidden';
import NotFound from '@/pages/NotFound';
import ServerError from '@/pages/ServerError';
import ComponentSheet from '@/pages/ComponentSheet';
import { useCurrentUser } from '@/lib/useCurrentUser';
import { loadPreferences, usePreferences } from '@/lib/preferences';
import { useAuthOutletContext } from '@/lib/authContext';
import { UploadProvider } from '@/lib/uploadContext';

/**
 * Golden rule §2 #4 applied to routing: no page below this renders without a real session.
 *
 * It also stands in for Screens.md Screen 3. A member whose password was set by somebody else gets that
 * screen *instead of* the route they asked for — not layered over it, so the app shell isn't visible
 * behind it and there is nothing to navigate back to. Every route below is covered because the check
 * sits above the Outlet rather than on any one page.
 *
 * *Since invite links replaced temporary passwords (ARCHITECTURE.md §5), this is a backstop rather than
 * the normal path.* A member created or reset by an admin has no working password at all, so they arrive
 * through `/invite/:token` and never see Screen 3. It stays because the flag can still be set on a session
 * that survived a reset — revoking those sessions is best-effort — and in that case this is the barrier.
 *
 * This mirrors the real gate rather than being it: the backend refuses every route but `/api/me` while
 * the flag is set (backend/src/auth/middleware.ts), so bypassing this in the browser buys nothing.
 */
function RequireAuth() {
  const { user, loading, refresh } = useCurrentUser();

  /**
   * The member's own preferences (DESIGN.md §4.10), read here because this is the one component above every
   * authed page — so `usePreferences()` anywhere below it re-renders when one changes, and the formatters in
   * `lib/format.ts` are re-read on the same pass.
   *
   * Deliberately **not** awaited before rendering. The app already opens on the appearance this browser last
   * showed (`lib/preferencesStore.ts` applies the device mirror at module load), so blocking the first paint on
   * a second request would buy a flash-free load the app already has, at the cost of a slower one — and on a
   * free tier that can cold-start for tens of seconds (ARCHITECTURE.md §9), "slower" is the expensive half.
   */
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    void loadPreferences(userId);
  }, [userId]);

  // DESIGN.md §4.10's two upload notifications, read here for the provider below — see its own header
  // for why the tray and activity panel live above the routed pages rather than inside Files.tsx.
  const preferences = usePreferences();

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  /**
   * Screens.md Screen 15's fourth state, and it is checked **before** the password gate for the same reason
   * the server checks it in that order (ARCHITECTURE.md §5 "Suspending a member"): a suspended member who
   * also has `mustChangePassword` set should be told they are suspended, not sent to Screen 3 to fix a
   * password that will not help.
   *
   * Rendered instead of the route rather than redirected to one, exactly as Screen 3 is — a `/suspended`
   * path would be a URL the member could leave, and there is nothing for them anywhere else.
   */
  if (user.suspended) return <Suspended />;
  if (user.mustChangePassword) return <SetPassword displayName={user.displayName} onDone={refresh} />;
  return (
    <UploadProvider
      userId={user.id}
      notifyUploadFinished={preferences.notifyUploadFinished}
      notifyUploadFailed={preferences.notifyUploadFailed}
    >
      <Outlet context={{ user, refreshUser: refresh }} />
    </UploadProvider>
  );
}

/** DESIGN.md §2: admin-only surfaces (Overview, Members, Accounts) — a member is bounced to Forbidden. */
function RequireAdmin() {
  const context = useAuthOutletContext();
  if (context.user.role !== 'admin') return <Navigate to="/forbidden" replace />;
  return <Outlet context={context} />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      {/* Outside RequireAuth by necessity: whoever opens this has no session and no password to get one
          with. The signed single-use token in the path is the credential, and it buys nothing but setting
          this one member's password (ARCHITECTURE.md §5 "Invite links"). */}
      <Route path="/invite/:token" element={<AcceptInvite />} />

      <Route element={<RequireAuth />}>
        <Route path="/files" element={<Files />} />
        {/* Search and the three lenses (DESIGN.md §4.8). Member-facing and scoped to the session by the
            server, like /files and /trash — an admin gets no view of anyone else's tree here either. */}
        <Route path="/search" element={<Search />} />
        {/* The member's own account (DESIGN.md §4.9) — name, password, sessions. Deliberately not under
            RequireAdmin: it is the one screen in the app that is only ever about the person looking at it. */}
        <Route path="/account" element={<Account />} />
        {/* The member's own preferences (DESIGN.md §4.10). Not under RequireAdmin, and deliberately a
            different screen from the admin's `/settings`: that is household-wide policy for everybody, this
            is one person's own view of their own files. An admin has both, and sees both in the nav. */}
        <Route path="/preferences" element={<Preferences />} />
        {/* Every member's own trash (DESIGN.md §4.6) — not admin-only: it holds their files, and the
            server scopes it to the session, so there is nothing here for an admin to administer. */}
        <Route path="/trash" element={<Trash />} />

        <Route element={<RequireAdmin />}>
          <Route path="/members" element={<Members />} />
          <Route path="/members/:id" element={<MemberDetail />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/accounts/add" element={<AddAccount />} />
          {/* Renamed from /health on 2026-07-28 with the screen itself: the docs always called
              this the admin overview, and the URL now agrees with the nav label. */}
          <Route path="/overview" element={<Overview />} />
          {/* What the vault has been doing: the queue, the admins' own actions, storage over time
              (DESIGN.md §4.12). Admin-only, and it is the one screen that can *act* on a failed pool job —
              before it existed, a failed evacuation had no interface anywhere. */}
          <Route path="/activity" element={<Activity />} />
          {/* Household-wide policy, so admin-only for the same reason /accounts is (DESIGN.md §2). */}
          <Route path="/settings" element={<Settings />} />
        </Route>
      </Route>

      <Route path="/forbidden" element={<Forbidden />} />
      <Route path="/not-found" element={<NotFound />} />
      <Route path="/error" element={<ServerError />} />
      <Route path="/component-sheet" element={<ComponentSheet />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
