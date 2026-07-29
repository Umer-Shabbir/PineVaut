// Covers the formatters (DESIGN.md §4.10 "Sizes and dates"), which are what the units, timestamp and
// date-format preferences actually *do*.
//
// The pure `…With` functions are what is tested rather than the store-reading wrappers, because the rule being
// asserted is about arithmetic and wording, not about plumbing. The one thing worth pinning about the wrappers
// is that they read the store at all, which the store's own test covers.
//
// The reason this file exists at all is the bug in the first describe below: this module divided by 1024 and
// labelled the result `GB`, and no test caught it because every assertion in the suite had been written against
// the same wrong function.
import { describe, expect, it } from 'vitest';
import { formatBytesWith, formatDateWith, formatRelativeTimeWith, initials } from '@/lib/format';

const KIB = 1024;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe('file sizes', () => {
  it('divides by 1024 and says so, in binary', () => {
    expect(formatBytesWith(KIB, { units: 'binary' })).toBe('1.0 KiB');
    expect(formatBytesWith(MIB, { units: 'binary' })).toBe('1.0 MiB');
    expect(formatBytesWith(5 * GIB, { units: 'binary' })).toBe('5.0 GiB');
  });

  it('divides by 1000 and says so, in decimal', () => {
    expect(formatBytesWith(1000, { units: 'decimal' })).toBe('1.0 KB');
    expect(formatBytesWith(1_000_000, { units: 'decimal' })).toBe('1.0 MB');
  });

  it('never labels a binary figure with a decimal unit again', () => {
    // The bug, as a test. 5 GiB is 5.37 GB, so the old output ("5.0 GB" for 1024³ × 5) was wrong by 7.4% —
    // and it was wrong in the one place a member checks their allowance against a number the admin set.
    expect(formatBytesWith(5 * GIB, { units: 'binary' })).not.toContain(' GB');
    expect(formatBytesWith(5 * GIB, { units: 'decimal' })).toBe('5.4 GB');
  });

  it('gives bytes no decimal, because a byte is a whole thing', () => {
    expect(formatBytesWith(512, { units: 'binary' })).toBe('512 B');
    expect(formatBytesWith(512, { units: 'decimal' })).toBe('512 B');
  });

  it('reads nothing, negative and nonsense as 0 B rather than as NaN', () => {
    // These reach it for real: a folder has a null size, and `sizeBytes ?? 0` is what the callers pass.
    expect(formatBytesWith(0)).toBe('0 B');
    expect(formatBytesWith(-1)).toBe('0 B');
    expect(formatBytesWith(Number.NaN)).toBe('0 B');
    expect(formatBytesWith(Number.POSITIVE_INFINITY)).toBe('0 B');
  });

  it('stops at the largest unit it has rather than inventing one', () => {
    // 4 PiB, which is past the top of the ramp. It clamps to TiB and reports a large number of them rather
    // than indexing off the end of the array and rendering "4.0 undefined".
    expect(formatBytesWith(4096 * 1024 * GIB, { units: 'binary' })).toBe('4096.0 TiB');
  });
});

describe('dates', () => {
  // Midday deliberately: a date built at midnight in one timezone is the previous day in another, and the ISO
  // branch formats in local time on purpose (a file changed at 23:58 must not carry tomorrow's date).
  const iso = '2026-03-05T12:00:00.000Z';

  it('writes each format unambiguously', () => {
    expect(formatDateWith(iso, 'dmy')).toBe('5 Mar 2026');
    expect(formatDateWith(iso, 'mdy')).toBe('Mar 5, 2026');
    expect(formatDateWith(iso, 'iso')).toBe('2026-03-05');
  });

  it('pads the ISO form, so a column of them lines up', () => {
    expect(formatDateWith('2026-01-02T12:00:00.000Z', 'iso')).toBe('2026-01-02');
  });

  it('returns nothing for an unparseable date rather than "Invalid Date"', () => {
    expect(formatDateWith('not a date', 'dmy')).toBe('');
    expect(formatRelativeTimeWith('not a date')).toBe('');
  });
});

describe('timestamps', () => {
  const now = Date.parse('2026-03-05T12:00:00.000Z');

  it('counts up in the units a person would use', () => {
    expect(formatRelativeTimeWith('2026-03-05T11:59:40.000Z', { now })).toBe('Just now');
    expect(formatRelativeTimeWith('2026-03-05T11:45:00.000Z', { now })).toBe('15 min ago');
    expect(formatRelativeTimeWith('2026-03-05T10:00:00.000Z', { now })).toBe('2 hrs ago');
    expect(formatRelativeTimeWith('2026-03-05T11:00:00.000Z', { now })).toBe('1 hr ago');
  });

  it('falls back to a date once "ago" stops being useful', () => {
    expect(formatRelativeTimeWith('2026-02-01T12:00:00.000Z', { now, dateFormat: 'iso' })).toBe('2026-02-01');
  });

  it('gives a time as well as a date when the member asked for exact', () => {
    // Not merely the fallback branch made permanent: "yesterday" and "yesterday at 23:58" answer different
    // questions, and wanting the second one is the whole reason to prefer exact.
    const exact = formatRelativeTimeWith('2026-03-05T10:00:00.000Z', {
      now,
      timestamps: 'absolute',
      dateFormat: 'iso',
    });
    expect(exact).toContain('2026-03-05');
    expect(exact).toMatch(/\d{2}:\d{2}/);
  });
});

describe('initials', () => {
  it('takes the first and last name, and two letters from a single one', () => {
    expect(initials('Rin Sato')).toBe('RS');
    expect(initials('Rin')).toBe('RI');
    expect(initials('  Rin   Aiko  Sato ')).toBe('RS');
    expect(initials('   ')).toBe('');
  });
});
