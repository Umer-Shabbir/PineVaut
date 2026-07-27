import { formatBytes } from '@/lib/format';
import './QuotaBar.css';

interface QuotaBarProps {
  usedBytes: number;
  totalBytes: number;
}

export function QuotaBar({ usedBytes, totalBytes }: QuotaBarProps) {
  const ratio = totalBytes > 0 ? usedBytes / totalBytes : 0;
  const tone: 'accent' | 'warning' | 'danger' = ratio >= 1 ? 'danger' : ratio >= 0.85 ? 'warning' : 'accent';

  return (
    <div className="pv-quota">
      <div
        className="pv-quota__track"
        role="progressbar"
        aria-valuenow={Math.round(Math.min(ratio, 1) * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Storage allowance used"
      >
        <div
          className={`pv-quota__fill pv-quota__fill--${tone}`}
          style={{ width: `${Math.min(ratio, 1) * 100}%` }}
        />
      </div>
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
