import { useState } from 'react';
import type { BreadcrumbItem } from '@/types/files';
import './Breadcrumb.css';

interface BreadcrumbProps {
  items: BreadcrumbItem[];
  onNavigate: (id: string | null) => void;
}

const ELLIPSIS_ID = '__ellipsis__';

export function Breadcrumb({ items, onNavigate }: BreadcrumbProps) {
  const [expanded, setExpanded] = useState(false);
  const shouldCollapse = items.length > 3 && !expanded;
  const visible = shouldCollapse
    ? [items[0], { id: ELLIPSIS_ID, label: '…' }, ...items.slice(-2)]
    : items;

  const current = items[items.length - 1];
  const parent = items.length > 1 ? items[items.length - 2] : null;

  return (
    <nav className="pv-breadcrumb" aria-label="Folder path">
      <ol className="pv-breadcrumb__list">
        {visible.map((item, index) => {
          const isLast = index === visible.length - 1;
          const isEllipsis = item.id === ELLIPSIS_ID;
          return (
            <li key={item.id ?? 'root'} className="pv-breadcrumb__item">
              {isEllipsis ? (
                <button
                  type="button"
                  className="pv-breadcrumb__ellipsis"
                  onClick={() => setExpanded(true)}
                  aria-label="Show hidden folders in path"
                >
                  …
                </button>
              ) : isLast ? (
                <span className="pv-breadcrumb__current" aria-current="page">
                  {item.label}
                </span>
              ) : (
                <button type="button" className="pv-breadcrumb__link" onClick={() => onNavigate(item.id)}>
                  {item.label}
                </button>
              )}
              {!isLast && (
                <svg className="pv-breadcrumb__chevron" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path
                    d="M5.5 3.5L9 7l-3.5 3.5"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </li>
          );
        })}
      </ol>

      <div className="pv-breadcrumb__mobile">
        {parent && (
          <button
            type="button"
            className="pv-breadcrumb__back"
            onClick={() => onNavigate(parent.id)}
            aria-label={`Back to ${parent.label}`}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M10 3.5L5.5 8l4.5 4.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
        <span className="pv-breadcrumb__mobile-current">{current.label}</span>
      </div>
    </nav>
  );
}
