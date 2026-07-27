import type { ReactNode } from 'react';
import './StatusPill.css';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

interface StatusPillProps {
  tone: StatusTone;
  children: ReactNode;
  icon?: ReactNode;
}

/** Design.md §6.4 — small badge for health/state, using semantic soft tints. Colour always pairs with the word. */
export function StatusPill({ tone, children, icon }: StatusPillProps) {
  return (
    <span className={`pv-pill pv-pill--${tone}`}>
      {icon}
      <span>{children}</span>
    </span>
  );
}
