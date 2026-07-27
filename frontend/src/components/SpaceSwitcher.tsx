import { formatBytes } from '@/lib/format';
import type { Space } from '@/types/spaces';
import './SpaceSwitcher.css';

interface SpaceSwitcherProps {
  spaces: Space[];
  activeSpaceId: string | null;
  /** The member's whole allowance — what an uncapped space is measured against. */
  quotaBytes: number;
  onSelect: (spaceId: string) => void;
  onCreate: () => void;
  onEdit: (space: Space) => void;
  onDelete: (space: Space) => void;
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="2.1" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M7 1.6v1.3M7 11.1v1.3M12.4 7h-1.3M2.9 7H1.6M10.8 3.2l-.9.9M4.1 9.9l-.9.9M10.8 10.8l-.9-.9M4.1 4.1l-.9-.9"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M2.6 3.7h8.8M5.5 3.7V2.6h3v1.1M3.7 3.7l.5 7.2h5.6l.5-7.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M7 3v8M3 7h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The member's own spaces, in the sidebar under Files (DESIGN.md §3, §6.3 "left sidebar").
 *
 * Each row carries its own usage so the division is legible at a glance — that is the entire point
 * of setting one up. A space with no cap of its own shows what it holds without a bar, because
 * there is no limit for a bar to be a fraction of; the allowance bar in the footer already answers
 * "how much room is left overall". Colour never carries the meaning alone (DESIGN.md §6.6): the
 * figure is always spelled out.
 */
export function SpaceSwitcher({
  spaces,
  activeSpaceId,
  quotaBytes,
  onSelect,
  onCreate,
  onEdit,
  onDelete,
}: SpaceSwitcherProps) {
  return (
    <div className="pv-spaces">
      <div className="pv-spaces__header">
        <p className="pv-sidebar__section">Spaces</p>
        <button type="button" className="pv-spaces__add" onClick={onCreate} aria-label="New space" title="New space">
          <PlusIcon />
        </button>
      </div>

      <ul className="pv-spaces__list">
        {spaces.map((space) => {
          const isActive = space.id === activeSpaceId;
          const capped = space.allowanceBytes !== null;
          const ratio = capped && space.allowanceBytes! > 0 ? space.usedBytes / space.allowanceBytes! : 0;
          const tone = ratio >= 1 ? 'danger' : ratio >= 0.85 ? 'warning' : 'accent';

          return (
            <li key={space.id} className={`pv-spaces__item${isActive ? ' pv-spaces__item--active' : ''}`}>
              <button
                type="button"
                className="pv-spaces__button"
                onClick={() => onSelect(space.id)}
                aria-current={isActive ? 'true' : undefined}
              >
                <span className="pv-spaces__name">{space.name}</span>
                <span className="pv-spaces__usage">
                  {capped
                    ? `${formatBytes(space.usedBytes)} of ${formatBytes(space.allowanceBytes!)}`
                    : `${formatBytes(space.usedBytes)} · no limit set`}
                </span>
                {capped && (
                  <span
                    className="pv-spaces__track"
                    role="progressbar"
                    aria-valuenow={Math.round(Math.min(ratio, 1) * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${space.name} space used`}
                  >
                    <span
                      className={`pv-spaces__fill pv-spaces__fill--${tone}`}
                      style={{ width: `${Math.min(ratio, 1) * 100}%` }}
                    />
                  </span>
                )}
              </button>

              <div className="pv-spaces__actions">
                <button
                  type="button"
                  className="pv-spaces__action"
                  onClick={() => onEdit(space)}
                  aria-label={`Edit ${space.name}`}
                  title={`Edit ${space.name}`}
                >
                  <GearIcon />
                </button>
                <button
                  type="button"
                  className="pv-spaces__action pv-spaces__action--danger"
                  onClick={() => onDelete(space)}
                  aria-label={`Delete ${space.name}`}
                  title={`Delete ${space.name}`}
                  disabled={spaces.length <= 1}
                >
                  <TrashIcon />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {spaces.length === 1 && spaces[0].allowanceBytes === null && (
        <p className="pv-spaces__hint">
          Everything lives in one space. Add another to keep {formatBytes(quotaBytes)} of allowance divided the
          way you want it.
        </p>
      )}
    </div>
  );
}
