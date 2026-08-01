// Turning a setting's raw number into something an admin can read and type, and back
// (ARCHITECTURE.md §11, DESIGN.md §4.6).
//
// The registry stores every value in its own base unit — bytes, milliseconds, minutes, a plain count —
// because that is what the code consuming it needs. None of those are what a person types: nobody
// enters 86400000 for a day or 8388608 for 8 MiB. This is the one place that translation lives, so the
// field, the sentence under it and the default pill can never disagree about what a number means.
import { formatBytes } from '@/lib/format';
import type { SettingUnit } from '@/types/settings';

interface Scale {
  label: string;
  factor: number;
}

/** Largest first — {@link toEditable} takes the first that divides cleanly. */
const SCALES: Partial<Record<SettingUnit, Scale[]>> = {
  bytes: [
    { label: 'TB', factor: 1024 ** 4 },
    { label: 'GB', factor: 1024 ** 3 },
    { label: 'MB', factor: 1024 ** 2 },
    { label: 'KB', factor: 1024 },
    { label: 'bytes', factor: 1 },
  ],
  milliseconds: [
    { label: 'days', factor: 24 * 60 * 60 * 1000 },
    { label: 'hours', factor: 60 * 60 * 1000 },
    { label: 'minutes', factor: 60 * 1000 },
    { label: 'ms', factor: 1 },
  ],
  minutes: [
    { label: 'days', factor: 24 * 60 },
    { label: 'hours', factor: 60 },
    { label: 'minutes', factor: 1 },
  ],
};

export interface EditableValue {
  /** What goes in the number input. */
  amount: number;
  /** The scale it is in — also the label sitting beside the input. */
  scale: string;
}

function scalesFor(unit: SettingUnit): Scale[] {
  return SCALES[unit] ?? [];
}

function plainNoun(unit: SettingUnit, value: number): string {
  if (unit === 'days') return value === 1 ? 'day' : 'days';
  if (unit === 'percent') return '%';
  return '';
}

/**
 * Picks the largest scale that leaves a **whole** number.
 *
 * Whole rather than merely readable, deliberately: the field round-trips through {@link toBaseUnits}
 * on save, and a value displayed as "1.5 GB" would come back as a different count of bytes than went
 * out. A setting the admin never touched must not drift because it was rendered.
 */
export function toEditable(unit: SettingUnit, value: number): EditableValue {
  const scales = scalesFor(unit);
  if (scales.length === 0) return { amount: value, scale: plainNoun(unit, value) };

  for (const scale of scales) {
    if (value >= scale.factor && value % scale.factor === 0) {
      return { amount: value / scale.factor, scale: scale.label };
    }
  }
  const smallest = scales[scales.length - 1];
  return { amount: value / smallest.factor, scale: smallest.label };
}

/** Every scale this unit can be typed in — the options beside the number input. */
export function scaleOptions(unit: SettingUnit): string[] {
  return scalesFor(unit).map((s) => s.label);
}

/** The inverse: what was typed, in the scale it was shown in, back to the registry's base unit. */
export function toBaseUnits(amount: number, scale: string, unit: SettingUnit): number {
  const match = scalesFor(unit).find((s) => s.label === scale);
  return Math.round(match ? amount * match.factor : amount);
}

/**
 * The whole value as one phrase — for the sentence under a field, the default pill and the bounds.
 * Stating a bound the same way as the value is what makes "between 1 hour and 14 days" legible.
 */
export function describeValue(unit: SettingUnit, value: number): string {
  if (unit === 'bytes') return formatBytes(value, 0);
  if (unit === 'count') return String(value);
  // No scale to pick from (unlike bytes/ms/minutes) — a percentage is already in the one unit anybody
  // types it in, so this only needs the sign `scaleOptions`/`toEditable` have no scale to add.
  if (unit === 'percent') return `${value}%`;

  const { amount, scale } = toEditable(unit, value);
  // Trim the trailing 's' when the amount is exactly one — "1 days" is the sort of small wrongness
  // that makes a careful interface look careless.
  const noun = amount === 1 && scale.endsWith('s') ? scale.slice(0, -1) : scale;
  return `${amount} ${noun}`.trim();
}
