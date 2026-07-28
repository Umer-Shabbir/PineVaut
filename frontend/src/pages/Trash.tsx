import { useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { AttentionBanner } from '@/components/AttentionBanner';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { PageHeader } from '@/components/PageHeader';
import { SkeletonBlock } from '@/components/Skeleton';
import { ToastStack } from '@/components/Toast';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatDate, formatRelativeTime } from '@/lib/format';
import { useToasts } from '@/lib/useToasts';
import * as nodesApi from '@/api/nodes';
import type { TrashEntry } from '@/types/files';
import './Trash.css';

function TrashIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M9 11.5h22M16 11.5V9a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 1 24 9v2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M11.5 11.5 13 31a1.5 1.5 0 0 0 1.5 1.4h11A1.5 1.5 0 0 0 27 31l1.5-19.5" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M17 17v10M23 17v10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function AlertEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M20 7l15.5 27H4.5L20 7Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20 17v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="29" r="1.2" fill="currentColor" />
    </svg>
  );
}

type Pending = { kind: 'purge'; entry: TrashEntry } | { kind: 'empty' } | null;

function describeContents(entry: TrashEntry): string {
  if (entry.node.type === 'file') return formatBytes(entry.sizeBytes);
  if (entry.fileCount === 0) return 'No files inside';
  return `${entry.fileCount === 1 ? '1 file' : `${entry.fileCount} files`} · ${formatBytes(entry.sizeBytes)}`;
}

/**
 * The Trash — the recoverability half of DESIGN.md §4.6.
 *
 * Before this, delete was immediate and irreversible (ARCHITECTURE.md §3): the tree rows went in a
 * transaction and the Drive copies were queued for removal before the request answered. A confirmation
 * dialog is not the same promise as being able to change your mind, and in an app whose whole job is
 * keeping a household's files, a mis-click was final.
 *
 * Two things this screen has to be honest about, and both are stated on it rather than buried:
 *
 *   - **Deleted files still use the allowance.** They are still on the pooled Drives. The usage bar
 *     counts them, so the banner at the top says so and gives the member the way to reclaim it. The
 *     alternative — showing space back that isn't back — would make a restore something that can be
 *     refused for lack of room, which stops trash being a reliable undo.
 *   - **Purging is the irreversible act.** It is the only one on this screen that confirms, and the
 *     only one that can lose anything.
 */
export default function Trash() {
  const { user } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const rows = await nodesApi.listTrash();
        if (!cancelled) {
          setEntries(rows);
          setLoadState('loaded');
        }
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  function refresh() {
    setReloadToken((t) => t + 1);
  }

  async function restore(entry: TrashEntry) {
    setBusy(true);
    try {
      await nodesApi.restoreNode(entry.node.id);
      showToast(`"${entry.node.name}" is back where it was.`);
      refresh();
    } catch (err) {
      // The two refusals restore can hit — a trashed parent, or the name being taken since — both
      // name what to do about it, so relaying the server's own sentence is right here.
      showToast(errorMessage(err), 'danger');
    } finally {
      setBusy(false);
    }
  }

  async function confirmPending() {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    try {
      if (pending.kind === 'purge') {
        await nodesApi.purgeNode(pending.entry.node.id);
        showToast(`"${pending.entry.node.name}" was deleted for good.`);
      } else {
        const purged = await nodesApi.emptyTrash();
        showToast(purged === 1 ? '1 item was deleted for good.' : `${purged} items were deleted for good.`);
      }
      setPending(null);
      refresh();
    } catch (err) {
      setDialogError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const totalBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);

  const shellProps = {
    role: user.role,
    displayName: user.displayName,
    email: user.email,
    usedBytes: user.usedBytes,
    quotaBytes: user.quotaBytes,
    breadcrumbItems: [{ id: null, label: 'Trash' }],
    onNavigateBreadcrumb: () => {},
    onUploadClick: () => {},
  };

  if (loadState === 'error') {
    return (
      <AppShell {...shellProps}>
        <Card>
          <EmptyState
            tone="error"
            icon={<AlertEmptyIcon />}
            title="Couldn't load the trash"
            description="Something went wrong on our end. Check your connection and try again."
            action={{
              label: 'Try again',
              onClick: () => {
                setLoadState('loading');
                refresh();
              },
            }}
          />
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell {...shellProps}>
      <div className="pv-trash">
        <PageHeader
          title="Trash"
          description="Deleted files wait here so you can change your mind. They still use your allowance until they are removed for good."
          actions={
            entries.length > 0 ? (
              <Button variant="secondary" onClick={() => setPending({ kind: 'empty' })}>
                Empty trash
              </Button>
            ) : undefined
          }
        />

        {/* Skeleton rows rather than a spinner, so the shape of what is coming is already on screen
            (DESIGN.md §6.5: "never a blank flash or a spinner-only screen"). */}
        {loadState === 'loading' && (
          <Card>
            <ul className="pv-trash__list">
              {[0, 1, 2].map((row) => (
                <li key={row} className="pv-trash__row">
                  <SkeletonBlock width="18px" height="18px" />
                  <SkeletonBlock width="40%" height="14px" />
                  <SkeletonBlock width="9rem" height="12px" />
                  <SkeletonBlock width="8rem" height="28px" />
                </li>
              ))}
            </ul>
          </Card>
        )}

        {loadState === 'loaded' && entries.length === 0 && (
          <Card>
            <EmptyState
              icon={<TrashIcon />}
              title="Nothing in the trash"
              description="Anything you delete will wait here, and you can put it back at any time."
            />
          </Card>
        )}

        {loadState === 'loaded' && entries.length > 0 && (
          <>
            {/* Stated up front rather than discovered later. This is the one thing about Trash that
                could otherwise surprise someone: they deleted 4 GB and the usage bar didn't move. */}
            <AttentionBanner tone="info">
              {formatBytes(totalBytes)} of your allowance is held by deleted files. Emptying the trash gives it
              back straight away — otherwise it is released automatically once each item's time is up.
            </AttentionBanner>

            <Card label={entries.length === 1 ? '1 deleted item' : `${entries.length} deleted items`}>
              <ul className="pv-trash__list">
                {entries.map((entry) => (
                  <li key={entry.node.id} className="pv-trash__row">
                    <span className="pv-trash__icon">
                      <FileTypeIcon node={entry.node} size={18} />
                    </span>

                    <div className="pv-trash__identity">
                      <span className="pv-trash__name">{entry.node.name}</span>
                      <span className="pv-trash__meta">
                        Deleted {formatRelativeTime(entry.deletedAt)} · {describeContents(entry)}
                      </span>
                    </div>

                    {/* The deadline, always in absolute terms. "In 3 days" is friendlier and worse:
                        this is the last moment a decision can be made, and it should be a date. */}
                    <span className="pv-trash__deadline">Removed for good on {formatDate(entry.purgeAfter)}</span>

                    <div className="pv-trash__actions">
                      <Button variant="secondary" size="sm" onClick={() => void restore(entry)} disabled={busy}>
                        Restore
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setDialogError(null);
                          setPending({ kind: 'purge', entry });
                        }}
                        disabled={busy}
                      >
                        Delete for good
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === 'purge' ? `Delete "${pending.entry.node.name}" for good?` : 'Empty the trash?'}
        description={
          pending?.kind === 'purge'
            ? pending.entry.node.type === 'folder'
              ? `This removes the folder and everything in it from PineVault and from the Drives holding it. ${describeContents(pending.entry)}. This cannot be undone.`
              : `This removes the file from PineVault and from the Drives holding it, freeing ${formatBytes(pending.entry.sizeBytes)}. This cannot be undone.`
            : `This removes all ${entries.length === 1 ? '1 deleted item' : `${entries.length} deleted items`} from PineVault and from the Drives holding them, freeing ${formatBytes(totalBytes)}. This cannot be undone.`
        }
        confirmLabel={pending?.kind === 'purge' ? 'Delete for good' : 'Empty trash'}
        loading={busy}
        error={dialogError}
        onConfirm={() => void confirmPending()}
        onCancel={() => {
          setPending(null);
          setDialogError(null);
        }}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
