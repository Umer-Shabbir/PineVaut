import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { SectionLabel } from '@/components/SectionLabel';
import './Card.css';

interface CardProps {
  /** The eyebrow across the top of the card (SectionLabel). Omit for a card that names itself. */
  label?: ReactNode;
  /** Sits opposite the label on the same line — a count, a pill, a small action. */
  aside?: ReactNode;
  children: ReactNode;
  /**
   * A full-width tinted row pinned to the bottom of the card, set apart by a hairline. Use
   * `CardFooterLink` for the usual "…and here is the whole list" hand-off.
   */
  footer?: ReactNode;
  className?: string;
}

/**
 * DESIGN.md §6.4 — the panel every screen is built out of: `--surface`, a 1px `--border`,
 * `--radius-card`, and never a shadow (§6.2 "Elevation").
 *
 * Five files had written this same block by hand with three different padding values. Having it
 * once is worth more than the component is: it is what makes the eyebrow, the body rhythm and the
 * footer hand-off consistent from page to page rather than per author.
 */
export function Card({ label, aside, children, footer, className }: CardProps) {
  return (
    <section className={className ? `pv-card ${className}` : 'pv-card'}>
      {(label || aside) && (
        <div className="pv-card__head">
          {label ? <SectionLabel>{label}</SectionLabel> : <span />}
          {aside}
        </div>
      )}
      <div className="pv-card__body">{children}</div>
      {footer && <div className="pv-card__footer">{footer}</div>}
    </section>
  );
}

interface CardFooterLinkProps {
  to: string;
  children: ReactNode;
}

/** The hand-off at the bottom of a summary card: a full-width accent-tinted row with a chevron. */
export function CardFooterLink({ to, children }: CardFooterLinkProps) {
  return (
    <Link to={to} className="pv-card__footer-link">
      <span>{children}</span>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}
