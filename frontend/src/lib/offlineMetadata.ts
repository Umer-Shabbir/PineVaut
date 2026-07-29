// The "shows cached metadata" half of offline support (Architecture.md §2: offline means "the app opens
// and shows metadata and queues uploads" — not gigabytes of files available offline).
//
// **Why this is app code and not a service-worker cache.** Cache Storage is scoped to the *origin*, not
// to the session. An API response cached by a service worker while one member is signed in is still
// there, and still servable, after they sign out and somebody else in the household signs in on the same
// browser — and a service worker outlives the page, so it is the worst place to reason about whose data
// it is holding. That is cross-member data access, which golden rule §2 #4 exists to prevent. So
// `vite.config.ts` gives the service worker no `/api` route at all, and metadata lives here instead,
// where the app can key it to a user and drop it on sign-out.
//
// Three rules make that safe, and all three are tested:
//   1. Every entry is stored under the id of the member it belongs to. A read for a different member
//      cannot see it, even by guessing the key.
//   2. `forgetEverything()` runs on sign-out, so the next person to use this browser starts empty.
//   3. Only things that are already safe to show that member are ever passed in. File *content* is
//      never cached anywhere — `/api/download/*` responses do not enter this or any other store.
//
// `localStorage` rather than IndexedDB because this holds small JSON, synchronously, and a cache that
// cannot be read during the first render is not much use to a screen that has to paint something.

const PREFIX = 'pinevault:offline:v1';
const OWNER_KEY = `${PREFIX}:owner`;

/** Fixed set, so a typo can't silently create a parallel cache that nothing ever clears. */
export type MetadataKey = 'profile' | 'spaces' | 'nodes' | 'preferences';

/**
 * Whether anything may be written here at all — the member's own switch (DESIGN.md §4.10).
 *
 * ARCHITECTURE.md §2 goes to some length about what is cached and when it is cleared, and every word of it is
 * about protecting the member whose file names these are. None of it was ever visible *to* that member, and
 * "PineVault keeps a little on this device" is a reasonable thing to want to decline. Off means nothing is
 * written; the app then reports that it cannot reach the server rather than showing a stale listing, which is
 * the honest outcome and is what the preference's help text says.
 *
 * Pushed in by `lib/preferencesStore.ts` rather than read from it, because the store imports this module and
 * the reverse would be a cycle. That is the same inversion `backend/src/routes/settings.ts` uses to keep the
 * Drive client from importing `db` (ARCHITECTURE.md §11) — the consumer holds a variable and the owner sets
 * it, rather than the low-level module reaching upward.
 *
 * Defaults to **enabled**, matching the preference's own default and what the app did before the preference
 * existed: an upgrade must not quietly turn offline support off for everybody.
 */
let cachingEnabled = true;

export function setMetadataCachingEnabled(enabled: boolean): void {
  cachingEnabled = enabled;
}

export function metadataCachingEnabled(): boolean {
  return cachingEnabled;
}

function storageKey(userId: string, key: MetadataKey, scope?: string): string {
  return scope ? `${PREFIX}:${userId}:${key}:${scope}` : `${PREFIX}:${userId}:${key}`;
}

/**
 * Reading and writing are both best-effort. `localStorage` throws in a few real situations — Safari's
 * private mode, a full quota, a browser configured to block storage — and none of them are worth turning
 * into a broken screen when the only cost is that offline has nothing to show.
 */
function safely<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

export function remember(userId: string, key: MetadataKey, value: unknown, scope?: string): void {
  if (!userId || !cachingEnabled) return;
  safely(() => window.localStorage.setItem(storageKey(userId, key, scope), JSON.stringify(value)), undefined);
}

/**
 * What was last seen for this member, or null. Null is the honest answer for "nothing cached", "cached by
 * somebody else", and "the stored JSON is unreadable" alike — every one of them means the caller has
 * nothing to show and should say so rather than guess.
 */
export function recall<T>(userId: string, key: MetadataKey, scope?: string): T | null {
  if (!userId) return null;
  return safely(() => {
    const raw = window.localStorage.getItem(storageKey(userId, key, scope));
    return raw === null ? null : (JSON.parse(raw) as T);
  }, null);
}

/**
 * Who the cache currently belongs to, or null.
 *
 * This exists to close the one hole that per-user keys don't: a member can be replaced without anybody
 * signing out. Somebody signs in at `/login` and Better Auth swaps the session cookie underneath us — no
 * `signOut()`, so nothing was cleared, and the cached profile still names the previous member.
 *
 * The fix relies on a fact rather than on a guess: **you cannot sign in offline.** So a change of member
 * is always accompanied by a successful `/api/me`, and comparing its id against this one catches the
 * switch at the first opportunity there is to catch it (`@/lib/useCurrentUser`).
 */
export function cachedSessionOwner(): string | null {
  return safely(() => window.localStorage.getItem(OWNER_KEY), null);
}

export function rememberSessionOwner(userId: string): void {
  if (!userId) return;
  safely(() => window.localStorage.setItem(OWNER_KEY, userId), undefined);
}

/**
 * Drops every cached entry for every member. Called on sign-out (src/api/auth.ts) — the moment that
 * decides whether the next person to open this browser can see the last person's file names.
 *
 * Sweeps the whole prefix rather than one user's keys, because sign-out is exactly when we may not be
 * sure whose data is lying around: a session that expired server-side, or a member removed while signed
 * in, both end with a sign-out and no reliable id to scope the clear to.
 */
export function forgetEverything(): void {
  safely(() => {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(PREFIX)) doomed.push(key);
    }
    // Collected first: removing while iterating shifts the indices underneath us.
    for (const key of doomed) window.localStorage.removeItem(key);
  }, undefined);
}
