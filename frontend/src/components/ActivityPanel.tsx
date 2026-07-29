import { useEffect } from 'react';
import { Button } from '@/components/Button';
import { EmptyState } from '@/components/EmptyState';
import { StatusPill } from '@/components/StatusPill';
import type { StatusTone } from '@/components/StatusPill';
import { formatRelativeTime } from '@/lib/format';
import type { ActivityEntry } from '@/types/activity';
import './ActivityPanel.css';

interface ActivityPanelProps {
  open: boolean;
  onClose: () => void;
  entries: ActivityEntry[];
  onRetry: (id: string) => void;
}

function WorkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M2.3 9.5h2.7l1.5-4.6L9.4 13l1.7-6.6 1.3 3.1h2.3"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function NothingRunningIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="20" r="13" stroke="currentColor" strokeWidth="1.4" />
      <path d="M14.5 20.5l3.6 3.6 7.4-8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const PILL_TONE: Record<string, StatusTone> = {
  'Waiting to start': 'neutral',
  Uploading: 'info',
  Paused: 'warning',
  'Saving to your vault': 'info',
  Done: 'success',
  Failed: 'danger',
};

function ActivityRow({ entry, onRetry }: { entry: ActivityEntry; onRetry: (id: string) => void }) {
  return (
    <li className="pv-activity-row">
      <div className="pv-activity-row__icon" aria-hidden="true">
        <WorkIcon />
      </div>
      <div className="pv-activity-row__main">
        <div className="pv-activity-row__top">
          <span className="pv-activity-row__name">{entry.fileName}</span>
          <StatusPill tone={PILL_TONE[entry.statusLabel] ?? 'neutral'}>{entry.statusLabel}</StatusPill>
        </div>

        {entry.phase === 'in-progress' && (
          <div className="pv-activity-row__progress-line">
            <div className="pv-activity-progress">
              {entry.indeterminate ? (
                <div className="pv-activity-progress__shimmer" />
              ) : (
                <div className="pv-activity-progress__fill" style={{ width: `${entry.progress ?? 0}%` }} />
              )}
            </div>
            {!entry.indeterminate && entry.progress !== undefined && (
              <span className="pv-activity-row__percent">{entry.progress}%</span>
            )}
          </div>
        )}

        {entry.phase === 'failed' && (
          <div className="pv-activity-row__failed">
            <p className="pv-activity-row__error">{entry.errorMessage ?? 'This failed.'}</p>
            {/* Offered only while this browser still holds the bytes — an upload put back after a reload,
                whose file had already reached the server in full, has nothing left here to send again. */}
            {entry.retryable !== false && (
              <Button variant="secondary" size="sm" onClick={() => onRetry(entry.id)}>
                Try again
              </Button>
            )}
          </div>
        )}

        <span className="pv-activity-row__time">{formatRelativeTime(entry.updatedAt)}</span>
      </div>
    </li>
  );
}

/**
 * Screens.md Screen 8 — the activity panel. Words here are for someone with
 * no technical vocabulary ("Saving to your vault", never "replicating chunk
 * 4 of 12") and nothing may reveal chunking or multi-account replication.
 */
export function ActivityPanel({ open, onClose, entries, onRetry }: ActivityPanelProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const inProgress = entries.filter((e) => e.phase === 'in-progress');
  const recent = entries
    .filter((e) => e.phase === 'finished' || e.phase === 'failed')
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  return (
    <div className="pv-activity-overlay">
      <button type="button" className="pv-activity-overlay__scrim" onClick={onClose} aria-label="Close activity panel" />
      <aside className="pv-activity-panel" role="dialog" aria-modal="true" aria-label="Activity">
        <div className="pv-activity-panel__header">
          <h2>Activity</h2>
          <button type="button" className="pv-activity-panel__close" onClick={onClose} aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="pv-activity-panel__body">
          {entries.length === 0 && (
            <EmptyState
              icon={<NothingRunningIcon />}
              title="Nothing is running"
              description="Uploads and other background work will show up here while they're in progress."
            />
          )}

          {inProgress.length > 0 && (
            <section className="pv-activity-panel__section">
              <p className="pv-activity-panel__section-label">In progress</p>
              <ul className="pv-activity-panel__list">
                {inProgress.map((entry) => (
                  <ActivityRow key={entry.id} entry={entry} onRetry={onRetry} />
                ))}
              </ul>
            </section>
          )}

          {recent.length > 0 && (
            <section className="pv-activity-panel__section">
              <p className="pv-activity-panel__section-label">Recently finished</p>
              <ul className="pv-activity-panel__list">
                {recent.map((entry) => (
                  <ActivityRow key={entry.id} entry={entry} onRetry={onRetry} />
                ))}
              </ul>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
