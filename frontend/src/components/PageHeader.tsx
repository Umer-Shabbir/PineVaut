import type { ReactNode } from 'react';
import './PageHeader.css';

interface PageHeaderProps {
  title: string;
  /** One line, under the title. Say what the screen is for, or what it currently wants. */
  description?: ReactNode;
  /** Filters, a theme toggle, the page's one primary action — right-aligned on the same row. */
  actions?: ReactNode;
}

/**
 * DESIGN.md §6.3 — the block every screen opens with: `h1`, a line of context, and the page's
 * actions on the same baseline.
 *
 * It exists because four pages had each written their own `__header / __heading / __title /
 * __subtitle` quadruple and they had already drifted (two title sizes, two tracking values). The
 * title is `--text-2xl`: the breadcrumb in the top bar says where you are within a screen, so the
 * screen itself has to say what it is loudly enough to be the first thing read.
 */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="pv-page-header">
      <div className="pv-page-header__heading">
        <h1 className="pv-page-header__title">{title}</h1>
        {description && <p className="pv-page-header__description">{description}</p>}
      </div>
      {actions && <div className="pv-page-header__actions">{actions}</div>}
    </header>
  );
}
