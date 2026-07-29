/**
 * DESIGN.md §6.6: "Meet WCAG AA contrast in both light and dark modes." That is a hard requirement,
 * so it is a test rather than a promise — this file parses `tokens.css` itself and asserts the ratio
 * of every foreground/background pair a component can actually produce.
 *
 * It reads the CSS instead of duplicating the hex values, so the test cannot drift from the palette:
 * changing a token either keeps this passing or fails here, which is the point.
 *
 * Two thresholds, from WCAG 2.1:
 *   4.5:1  SC 1.4.3 — normal-size text, and any icon carrying meaning.
 *   3.0:1  SC 1.4.11 — the boundary of an interactive component, and a focus indicator.
 * Purely decorative lines (`--border` on a card edge, a table rule) are not UI components and have
 * no floor; that is why `--border` and `--border-strong` are separate tokens (see tokens.css).
 */
/// <reference types="node" />
// The reference is required, not decorative: TypeScript 6 does not pick `@types/node` up
// automatically in this project, and it is wanted for this one file rather than the whole program —
// app code has no business reaching for `fs` or `process`, so declaring it here keeps those globals
// out of everywhere else. (A `types` array in tsconfig.json would work too, but it switches off
// automatic inclusion for `@types/react` at the same time.)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Read off disk, resolved from the project root that vitest runs in. Not `import.meta.url` (these
// tests run in jsdom, where that is an http URL readFileSync cannot open) and not `?raw` (vitest
// stubs CSS imports to an empty string unless `test.css` is enabled, which would silently turn
// every assertion below into a pass against nothing).
const TOKENS_PATH = resolve(process.cwd(), 'src/styles/tokens.css');
const css = readFileSync(TOKENS_PATH, 'utf8');
// Comments explain the rules below, including by naming the at-rule that is deliberately absent, so
// a structural assertion has to look at declarations only or it matches the prose about itself.
const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Pull the custom properties out of one selector's block. */
function readBlock(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start === -1) throw new Error(`tokens.css has no ${selector} block`);
  const open = css.indexOf('{', start);
  const end = css.indexOf('\n}', open);
  const body = css.slice(open, end);
  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[name] = value.trim();
  }
  return out;
}

const lightBlock = readBlock(':root {');
const darkBlock = readBlock(":root[data-theme='dark'] {");
// The two higher-contrast palettes (DESIGN.md §4.10). Each overrides rather than restating, so each is
// layered on the palette it modifies — which is also how the browser resolves them.
const lightContrastBlock = readBlock(":root[data-contrast='high']");
const darkContrastBlock = readBlock(":root[data-theme='dark'][data-contrast='high']");
// Dark overrides light rather than restating it, which is why it is layered on here too.
const light = lightBlock;
const dark = { ...lightBlock, ...darkBlock };
const lightContrast = { ...lightBlock, ...lightContrastBlock };
const darkContrast = { ...lightBlock, ...darkBlock, ...darkContrastBlock };

function srgbToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(hex: string): number {
  const h = hex.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`not an opaque hex colour: ${hex}`);
  return (
    0.2126 * srgbToLinear(parseInt(h.slice(0, 2), 16)) +
    0.7152 * srgbToLinear(parseInt(h.slice(2, 4), 16)) +
    0.0722 * srgbToLinear(parseInt(h.slice(4, 6), 16))
  );
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** [foreground token, background token, minimum ratio, what a user would be looking at] */
type Pair = [string, string, number, string];

const PAIRS: Pair[] = [
  // Body copy, on every surface it can land on. `--raised` and `--sunken` are the hard cases:
  // a hovered row and a meter track are darker than the card they sit on in light mode.
  ['text', 'bg', 4.5, 'body text on the page'],
  ['text', 'surface', 4.5, 'body text on a card'],
  ['text', 'raised', 4.5, 'body text on a hovered row'],
  ['text', 'sunken', 4.5, 'body text on a sunken fill'],
  ['text-secondary', 'bg', 4.5, 'secondary text on the page'],
  ['text-secondary', 'surface', 4.5, 'secondary text on a card'],
  ['text-secondary', 'raised', 4.5, 'secondary text on a hovered row'],
  ['text-secondary', 'sunken', 4.5, 'secondary text on a sunken fill'],
  ['text-muted', 'bg', 4.5, 'muted text on the page'],
  ['text-muted', 'surface', 4.5, 'muted text on a card'],
  ['text-muted', 'raised', 4.5, 'muted text on a hovered row'],
  ['text-muted', 'sunken', 4.5, 'muted text on a sunken fill'],

  // The accent as text: links, the sort indicator, an active nav item.
  ['accent', 'bg', 4.5, 'a link on the page'],
  ['accent', 'surface', 4.5, 'a link on a card'],
  ['accent', 'raised', 4.5, 'a link on a hovered row'],
  ['accent', 'accent-tint', 4.5, 'accent text on its own tint (active nav, selected space)'],

  // The accent and danger as a *fill*, with a label on top. `--accent-on` exists for exactly this:
  // a hard-coded white label is 1.9:1 against the dark theme's bright accent.
  ['accent-on', 'accent', 4.5, 'primary button label'],
  ['accent-on', 'accent-hover', 4.5, 'primary button label, hovered'],
  ['accent-on', 'accent-pressed', 4.5, 'primary button label, pressed'],
  ['danger-on', 'danger', 4.5, 'destructive button label'],

  // Status pills and inline status text (DESIGN.md §6.4 "Status pill", "Quota bar").
  ['success', 'surface', 4.5, 'success text on a card'],
  ['success', 'success-tint', 4.5, 'success pill label'],
  ['warning', 'surface', 4.5, 'warning text on a card'],
  ['warning', 'warning-tint', 4.5, 'warning pill label'],
  ['danger', 'surface', 4.5, 'danger text on a card'],
  ['danger', 'danger-tint', 4.5, 'danger pill label'],
  ['info', 'surface', 4.5, 'info text on a card'],
  ['info', 'info-tint', 4.5, 'info pill label'],

  // SC 1.4.11 — the boundary of something you can interact with, and the focus indicator.
  ['border-strong', 'surface', 3.0, 'an input border on a card'],
  ['border-strong', 'bg', 3.0, 'an input border on the page'],
  ['border-strong', 'raised', 3.0, 'a control border on a raised fill'],
  ['accent', 'surface', 3.0, 'the focus ring against a card'],
  ['accent', 'bg', 3.0, 'the focus ring against the page'],
  ['danger', 'surface', 3.0, 'the error focus ring against a card'],
];

describe.each([
  ['light', light],
  ['dark', dark],
  // The higher-contrast palettes are held to the same floor rather than a lower one. They exist to exceed
  // AA, so failing it would be the one outcome that makes the feature worse than not having it.
  ['light high-contrast', lightContrast],
  ['dark high-contrast', darkContrast],
])('%s theme meets WCAG AA (DESIGN.md §6.6)', (_mode, tokens) => {
  it.each(PAIRS)('--%s on --%s is at least %s:1 — %s', (fg, bg, min, what) => {
    const fgValue = tokens[fg];
    const bgValue = tokens[bg];
    expect(fgValue, `tokens.css defines --${fg}`).toBeTruthy();
    expect(bgValue, `tokens.css defines --${bg}`).toBeTruthy();
    const ratio = contrast(fgValue, bgValue);
    expect(
      ratio,
      `--${fg} (${fgValue}) on --${bg} (${bgValue}) is ${ratio.toFixed(2)}:1, needs ${min}:1 — ${what}`
    ).toBeGreaterThanOrEqual(min);
  });
});

describe('the token system stays internally consistent', () => {
  it('defines every token the dark theme overrides', () => {
    // A token that appears only under [data-theme='dark'] would be undefined in light mode, which
    // fails silently as an unstyled property rather than loudly.
    const orphans = Object.keys(darkBlock).filter((name) => !(name in lightBlock));
    expect(orphans, `only in the dark block: ${orphans.join(', ')}`).toEqual([]);
  });

  it('carries no prefers-color-scheme block, so dark stays opt-in', () => {
    // DESIGN.md §6.2: light is the default for everyone; dark is reached by the toggle, which
    // writes data-theme (src/lib/theme.ts). A media query here would silently override that.
    expect(declarations).not.toContain('prefers-color-scheme');
  });

  it('carries no prefers-contrast block either, so higher contrast stays a stored choice', () => {
    // Same rule as the theme, one attribute along (DESIGN.md §4.10). `system` resolves the query in
    // src/lib/theme.ts, which is what lets `never` mean never — a media block here would keep winning and
    // that half of the override would silently do nothing.
    expect(declarations).not.toContain('prefers-contrast');
  });

  it('hands reduced motion to the member as soon as data-motion exists', () => {
    // The baseline media query has to be scoped, or "never reduce motion" cannot be honoured on a device
    // that asks for reduce. This asserts the `:not()` rather than the comment about it.
    expect(declarations).toContain(':root:not([data-motion])');
    expect(declarations).toContain(":root[data-motion='reduced']");
  });

  it.each([
    ['light', lightBlock, lightContrast],
    ['dark', dark, darkContrast],
  ])('makes %s genuinely higher contrast rather than merely different', (_mode, baseTokens, contrastTokens) => {
    // The claim the mode makes, as a test. A "higher contrast" palette that shuffled greys around would pass
    // every AA assertion above and still be a lie to the member who switched it on.
    const watched: [string, string][] = [
      ['text', 'surface'],
      ['text-secondary', 'surface'],
      ['text-muted', 'surface'],
      ['text-muted', 'sunken'],
      ['accent', 'surface'],
      ['border-strong', 'surface'],
      // Decorative by 1.4.11's reckoning and still the thing that goes first at this end of the scale: a
      // table whose row rules cannot be seen is what somebody turning this on is complaining about.
      ['border', 'surface'],
    ];
    for (const [fg, bg] of watched) {
      const before = contrast(baseTokens[fg], baseTokens[bg]);
      const after = contrast(contrastTokens[fg], contrastTokens[bg]);
      expect(
        after,
        `--${fg} on --${bg} is ${after.toFixed(2)}:1 in high contrast, which is not more than ${before.toFixed(2)}:1`,
      ).toBeGreaterThan(before);
    }
  });

  it('overrides every colour token in dark mode, so none leaks from the light palette', () => {
    // A surface, ink, line or semantic colour left un-overridden would render a light value on a
    // dark background — the failure the contrast pairs above can only catch if the token is listed.
    const colourish = Object.keys(lightBlock).filter((name) =>
      /^(bg|surface|raised|sunken|text|text-secondary|text-muted|border|border-strong|accent|accent-hover|accent-pressed|accent-tint|accent-tint-border|accent-on|success|success-tint|warning|warning-tint|danger|danger-tint|danger-on|info|info-tint|scrim|overlay-subtle)$/.test(
        name
      )
    );
    const missing = colourish.filter((name) => !(name in darkBlock));
    expect(missing, `not overridden for dark: ${missing.join(', ')}`).toEqual([]);
  });
});
