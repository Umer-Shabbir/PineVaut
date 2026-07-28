import './Meter.css';

export type MeterTone = 'accent' | 'warning' | 'danger' | 'neutral';

interface MeterProps {
  /** 0–1. Clamped, so a Drive reporting more used than it holds still draws a full bar. */
  value: number;
  tone?: MeterTone;
  /** Names the bar for screen readers. Colour never carries the reading alone (DESIGN.md §6.6). */
  label: string;
  /** `md` is the 10px bar a card leads with; `sm` is the 6px rule inside a table row. */
  size?: 'sm' | 'md';
  /** Shown at the right-hand end. Pass a dash where there is no reading to give. */
  readout?: string;
  /**
   * Colours the readout independently of the bar. The two say different things and can disagree
   * honestly: a Drive that has lost access draws a grey bar (there is no reading) with a red dash
   * (and that is a problem). Defaults to matching the bar.
   */
  readoutTone?: MeterTone;
}

/**
 * DESIGN.md §6.4 — one bar showing one proportion. The quota bar, an account's fullness and the
 * per-account rows on the overview were three hand-rolled copies of this with three different
 * track heights; they are all this now.
 */
export function Meter({ value, tone = 'accent', label, size = 'sm', readout, readoutTone }: MeterProps) {
  const clamped = Math.max(0, Math.min(value, 1));
  const percent = Math.round(clamped * 100);

  return (
    <div className="pv-meter">
      <div
        className={`pv-meter__track pv-meter__track--${size}`}
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
      >
        <div className={`pv-meter__fill pv-meter__fill--${tone}`} style={{ width: `${clamped * 100}%` }} />
      </div>
      {readout !== undefined && (
        <span className={`pv-meter__readout pv-meter__readout--${readoutTone ?? tone}`}>{readout}</span>
      )}
    </div>
  );
}
