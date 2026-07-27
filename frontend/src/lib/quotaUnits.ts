// Helpers for the "allowance plus unit" number inputs on the Members screen
// (Screens.md Screen 13 — add member, part one).

export type QuotaUnit = 'MB' | 'GB' | 'TB';

export const QUOTA_UNIT_BYTES: Record<QuotaUnit, number> = {
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
};

export const QUOTA_UNIT_OPTIONS: { value: QuotaUnit; label: string }[] = [
  { value: 'MB', label: 'MB' },
  { value: 'GB', label: 'GB' },
  { value: 'TB', label: 'TB' },
];

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Picks the largest unit (TB, then GB, then MB) that keeps `bytes` a readable number. */
export function bytesToQuotaValue(bytes: number): { value: number; unit: QuotaUnit } {
  const unit: QuotaUnit = bytes >= QUOTA_UNIT_BYTES.TB ? 'TB' : bytes >= QUOTA_UNIT_BYTES.GB ? 'GB' : 'MB';
  return { value: round2(bytes / QUOTA_UNIT_BYTES[unit]), unit };
}

export function quotaValueToBytes(value: number, unit: QuotaUnit): number {
  return Math.round(value * QUOTA_UNIT_BYTES[unit]);
}
