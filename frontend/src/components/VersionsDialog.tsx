// Version history for one file (DESIGN.md §4.7).
//
// The screen a Replace makes worth having. Replacing used to send the previous file to the trash, where it
// sat under a name that was now taken, on a clock shared with everything else the member had deleted — so
// "get the old one back" meant finding it among deletions and renaming something. A version list is the
// same recoverability where somebody editing a document expects it: attached to the file.
//
// Two things it deliberately does *not* do. It does not offer to delete a version: versions fall off the
// end of the retention count on their own (`fileVersionsKept`), and a second way to destroy bytes is not
// worth the button. And restoring is not a confirmation-worthy act, because it is not destructive — what
// is current becomes a version of what is restored, so the action is its own undo (DESIGN.md §5, "a
// confirmation should be proportionate").
import { useEffect, useState } from 'react';
import { listVersions, restoreVersion } from '@/api/nodes';
import { downloadNode } from '@/api/download';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { SkeletonBlock } from '@/components/Skeleton';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatDate } from '@/lib/format';
import type { FileNode, FileVersion } from '@/types/files';
import './VersionsDialog.css';

interface VersionsDialogProps {
  open: boolean;
  node: FileNode | null;
  onClose: () => void;
  /** Called after a restore so the folder listing picks up the swap. */
  onRestored: () => void;
}

export function VersionsDialog({ open, node, onClose, onRestored }: VersionsDialogProps) {
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Reset when the dialog opens on a different file — adjusted during render rather than in the effect, the
  // same pattern `RenameDialog` uses and the one the lint rule asks for
  // (https://react.dev/learn/you-might-not-need-an-effect). Otherwise the previous file's versions flash up.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const key = open && node ? node.id : null;
  if (loadedFor !== key) {
    setLoadedFor(key);
    setVersions(null);
    setError(null);
  }

  useEffect(() => {
    if (!open || !node) return;
    let cancelled = false;

    listVersions(node.id)
      .then((loaded) => {
        if (!cancelled) setVersions(loaded);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });

    return () => {
      cancelled = true;
    };
  }, [open, node]);

  async function handleRestore(version: FileVersion) {
    if (!node) return;
    setRestoringId(version.id);
    setError(null);
    try {
      await restoreVersion(node.id, version.id);
      onRestored();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <Dialog open={open && node !== null} onClose={onClose} labelledBy="pv-versions-title">
      <h2 className="pv-dialog__title" id="pv-versions-title">
        Earlier versions
      </h2>
      <div className="pv-dialog__body">
        <p className="pv-versions__intro">
          Every time <strong>{node?.name}</strong> was replaced, what was there before was kept here. Restoring
          one puts it back as the current file and keeps today’s as a version, so you can change your mind
          again.
        </p>

        {error && <FormBanner tone="danger">{error}</FormBanner>}

        {versions === null && !error && (
          <div className="pv-versions__loading">
            <SkeletonBlock height="44px" radius="var(--radius-control)" />
            <SkeletonBlock height="44px" radius="var(--radius-control)" />
          </div>
        )}

        {versions !== null && versions.length === 0 && (
          <p className="pv-versions__empty">
            This file has not been replaced yet, so there is nothing earlier to go back to.
          </p>
        )}

        {versions !== null && versions.length > 0 && (
          <ul className="pv-versions__list">
            {versions.map((version, index) => (
              <li key={version.id} className="pv-versions__row">
                <div className="pv-versions__text">
                  <p className="pv-versions__label">
                    {/* Ordinal rather than a date as the label: "the one before this" is how somebody thinks
                        about a version, and the dates are right underneath it. */}
                    {index === 0 ? 'The version before this one' : `${index + 1} versions ago`}
                  </p>
                  <p className="pv-versions__meta">
                    {formatBytes(version.sizeBytes ?? 0)} · uploaded {formatDate(version.createdAt)} · replaced{' '}
                    {formatDate(version.supersededAt)}
                  </p>
                </div>
                <div className="pv-versions__actions">
                  {/* Downloading a version needs no restore first — that is the point of it being readable
                      in place (ARCHITECTURE.md §8, `getOwnedFileForRead`). */}
                  <Button variant="ghost" size="sm" onClick={() => downloadNode(version.id)}>
                    Download
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={restoringId === version.id}
                    disabled={restoringId !== null}
                    onClick={() => void handleRestore(version)}
                  >
                    Restore
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <p className="pv-versions__note">
          Versions use your allowance, because they really are stored. How many are kept is a household
          setting.
        </p>
      </div>
      <div className="pv-dialog__footer">
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
