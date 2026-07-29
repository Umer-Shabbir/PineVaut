// Covers the member-preference **registry** (ARCHITECTURE.md §4 `user_preferences`, §11; DESIGN.md §4.10) —
// what a preference may hold, and what it falls back to when a stored value is unusable.
//
// This file imports no database on purpose, which is the reason `services/preferenceRegistry.ts` exists as a
// module separate from `services/preferences.ts`. Every other service test here is an integration test
// against a real Neon branch and needs `TEST_DATABASE_URL` (ARCHITECTURE.md §9 "Running the tests"); the
// safety properties of this layer are pure, so they should not be behind that.
//
// The two properties worth testing are not the happy path (AGENTS.md §12 "test the risky parts"):
//
//   1. **A bad value can never be accepted.** A row hand-edited in the database, or left behind by a choice
//      removed in a later release, must read back as the documented default rather than be handed to the
//      frontend — and a write of one must be refused, not corrected.
//   2. **The registry cannot describe itself incoherently.** A default that is not one of its own choices
//      renders as no segment selected, and every read of it disagrees with every write.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PREFERENCE_DEFINITIONS,
  PREFERENCE_GROUPS,
  PREFERENCE_KEYS,
  defaultPreferences,
  isAcceptableValue,
  isPreferenceKey,
  parseStoredPreference,
} from '@/services/preferenceRegistry';

describe('the registry itself (no database)', () => {
  it("every choice preference's default is one of its own choices", () => {
    // The failure this catches is quiet and total: a default that is not a choice renders as no segment
    // selected, and every read of it disagrees with every write.
    for (const key of PREFERENCE_KEYS) {
      const definition = PREFERENCE_DEFINITIONS[key];
      if (definition.kind !== 'choice') continue;
      expect(
        definition.choices.map((choice) => choice.value),
        `${key}'s default (${String(definition.default)}) has to be one of its choices`,
      ).toContain(definition.default);
    }
  });

  it('gives every preference a label and a one-sentence help', () => {
    // DESIGN.md §4.6: "a number with no consequence attached is not a control, it is a trap". The same is
    // true of a switch, and this screen renders the help off the registry rather than restating it.
    for (const key of PREFERENCE_KEYS) {
      const definition = PREFERENCE_DEFINITIONS[key];
      expect(definition.label.length, `${key} needs a label`).toBeGreaterThan(0);
      expect(definition.help.length, `${key} needs a help sentence`).toBeGreaterThan(20);
    }
  });

  it('accepts exactly the choices it offers, and nothing else', () => {
    expect(isAcceptableValue('theme', 'light')).toBe(true);
    expect(isAcceptableValue('theme', 'dark')).toBe(true);
    expect(isAcceptableValue('theme', 'system')).toBe(true);
    // The near-misses matter more than the nonsense: a value removed from the choices in a later release
    // is the realistic way a stored row goes stale.
    expect(isAcceptableValue('theme', 'System')).toBe(false);
    expect(isAcceptableValue('theme', 'auto')).toBe(false);
    expect(isAcceptableValue('theme', null)).toBe(false);
    expect(isAcceptableValue('theme', 1)).toBe(false);
    expect(isAcceptableValue('density', 'cosy')).toBe(false);
  });

  it('lets defaultSpace hold a space id or null, and nothing else', () => {
    // null is a *real value* here — it means "whichever space comes first" — so it has to be accepted
    // where every other preference refuses it.
    expect(isAcceptableValue('defaultSpace', null)).toBe(true);
    expect(isAcceptableValue('defaultSpace', randomUUID())).toBe(true);
    expect(isAcceptableValue('defaultSpace', '')).toBe(false);
    expect(isAcceptableValue('defaultSpace', 'x'.repeat(65))).toBe(false);
    expect(isAcceptableValue('defaultSpace', 42)).toBe(false);
  });

  it('does not recognise a key it has no entry for', () => {
    expect(isPreferenceKey('theme')).toBe(true);
    expect(isPreferenceKey('replicaCount')).toBe(false);
    expect(isPreferenceKey('__proto__')).toBe(false);
  });

  it('holds no preference whose name suggests a secret (AGENTS.md §2 #6)', () => {
    // The rule `settings.ts` states — no secret is ever a setting — restated one table down, where the rows
    // are per-member and therefore look more like a place to stash something personal.
    for (const key of PREFERENCE_KEYS) {
      expect(key).not.toMatch(/token|secret|key$|password|credential/i);
    }
  });

  it('defaults every preference the frontend will ask about', () => {
    const defaults = defaultPreferences();
    expect(Object.keys(defaults).sort()).toEqual([...PREFERENCE_KEYS].sort());
  });

  it('reads an unusable stored row back as absent rather than correcting it', () => {
    // `undefined` means "no usable value, use the default". Anything else here would be the registry
    // silently deciding what somebody meant (AGENTS.md §12 "fail safe").
    expect(parseStoredPreference('density', JSON.stringify('compact'))).toBe('compact');
    expect(parseStoredPreference('density', JSON.stringify('cosy'))).toBeUndefined();
    expect(parseStoredPreference('density', 'not json')).toBeUndefined();
    expect(parseStoredPreference('density', JSON.stringify(null))).toBeUndefined();
    // …except for the one preference where null is a real value.
    expect(parseStoredPreference('defaultSpace', JSON.stringify(null))).toBeNull();
  });

  it('puts every preference in a group that has copy for it', () => {
    // A preference whose group has no title renders in a card with no heading, which is the kind of thing
    // that looks deliberate for exactly as long as nobody reads it.
    for (const key of PREFERENCE_KEYS) {
      const group = PREFERENCE_DEFINITIONS[key].group;
      expect(PREFERENCE_GROUPS[group], `${key} is in group "${group}", which has no copy`).toBeTruthy();
      expect(PREFERENCE_GROUPS[group].intro.length).toBeGreaterThan(20);
    }
  });
});
