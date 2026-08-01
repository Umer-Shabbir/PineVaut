// Covers the route gates in App.tsx — `AGENTS.md` §12 puts authorization checks first among the places
// bugs are dangerous, and these are the browser-side halves of them.
//
// Every one mirrors a real server-side gate rather than being it: `requireAdmin` refuses admin routes
// (backend/src/auth/middleware.ts), and `requireSession` refuses every route but `/api/me` while
// `must_change_password` or `suspended_at` is set. So a bypass here leaks no data. What it *would* do is show
// a member an admin screen full of empty states, let someone holding a password an admin read out to them
// wander the app without replacing it — the promise Screens.md Screen 13 makes on the admin's behalf — or
// leave a suspended member staring at a blank app with nothing saying why.
//
// The protected pages are stubbed to markers: this is a test about which route renders, not about what
// those pages fetch. `@/api/me` is the one real seam, so `useCurrentUser` runs for real.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { CurrentUser } from '@/types/session';

const getMe = vi.fn<() => Promise<CurrentUser>>();

vi.mock('@/api/me', () => ({
  getMe,
  changeOwnPassword: vi.fn(),
}));

// Stubs, so a routing test doesn't depend on nine pages' data fetching.
vi.mock('@/pages/Files', () => ({ default: () => <div>FILES PAGE</div> }));
vi.mock('@/pages/Members', () => ({ default: () => <div>MEMBERS PAGE</div> }));
vi.mock('@/pages/MemberDetail', () => ({ default: () => <div>MEMBER DETAIL PAGE</div> }));
vi.mock('@/pages/Accounts', () => ({ default: () => <div>ACCOUNTS PAGE</div> }));
vi.mock('@/pages/AddAccount', () => ({ default: () => <div>ADD ACCOUNT PAGE</div> }));
vi.mock('@/pages/Overview', () => ({ default: () => <div>OVERVIEW PAGE</div> }));
vi.mock('@/pages/Login', () => ({ default: () => <div>LOGIN PAGE</div> }));

const App = (await import('@/App')).default;

const MEMBER: CurrentUser = {
  id: 'member-1',
  displayName: 'Rin',
  email: 'rin@pinevault.test',
  role: 'member',
  quotaBytes: 5 * 1024 ** 3,
  usedBytes: 0,
  mustChangePassword: false,
  suspended: false,
  readOnly: false,
  maxUploadBytes: null,
  softQuotaBytes: null,
  previewMaxBytes: 25 * 1024 * 1024,
  memberNearQuotaPercent: 85,
  maintenanceMode: false,
};

const ADMIN: CurrentUser = { ...MEMBER, id: 'admin-1', displayName: 'Ada', role: 'admin' };

/** Renders the app at one path with one session, and waits for the profile fetch to settle. */
async function renderAt(path: string, user: CurrentUser | null) {
  if (user) getMe.mockResolvedValue(user);
  else getMe.mockRejectedValue(new Error('401'));

  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  // `useCurrentUser` renders nothing while loading, so every assertion has to wait for it.
  await waitFor(() => expect(getMe).toHaveBeenCalled());
}

describe('RequireAuth — no session, no page', () => {
  it('sends an unauthenticated visitor to log in', async () => {
    await renderAt('/files', null);

    await waitFor(() => expect(screen.getByText('LOGIN PAGE')).toBeTruthy());
    expect(screen.queryByText('FILES PAGE')).toBeNull();
  });

  it('sends an unauthenticated visitor away from an admin route too', async () => {
    await renderAt('/members', null);

    await waitFor(() => expect(screen.getByText('LOGIN PAGE')).toBeTruthy());
    expect(screen.queryByText('MEMBERS PAGE')).toBeNull();
  });
});

describe('RequireAdmin — admin surfaces are admin-only', () => {
  const adminRoutes: [string, string][] = [
    ['/members', 'MEMBERS PAGE'],
    ['/members/abc', 'MEMBER DETAIL PAGE'],
    ['/accounts', 'ACCOUNTS PAGE'],
    ['/accounts/add', 'ADD ACCOUNT PAGE'],
    ['/overview', 'OVERVIEW PAGE'],
  ];

  it.each(adminRoutes)('lets an admin reach %s', async (path, marker) => {
    await renderAt(path, ADMIN);

    await waitFor(() => expect(screen.getByText(marker)).toBeTruthy());
  });

  it.each(adminRoutes)('bounces a member off %s', async (path, marker) => {
    await renderAt(path, MEMBER);

    // Waiting on Forbidden's own words rather than on the marker's absence: the marker is absent while
    // the profile is still loading too, so asserting that first would pass before the gate had run at
    // all. Forbidden is a real page here, not a stub, which also proves the member lands somewhere
    // coherent instead of on a blank screen.
    await waitFor(() => expect(screen.getByText("You don't have access to this")).toBeTruthy());
    expect(screen.queryByText(marker)).toBeNull();
  });

  it('still lets a member reach their own files', async () => {
    await renderAt('/files', MEMBER);

    // The gate has to be specific to the admin routes — bouncing a member off everything would be a
    // different bug that the test above alone wouldn't catch.
    await waitFor(() => expect(screen.getByText('FILES PAGE')).toBeTruthy());
  });
});

describe('the forced password change gate (Screens.md Screen 3)', () => {
  const gated: CurrentUser = { ...MEMBER, mustChangePassword: true };

  it('replaces the route they asked for, rather than layering over it', async () => {
    await renderAt('/files', gated);

    await waitFor(() => expect(screen.getByText('Choose your own password')).toBeTruthy());
    // The important half: the page they wanted is *not* rendered behind it, so there is no app shell to
    // look at and nothing to navigate back to.
    expect(screen.queryByText('FILES PAGE')).toBeNull();
  });

  it('covers every route, including the admin ones', async () => {
    await renderAt('/members', { ...ADMIN, mustChangePassword: true });

    await waitFor(() => expect(screen.getByText('Choose your own password')).toBeTruthy());
    expect(screen.queryByText('MEMBERS PAGE')).toBeNull();
  });

  it('greets them by name, because this is setup and not a refusal', async () => {
    await renderAt('/files', gated);

    // Screen 3's tone: "let's finish setting you up", not "you may not proceed".
    await waitFor(() => expect(screen.getByText(/Your account is ready, Rin/)).toBeTruthy());
  });

  it('lets a member whose password is their own straight through', async () => {
    await renderAt('/files', MEMBER);

    await waitFor(() => expect(screen.getByText('FILES PAGE')).toBeTruthy());
    expect(screen.queryByText('Choose your own password')).toBeNull();
  });
});

// The fourth dead end (Screens.md Screen 15, Design.md §4.12). Suspension is a session-level gate, so it
// belongs here beside the password one and is asserted for the same three properties — plus the one that is
// specific to it: this is the only gate in the app that is nobody's mistake, and the page has to say what has
// *not* happened to the member's files.
describe('the suspension gate', () => {
  const suspended: CurrentUser = { ...MEMBER, suspended: true };

  it('replaces the route they asked for, rather than layering over it', async () => {
    await renderAt('/files', suspended);

    await waitFor(() => expect(screen.getByText('This account has been suspended')).toBeTruthy());
    expect(screen.queryByText('FILES PAGE')).toBeNull();
  });

  it('covers the admin routes too', async () => {
    await renderAt('/members', { ...ADMIN, suspended: true });

    await waitFor(() => expect(screen.getByText('This account has been suspended')).toBeTruthy());
    expect(screen.queryByText('MEMBERS PAGE')).toBeNull();
  });

  // The sentence most easily left out, and the one that decides whether "suspended" reads as a soft delete.
  it('says their files have not been touched', async () => {
    await renderAt('/files', suspended);

    await waitFor(() => expect(screen.getByText(/Nothing you have stored has been touched/)).toBeTruthy());
  });

  // There is nothing the member can do here, so a "try again" would be actively misleading.
  it('offers signing out and nothing else', async () => {
    await renderAt('/files', suspended);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: /Try again/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Go to your files/i })).toBeNull();
  });

  // Checked *before* the password gate, mirroring the server's own ordering: sending a suspended member to
  // Screen 3 would ask them to fix a password that will not help.
  it('outranks the forced password change', async () => {
    await renderAt('/files', { ...MEMBER, suspended: true, mustChangePassword: true });

    await waitFor(() => expect(screen.getByText('This account has been suspended')).toBeTruthy());
    expect(screen.queryByText('Choose your own password')).toBeNull();
  });

  it('lets an unsuspended member straight through', async () => {
    await renderAt('/files', MEMBER);

    await waitFor(() => expect(screen.getByText('FILES PAGE')).toBeTruthy());
    expect(screen.queryByText('This account has been suspended')).toBeNull();
  });
});
