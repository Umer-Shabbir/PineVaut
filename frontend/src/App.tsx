import { Navigate, Outlet, Route, Routes } from 'react-router';
import Login from '@/pages/Login';
import Signup from '@/pages/Signup';
import SetPassword from '@/pages/SetPassword';
import Files from '@/pages/Files';
import Health from '@/pages/Health';
import Members from '@/pages/Members';
import MemberDetail from '@/pages/MemberDetail';
import Accounts from '@/pages/Accounts';
import AddAccount from '@/pages/AddAccount';
import Forbidden from '@/pages/Forbidden';
import NotFound from '@/pages/NotFound';
import ServerError from '@/pages/ServerError';
import ComponentSheet from '@/pages/ComponentSheet';
import { useCurrentUser } from '@/lib/useCurrentUser';
import { useAuthOutletContext } from '@/lib/authContext';

/**
 * Golden rule §2 #4 applied to routing: no page below this renders without a real session.
 *
 * It also stands in for Screens.md Screen 3. A member whose password was set by the admin gets that
 * screen *instead of* the route they asked for — not layered over it, so the app shell isn't visible
 * behind it and there is nothing to navigate back to. Every route below is covered because the check
 * sits above the Outlet rather than on any one page.
 *
 * This mirrors the real gate rather than being it: the backend refuses every route but `/api/me` while
 * the flag is set (backend/src/auth/middleware.ts), so bypassing this in the browser buys nothing.
 */
function RequireAuth() {
  const { user, loading, refresh } = useCurrentUser();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.mustChangePassword) return <SetPassword displayName={user.displayName} onDone={refresh} />;
  return <Outlet context={{ user, refreshUser: refresh }} />;
}

/** DESIGN.md §2: admin-only surfaces (Members, Accounts, Health) — a member is bounced to Forbidden. */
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

      <Route element={<RequireAuth />}>
        <Route path="/files" element={<Files />} />

        <Route element={<RequireAdmin />}>
          <Route path="/members" element={<Members />} />
          <Route path="/members/:id" element={<MemberDetail />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/accounts/add" element={<AddAccount />} />
          <Route path="/health" element={<Health />} />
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
