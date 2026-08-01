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
  /**
   * Send it again as an update to the file that is in the way — which keeps its contents as a version, or
   * goes to the trash where the household keeps none (DESIGN.md §4.6, §4.7).
   */
  onReplace: (id: string) => void;
  /** Send it again beside the file that is in the way, under a disambiguated name (DESIGN.md §4.7). */
  onKeepBoth: (id: string) => void;
  /** Pause every transfer still moving. */
  onPauseAll: () => void;
  onResumeAll: () => void;
  /** Cancel everything unfinished, releasing the allowance each one had reserved. */
  onCancelAll: () => void;
  onRetryAllFailed: () => void;
}

function batchSummary(items: UploadItem[]) {
  // Neither a refusal nor an unanswered question is a transfer in progress, so neither belongs in
  // "3 of 5 files · 200 MB remaining" — the count would never reach its total.
  // Neither a refusal nor an unanswered question counts toward "3 of 5 files" — the count would never reach
  // its total (Screens.md Screen 6).
  const active = items.filter(
    (i) => i.status !== 'refused' && i.status !== 'name-taken' && i.status !== 'too-large',
  );
  const doneCount = active.filter((i) => i.status === 'finished').length;
  const remainingBytes = active.reduce((sum, item) => {
    if (item.status === 'finished' || item.status === 'failed') return sum;
    const fraction = item.status === 'uploading' || item.status === 'paused' ? 1 - item.progress / 100 : 1;
    return sum + item.sizeBytes * fraction;
  }, 0);
  return { total: active.length, doneCount, remainingBytes };
}

/**
 * What the batch controls should offer, from what is actually in the tray.
 *
 * Derived rather than tracked, because the tray's state is the union of several independent transfers and a
 * separate "is the batch paused" flag would be a second source of truth that drifts the moment one row
 * finishes. A control that would do nothing is not rendered at all — DESIGN.md §6.5 asks a view to be
 * honest about its state, and a Pause all that pauses nothing is worse than no button.
 */
function batchControls(items: UploadItem[]) {
  return {
    canPause: items.some((i) => i.status === 'uploading'),
    canResume: items.some((i) => i.status === 'paused'),
    canRetry: items.some((i) => i.status === 'failed' && i.retryable !== false),
    canCancel: items.some(
      (i) => i.status === 'uploading' || i.status === 'paused' || i.status === 'waiting' || i.status === 'queued',
    ),
  };
}

function TrayRow({
  item,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onReplace,
  onKeepBoth,
}: {
  item: UploadItem;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onReplace: (id: string) => void;
  onKeepBoth: (id: string) => void;
}) {
  /**
   * The question, not a failure (DESIGN.md §4.6, §4.7).
   *
   * "Update this file" used to mean delete-then-upload, because a same-name upload had no answer to
   * offer. There are now two answers, and they are genuinely different intentions rather than a choice
   * and its confirmation — **Replace** means "this is a newer version of that", and **Keep both** means
   * "this is a different file that happens to share a name". Offering only the first made the second
   * unreachable except by renaming the file on disk first.
   *
   * Both name their consequence in the same breath rather than behind a confirmation dialog stacked on a
   * tray row: neither is destructive, which is exactly why they can be one click.
   *
   * A folder in the way gets neither button. Replacing it would trash everything inside it to make room
   * for one file, and keeping both would put a file and a folder of one name in one place — the server
   * refuses both, so offering them would be a dead end.
   */
  if (item.status === 'name-taken') {
    const folderInTheWay = item.existingIsFile === false;
    return (
      <li className="pv-tray-row pv-tray-row--name-taken">
        <div className="pv-tray-row__top">
          <span className="pv-tray-row__name">{item.name}</span>
          <span className="pv-tray-row__size">{formatBytes(item.sizeBytes)}</span>
        </div>
        <div className="pv-tray-row__failed">
          <p className="pv-tray-row__note pv-tray-row__note--warning">
            {folderInTheWay
              ? 'A folder here already has this name. Rename the file and try again.'
              : 'A file here already has this name.'}
          </p>
          {!folderInTheWay && (
            <span className="pv-tray-row__choices">
              <button type="button" className="pv-tray-row__retry" onClick={() => onReplace(item.id)}>
                Replace
              </button>
              <button type="button" className="pv-tray-row__retry" onClick={() => onKeepBoth(item.id)}>
                Keep both
              </button>
            </span>
          )}
        </div>
        {!folderInTheWay && (
          <p className="pv-tray-row__note">
            Replace keeps the old one as an earlier version. Keep both adds a number to this one’s name.
          </p>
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
          This file couldn't be stored right now.
          {item.quotaScope === 'space' && ' Try another space, or try again shortly.'}
        </p>
      </li>
    );
  }

  /**
   * Larger than this account's biggest single upload (Design.md §4.12). Shares the refused row's styling and
   * deliberately **not** its sentence: this one never mentions a size ceiling, because freeing space would
   * not help and implying otherwise would send the member deleting files for nothing.
   */
  if (item.status === 'too-large') {
    return (
      <li className="pv-tray-row pv-tray-row--refused">
        <div className="pv-tray-row__top">
          <span className="pv-tray-row__name">{item.name}</span>
          <span className="pv-tray-row__size">{formatBytes(item.sizeBytes)}</span>
        </div>
        <p className="pv-tray-row__refused-text">
          This file couldn't be stored right now. Ask an admin if this keeps happening.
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
          <span className="pv-tray-row__choices">
            {/* Only when this browser still has the bytes to send. A row put back after a reload, whose file
                had already reached the server in full, cannot be retried from here — and a Retry that did
                nothing would teach a member that the controls are decorative (Screens.md Screen 6). */}
            {item.retryable !== false && (
              <button type="button" className="pv-tray-row__retry" onClick={() => onRetry(item.id)}>
                Retry
              </button>
            )}
            {/* Retry is only half an answer: a member who has decided not to try again needs a way to say
                so, and dismissing the whole tray would take the rows still working with it. */}
            <button type="button" className="pv-tray-row__retry" onClick={() => onCancel(item.id)}>
              Remove
            </button>
          </span>
          {item.retryable === false && (
            <p className="pv-tray-row__note">Nothing was stored. Choose the file again to send it.</p>
          )}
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
  onKeepBoth,
  onPauseAll,
  onResumeAll,
  onCancelAll,
  onRetryAllFailed,
}: UploadTrayProps) {
  if (items.length === 0) return null;

  const summary = batchSummary(items);
  const batch = batchControls(items);
  const showBatchRow = !collapsed && (batch.canPause || batch.canResume || batch.canRetry || batch.canCancel);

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

      {/**
       * Batch controls (DESIGN.md §4.7).
       *
       * The per-row buttons were always there and the batch ones were not, which meant a folder of two
       * hundred files could be paused only two hundred times. Each is rendered only when it would do
       * something, so the row is a statement about what the tray is currently doing as much as a set of
       * controls.
       */}
      {showBatchRow && (
        <div className="pv-tray__batch">
          {batch.canPause && (
            <button type="button" className="pv-tray__batch-btn" onClick={onPauseAll}>
              Pause all
            </button>
          )}
          {batch.canResume && (
            <button type="button" className="pv-tray__batch-btn" onClick={onResumeAll}>
              Resume all
            </button>
          )}
          {batch.canRetry && (
            <button type="button" className="pv-tray__batch-btn" onClick={onRetryAllFailed}>
              Retry all failed
            </button>
          )}
          {batch.canCancel && (
            <button
              type="button"
              className="pv-tray__batch-btn pv-tray__batch-btn--danger"
              onClick={onCancelAll}
            >
              Cancel all
            </button>
          )}
        </div>
      )}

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
              onKeepBoth={onKeepBoth}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
