import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import './IconButton.css';

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Required — an icon-only control with no accessible name is a dead end (DESIGN.md §6.6). */
  label: string;
  icon: ReactNode;
  /** `bare` drops the border for icons inside a bar that already has one (the top bar, a row). */
  variant?: 'outlined' | 'bare';
  /** Matches Button's two sizes, so the pair line up wherever they sit side by side. */
  size?: 'sm' | 'md';
}

/**
 * DESIGN.md §6.4 — a square control carrying an icon and nothing else. Same box heights and
 * `--radius-control` as Button, for exactly that reason.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'outlined', size = 'md', className, ...rest },
  ref,
) {
  const classes = ['pv-icon-button', `pv-icon-button--${variant}`, `pv-icon-button--${size}`, className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <button ref={ref} type="button" className={classes} aria-label={label} title={label} {...rest}>
      {icon}
    </button>
  );
});
