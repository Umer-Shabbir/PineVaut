// Covers the preference store and the theme resolution behind it (DESIGN.md §4.10, §6.2).
//
// Three properties are worth a test here, and none of them is the happy path (AGENTS.md §12):
//
//   1. **`system` is resolved in JavaScript, from the device**, which is what lets DESIGN.md §6.2's rule hold —
//      no `prefers-color-scheme` block in CSS, asserted separately in `styles/tokens.test.ts` — while still
//      honouring a member who has explicitly asked to follow their device.
//   2. **The overrides work in both directions.** `never` has to defeat a device that asks for reduced motion,
//      or half the control silently does nothing.
//   3. **Turning off offline data takes what is already cached with it.** A switch that stopped *adding* to a
//      cache while leaving the cache in place would be the weaker half of what it says it does, and this is
//      the member-facing end of ARCHITECTURE.md §2.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadataCachingEnabled, recall, remember } from '@/lib/offlineMetadata';
import {
  cachedPreferences,
  getSnapshot,
  patchPreferences,
  resetPreferencesStoreForTests,
  setPreferences,
  subscribe,
} from '@/lib/preferencesStore';
import { resolveOverride, resolveTheme } from '@/lib/theme';
import { DEFAULT_PREFERENCES } from '@/types/preferences';

/** jsdom has no real media engine, so the queries are answered here — which is the point of the guard. */
function stubMatchMedia(matching: string[]) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: matching.includes(query),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  resetPreferencesStoreForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  resetPreferencesStoreForTests();
});

describe('theme resolution (DESIGN.md §6.2)', () => {
  it('answers an explicit choice without asking the device anything', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('asks the device only for `system`', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('lands on light when the device cannot be asked at all', () => {
    // No `matchMedia` — an old browser, or jsdom. A device that cannot be asked is treated as asking for
    // nothing, which is the designed default rather than a coin toss.
    vi.stubGlobal('matchMedia', undefined);
    expect(resolveTheme('system')).toBe('light');
  });
});

describe('the motion and contrast overrides', () => {
  it('follows the device on `system`', () => {
    expect(resolveOverride('system', true)).toBe(true);
    expect(resolveOverride('system', false)).toBe(false);
  });

  it('overrides the device in both directions', () => {
    // `never` against a device asking for reduce is the case the control exists for, and the one a naive
    // implementation gets wrong by leaving the CSS media query unscoped.
    expect(resolveOverride('never', true)).toBe(false);
    expect(resolveOverride('always', false)).toBe(true);
  });
});

describe('what lands on the document', () => {
  it('writes dark and leaves light absent, so :root stays the designed default', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'light' });
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
  });

  it('always writes data-motion, including when motion is full', () => {
    // The one attribute that has to be able to say "full" out loud: its presence is what hands control from
    // the `prefers-reduced-motion` media query to the member (see tokens.css).
    setPreferences({ ...DEFAULT_PREFERENCES, reducedMotion: 'never' });
    expect(document.documentElement.getAttribute('data-motion')).toBe('full');
    setPreferences({ ...DEFAULT_PREFERENCES, reducedMotion: 'always' });
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
  });

  it('writes density and contrast only when they differ from the default', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, density: 'compact', highContrast: 'always' });
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('high');

    setPreferences({ ...DEFAULT_PREFERENCES, density: 'comfortable', highContrast: 'never' });
    expect(document.documentElement.getAttribute('data-density')).toBeNull();
    expect(document.documentElement.getAttribute('data-contrast')).toBeNull();
  });

  it('resolves `system` against the device when applying', () => {
    stubMatchMedia(['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']);
    resetPreferencesStoreForTests();
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'system', reducedMotion: 'system' });
    expect(getSnapshot().resolvedTheme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
  });
});

describe('the device mirror', () => {
  it('remembers the four that affect the first frame, and reads them back on a fresh start', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark', density: 'compact', byteUnits: 'decimal' });
    // A fresh module state, as a new tab would have.
    resetPreferencesStoreForTests();
    const { preferences } = getSnapshot();
    expect(preferences.theme).toBe('dark');
    expect(preferences.density).toBe('compact');
    // Not in the mirror on purpose: it does not affect the first frame, so it waits for the server rather
    // than being kept on a device unscoped to any member.
    expect(preferences.byteUnits).toBe('binary');
  });

  it('honours the key it replaced, so an upgrade does not put a dark member back into light', () => {
    window.localStorage.setItem('pv-theme', 'dark');
    resetPreferencesStoreForTests();
    expect(getSnapshot().preferences.theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('survives storage being unavailable rather than failing to render', () => {
    // Safari's private mode, a full quota, storage blocked by policy. The theme still applies for this
    // session; it just is not remembered.
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('nope');
    };
    try {
      expect(() => setPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' })).not.toThrow();
      expect(getSnapshot().resolvedTheme).toBe('dark');
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});

describe('the offline-data switch (ARCHITECTURE.md §2)', () => {
  it('stops writing and clears what is there when turned off', () => {
    setPreferences({ ...DEFAULT_PREFERENCES }, { userId: 'member-1' });
    remember('member-1', 'spaces', [{ id: 'space-1' }]);
    expect(recall('member-1', 'spaces')).not.toBeNull();

    patchPreferences({ offlineMetadata: 'off' });
    expect(metadataCachingEnabled()).toBe(false);
    // Both halves: nothing new is written, and what was already cached has gone.
    expect(recall('member-1', 'spaces')).toBeNull();
    remember('member-1', 'spaces', [{ id: 'space-1' }]);
    expect(recall('member-1', 'spaces')).toBeNull();
  });

  it('keeps the appearance when it clears the cache, because that is not offline data', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' }, { userId: 'member-1' });
    patchPreferences({ offlineMetadata: 'off' });
    // Answering "clear my cached file names" by also throwing somebody back into light mode would read as a
    // bug rather than as the thing they asked for.
    resetPreferencesStoreForTests();
    expect(getSnapshot().preferences.theme).toBe('dark');
  });

  it('starts writing again when turned back on', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, offlineMetadata: 'off' }, { userId: 'member-1' });
    patchPreferences({ offlineMetadata: 'on' });
    expect(metadataCachingEnabled()).toBe(true);
    remember('member-1', 'spaces', [{ id: 'space-1' }]);
    expect(recall('member-1', 'spaces')).not.toBeNull();
  });
});

describe('the member mirror', () => {
  it('is keyed to the member, so one member cannot read another back', () => {
    setPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' }, { userId: 'member-1' });
    expect(cachedPreferences('member-1')?.theme).toBe('dark');
    expect(cachedPreferences('member-2')).toBeNull();
  });

  it('fills a partially-cached set out with the defaults', () => {
    // The shape a release that adds a preference leaves behind: a cached object written by the previous
    // build, missing the new key. It must read back complete rather than with an undefined in it.
    remember('member-1', 'preferences', { theme: 'dark' });
    expect(cachedPreferences('member-1')).toEqual({ ...DEFAULT_PREFERENCES, theme: 'dark' });
  });
});

describe('subscribers', () => {
  it('is told once per commit and stops when unsubscribed', () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    patchPreferences({ density: 'compact' });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    patchPreferences({ density: 'comfortable' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('hands out a referentially stable snapshot between commits', () => {
    // What `useSyncExternalStore` requires. A snapshot computed per call would re-render forever.
    expect(getSnapshot()).toBe(getSnapshot());
    const before = getSnapshot();
    patchPreferences({ density: 'compact' });
    expect(getSnapshot()).not.toBe(before);
  });
});
