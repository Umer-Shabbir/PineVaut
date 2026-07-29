// Reading and writing one member's own preferences (ARCHITECTURE.md §4 `user_preferences`, §8
// `/api/me/preferences`; DESIGN.md §4.10). The registry — what a preference is and what it may hold — is
// `services/preferenceRegistry.ts`, which deliberately imports no database so its rules stay testable
// without one.
//
// Three properties this module holds, and the first two are ARCHITECTURE.md §11's properties restated
// because the reasoning carries across unchanged:
//
//   1. **A bad stored value can never reach a consumer.** Reads and writes go through the same registry
//      check, so a row hand-edited in the database — or left behind by a choice removed in a later release —
//      degrades to the documented default rather than being handed on (AGENTS.md §12 "fail safe"). Writes
//      are *refused* rather than coerced, so the value a member is shown afterwards is the one they picked.
//   2. **A database that cannot answer degrades to the defaults.** That matters more here than it does for
//      settings, because this read sits on the path that renders the app: a member whose preferences cannot
//      be read should get PineVault looking the way it looks out of the box, not an error page.
//   3. **`defaultSpace` is authorized, not merely validated.** It is the one preference whose value is a
//      *reference*, and a reference is meaningless without a check against the session that sent it (golden
//      rule §2 #4). A member can only ever store the id of one of their own spaces, and a stored id that has
//      stopped being one of theirs reads back as absent rather than as somebody else's space.
//
// Deliberately **no in-process cache**, where `settings.ts` has one. That cache earns its place because
// `replicaCount` is consulted per chunk placement and per rebuild candidate; these are read once per page
// load by one person, so a per-member cache would be more invalidation surface than saved queries — and
// getting invalidation wrong here means showing somebody the preferences they just changed away from.
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { spaces, userPreferences } from '@/db/schema';
import { BadRequestError, summarizeError } from '@/lib/errors';
import {
  PREFERENCE_DEFINITIONS,
  PREFERENCE_KEYS,
  isAcceptableValue,
  isPreferenceKey,
  parseStoredPreference,
  type PreferenceDefinition,
  type PreferenceKey,
} from '@/services/preferenceRegistry';

export interface PreferenceView {
  key: PreferenceKey;
  value: string | null;
  /** No row — sitting at the built-in default. */
  isDefault: boolean;
  definition: PreferenceDefinition;
}

/**
 * Every preference for one member, stored value where there is a usable one and the default otherwise.
 *
 * The whole set every time, including the untouched ones: the Preferences screen renders all of them, and a
 * response carrying only what has been changed would make the screen work out the defaults a second time.
 */
export async function listPreferences(userId: string): Promise<PreferenceView[]> {
  const stored = new Map<PreferenceKey, string | null>();
  try {
    const rows = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
    for (const row of rows) {
      if (!isPreferenceKey(row.key)) continue;
      const value = parseStoredPreference(row.key, row.value);
      if (value !== undefined) stored.set(row.key, value);
    }
  } catch (err) {
    // `summarizeError` rather than the message: Drizzle's own message is only ever "Failed query: …" and
    // the reason — an unapplied migration, a refused connection — is on `cause` (src/lib/errors.ts).
    console.warn('Could not read preferences; using defaults.', summarizeError(err));
    return toViews(new Map());
  }

  // Only when there is something to check. Most members will never set this, and the query is pure
  // overhead on every page load for them.
  const space = stored.get('defaultSpace');
  if (typeof space === 'string' && !(await ownsSpace(userId, space))) {
    stored.delete('defaultSpace');
  }

  return toViews(stored);
}

function toViews(stored: Map<PreferenceKey, string | null>): PreferenceView[] {
  return PREFERENCE_KEYS.map((key) => {
    const hasRow = stored.has(key);
    return {
      key,
      value: hasRow ? (stored.get(key) ?? null) : PREFERENCE_DEFINITIONS[key].default,
      isDefault: !hasRow,
      definition: PREFERENCE_DEFINITIONS[key],
    };
  });
}

/**
 * Golden rule §2 #4 for the one preference that carries a reference: a space id means nothing until it has
 * been checked against the session that sent it. Scoped by `ownerUserId`, so a member cannot point this at
 * anybody else's space even by guessing a uuid — and a `404`-shaped refusal is not needed here, because a
 * space that isn't theirs and a space that doesn't exist get the identical answer either way.
 */
async function ownsSpace(userId: string, spaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), eq(spaces.ownerUserId, userId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Writes one or more of a member's preferences, all or nothing.
 *
 * Refused rather than coerced when a value isn't one the preference can hold, so the state the member is
 * shown afterwards is the state they asked for. Half-applied preferences would be a worse outcome than a
 * rejected save for the same reason half-saved policy is (ARCHITECTURE.md §11).
 */
export async function updatePreferences(
  userId: string,
  changes: Record<string, unknown>,
): Promise<PreferenceView[]> {
  const entries: [PreferenceKey, string | null][] = [];

  for (const [key, value] of Object.entries(changes)) {
    if (!isPreferenceKey(key)) throw new BadRequestError(`There is no preference called "${key}".`);
    if (!isAcceptableValue(key, value)) {
      const definition = PREFERENCE_DEFINITIONS[key];
      const allowed = definition.choices.map((choice) => choice.value).join(', ');
      throw new BadRequestError(
        definition.kind === 'space'
          ? `"${definition.label}" has to be one of your spaces.`
          : `"${definition.label}" has to be one of: ${allowed}.`,
      );
    }
    entries.push([key, value]);
  }

  // Authorized before anything is written, and outside the transaction because it is a read that decides
  // whether the write may happen at all.
  for (const [key, value] of entries) {
    if (PREFERENCE_DEFINITIONS[key].kind === 'space' && typeof value === 'string') {
      if (!(await ownsSpace(userId, value))) {
        throw new BadRequestError(`"${PREFERENCE_DEFINITIONS[key].label}" has to be one of your spaces.`);
      }
    }
  }

  if (entries.length > 0) {
    await db.transaction(async (tx) => {
      for (const [key, value] of entries) {
        await tx
          .insert(userPreferences)
          .values({ userId, key, value: JSON.stringify(value), updatedAt: new Date() })
          .onConflictDoUpdate({
            target: [userPreferences.userId, userPreferences.key],
            set: { value: JSON.stringify(value), updatedAt: new Date() },
          });
      }
    });
  }

  return listPreferences(userId);
}

/**
 * Puts one preference back to its default by deleting the row rather than writing the default into it —
 * which is what keeps a default changeable in code later without a data migration hunting for rows that
 * happen to equal the old one (the same reasoning as `resetSetting`).
 */
export async function resetPreference(userId: string, key: PreferenceKey): Promise<PreferenceView[]> {
  await db
    .delete(userPreferences)
    .where(and(eq(userPreferences.userId, userId), eq(userPreferences.key, key)));
  return listPreferences(userId);
}

/**
 * Drops any `defaultSpace` preference pointing at spaces that are going away.
 *
 * Called from `deleteSpace` (src/services/spaces.ts). `listPreferences` already refuses to hand back an id
 * that has stopped being one of the member's spaces, so this is tidiness rather than correctness — but a row
 * that silently means nothing is the kind of thing that stays true until somebody reuses the column, and the
 * cleanup is one statement at the exact moment the fact changes.
 *
 * Matched on the value rather than scoped to a member on purpose: a space id is a globally unique uuid
 * (§4), so the row that names it can only ever be its owner's. Taking a `userId` here would suggest the id
 * alone were ambiguous, which it is not.
 */
export async function clearDefaultSpacePreference(spaceIds: string[]): Promise<void> {
  if (spaceIds.length === 0) return;
  const encoded = spaceIds.map((id) => JSON.stringify(id));
  await db
    .delete(userPreferences)
    .where(and(eq(userPreferences.key, 'defaultSpace'), inArray(userPreferences.value, encoded)));
}
