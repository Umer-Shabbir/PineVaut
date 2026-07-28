import { formatBytes } from '@/lib/format';
import type { UploadItem } from '@/types/upload';
import './UploadTray.css';

interface UploadTrayProps {
  items: UploadItem[];
  collapsed: boolean;
  onToggleCollapse: () => void;
  onDismiss: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  /** Send it again over the file that is in the way, which goes to the trash (DESIGN.md §4.6). */
  onReplace: (id: string) => void;
}

function batchSummary(items: UploadItem[]) {
  // Neither a refusal nor an unanswered question is a transfer in progress, so neither belongs in
  // "3 of 5 files · 200 MB remaining" — the count would never reach its total.
  const active = items.filter((i) => i.status !== 'refused' && i.status !== 'name-taken');
  const doneCount = active.filter((i) => i.status === 'finished').length;
  const remainingBytes = active.reduce((sum, item) => {
    if (item.status === 'finished' || item.status === 'failed') return sum;
    const fraction = item.status === 'uploading' || item.status === 'paused' ? 1 - item.progress / 100 : 1;
    return sum + item.sizeBytes * fraction;
  }, 0);
  return { total: active.length, doneCount, remainingBytes };
}

function TrayRow({
  item,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onReplace,
}: {
  item: UploadItem;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onReplace: (id: string) => void;
}) {
  /**
   * The question, not a failure (DESIGN.md §4.6).
   *
   * "Update this file" used to mean delete-then-upload, because a same-name upload had no answer to
   * offer. Replace is that answer, and it names the consequence in the same breath rather than in a
   * confirmation dialog on top of a tray row: the old one goes to the trash, so this is undoable.
   *
   * A folder in the way gets no button. Replacing it would trash everything inside it to make room for
   * one file, which is not what anybody dragging a file means, and the server refuses it anyway.
   */
  if (item.status === 'name-taken') {
    return (
      <li className="pv-tray-row pv-tray-row--name-taken">
        <div className="pv-tray-row__top">
          <span className="pv-tray-row__name">{item.name}</span>
          <span className="pv-tray-row__size">{formatBytes(item.sizeBytes)}</span>
        </div>
        <div className="pv-tray-row__failed">
          <p className="pv-tray-row__note pv-tray-row__note--warning">
            {item.existingIsFile === false
              ? 'A folder here already has this name. Rename the file and try again.'
              : 'A file here already has this name.'}
          </p>
          {item.existingIsFile !== false && (
            <button type="button" className="pv-tray-row__retry" onClick={() => onReplace(item.id)}>
              Replace
            </button>
          )}
        </div>
        {item.existingIsFile !== false && (
          <p className="pv-tray-row__note">The one that is there now moves to your trash, so you can get it back.</p>
        )}
      </li>
    );
  }

  if (item.status === 'refused') {
    return (
      <li className="pv-tray-row pv-tray-row--refused">
        <div className="pv-tray-row__top">
          <span className="pv-tray-row__name">{item.name}</span>
          <span className="pv-tray-row__size">{formatBytes(item.sizeBytes)}</span>
        </div>
        <p className="pv-tray-row__refused-text">
          This file needs {formatBytes(item.requiredBytes ?? item.sizeBytes)} and {formatBytes(item.remainingBytes ?? 0)}{' '}
          remains {item.quotaScope === 'space' ? 'in this space' : 'in your allowance'}.
          {item.quotaScope === 'space' && ' Raise the amount set aside for it, or pick another space.'}
        </p>
      </li>
    );
  }

  return (
    <li className={`pv-tray-row pv-tray-row--${item.status}`}>
      <div className="pv-tray-row__top">
        <span className="pv-tray-row__name">{item.name}</span>
        <span className="pv-tray-row__size">{formatBytes(item.sizeBytes)}</span>
      </div>

      <div className="pv-tray-row__bar-line">
        <div className="pv-tray-row__track">
          {item.status === 'working' ? (
            <div className="pv-tray-row__shimmer" />
          ) : (
            <div
              className="pv-tray-row__fill"
              style={{ width: `${item.status === 'finished' ? 100 : item.progress}%` }}
            />
          )}
        </div>

        <div className="pv-tray-row__side">
          {item.status === 'waiting' && <span className="pv-tray-row__status">Waiting</span>}

          {item.status === 'queued' && (
            <button type="button" className="pv-tray-row__icon-btn" aria-label={`Cancel ${item.name}`} onClick={() => onCancel(item.id)}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M3.5 3.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          )}

          {item.status === 'uploading' && (
            <>
              <span className="pv-tray-row__status">{item.progress}%</span>
              <button type="button" className="pv-tray-row__icon-btn" aria-label={`Pause ${item.name}`} onClick={() => onPause(item.id)}>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <rect x="3.5" y="3" width="2.4" height="8" fill="currentColor" />
                  <rect x="8.1" y="3" width="2.4" height="8" fill="currentColor" />
                </svg>
              </button>
              <button type="button" className="pv-tray-row__icon-btn" aria-label={`Cancel ${item.name}`} onClick={() => onCancel(item.id)}>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M3.5 3.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </button>
            </>
          )}

          {item.status === 'paused' && (
            <button type="button" className="pv-tray-row__resume" onClick={() => onResume(item.id)}>
              Resume
            </button>
          )}

          {item.status === 'finished' && (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="pv-tray-row__check">
              <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.3" />
              <path d="M5 8.2l2 2 4-4.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </div>
      </div>

      {item.status === 'paused' && <p className="pv-tray-row__note pv-tray-row__note--warning">Paused — resume any time.</p>}

      {item.status === 'queued' && (
        <p className="pv-tray-row__note pv-tray-row__note--warning">
          Waiting for a connection — this file is saved here and will go up on its own.
        </p>
      )}

      {item.status === 'working' && (
        <p className="pv-tray-row__note">Saving to your vault — you can close this window safely.</p>
      )}

      {item.status === 'failed' && (
        <div className="pv-tray-row__failed">
          <p className="pv-tray-row__note pv-tray-row__note--danger">{item.errorMessage ?? 'This upload failed.'}</p>
          <button type="button" className="pv-tray-row__retry" onClick={() => onRetry(item.id)}>
            Retry
          </button>
        </div>
      )}
    </li>
  );
}

export function UploadTray({
  items,
  collapsed,
  onToggleCollapse,
  onDismiss,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onReplace,
}: UploadTrayProps) {
  if (items.length === 0) return null;

  const summary = batchSummary(items);

  return (
    <div className={`pv-tray${collapsed ? ' pv-tray--collapsed' : ''}`}>
      <button type="button" className="pv-tray__header" onClick={onToggleCollapse} aria-expanded={!collapsed}>
        <span className="pv-tray__summary">
          {summary.doneCount} of {summary.total} files · {formatBytes(summary.remainingBytes)} remaining
        </span>
        <span className="pv-tray__header-actions">
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
            className={`pv-tray__chevron${collapsed ? ' pv-tray__chevron--collapsed' : ''}`}
          >
            <path d="M3.5 8.5L7 5l3.5 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span
            role="button"
            tabIndex={0}
            className="pv-tray__dismiss"
            aria-label="Dismiss upload tray"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation();
                e.preventDefault();
                onDismiss();
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3.5 3.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </span>
        </span>
      </button>

      {!collapsed && (
        <ul className="pv-tray__list">
          {items.map((item) => (
            <TrayRow
              key={item.id}
              item={item}
              onPause={onPause}
              onResume={onResume}
              onCancel={onCancel}
              onRetry={onRetry}
              onReplace={onReplace}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
