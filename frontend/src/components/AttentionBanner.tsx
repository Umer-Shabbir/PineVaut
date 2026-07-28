import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import './AttentionBanner.css';

export type AttentionTone = 'danger' | 'warning' | 'info';

interface AttentionBannerProps {
  tone: AttentionTone;
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}

function DangerIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="7.1" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9 5.3v4.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="9" cy="12.4" r="0.85" fill="currentColor" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M9 2.2 16.4 15H1.6L9 2.2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M9 7v3.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="9" cy="12.7" r="0.8" fill="currentColor" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="7.1" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9 8.3v4.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="9" cy="5.6" r="0.85" fill="currentColor" />
    </svg>
  );
}

const ICONS: Record<AttentionTone, ReactNode> = {
  danger: <DangerIcon />,
  warning: <WarningIcon />,
  info: <InfoIcon />,
};

/**
 * DESIGN.md §6.4 — one thing that is wrong, what it means, and the single button that addresses it.
 *
 * A tinted row with a 3px rail down its leading edge in the tone's colour. The rail rather than a
 * full border because these stack: four bordered boxes read as four unrelated dialogs, four rails
 * read as one list ordered by urgency, which is what the overview is actually showing (§5, "admin
 * surfaces are diagnostic").
 *
 * The icon repeats what the colour says, so tone is never the only signal (§6.6). The action button
 * picks up the tone through the `--pv-button-*` hooks documented in Button.css — a red-rimmed
 * "Reconnect account" rather than a neutral one, without a second button variant existing for it.
 */
export function AttentionBanner({ tone, children, action }: AttentionBannerProps) {
  return (
    <div className={`pv-attention pv-attention--${tone}`}>
      <span className="pv-attention__icon" aria-hidden="true">
        {ICONS[tone]}
      </span>
      <p className="pv-attention__message">{children}</p>
      {action && (
        <div className="pv-attention__action">
          <Button variant="secondary" size="sm" onClick={action.onClick}>
            {action.label}
          </Button>
        </div>
      )}
    </div>
  );
}
