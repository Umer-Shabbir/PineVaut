import type { ReactNode } from 'react';
import './FormBanner.css';

interface FormBannerProps {
  tone: 'danger' | 'warning' | 'info';
  children: ReactNode;
}

export function FormBanner({ tone, children }: FormBannerProps) {
  return (
    <div className={`pv-banner pv-banner--${tone}`} role="alert">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
        <path d="M8 5.2v3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <circle cx="8" cy="10.7" r="0.8" fill="currentColor" />
      </svg>
      <span>{children}</span>
    </div>
  );
}
