// The one place the member's resolved preferences live while the app is open (DESIGN.md §4.10).
//
// **Why an external store rather than React context.** Two consumers make context the wrong shape. The
// formatters (`lib/format.ts`) are called from about ninety places as plain functions — `formatBytes(n)` — and
// threading a hook through every one of them would mean touching two dozen files and, worse, would make
// *missing* one silent: a size still rendering in the old units would look like a working screen. And the
// theme has to be on `<html>` before the first paint, which is earlier than any provider renders. So the
// state is a module-level store with `subscribe`/`getSnapshot`, read by components through
// `useSyncExternalStore` (`lib/preferences.ts`) and by the formatters directly.
//
// It is only ever written from an event — a fetch resolving, a member changing a control, the OS changing its
// mind — never during a render, so nothing here is a render side effect.
//
// **Two mirrors, and the split between them is deliberate.**
//
//   1. *The device mirror* (`localStorage`, unscoped) holds the four preferences that affect the **first
//      frame**: theme, density, motion and contrast. It has to be unscoped and readable synchronously,
//      because it is consulted before anybody is known to be signed in — the sign-in screen is painted by it
//      too. This is what `pv-theme` already did (DESIGN.md §6.2: dark "is remembered per browser"); it now
//      carries three more attributes and the same reasoning. It says how this browser last *looked*, which is
//      not anybody's data: no file name, no id, nothing that distinguishes one member from another.
//   2. *The member mirror* goes through `lib/offlineMetadata.ts`, so it is keyed to the member's id and swept
//      on sign-out by machinery that already exists and is already tested (ARCHITECTURE.md §2). That is where
//      the rest of the set lives — the ones that only matter once there are files on screen — and it is what
//      makes the app open correctly offline.
//
// Deliberately **not** in the service worker's Cache Storage, for the reason ARCHITECTURE.md §2 gives about
// everything else: that cache is scoped to the origin rather than the session, and outlives the page.
import { forgetEverything, recall, remember, setMetadataCachingEnabled } from '@/lib/offlineMetadata';
import {
  DARK_QUERY,
  MORE_CONTRAST_QUERY,
  REDUCED_MOTION_QUERY,
  devicePrefersMoreContrast,
  devicePrefersReducedMotion,
  resolveOverride,
  resolveTheme,
  watchMedia,
} from '@/lib/theme';
import {
  DEFAULT_PREFERENCES,
  type ResolvedPreferences,
  type ResolvedTheme,
} from '@/types/preferences';

export interface PreferencesState {
  preferences: ResolvedPreferences;
  /** The theme in force, after `system` has been resolved against the device. What `data-theme` carries. */
  resolvedTheme: ResolvedTheme;
  /** Reduced motion in force, after the override. */
  reduceMotion: boolean;
  /** Higher contrast in force, after the override. */
  highContrast: boolean;
  /**
   * The server has answered at least once for the member who is signed in.
   *
   * The Preferences screen needs this to tell "at defaults" from "not loaded yet" — a screen that showed
   * every control sitting confidently on its default before hearing from the server would be lying for a
   * few hundred milliseconds, and a member who changed something in that window would be saving over a
   * value they never saw (DESIGN.md §6.5, which asks every data view to handle loading explicitly).
   */
  loaded: boolean;
}

/** Only the four that affect the first frame — see the header note on why the split is where it is. */
const DEVICE_MIRROR_KEY = 'pv-appearance';
type DeviceMirror = Pick<ResolvedPreferences, 'theme' | 'density' | 'reducedMotion' | 'highContrast'>;

/**
 * `localStorage` throws in real situations — Safari's private mode, a full quota, storage blocked by policy —
 * and none of them are worth a broken render when the only cost is that an appearance isn't remembered.
 */
function safely<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

function readDeviceMirror(): Partial<DeviceMirror> {
  return safely(() => {
    const raw = window.localStorage.getItem(DEVICE_MIRROR_KEY);
    if (raw === null) {
      // The key this replaced (DESIGN.md §6.2). Read once so a member who chose dark before this existed
      // keeps it rather than being put back to light by an upgrade.
      const legacy = window.localStorage.getItem('pv-theme');
      return legacy === 'dark' || legacy === 'light' ? { theme: legacy } : {};
    }
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Partial<DeviceMirror>) : {};
  }, {});
}

function writeDeviceMirror(preferences: ResolvedPreferences): void {
  const mirror: DeviceMirror = {
    theme: preferences.theme,
    density: preferences.density,
    reducedMotion: preferences.reducedMotion,
    highContrast: preferences.highContrast,
  };
  safely(() => window.localStorage.setItem(DEVICE_MIRROR_KEY, JSON.stringify(mirror)), undefined);
}

/**
 * Builds the derived half of the state. Kept as one function so `data-theme` and `resolvedTheme` can never
 * disagree — the attribute is written from this and nothing else.
 */
function derive(preferences: ResolvedPreferences): Omit<PreferencesState, 'preferences' | 'loaded'> {
  return {
    resolvedTheme: resolveTheme(preferences.theme),
    reduceMotion: resolveOverride(preferences.reducedMotion, devicePrefersReducedMotion()),
    highContrast: resolveOverride(preferences.highContrast, devicePrefersMoreContrast()),
  };
}

/**
 * Puts the resolved appearance on `<html>`, where `styles/tokens.css` reads it.
 *
 * Four attributes, and three of them are absent rather than falsy in the ordinary case: `data-theme` only
 * appears for dark, `data-density` only for compact, `data-contrast` only for high — so the tokens in
 * `:root` stay the designed default and every override is one selector that adds to it. `data-motion` is the
 * exception and is always written, because it has to be able to say *full* out loud: the
 * `@media (prefers-reduced-motion: reduce)` block in tokens.css is scoped to `:root:not([data-motion])`, so
 * this attribute's presence is what hands control from the device to the member.
 */
function applyToDocument(state: Omit<PreferencesState, 'loaded'>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  if (state.resolvedTheme === 'dark') root.setAttribute('data-theme', 'dark');
  else root.removeAttribute('data-theme');

  if (state.preferences.density === 'compact') root.setAttribute('data-density', 'compact');
  else root.removeAttribute('data-density');

  if (state.highContrast) root.setAttribute('data-contrast', 'high');
  else root.removeAttribute('data-contrast');

  root.setAttribute('data-motion', state.reduceMotion ? 'reduced' : 'full');
}

function initialState(): PreferencesState {
  const preferences: ResolvedPreferences = { ...DEFAULT_PREFERENCES, ...readDeviceMirror() };
  return { preferences, ...derive(preferences), loaded: false };
}

let state: PreferencesState = initialState();
const listeners = new Set<() => void>();

/**
 * Who the loaded preferences belong to, so a later save knows which member's mirror to write.
 *
 * Held here rather than threaded through every caller for the same reason `cachedSessionOwner()` exists in
 * `lib/offlineMetadata.ts`: it is one fact about the session, every writer needs it, and passing it down would
 * mean an extra prop on `AppShell` and on eight pages that have no other interest in it. Null until the first
 * load, which is exactly the window in which there is no member to write a mirror for — `/component-sheet`
 * lives in that window permanently (it is outside `RequireAuth`) and still lets its theme be flicked, which is
 * appearance-only and so belongs in the device mirror alone.
 */
let owner: string | null = null;

export function preferencesOwner(): string | null {
  return owner;
}

// Applied at module load, which runs before React's first render — so the first frame is already the
// appearance this browser last showed rather than a flash of the default followed by a correction.
applyToDocument(state);

function emit(): void {
  for (const listener of listeners) listener();
}

/** Replaces the state and tells everyone. The only writer; `getSnapshot` never computes. */
function commit(next: PreferencesState): void {
  state = next;
  applyToDocument(next);
  emit();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The current state, as one stable object.
 *
 * Referentially stable between commits, which `useSyncExternalStore` requires — a snapshot computed per call
 * would re-render forever.
 */
export function getSnapshot(): PreferencesState {
  return state;
}

/** What the formatters read (`lib/format.ts`). Same object, narrower intent at the call site. */
export function currentPreferences(): ResolvedPreferences {
  return state.preferences;
}

/**
 * Applies a full set — what arrives from the server, or from the cache when the server can't be reached.
 *
 * `userId` is what makes the member mirror per-member. It is optional because one caller has no member:
 * `/component-sheet` is outside `RequireAuth` (App.tsx) and still lets its theme be flicked, which is
 * appearance-only and belongs in the device mirror alone.
 */
export function setPreferences(
  preferences: ResolvedPreferences,
  options: { userId?: string; loaded?: boolean } = {},
): void {
  const wasCaching = state.preferences.offlineMetadata === 'on';
  const nowCaching = preferences.offlineMetadata === 'on';

  // The gate goes in before anything is written, or the very act of storing the preference that says "store
  // nothing" would store something (ARCHITECTURE.md §2, and `lib/offlineMetadata.ts` on the inversion).
  setMetadataCachingEnabled(nowCaching);
  // Turning it off has to take what is already there with it. A switch that stopped *adding* to a cache while
  // leaving the cache in place would be the weaker half of what it says it does.
  if (wasCaching && !nowCaching) forgetEverything();

  if (options.userId) owner = options.userId;
  writeDeviceMirror(preferences);
  if (owner) remember(owner, 'preferences', preferences);
  commit({ preferences, ...derive(preferences), loaded: options.loaded ?? state.loaded });
}

/**
 * Applies one change immediately, before the server has confirmed it.
 *
 * Optimistic on purpose, and it is the right call here specifically: these are *appearance* changes on the
 * member's own screen, so the round trip is the only thing between the click and the screen looking right,
 * and a save that fails is put straight back with the reason (`lib/preferences.ts`). That is the same
 * argument `pages/Files.tsx` makes for starring being the one optimistic action there.
 */
export function patchPreferences(changes: Partial<ResolvedPreferences>): void {
  setPreferences({ ...state.preferences, ...changes });
}

/** What this member last had, or null. Used when the server cannot be reached (ARCHITECTURE.md §2). */
export function cachedPreferences(userId: string): ResolvedPreferences | null {
  const cached = recall<ResolvedPreferences>(userId, 'preferences');
  return cached ? { ...DEFAULT_PREFERENCES, ...cached } : null;
}

export function markLoaded(): void {
  if (state.loaded) return;
  commit({ ...state, loaded: true });
}

/**
 * Clears everything this browser holds for offline use, and says how much was there.
 *
 * The member-facing half of ARCHITECTURE.md §2 (DESIGN.md §4.10). The appearance mirror is deliberately
 * **kept**: it is not offline data, it is how this browser draws itself, and wiping it would answer "clear my
 * cached file names" by also throwing the member back into light mode — which would read as a bug.
 */
export function forgetOfflineData(): void {
  forgetEverything();
  // …and put the appearance back, because `forgetEverything` sweeps the whole `pinevault:offline:` prefix,
  // which is where this member's own preference mirror lives.
  writeDeviceMirror(state.preferences);
}

/**
 * Keeps `system` honest while the app is open.
 *
 * Without this, "match my device" would mean "match my device as it was when I opened the tab" — which is
 * exactly the case somebody switching their OS to dark at sunset is asking about. One listener per query for
 * the whole app, started once from `main.tsx`, because a per-component listener would be several dozen
 * subscriptions to the same three facts.
 *
 * Each fires unconditionally and re-derives; `resolveTheme` and `resolveOverride` already return the stored
 * value untouched when it isn't `system`, so a device change with an explicit preference set is a no-op
 * rather than a special case here.
 */
export function watchDevicePreferences(): () => void {
  const rederive = () => commit({ ...state, ...derive(state.preferences) });
  const stops = [
    watchMedia(DARK_QUERY, rederive),
    watchMedia(REDUCED_MOTION_QUERY, rederive),
    watchMedia(MORE_CONTRAST_QUERY, rederive),
  ];
  return () => stops.forEach((stop) => stop());
}

/**
 * Puts the store back to where a fresh tab would start it. Exported for the tests, which need a clean
 * module between cases (the store is module state by design, which is the cost of it being readable from a
 * plain function).
 */
export function resetPreferencesStoreForTests(): void {
  owner = null;
  setMetadataCachingEnabled(true);
  state = initialState();
  applyToDocument(state);
  emit();
}
