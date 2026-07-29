// Resolving what the device is asking for, and what that means once a member's own preference is taken into
// account (DESIGN.md §6.2, §4.10). No React and no state here — these are pure questions about the browser,
// so the store that holds the answers (`lib/preferencesStore.ts`) can be tested by faking them.
//
// **The one thing to understand before changing any of this.** DESIGN.md §6.2 says light is the only default
// and that there is deliberately no `@media (prefers-color-scheme: dark)` block —
// `styles/tokens.test.ts` asserts the absence, so this is a tested property and not a convention. The
// reasoning is about *inference*: a member on a dark-preferring OS should not be dropped into the secondary
// theme before they have expressed any opinion, because the light mode is what the system is designed around.
//
// Since 2026-07-29 there is a third option, `system`, and it does not weaken that. A member who explicitly
// asks to follow their device **has** expressed the opinion — which is the whole difference between honouring
// a preference and guessing at one. So the media query still does not exist in CSS; it is consulted here,
// in JavaScript, where a stored choice is in scope and can be told apart from a default.

import type { OverridePreference, ResolvedTheme, ThemePreference } from '@/types/preferences';

/**
 * `matchMedia` guarded rather than called, for two real cases: a very old browser, and jsdom, where it is
 * either missing or a stub with no listener support. A device that cannot be asked is treated as asking for
 * nothing, which lands on the designed default in every case below.
 */
function deviceAsks(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

export const DARK_QUERY = '(prefers-color-scheme: dark)';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
export const MORE_CONTRAST_QUERY = '(prefers-contrast: more)';

export function devicePrefersDark(): boolean {
  return deviceAsks(DARK_QUERY);
}

export function devicePrefersReducedMotion(): boolean {
  return deviceAsks(REDUCED_MOTION_QUERY);
}

export function devicePrefersMoreContrast(): boolean {
  return deviceAsks(MORE_CONTRAST_QUERY);
}

/**
 * The theme actually in force. `light` and `dark` are answers on their own; `system` is the only one that
 * asks the device anything.
 */
export function resolveTheme(preference: ThemePreference, prefersDark = devicePrefersDark()): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return prefersDark ? 'dark' : 'light';
}

/**
 * An override in both directions (DESIGN.md §4.10).
 *
 * `never` deliberately defeats what the device asks for, and that is the point rather than an oversight: a
 * member whose OS is set to reduce motion, or whose OS has no such setting at all, is the person this control
 * exists for. Both directions are the member's own explicit choice about their own screen.
 */
export function resolveOverride(preference: OverridePreference, deviceWants: boolean): boolean {
  switch (preference) {
    case 'always':
      return true;
    case 'never':
      return false;
    case 'system':
      return deviceWants;
  }
}

/**
 * Subscribes to one media query and reports changes, returning an unsubscribe.
 *
 * A no-op on a browser that cannot answer, so a caller never has to check first. `addEventListener` rather
 * than the deprecated `addListener`, with the same guard as above — a jsdom stub has the object but not
 * always the method.
 */
export function watchMedia(query: string, onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  let list: MediaQueryList;
  try {
    list = window.matchMedia(query);
  } catch {
    return () => {};
  }
  if (typeof list.addEventListener !== 'function') return () => {};
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}
