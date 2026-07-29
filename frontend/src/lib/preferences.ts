// The React-facing half of member preferences (DESIGN.md §4.10): the hooks components read, and the three
// functions that talk to the server. The state itself is `lib/preferencesStore.ts`, and the reasoning for it
// being a module store rather than a context is in that file's header.
import { useCallback, useSyncExternalStore } from 'react';
import { ApiError, OfflineError } from '@/api/client';
import * as preferencesApi from '@/api/preferences';
import {
  cachedPreferences,
  getSnapshot,
  markLoaded,
  patchPreferences,
  setPreferences,
  subscribe,
  type PreferencesState,
} from '@/lib/preferencesStore';
import {
  resolvePreferences,
  type Preference,
  type ResolvedPreferences,
  type ResolvedTheme,
} from '@/types/preferences';

/**
 * Subscribes a component to the resolved preferences.
 *
 * `useSyncExternalStore` rather than `useState` plus an effect, because that is what it is for: it guarantees a
 * consistent read even if the store changes while React is rendering, which a hand-rolled subscription does
 * not. The third argument is the same snapshot function — this store has no server-rendered form, so returning
 * the live value is correct rather than a stub.
 */
export function usePreferencesState(): PreferencesState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The common case: just the values. */
export function usePreferences(): ResolvedPreferences {
  return usePreferencesState().preferences;
}

/**
 * Reads a member's preferences and applies them, falling back to what this browser last held for them.
 *
 * Mirrors the shape `lib/useCurrentUser.ts` uses for the profile, and for the same reasons:
 *
 *   - A **refusal** (`ApiError` — a 401, a revoked session) applies nothing. The signed-out case is handled a
 *     layer up by `RequireAuth`, and quietly applying a cached appearance for somebody the server has stopped
 *     recognising would be the wrong way round.
 *   - A **failure to reach the server** (`OfflineError`) falls back to the cache, because the whole point of
 *     ARCHITECTURE.md §2 is that the app opens without a connection — and it should open looking the way that
 *     member left it.
 *
 * Either way `loaded` is set, so the Preferences screen stops showing skeletons and starts showing something
 * it can say is true.
 */
export async function loadPreferences(userId: string): Promise<void> {
  try {
    const response = await preferencesApi.getPreferences();
    setPreferences(resolvePreferences(response.preferences), { userId, loaded: true });
  } catch (err) {
    if (err instanceof OfflineError) {
      const cached = cachedPreferences(userId);
      if (cached) setPreferences(cached, { userId, loaded: true });
      else markLoaded();
      return;
    }
    // An ApiError, or anything else: the app opens on the defaults it is already showing. There is nothing
    // useful to say to a member about a preference read failing, and the screen that *is* about preferences
    // reports its own errors when it saves (AGENTS.md — errors get a way forward, or they stay quiet).
    void (err instanceof ApiError);
    markLoaded();
  }
}

/**
 * Saves one or more preferences, applying them immediately and putting them back if the server refuses.
 *
 * Optimistic for the reason given in `preferencesStore.ts`: these are appearance changes to the member's own
 * screen, so the round trip is the only thing between the click and the screen being right. The rollback is
 * what makes that honest — a refused save leaves the control showing what is actually stored, never what was
 * attempted, which is the property `pages/Settings.tsx` holds for the admin's fields ("the number shown is
 * always the number in force", ARCHITECTURE.md §11).
 *
 * Returns the full resolved set, so a caller can act on the new state without re-reading the store.
 */
export async function savePreferences(
  changes: Partial<ResolvedPreferences>,
): Promise<ResolvedPreferences> {
  const previous = getSnapshot().preferences;
  patchPreferences(changes);
  try {
    const response = await preferencesApi.updatePreferences(toWire(changes));
    const resolved = resolvePreferences(response.preferences);
    setPreferences(resolved, { loaded: true });
    return resolved;
  } catch (err) {
    setPreferences(previous);
    throw err;
  }
}

/** Puts one preference back to its built-in default, on the server and here. */
export async function resetPreference(key: keyof ResolvedPreferences): Promise<ResolvedPreferences> {
  const previous = getSnapshot().preferences;
  try {
    const response = await preferencesApi.resetPreference(key);
    const resolved = resolvePreferences(response.preferences);
    setPreferences(resolved, { loaded: true });
    return resolved;
  } catch (err) {
    setPreferences(previous);
    throw err;
  }
}

/**
 * The typed record on the way to an untyped wire map.
 *
 * `undefined` is dropped and `null` is kept, because they mean different things: an absent key is "don't change
 * this", and `null` is `defaultSpace`'s real value for "whichever space comes first".
 */
function toWire(changes: Partial<ResolvedPreferences>): Record<string, string | null> {
  const wire: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    wire[key] = value;
  }
  return wire;
}

/**
 * The theme in force, and the control that flicks it.
 *
 * **`toggleTheme` sets a concrete `light` or `dark`, which means using it leaves `system` behind** — and that
 * is the right behaviour rather than a limitation. DESIGN.md §6.3 calls this "a control people flick, not a
 * setting they visit": pressing it is an explicit statement about how the screen should look now, so pinning
 * that statement is exactly what it should do. "Match my device" is a third state that a two-position control
 * cannot express, so it lives where settings live (`pages/Preferences.tsx`), and coming back to it is one
 * click there.
 *
 * The save is fire-and-forget by design: the store has already applied the change, a rollback is in place if
 * the server refuses, and interrupting somebody who flicked the theme with a toast about it would be worse
 * than the theme quietly reverting.
 */
export function useTheme(): { theme: ResolvedTheme; toggleTheme: () => void } {
  const { resolvedTheme } = usePreferencesState();
  const toggleTheme = useCallback(() => {
    const next = getSnapshot().resolvedTheme === 'dark' ? 'light' : 'dark';
    void savePreferences({ theme: next }).catch(() => {});
  }, []);
  return { theme: resolvedTheme, toggleTheme };
}

/** Re-exported so a caller needs one import rather than two. */
export type { Preference, ResolvedPreferences };
