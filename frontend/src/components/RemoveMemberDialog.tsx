import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { formatBytes } from '@/lib/format';
import type { PoolAccount } from '@/types/accounts';
import type { HouseholdMember } from '@/types/members';
import './RemoveMemberDialog.css';

interface RemoveMemberDialogProps {
  open: boolean;
  member: HouseholdMember | null;
  /** Pooled Drives this member linked. Any at all blocks the removal. */
  pooledDrives: PoolAccount[];
  submitting?: boolean;
  serverError?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Confirmation for removing someone from the household — the action Screens.md Screen 13 and Screen 14
 * both offer plainly, spelled out here because removing a member deletes everything they have stored
 * (product decision, 2026-07-27) and Design.md §5 asks a destructive action to state its consequence.
 *
 * Deliberately built on Screen 12's pattern rather than on the plain ConfirmDialog it replaces: it
 * states what is about to be destroyed, blocks outright when it cannot proceed, and otherwise requires
 * the admin to type the member's name before the destructive button goes live. Screens.md specifies that
 * shape for removing a *Drive* and not for removing a person; reusing it is an addition beyond the
 * literal spec, made because the two actions are equally irreversible.
 *
 * It states how much storage is going but never a file count, and nothing about which files: Screen 14
 * is explicit that the admin's own interface must not reveal what a member has stored — "not their
 * names, not their types, not their folder structure, not a count".
 */
export function RemoveMemberDialog({
  open,
  member,
  pooledDrives,
  submitting = false,
  serverError = null,
  onConfirm,
  onCancel,
}: RemoveMemberDialogProps) {
  const [confirmValue, setConfirmValue] = useState('');
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render (rather than in an effect)
  // per https://react.dev/learn/you-might-not-need-an-effect.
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

  // The parent only ever opens this with a real member, but TypeScript strict needs the null case
  // handled defensively.
  if (!member) {
    return (
      <Dialog open={false} onClose={onCancel} labelledBy="pv-remove-member-title">
        {null}
      </Dialog>
    );
  }

  // A Drive they linked holds copies of *other* people's files, so it has to leave the pool through
  // Screen 12's flow — which rebuilds those copies elsewhere first — before this member can go. The
  // backend refuses this case too (backend/src/services/members.ts); this mirrors it so the dialog can
  // explain rather than just fail.
  const blockedByDrives = pooledDrives.length > 0;
  const canConfirm =
    !blockedByDrives && confirmValue.trim().toLowerCase() === member.displayName.trim().toLowerCase();

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (canConfirm) onConfirm();
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-remove-member-title" role="alertdialog">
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
        <h2 className="pv-dialog__title" id="pv-remove-member-title">
          Remove {member.displayName} from the household
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
          <p className="pv-remove-member__summary">
            {member.email} will no longer be able to log in, and everything {member.displayName} has stored
            will be permanently deleted. This can't be undone.
          </p>
          <dl className="pv-remove-member__facts">
            <div className="pv-remove-member__fact">
              <dt>Their files</dt>
              <dd>
                {member.usedBytes > 0 ? (
                  <>
                    {formatBytes(member.usedBytes)} of stored files will be deleted, and that space returns
                    to the pool.
                  </>
                ) : (
                  <>{member.displayName} has nothing stored, so nothing will be deleted.</>
                )}
              </dd>
            </div>
            <div className="pv-remove-member__fact">
              <dt>Their allowance</dt>
              <dd>
                The {formatBytes(member.quotaBytes)} promised to them stops counting against the
                household's total.
              </dd>
            </div>
          </dl>
          {blockedByDrives ? (
            <FormBanner tone="warning">
              {pooledDrives.length === 1
                ? `${pooledDrives[0].googleEmail} is one of the pooled Drives and holds copies of other people's files. Remove it from the pool first — that rebuilds those copies elsewhere — then remove ${member.displayName}.`
                : `${pooledDrives.length} of the pooled Drives were linked by ${member.displayName} and hold copies of other people's files. Remove them from the pool first, then remove ${member.displayName}.`}
            </FormBanner>
          ) : (
            <Input
              ref={inputRef}
              label="Type their name to confirm"
              placeholder={member.displayName}
              value={confirmValue}
              onChange={(e) => setConfirmValue(e.target.value)}
              disabled={submitting}
            />
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="destructive" size="sm" disabled={!canConfirm} loading={submitting}>
            Remove member
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
