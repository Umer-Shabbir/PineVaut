// DTOs for /api/me/preferences (ARCHITECTURE.md §8, DESIGN.md §4.10), plus the *resolved* shape the app
// actually renders from.
//
// Defined here independently of the backend's own types — the two projects share no code and the only
// contract between them is the HTTP API (golden rule §2 #10). Kept in step with
// `backend/src/services/preferenceRegistry.ts` by hand, exactly as `types/settings.ts` is kept in step with
// the settings registry.
//
// **Two shapes rather than one, and the distinction is load-bearing.** `Preference` is what the *screen*
// needs: a value, its label, its help, whether it is at its default — every field the server sends, rendered
// generically so a preference added on the backend appears here with the right control and no frontend
// change (the same property `types/settings.ts` has). `ResolvedPreferences` is what every *other* part of the
// app needs: a plain, fully-populated, strongly-typed record with no nulls and no metadata, so a component
// asking "table or grid?" gets an answer it can switch on rather than an array it has to search.

export type PreferenceGroup =
  | 'appearance'
  | 'browser'
  | 'formats'
  | 'confirmations'
  | 'offline'
  | 'notifications'
  | 'accessibility';

export interface PreferenceChoice {
  value: string;
  label: string;
}

export interface Preference {
  key: string;
  /** null only for `defaultSpace`, where it means "whichever space comes first". */
  value: string | null;
  /** No row on the server — sitting at the built-in default. Shown as a quiet pill, not a warning. */
  isDefault: boolean;
  label: string;
  /** One sentence saying what changing it does (DESIGN.md §6.5). */
  help: string;
  group: PreferenceGroup;
  /** `space` is rendered as a select over the member's own spaces; `choice` as a segmented control. */
  kind: 'choice' | 'space';
  /** Empty for `space`, whose options are the member's own and so are not knowable server-side. */
  choices: PreferenceChoice[];
  default: string | null;
}

export interface PreferenceGroupCopy {
  title: string;
  intro: string;
}

export interface PreferencesResponse {
  preferences: Preference[];
  groups: Record<PreferenceGroup, PreferenceGroupCopy>;
}

/** The order the cards appear in, top to bottom — what a member is most likely to have come here for. */
export const PREFERENCE_GROUP_ORDER: PreferenceGroup[] = [
  'appearance',
  'browser',
  'formats',
  'confirmations',
  'notifications',
  'offline',
  'accessibility',
];

// ── The resolved shape ──────────────────────────────────────────────────────

/**
 * `system` follows the device's own light/dark setting, and is a *stored choice* rather than an inference.
 *
 * DESIGN.md §6.2 argues — still correctly — that a member on a dark-preferring OS should land in light rather
 * than be inferred into the secondary theme before expressing any opinion. That argument is about inference:
 * somebody who has explicitly asked to follow their device *has* expressed the opinion. Which is why this is
 * resolved in `lib/theme.ts` from `matchMedia` and not from a `@media (prefers-color-scheme: dark)` block —
 * `tokens.css` still carries none, and `tokens.test.ts` still asserts that.
 */
export type ThemePreference = 'light' | 'dark' | 'system';

/** What `ThemePreference` resolves to once the device has been consulted. What `data-theme` carries. */
export type ResolvedTheme = 'light' | 'dark';

export type DensityPreference = 'comfortable' | 'compact';
export type ViewPreference = 'table' | 'grid';
export type SortFieldPreference = 'name' | 'sizeBytes' | 'modifiedAt';
export type SortDirectionPreference = 'asc' | 'desc';
export type ByteUnitsPreference = 'binary' | 'decimal';
export type TimestampPreference = 'relative' | 'absolute';
export type DateFormatPreference = 'dmy' | 'mdy' | 'iso';
export type OnOffPreference = 'on' | 'off';
export type NotifyPreference = 'toast' | 'quiet';
/** An override in both directions: `never` deliberately defeats what the device asks for. */
export type OverridePreference = 'system' | 'always' | 'never';

export interface ResolvedPreferences {
  theme: ThemePreference;
  density: DensityPreference;
  defaultView: ViewPreference;
  defaultSortField: SortFieldPreference;
  defaultSortDirection: SortDirectionPreference;
  /** null means "whichever space comes first", which is what the browser has always done. */
  defaultSpace: string | null;
  byteUnits: ByteUnitsPreference;
  timestamps: TimestampPreference;
  dateFormat: DateFormatPreference;
  confirmBeforeDelete: OnOffPreference;
  offlineMetadata: OnOffPreference;
  notifyUploadFinished: NotifyPreference;
  notifyUploadFailed: NotifyPreference;
  notifyNearQuota: OnOffPreference;
  reducedMotion: OverridePreference;
  highContrast: OverridePreference;
}

/**
 * What a member holds before anything is loaded, and what the app falls back to if it never loads.
 *
 * These have to equal the backend registry's defaults (`backend/src/services/preferenceRegistry.ts`) — two
 * declarations of one set of numbers is the cost of the two projects sharing no code (golden rule §2 #10),
 * and the mitigation is the same as everywhere else: they are stated once per side and checked by hand. A
 * disagreement is visible rather than silent, because the server's values arrive within a request of the app
 * opening and overwrite these.
 */
export const DEFAULT_PREFERENCES: ResolvedPreferences = {
  theme: 'light',
  density: 'comfortable',
  defaultView: 'table',
  defaultSortField: 'name',
  defaultSortDirection: 'asc',
  defaultSpace: null,
  byteUnits: 'binary',
  timestamps: 'relative',
  dateFormat: 'dmy',
  confirmBeforeDelete: 'on',
  offlineMetadata: 'on',
  notifyUploadFinished: 'quiet',
  notifyUploadFailed: 'toast',
  notifyNearQuota: 'on',
  reducedMotion: 'system',
  highContrast: 'system',
};

/**
 * Folds the server's list into the resolved record, keeping the built-in default for anything missing or
 * unrecognised.
 *
 * The "unrecognised" half is what makes this safe rather than merely convenient: a value this build has never
 * heard of — a choice added server-side, a hand-edited row that slipped the server's own check — must not
 * reach a `switch` that has no case for it. Falling back to the documented default is the same fail-safe rule
 * the backend registry applies one layer down (AGENTS.md §12).
 */
export function resolvePreferences(list: Preference[]): ResolvedPreferences {
  const resolved: ResolvedPreferences = { ...DEFAULT_PREFERENCES };
  const known = new Set(Object.keys(DEFAULT_PREFERENCES));

  for (const preference of list) {
    if (!known.has(preference.key)) continue;
    const key = preference.key as keyof ResolvedPreferences;
    if (key === 'defaultSpace') {
      resolved.defaultSpace = preference.value;
      continue;
    }
    // Every other preference is one of a named set, and the server sent that set — so the set it sent is
    // what this checks against, rather than a second copy of the choices written out here.
    if (preference.value !== null && preference.choices.some((choice) => choice.value === preference.value)) {
      // Narrowed by the check above: the value is one of this preference's own choices, which for every key
      // but `defaultSpace` is exactly its union type.
      (resolved[key] as string) = preference.value;
    }
  }

  return resolved;
}
