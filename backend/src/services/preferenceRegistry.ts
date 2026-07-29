// The member-preference **registry** — what a preference is, what it may hold, and what it defaults to
// (ARCHITECTURE.md §4 `user_preferences`, §11; DESIGN.md §4.10).
//
// Separate from `services/preferences.ts`, which does the reading and writing, and the split is not
// cosmetic: this module imports **no database**, so the rules that decide whether a value is acceptable can
// be tested without a Postgres branch (`preferenceRegistry.test.ts` runs anywhere;
// `preferences.test.ts` needs `TEST_DATABASE_URL` like every other service test — ARCHITECTURE.md §9
// "Running the tests"). The safety properties this layer holds are exactly the ones in the pure half, so
// they are the ones that must stay runnable.
//
// **Why any of this is not `services/settings.ts`.** That module is household-wide policy: how many copies a
// file gets, how long the trash keeps things, how fast a password can be guessed at. It is admin-only, one
// value for everybody, and a member changing any of it is not something this product has a concept for
// (ARCHITECTURE.md §11). This is the opposite in every one of those respects — one value *per member*,
// readable and writable only by the member it belongs to, and about nothing but how they are shown their own
// files. Nothing here affects anybody else, which is what makes it member-facing at all.
//
// No secret is ever a preference, for the same reason no secret is ever a setting (AGENTS.md §2 #6). What
// lives here is how one person likes to be shown their own files.

/** Which card on the Preferences screen this appears under (`frontend/src/pages/Preferences.tsx`). */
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

export interface PreferenceDefinition {
  group: PreferenceGroup;
  label: string;
  /** One sentence saying what changing it does, in the same plain language as everything else. */
  help: string;
  /**
   * `choice` — one of a fixed, named set, rendered as a segmented control.
   * `space` — one of the member's own spaces (§4 `spaces`), or `null` for "whichever comes first".
   */
  kind: 'choice' | 'space';
  /** Empty for `space`, whose options are the member's own and therefore not knowable here. */
  choices: readonly PreferenceChoice[];
  default: string | null;
}

/**
 * The group headings, and the one line each card opens with.
 *
 * Screens.md Screen 18 asks for exactly this on the admin's settings screen — "each card opens with one
 * line saying what the whole group is for, so a field's own help can stay one sentence about that field" —
 * and the same shape is what keeps this screen from reading as a list of switches.
 */
export const PREFERENCE_GROUPS = {
  appearance: {
    title: 'Appearance',
    intro: 'How PineVault looks on this account, wherever you sign in.',
  },
  browser: {
    title: 'File browser',
    intro: 'What you want to be looking at when you open your files.',
  },
  formats: {
    title: 'Sizes and dates',
    intro: 'How figures are written. Nothing here changes a file — only how it is described.',
  },
  confirmations: {
    title: 'Confirmations',
    intro: 'Which actions stop to ask you first.',
  },
  offline: {
    title: 'Offline data',
    intro:
      'PineVault keeps a little on each device so it opens without a connection. Your files themselves are never kept here.',
  },
  notifications: {
    title: 'Notifications',
    intro:
      'What interrupts you while you work. Everything is still recorded in the activity panel either way — this is only about the pop-up.',
  },
  accessibility: {
    title: 'Motion and contrast',
    intro: 'These follow your device unless you say otherwise here.',
  },
} as const satisfies Record<PreferenceGroup, { title: string; intro: string }>;

const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

/**
 * Every preference a member has, and the only place the defaults live.
 *
 * **Every default is what the app did before this screen existed**, which is the same rule the settings
 * registry holds itself to (ARCHITECTURE.md §11) and for the same reason: nobody's app should change
 * underneath them because a preference was added. The two places that rule is deliberately broken are
 * `notifyUploadFailed` and `highContrast`, and both say why on the entry.
 */
export const PREFERENCE_DEFINITIONS = {
  /**
   * **The third option is the whole point of touching this** (DESIGN.md §6.2).
   *
   * The theme was a binary toggle, and §6.2 argues — still correctly — that a member on a dark-preferring
   * OS should land in light rather than being *inferred* into the secondary theme before expressing any
   * opinion. That argument is about inference, not about the outcome: a member who explicitly asks to
   * follow their device has expressed the opinion, so honouring it is the same decision rather than a
   * reversal of it. Which is why this is a stored value of `system` and not a
   * `@media (prefers-color-scheme: dark)` block — the CSS still carries none, `tokens.test.ts` still
   * asserts that, and the resolution happens in `frontend/src/lib/theme.ts` where a member's choice is in
   * scope and can be told apart from a guess.
   */
  theme: {
    group: 'appearance',
    label: 'Theme',
    help: 'Light is what PineVault is designed around. Dark is fully designed too. Matching your device follows its light and dark setting as it changes.',
    kind: 'choice',
    choices: [
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
      { value: 'system', label: 'Match my device' },
    ],
    default: 'light',
  },

  /**
   * Row height in the file list. `comfortable` is the 44px row Screens.md Screen 5 specifies and calls
   * dense already; `compact` is for somebody whose folders are long enough that it isn't.
   */
  density: {
    group: 'appearance',
    label: 'Row height',
    help: 'How much room each file gets in the list. Compact fits about a third more rows on a screen.',
    kind: 'choice',
    choices: [
      { value: 'comfortable', label: 'Comfortable' },
      { value: 'compact', label: 'Compact' },
    ],
    default: 'comfortable',
  },

  /**
   * Table or grid (DESIGN.md §4.10, §6.4 "File grid").
   *
   * Both are type icons and never thumbnails, which is unchanged and not an omission: Screens.md Screen 5's
   * "never show a preview or thumbnail of file contents" still stands, because a thumbnail means decrypting
   * every file in a folder to draw one screen (§8, and the note in Screens.md "Before you start").
   */
  defaultView: {
    group: 'browser',
    label: 'Open folders as',
    help: 'Which layout a folder opens in. You can still switch between them from the toolbar at any time.',
    kind: 'choice',
    choices: [
      { value: 'table', label: 'Table' },
      { value: 'grid', label: 'Grid' },
    ],
    default: 'table',
  },

  defaultSortField: {
    group: 'browser',
    label: 'Sort by',
    help: 'Which column a folder is sorted on when it opens. Folders always come above files, whichever you pick.',
    kind: 'choice',
    choices: [
      { value: 'name', label: 'Name' },
      { value: 'sizeBytes', label: 'Size' },
      { value: 'modifiedAt', label: 'Last changed' },
    ],
    default: 'name',
  },

  defaultSortDirection: {
    group: 'browser',
    label: 'Sort direction',
    help: 'Which end of that order comes first — A to Z and oldest first, or the reverse.',
    kind: 'choice',
    choices: [
      { value: 'asc', label: 'Ascending' },
      { value: 'desc', label: 'Descending' },
    ],
    default: 'asc',
  },

  /**
   * **The one preference whose value is a reference** (§4 `spaces`), so it is the one that needs
   * authorizing rather than only validating — see property 3 in this file's header. `null` means "the
   * first space", which is what the browser has always done and stays true as spaces are created, renamed
   * and deleted.
   */
  defaultSpace: {
    group: 'browser',
    label: 'Open in',
    help: 'Which of your spaces the file browser starts in. If that space is deleted it goes back to your first one.',
    kind: 'space',
    choices: [],
    default: null,
  },

  /**
   * **Binary or decimal** — the units question the docs answer one way and most people the other.
   *
   * These docs are binary throughout: a 5 GiB allowance, an 8 MiB piece size, `1024 ** 3` in every
   * constant. Members mostly are not, because a hard drive's box says GB. `binary` is the default because
   * it is what the numbers in this system actually are, and `decimal` divides by 1000 and says so, rather
   * than the thing the frontend used to do — divide by 1024 and *label it* GB, which is neither.
   */
  byteUnits: {
    group: 'formats',
    label: 'File sizes in',
    help: 'Binary units (KiB, MiB, GiB) are what PineVault measures in, so a figure here matches your allowance exactly. Decimal units (KB, MB, GB) are what a hard drive or a phone usually says.',
    kind: 'choice',
    choices: [
      { value: 'binary', label: 'GiB — binary' },
      { value: 'decimal', label: 'GB — decimal' },
    ],
    default: 'binary',
  },

  timestamps: {
    group: 'formats',
    label: 'Times shown as',
    help: 'Relative reads "2 hours ago" for anything recent and falls back to a date. Exact always gives the date.',
    kind: 'choice',
    choices: [
      { value: 'relative', label: 'Relative' },
      { value: 'absolute', label: 'Exact' },
    ],
    default: 'relative',
  },

  dateFormat: {
    group: 'formats',
    label: 'Date format',
    help: 'How a date is written wherever one is shown.',
    kind: 'choice',
    choices: [
      { value: 'dmy', label: '5 Mar 2026' },
      { value: 'mdy', label: 'Mar 5, 2026' },
      { value: 'iso', label: '2026-03-05' },
    ],
    default: 'dmy',
  },

  /**
   * **Turning this off is safe because the trash exists, and only because of that** (DESIGN.md §4.6, §5).
   *
   * §5 asks destructive actions to confirm and explain — and then §4.6 strengthened it, on the grounds that
   * "a confirmation asks you to be sure, where a trash lets you be wrong, and only one of those survives a
   * mis-click". This preference takes that sentence at its word: the confirmation is now the weaker of the
   * two safeguards, and a member who deletes a lot may reasonably decline the one that costs a click every
   * time while keeping the one that actually recovers the file.
   *
   * It governs **only the reversible act**. Deleting for good from the trash, and emptying the trash, always
   * ask — those are the irreversible ones (§4.6 #5), and a preference that could switch off the last warning
   * in front of them is exactly the shape of thing ARCHITECTURE.md §11 refuses for `replicaCount`.
   */
  confirmBeforeDelete: {
    group: 'confirmations',
    label: 'Ask before deleting',
    help: 'Deleting a file or folder stops to confirm first. Off sends it straight to Trash, where you can still restore it. Deleting for good always asks, whichever this is set to.',
    kind: 'choice',
    choices: ON_OFF,
    default: 'on',
  },

  /**
   * **The member's own copy of the switch ARCHITECTURE.md §2 describes at length.**
   *
   * That section goes to real lengths about what is cached on a device and when it is cleared, and the
   * reasoning is about a browser a household *shares*: cached metadata is keyed to the member and dropped on
   * sign-out precisely so the next person cannot read the last person's file names. All of that stays true
   * and none of it was ever visible to the person whose file names they are. Off means nothing is written at
   * all, and what is already there is cleared — at the cost that the app then opens to an error rather than
   * to a stale listing when there is no connection, which the help text says.
   */
  offlineMetadata: {
    group: 'offline',
    label: 'Keep file names on this device',
    help: 'Lets the app open and show your folders with no connection. It is kept for you alone and cleared when you sign out. Off means PineVault stores nothing between sessions and says it cannot reach the server instead.',
    kind: 'choice',
    choices: ON_OFF,
    default: 'on',
  },

  notifyUploadFinished: {
    group: 'notifications',
    label: 'An upload finishes',
    help: 'A finished upload is always visible in the tray and the activity panel. This is whether it also raises a toast.',
    kind: 'choice',
    choices: [
      { value: 'toast', label: 'Tell me' },
      { value: 'quiet', label: 'Stay quiet' },
    ],
    default: 'quiet',
  },

  /**
   * **The one default that is not what the app already did**, and the argument is the one
   * ARCHITECTURE.md §11 makes for `integrityDeepVerifyPerRun` defaulting to 2 rather than 0: shipping a
   * preference whose default leaves it doing nothing means shipping the row, the route and the control with
   * nothing ever using them. A failure is also the event a member most needs to know about — Screens.md
   * "Before you start" commits this product to in-app failure notices, and the tray's dot is a quiet form
   * of one that is easy to work past.
   */
  notifyUploadFailed: {
    group: 'notifications',
    label: 'An upload fails',
    help: 'A failed upload always leaves a row you can retry. This is whether it also raises a toast when it happens.',
    kind: 'choice',
    choices: [
      { value: 'toast', label: 'Tell me' },
      { value: 'quiet', label: 'Stay quiet' },
    ],
    default: 'toast',
  },

  /**
   * Fires at the same 85% the quota bar already turns amber at (`frontend/src/components/QuotaBar.tsx`),
   * rather than introducing a threshold of its own. One number, one meaning — a notification that arrived at
   * a different point from the bar changing colour would make two signals out of one fact.
   */
  notifyNearQuota: {
    group: 'notifications',
    label: 'You are near your allowance',
    help: 'A one-off note when your usage passes 85% of what you are allowed — the same point the allowance bar changes colour.',
    kind: 'choice',
    choices: ON_OFF,
    default: 'on',
  },

  /**
   * DESIGN.md §6.2 already has `prefers-reduced-motion` collapsing every animation globally, and that stays
   * as the baseline for anyone who has never opened this screen. What these two add is an *override* in both
   * directions: `always` for a member whose device does not carry the setting they want, and `never` for one
   * whose device says reduce and who would rather it didn't here.
   */
  reducedMotion: {
    group: 'accessibility',
    label: 'Reduce motion',
    help: 'PineVault animates very little, and follows your device by default. Always removes what is left; never keeps it even if your device asks for less.',
    kind: 'choice',
    choices: [
      { value: 'system', label: 'Match my device' },
      { value: 'always', label: 'Always' },
      { value: 'never', label: 'Never' },
    ],
    default: 'system',
  },

  /**
   * The second deliberate break from "the default is what the app already did", and a smaller one: nothing
   * here consulted `prefers-contrast` at all before this, so `system` is a new behaviour rather than the old
   * one. It is still the right default — an accessibility need a device already states should not have to be
   * stated twice, which is a different argument from §6.2's about theme, where the preference being
   * expressed is an aesthetic one.
   */
  highContrast: {
    group: 'accessibility',
    label: 'Higher contrast',
    help: 'Darkens text and strengthens every line and border. Both themes already meet WCAG AA; this goes beyond it.',
    kind: 'choice',
    choices: [
      { value: 'system', label: 'Match my device' },
      { value: 'always', label: 'Always' },
      { value: 'never', label: 'Never' },
    ],
    default: 'system',
  },
} as const satisfies Record<string, PreferenceDefinition>;

export type PreferenceKey = keyof typeof PREFERENCE_DEFINITIONS;

export const PREFERENCE_KEYS = Object.keys(PREFERENCE_DEFINITIONS) as PreferenceKey[];

export function isPreferenceKey(key: string): key is PreferenceKey {
  return Object.prototype.hasOwnProperty.call(PREFERENCE_DEFINITIONS, key);
}

/** The defaults as one map — what a member with no rows at all is holding. */
export function defaultPreferences(): Record<PreferenceKey, string | null> {
  return Object.fromEntries(
    PREFERENCE_KEYS.map((key) => [key, PREFERENCE_DEFINITIONS[key].default]),
  ) as Record<PreferenceKey, string | null>;
}

/**
 * Whether a value is one this preference can hold — the *shape* half of the check, with no database in it.
 *
 * Pure and exported so the same rule is testable without a Postgres branch, and so the route, the write and
 * the read all reach the identical answer. `space` is the exception it cannot settle: any string could be a
 * space id, and whether it is *this member's* space is an authorization question rather than a shape one
 * (see `resolveSpaceValue`).
 */
export function isAcceptableValue(key: PreferenceKey, value: unknown): value is string | null {
  const definition = PREFERENCE_DEFINITIONS[key];
  if (definition.kind === 'space') {
    if (value === null) return true;
    return typeof value === 'string' && value.length > 0 && value.length <= 64;
  }
  return typeof value === 'string' && definition.choices.some((choice) => choice.value === value);
}

/**
 * Reads a stored row, or `undefined` if it isn't usable.
 *
 * Unparseable and no-longer-a-valid-choice are both treated as **absent** rather than corrected, which is
 * the rule `settings.ts` states and the reason it gives applies unchanged: a row saying `cosy` quietly
 * behaving as `comfortable` leaves nothing to indicate the disagreement, where falling back to the
 * documented default at least behaves the way these docs say it does (AGENTS.md §12 "fail safe").
 *
 * Here rather than in the service so that "what a stored row means" and "what a write may contain" are one
 * decision in one file — two copies of that rule is how a read and a write come to disagree.
 */
export function parseStoredPreference(key: PreferenceKey, raw: string): string | null | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return isAcceptableValue(key, parsed) ? parsed : undefined;
}
