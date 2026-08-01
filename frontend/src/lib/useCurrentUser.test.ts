// @vitest-environment jsdom
//
// Covers the one place the app is allowed to trust a cache instead of the server. Getting this wrong in
// either direction is bad in a different way: too strict and a member with a good session is shown a
// log-in form they cannot complete while offline; too loose and a *revoked* session keeps rendering as
// signed in out of cache. AGENTS.md §12 names auth as where bugs are dangerous, and this is the seam.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { ApiError, OfflineError } from '@/api/client';
import type { CurrentUser } from '@/types/session';

const getMe = vi.fn<() => Promise<CurrentUser>>();
vi.mock('@/api/me', () => ({ getMe, changeOwnPassword: vi.fn() }));

const { useCurrentUser } = await import('@/lib/useCurrentUser');
const { cachedSessionOwner, recall, remember, rememberSessionOwner } = await import('@/lib/offlineMetadata');

const RIN: CurrentUser = {
  id: 'user-rin',
  displayName: 'Rin',
  email: 'rin@pinevault.test',
  role: 'member',
  quotaBytes: 5 * 1024 ** 3,
  usedBytes: 1024,
  mustChangePassword: false,
  suspended: false,
  readOnly: false,
  maxUploadBytes: null,
  softQuotaBytes: null,
  previewMaxBytes: 25 * 1024 * 1024,
  memberNearQuotaPercent: 85,
  maintenanceMode: false,
};

const ADA: CurrentUser = { ...RIN, id: 'user-ada', displayName: 'Ada', role: 'admin' };

beforeEach(() => {
  window.localStorage.clear();
  getMe.mockReset();
});

describe('online', () => {
  it('uses the server’s answer and remembers it for later', async () => {
    getMe.mockResolvedValue(RIN);

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toEqual(RIN);
    expect(result.current.offline).toBe(false);
    // Cached against their own id, ready for the next time there is no connection.
    expect(recall('user-rin', 'profile')).toEqual(RIN);
    expect(cachedSessionOwner()).toBe('user-rin');
  });

  it('throws away the previous member’s cache when the session turns out to be someone else', async () => {
    // Somebody signed in at /login without the previous session signing out, so nothing was cleared.
    remember(RIN.id, 'profile', RIN);
    remember(RIN.id, 'nodes', ['payslip.pdf'], 'folder-1');
    rememberSessionOwner(RIN.id);
    getMe.mockResolvedValue(ADA);

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.user).toEqual(ADA));
    // This is the only moment the swap is detectable — you cannot sign in offline, so a change of member
    // always arrives with a successful /api/me.
    expect(recall(RIN.id, 'profile')).toBeNull();
    expect(recall(RIN.id, 'nodes', 'folder-1')).toBeNull();
    expect(cachedSessionOwner()).toBe(ADA.id);
  });
});

describe('the server answered and refused', () => {
  it('reports no session for a 401, cache or no cache', async () => {
    remember(RIN.id, 'profile', RIN);
    rememberSessionOwner(RIN.id);
    getMe.mockRejectedValue(new ApiError(401, 'UNAUTHORIZED', 'You need to log in to do that.'));

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    // The refusal is the answer. Falling back here would render an expired or revoked session as signed
    // in — which is exactly what a 401 exists to prevent.
    expect(result.current.user).toBeNull();
    expect(result.current.offline).toBe(false);
  });

  it('reports no session for a 403 password gate too, rather than reaching for the cache', async () => {
    remember(RIN.id, 'profile', RIN);
    rememberSessionOwner(RIN.id);
    getMe.mockRejectedValue(new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose your own password.'));

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
  });
});

describe('the server was never reached', () => {
  it('opens the app from cache and says it is offline', async () => {
    remember(RIN.id, 'profile', RIN);
    rememberSessionOwner(RIN.id);
    getMe.mockRejectedValue(new OfflineError());

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toEqual(RIN);
    // The flag is what lets the UI say so rather than pretending everything is normal (DESIGN.md §6.5).
    expect(result.current.offline).toBe(true);
  });

  it('reports no session when there is nothing cached to open with', async () => {
    getMe.mockRejectedValue(new OfflineError());

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.offline).toBe(false);
  });

  it('will not open with a cache belonging to nobody in particular', async () => {
    // A profile is cached, but no owner was recorded — so there is no evidence it belongs to whoever holds
    // the current session cookie. Refuse rather than guess.
    remember(RIN.id, 'profile', RIN);
    getMe.mockRejectedValue(new OfflineError());

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
  });

  it('does not fall back for an unrecognised failure, only for a stated offline one', async () => {
    remember(RIN.id, 'profile', RIN);
    rememberSessionOwner(RIN.id);
    getMe.mockRejectedValue(new TypeError('something unexpected in the client'));

    const { result } = renderHook(() => useCurrentUser());

    await waitFor(() => expect(result.current.loading).toBe(false));
    // Only `OfflineError` means "the request never got an answer". Anything else is unexplained, and
    // unexplained is not a licence to trust a cache (AGENTS.md §12 "fail safe").
    expect(result.current.user).toBeNull();
  });
});

describe('refresh', () => {
  it('re-asks the server, which is how the password gate lifts', async () => {
    getMe.mockResolvedValue({ ...RIN, mustChangePassword: true });
    const { result } = renderHook(() => useCurrentUser());
    await waitFor(() => expect(result.current.user?.mustChangePassword).toBe(true));

    getMe.mockResolvedValue(RIN);
    result.current.refresh();

    await waitFor(() => expect(result.current.user?.mustChangePassword).toBe(false));
    expect(getMe).toHaveBeenCalledTimes(2);
  });
});
