import { Meter } from '@/components/Meter';
import { formatBytes } from '@/lib/format';
import './QuotaBar.css';

interface QuotaBarProps {
  usedBytes: number;
  totalBytes: number;
}

/**
 * DESIGN.md §6.4 — a member's allowance, used against allowed. The bar is a Meter; what this adds
 * is the sentence under it, because §5 asks for quota to be visible and never punitive: the figure
 * is always spelled out, and the colour is only ever a second signal alongside a word.
 */
export function QuotaBar({ usedBytes, totalBytes }: QuotaBarProps) {
  const ratio = totalBytes > 0 ? usedBytes / totalBytes : 0;
  const tone = ratio >= 1 ? 'danger' : ratio >= 0.85 ? 'warning' : 'accent';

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
