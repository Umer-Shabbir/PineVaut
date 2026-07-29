// How every figure, size and date in the app is written (DESIGN.md §4.10 "Sizes and dates").
//
// **These read the member's preferences from a module store rather than taking them as arguments**, and that
// is a deliberate trade with a specific alternative in mind. `formatBytes(n)` is called from about ninety
// places across two dozen files; a hook or an extra parameter would mean touching every one of them, and the
// failure mode of *missing* one would be silent — a size still rendering in the old units looks exactly like a
// working screen. Reading the current preferences here means every existing call site honours the member's
// choice with no chance of one being overlooked. The store is only ever written from an event, never during a
// render (`lib/preferencesStore.ts`), and the component that subscribes sits above every page, so a change
// re-renders the tree that reads these.
//
// The pure functions are exported alongside, taking their options explicitly, so the behaviour is testable
// without a store and so a caller that genuinely needs a specific format can ask for one.
import { currentPreferences } from '@/lib/preferencesStore';
import type { ByteUnitsPreference, DateFormatPreference, TimestampPreference } from '@/types/preferences';

/**
 * **The bug this fixes, stated outright because it was wrong in a way that looked right.**
 *
 * This module divided by 1024 and labelled the result `KB` / `MB` / `GB`. That is neither convention: 1024
 * bytes is a KiB, and a KB is 1000 bytes. So every size in the app was a binary figure wearing a decimal
 * label — a 5 GiB allowance displayed as "5.0 GB", which is off by 7.4% from what those letters mean and
 * grows to 10% at the terabyte step.
 *
 * Both are now offered and both are honest: `binary` divides by 1024 and says KiB, which is what PineVault
 * actually measures in throughout these docs; `decimal` divides by 1000 and says KB, which is what a hard
 * drive's box says.
 */
const BINARY_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;
const DECIMAL_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export interface ByteFormatOptions {
  units?: ByteUnitsPreference;
  fractionDigits?: number;
}

export function formatBytesWith(bytes: number, options: ByteFormatOptions = {}): string {
  const units = options.units ?? 'binary';
  const fractionDigits = options.fractionDigits ?? 1;
  const scale = units === 'binary' ? 1024 : 1000;
  const names = units === 'binary' ? BINARY_UNITS : DECIMAL_UNITS;

  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(scale)), names.length - 1);
  const value = bytes / scale ** exponent;
  // Bytes are whole things; a "512.0 B" is noise. Every larger unit gets a decimal.
  const digits = exponent === 0 ? 0 : fractionDigits;
  return `${value.toFixed(digits)} ${names[exponent]}`;
}

export function formatBytes(bytes: number, fractionDigits = 1): string {
  return formatBytesWith(bytes, { units: currentPreferences().byteUnits, fractionDigits });
}

/**
 * A date, in the member's chosen shape.
 *
 * Explicit formats rather than the browser's locale default, because the locale default is not a *choice* — a
 * household on one machine gets one answer and cannot change it, and `en-GB` was hard-coded here for exactly
 * that reason. `iso` is offered because it is the one format nobody can misread: `03/05` is two different days
 * depending on who is looking.
 */
export function formatDateWith(iso: string, format: DateFormatPreference = 'dmy'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (format === 'iso') {
    // Local rather than UTC, so a file changed late in the evening does not carry tomorrow's date. Built by
    // hand rather than from `toISOString`, which is always UTC.
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }
  return date.toLocaleDateString(format === 'mdy' ? 'en-US' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDate(iso: string): string {
  return formatDateWith(iso, currentPreferences().dateFormat);
}

export interface TimeFormatOptions {
  timestamps?: TimestampPreference;
  dateFormat?: DateFormatPreference;
  /** Injectable so the relative wording is testable without waiting for the clock. */
  now?: number;
}

/**
 * "2 hours ago", or a date.
 *
 * `absolute` is not merely the fallback branch made permanent — a member who has asked for exact times gets a
 * time as well as a date, because "yesterday" and "yesterday at 23:58" answer different questions and the
 * whole reason to prefer exact is wanting the second one.
 */
export function formatRelativeTimeWith(iso: string, options: TimeFormatOptions = {}): string {
  const dateFormat = options.dateFormat ?? 'dmy';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  if (options.timestamps === 'absolute') {
    const time = date.toLocaleTimeString(dateFormat === 'mdy' ? 'en-US' : 'en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${formatDateWith(iso, dateFormat)}, ${time}`;
  }

  const diffMs = (options.now ?? Date.now()) - date.getTime();
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr${diffHr === 1 ? '' : 's'} ago`;
  return formatDateWith(iso, dateFormat);
}

export function formatRelativeTime(iso: string): string {
  const preferences = currentPreferences();
  return formatRelativeTimeWith(iso, {
    timestamps: preferences.timestamps,
    dateFormat: preferences.dateFormat,
  });
}

/**
 * A file's "last changed", which is the one timestamp the member's `relative`/`absolute` choice is really
 * about — a table column full of dates.
 *
 * Distinct from `formatDate` so the tables can honour the choice while the places that genuinely mean *a
 * date* — a trash purge deadline, a session expiry — keep giving one. "This expires 2 hours ago" would be
 * absurd; "changed 2 hours ago" is what somebody wants.
 */
export function formatTimestamp(iso: string): string {
  return formatRelativeTime(iso);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
