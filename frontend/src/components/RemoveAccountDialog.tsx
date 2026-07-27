import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { formatBytes } from '@/lib/format';
import type { PoolAccount } from '@/types/accounts';
import './RemoveAccountDialog.css';

/**
 * Copies every file keeps, on that many different Drives (Architecture.md §7). Declared here rather
 * than imported: the two projects share no code, only agreed values (AGENTS.md §2 #10). The backend's
 * copy is `REPLICA_COUNT` in backend/src/services/storage.ts and is the one that actually enforces.
 */
const REPLICA_COUNT = 2;

interface RemoveAccountDialogProps {
  open: boolean;
  account: PoolAccount | null;
  allAccounts: PoolAccount[];
  submitting?: boolean;
  serverError?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Screens.md Screen 12 — Remove a Drive from the pool: the single most
 * consequential confirmation in the product. States which account is going,
 * how much capacity the pool loses and what remains, how many files
 * currently keep a copy there, and whether the rest of the pool has room to
 * rebuild those copies elsewhere.
 *
 * When there isn't room, the action is blocked outright — no type-to-confirm
 * field, no way to proceed anyway, the destructive button stays disabled no
 * matter what. When there is room, the admin must type the account address
 * before "Remove from pool" goes live.
 */
export function RemoveAccountDialog({
  open,
  account,
  allAccounts,
  submitting = false,
  serverError = null,
  onConfirm,
  onCancel,
}: RemoveAccountDialogProps) {
  const [confirmValue, setConfirmValue] = useState('');
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setConfirmValue('');
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // The parent only ever opens this with a real account, but TypeScript
  // strict needs the null case handled defensively.
  if (!account) {
    return (
      <Dialog open={false} onClose={onCancel} labelledBy="pv-remove-account-title">
        {null}
      </Dialog>
    );
  }

  const remainingBytes = allAccounts
    .filter((candidate) => candidate.id !== account.id)
    .reduce((sum, candidate) => sum + candidate.totalBytes, 0);

  const otherActive = allAccounts.filter(
    (candidate) => candidate.id !== account.id && candidate.status === 'active',
  );

  const otherFreeBytes = otherActive.reduce(
    (sum, candidate) => sum + Math.max(candidate.totalBytes - candidate.usedBytes, 0),
    0,
  );

  // Compared against `storedBytes`, not `usedBytes`: only what PineVault put on this Drive has to be
  // rebuilt, while `usedBytes` also counts the owner's own files (see the type's own note).
  //
  // The second condition is the one that is easy to miss. Every file keeps its copies on REPLICA_COUNT
  // *different* Drives, and the departing one can't be among them, so that many others have to remain —
  // free space alone can't save a two-Drive pool. The backend enforces both (backend/src/services/
  // accounts.ts `preflightRemoval`); this mirrors them so the dialog can explain rather than just fail.
  const hasSomethingToRebuild = account.filesWithCopyHere > 0;
  const enoughAccountsRemain = otherActive.length >= REPLICA_COUNT;
  const enoughSpaceRemains = otherFreeBytes >= account.storedBytes;
  const hasRoom = !hasSomethingToRebuild || (enoughAccountsRemain && enoughSpaceRemains);
  const canConfirm = hasRoom && confirmValue.trim().toLowerCase() === account.googleEmail.toLowerCase();

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (canConfirm) onConfirm();
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-remove-account-title" role="alertdialog">
      <form onSubmit={handleSubmit} noValidate>
        <div className="pv-dialog__icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path
              d="M10 3.5l7.8 13.5H2.2L10 3.5Z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <path d="M10 8.3v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="10" cy="14.6" r="0.9" fill="currentColor" />
          </svg>
        </div>
        <h2 className="pv-dialog__title" id="pv-remove-account-title">
          Remove {account.googleEmail} from the pool
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
          <p className="pv-remove-account__summary">
            This Drive belongs to {account.ownerName}. Once it's removed, it stops contributing storage to
            the pool.
          </p>
          <dl className="pv-remove-account__facts">
            <div className="pv-remove-account__fact">
              <dt>Capacity</dt>
              <dd>
                The pool loses {formatBytes(account.totalBytes)} and will total {formatBytes(remainingBytes)}.
              </dd>
            </div>
            <div className="pv-remove-account__fact">
              <dt>Files affected</dt>
              <dd>
                {hasSomethingToRebuild ? (
                  <>
                    {account.filesWithCopyHere} file{account.filesWithCopyHere === 1 ? '' : 's'} currently
                    keep a copy on this Drive, totalling {formatBytes(account.storedBytes)}. Those copies
                    have to be rebuilt on other accounts before removal can finish.
                  </>
                ) : (
                  <>No files keep a copy on this Drive, so nothing has to be rebuilt.</>
                )}
              </dd>
            </div>
          </dl>
          {hasRoom ? (
            <>
              <p className="pv-remove-account__reassurance">
                {hasSomethingToRebuild
                  ? 'The rest of the pool has room to rebuild them, which happens in the background after you confirm.'
                  : 'This Drive can be removed right away.'}
              </p>
              <Input
                ref={inputRef}
                label="Type the account address to confirm"
                placeholder={account.googleEmail}
                value={confirmValue}
                onChange={(e) => setConfirmValue(e.target.value)}
                disabled={submitting}
              />
            </>
          ) : (
            <FormBanner tone="warning">
              {!enoughAccountsRemain
                ? `Removing this Drive would leave ${otherActive.length} working ${
                    otherActive.length === 1 ? 'account' : 'accounts'
                  } in the pool, and every file needs a copy on ${REPLICA_COUNT} different ones. Add another Drive to the pool first.`
                : `The rest of the pool has ${formatBytes(otherFreeBytes)} free and these copies need ${formatBytes(
                    account.storedBytes,
                  )}. Free up space or add another account, then try again.`}
            </FormBanner>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="destructive" size="sm" disabled={!canConfirm} loading={submitting}>
            Remove from pool
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
