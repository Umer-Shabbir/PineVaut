import { Meter } from '@/components/Meter';
import { formatBytes } from '@/lib/format';
import './QuotaBar.css';

interface QuotaBarProps {
  usedBytes: number;
  totalBytes: number;
  /**
   * Where this member's own warnings start, short of the allowance (`users.soft_quota_bytes`,
   * DESIGN.md §4.12). Null (the default) means none is set, and `nearFullPercent` stands instead —
   * mirrors the logic already in `components/UserMenu.tsx`, which this component did not share until now.
   */
  softQuotaBytes?: number | null;
  /**
   * The household default (`settings.memberNearQuotaPercent`), used when `softQuotaBytes` is unset.
   * Defaults to 85 — the value this component always used — so a caller that has not fetched the
   * setting keeps today's behaviour exactly rather than silently going unstyled.
   */
  nearFullPercent?: number;
}

/**
 * DESIGN.md §6.4 — a member's allowance, used against allowed. The bar is a Meter; what this adds
 * is the sentence under it, because §5 asks for quota to be visible and never punitive: the figure
 * is always spelled out, and the colour is only ever a second signal alongside a word.
 */
export function QuotaBar({ usedBytes, totalBytes, softQuotaBytes = null, nearFullPercent = 85 }: QuotaBarProps) {
  const ratio = totalBytes > 0 ? usedBytes / totalBytes : 0;
  // The admin's per-member threshold when one is set, and the household default otherwise — the same
  // precedence `UserMenu.tsx` uses for a member's own view of this bar. `danger` stays reserved for the
  // allowance itself, since that is the figure that actually gets refused.
  const nearing = softQuotaBytes !== null ? usedBytes >= softQuotaBytes : ratio >= nearFullPercent / 100;
  const tone = ratio >= 1 ? 'danger' : nearing ? 'warning' : 'accent';

  return (
    <div className="pv-quota">
      <Meter value={ratio} tone={tone} label="Storage allowance used" />
      <p className="pv-quota__label">
        {formatBytes(usedBytes)} of {formatBytes(totalBytes)} used
        {tone !== 'accent' && (
          <span className={`pv-quota__tag pv-quota__tag--${tone}`}>
            {tone === 'danger' ? 'Over allowance' : 'Nearing limit'}
          </span>
        )}
      </p>
    </div>
  );
}
