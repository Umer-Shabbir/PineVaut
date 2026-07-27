// @vitest-environment jsdom
//
// Covers the offline metadata cache. This is the module that decides whether one household member can see
// another's file names on a shared browser, so it is squarely in AGENTS.md §12's "cross-user data access"
// territory — the reason the cache lives in app code at all rather than in a service worker, where it
// would outlive the page and be much harder to reason about (see the module's own header).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cachedSessionOwner,
  forgetEverything,
  recall,
  remember,
  rememberSessionOwner,
} from '@/lib/offlineMetadata';

const RIN = 'user-rin';
const ADA = 'user-ada';

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('per-member isolation', () => {
  it('gives a member back what was cached for them', () => {
    remember(RIN, 'spaces', [{ id: 's1', name: 'Personal' }]);

    expect(recall(RIN, 'spaces')).toEqual([{ id: 's1', name: 'Personal' }]);
  });

  it("never gives one member another member's cache", () => {
    remember(RIN, 'spaces', [{ id: 's1', name: 'Tax returns' }]);

    // The whole point. Same key, different member, nothing returned.
    expect(recall(ADA, 'spaces')).toBeNull();
  });

  it('keeps two members’ caches side by side without either leaking', () => {
    remember(RIN, 'profile', { id: RIN, displayName: 'Rin' });
    remember(ADA, 'profile', { id: ADA, displayName: 'Ada' });

    expect(recall<{ displayName: string }>(RIN, 'profile')?.displayName).toBe('Rin');
    expect(recall<{ displayName: string }>(ADA, 'profile')?.displayName).toBe('Ada');
  });

  it('separates entries of the same kind by scope, so one folder is not read as another', () => {
    remember(RIN, 'nodes', ['a.txt'], 'folder-1');
    remember(RIN, 'nodes', ['b.txt'], 'folder-2');

    expect(recall(RIN, 'nodes', 'folder-1')).toEqual(['a.txt']);
    expect(recall(RIN, 'nodes', 'folder-2')).toEqual(['b.txt']);
    expect(recall(RIN, 'nodes')).toBeNull();
  });

  it('refuses to cache or recall anything without a member to attribute it to', () => {
    remember('', 'profile', { secret: true });

    expect(window.localStorage.length).toBe(0);
    expect(recall('', 'profile')).toBeNull();
  });
});

describe('forgetEverything — what sign-out has to guarantee', () => {
  it('leaves nothing of any member behind', () => {
    remember(RIN, 'profile', { id: RIN });
    remember(RIN, 'nodes', ['payslip.pdf'], 'folder-1');
    remember(ADA, 'profile', { id: ADA });
    rememberSessionOwner(RIN);

    forgetEverything();

    expect(recall(RIN, 'profile')).toBeNull();
    expect(recall(RIN, 'nodes', 'folder-1')).toBeNull();
    expect(recall(ADA, 'profile')).toBeNull();
    expect(cachedSessionOwner()).toBeNull();
  });

  it('clears every one of its keys even though removing them shifts the indices', () => {
    // A loop that reads `localStorage.key(i)` while removing entries skips half of them. With several
    // keys present, that bug would leave some behind — which is the failure that matters here.
    for (const key of ['profile', 'spaces', 'nodes'] as const) remember(RIN, key, { key });
    remember(RIN, 'nodes', { extra: true }, 'folder-1');
    rememberSessionOwner(RIN);
    expect(window.localStorage.length).toBe(5);

    forgetEverything();

    expect(window.localStorage.length).toBe(0);
  });

  it('leaves storage belonging to anything else alone', () => {
    window.localStorage.setItem('unrelated-app-key', 'keep me');
    remember(RIN, 'profile', { id: RIN });

    forgetEverything();

    expect(window.localStorage.getItem('unrelated-app-key')).toBe('keep me');
  });
});

describe('the cached session owner', () => {
  it('is null before anybody has signed in', () => {
    expect(cachedSessionOwner()).toBeNull();
  });

  it('records who the cache belongs to, so a swapped session can be detected', () => {
    rememberSessionOwner(RIN);

    expect(cachedSessionOwner()).toBe(RIN);
    // The caller compares this against the id the server just returned; a mismatch means somebody signed
    // in without the previous session signing out.
    expect(cachedSessionOwner()).not.toBe(ADA);
  });
});

describe('when the browser will not cooperate', () => {
  it('recalls null rather than throwing when the stored JSON is unreadable', () => {
    remember(RIN, 'profile', { id: RIN });
    // Whatever produced this — a half-written value, a version change, a different app on the origin —
    // "nothing cached" is the only honest reading of it.
    window.localStorage.setItem('pinevault:offline:v1:user-rin:profile', '{not json');

    expect(recall(RIN, 'profile')).toBeNull();
  });

  // Spied on `Storage.prototype`, not on the `window.localStorage` instance: jsdom keeps these methods on
  // the prototype, so an instance spy silently fails to intercept and the test passes without ever
  // exercising the failure it claims to.
  it('writes nothing and reports nothing when storage is unavailable', () => {
    // Safari private mode, a full quota, storage blocked by policy. None of them are worth a broken
    // screen when the only cost is that offline has nothing to show.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    expect(() => remember(RIN, 'profile', { id: RIN })).not.toThrow();
    expect(recall(RIN, 'profile')).toBeNull();
  });

  it('does not throw out of sign-out when clearing fails', () => {
    remember(RIN, 'profile', { id: RIN });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    // signOut() calls this in a `finally`; throwing here would turn a failed clear into a failed sign-out.
    expect(() => forgetEverything()).not.toThrow();
  });
});
