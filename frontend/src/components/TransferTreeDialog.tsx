import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Select } from '@/components/Select';
import { formatBytes } from '@/lib/format';
import type { HouseholdMember, TreeTransfer } from '@/types/members';
import './TransferTreeDialog.css';

interface TransferTreeDialogProps {
  open: boolean;
  member: HouseholdMember | null;
  /** Everyone else in the household. Suspended members are offered but refused, and this says so first. */
  candidates: HouseholdMember[];
  submitting?: boolean;
  serverError?: string | null;
  /** Set once it has happened, which turns this dialog into the report. Null while it is still a question. */
  report?: TreeTransfer | null;
  /**
   * Files still waiting on the background re-key, polled while it runs. `Infinity` means "just started,
   * first read not back yet"; `0` means done; `null` means there is nothing to wait on (no job, or the
   * report hasn't arrived yet) — in all three of the last cases the report below is shown instead.
   */
  rekeyRemaining?: number | null;
  /** Set if the background re-key itself failed — shown instead of the progress bar, not instead of the report. */
  rekeyError?: string | null;
  onConfirm: (toUserId: string) => void;
  onDone: () => void;
  onCancel: () => void;
}

/**
 * Hands one member's whole tree to another, before removing them (Design.md §4.12).
 *
 * **Why this exists, and what it changes.** Architecture.md §3 justified destroying a departing member's
 * files with "there is nobody to inherit a departed member's tree" — which was true, and true because there
 * was no mechanism. This is the mechanism. It does not change what removal does: removing a member still
 * destroys everything they own, and that is still the only path by which a member's files can be destroyed.
 * What changes is that an admin now has something to do first.
 *
 * **Two phases in one dialog**, like ResetPasswordDialog and AddMemberDialog: a question, then a report. The
 * report is not a courtesy — an admin doing this is usually about to remove somebody, and "it worked" is not
 * enough to act on. They need to know which spaces were renamed on arrival (because the recipient already had
 * one by that name), how many sub-allowances were dropped, and whether this has put the recipient over their
 * allowance, which is warned about and never refused.
 *
 * Counts and bytes only, never a file or folder name — Screens.md Screen 14's rule holds here too. Space
 * names are shown, and that is deliberate and different: a space is a container the admin named or will now
 * see in the roster, not a file the member stored.
 */
export function TransferTreeDialog({
  open,
  member,
  candidates,
  submitting = false,
  serverError = null,
  report = null,
  rekeyRemaining = null,
  rekeyError = null,
  onConfirm,
  onDone,
  onCancel,
}: TransferTreeDialogProps) {
  const [toUserId, setToUserId] = useState('');
  const [prevOpen, setPrevOpen] = useState(open);

  // Reset on open by adjusting state during render rather than in an effect, as the other dialogs here do.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setToUserId('');
  }

  if (!member) {
    return (
      <Dialog open={false} onClose={onCancel} labelledBy="pv-transfer-title">
        {null}
      </Dialog>
    );
  }

  const recipient = candidates.find((c) => c.id === toUserId) ?? null;
  const recipientSuspended = recipient?.suspendedAt != null;
  const canConfirm = toUserId !== '' && !recipientSuspended && !submitting;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (canConfirm) onConfirm(toUserId);
  }

  // ── Re-keying in progress ────────────────────────────────────────────────
  //
  // Shown between the question and the report, only when there's actually something to wait on: ownership
  // already moved (the report exists), but the files' ciphertext hasn't caught up to their new owner's own
  // key yet (Architecture.md §6 "Per-user data keys"). Skipped entirely for an empty transfer, and skipped
  // once `rekeyRemaining` reaches 0 — at which point the report below renders as usual.
  if (report && rekeyRemaining !== null && rekeyRemaining !== 0 && !rekeyError) {
    return (
      <Dialog open={open} onClose={() => {}} labelledBy="pv-transfer-title">
        <h2 className="pv-dialog__title" id="pv-transfer-title">
          Making {report.files === 1 ? 'this file' : 'these files'} readable for their new owner
        </h2>
        <div className="pv-dialog__body">
          <p className="pv-transfer__summary">
            {report.spaces} {report.spaces === 1 ? 'space' : 'spaces'} and {report.files}{' '}
            {report.files === 1 ? 'file' : 'files'} now belong to their new owner, but each file still has to be
            re-sealed with their own key before they can actually open it. This runs in the background and can
            take a while for a large tree — you can leave this open or come back later; it keeps going either way.
          </p>
          <p className="pv-transfer__consequence">
            {Number.isFinite(rekeyRemaining)
              ? `${rekeyRemaining.toLocaleString()} ${rekeyRemaining === 1 ? 'file' : 'files'} left to re-seal…`
              : 'Starting…'}
          </p>
        </div>
      </Dialog>
    );
  }

  if (report && rekeyError) {
    return (
      <Dialog open={open} onClose={onDone} labelledBy="pv-transfer-title">
        <h2 className="pv-dialog__title" id="pv-transfer-title">
          The transfer needs another look
        </h2>
        <div className="pv-dialog__body">
          <FormBanner tone="danger">{rekeyError}</FormBanner>
          <p className="pv-transfer__summary">
            Ownership already moved — {report.files} {report.files === 1 ? 'file' : 'files'} belongs to their new
            owner — but re-sealing them with the new owner's own key ran into a problem. It will keep retrying in
            the background; check back from this page, or the Jobs list, once it has had a chance to.
          </p>
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" size="sm" onClick={onDone}>
            Done
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── The report half ──────────────────────────────────────────────────────
  if (report) {
    return (
      <Dialog open={open} onClose={onDone} labelledBy="pv-transfer-title">
        <h2 className="pv-dialog__title" id="pv-transfer-title">
          {report.spaces === 0 ? `${member.displayName} had nothing to hand over` : 'Handed over'}
        </h2>
        <div className="pv-dialog__body">
          {report.spaces === 0 ? (
            <p className="pv-transfer__summary">
              {member.displayName} owned no spaces, so nothing moved. They can be removed without losing anything.
            </p>
          ) : (
            <p className="pv-transfer__summary">
              {report.spaces} {report.spaces === 1 ? 'space' : 'spaces'} and {report.files}{' '}
              {report.files === 1 ? 'file' : 'files'} ({formatBytes(report.bytes)}) now belong to{' '}
              {recipient?.displayName ?? 'the new owner'}. Everything kept the structure {member.displayName} gave
              it.
            </p>
          )}

          {report.renamed.length > 0 && (
            <div className="pv-transfer__renamed">
              <p className="pv-transfer__renamed-label">
                {report.renamed.length === 1 ? 'One space was renamed' : `${report.renamed.length} spaces were renamed`}{' '}
                — the new owner already had a space by that name.
              </p>
              <ul className="pv-transfer__renamed-list">
                {report.renamed.map((r) => (
                  <li key={`${r.from}-${r.to}`}>
                    {r.from} → <strong>{r.to}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.allowancesCleared > 0 && (
            <FormBanner tone="info">
              {report.allowancesCleared === 1
                ? 'One transferred space had its own storage cap, which was cleared.'
                : `${report.allowancesCleared} transferred spaces had their own storage caps, which were cleared.`}{' '}
              A cap set by somebody who has left is not a decision the new owner made, and keeping it could push
              their capped spaces past their allowance. They arrive uncapped.
            </FormBanner>
          )}

          {report.overBytes > 0 && (
            <FormBanner tone="warning">
              This puts {recipient?.displayName ?? 'the new owner'} {formatBytes(report.overBytes)} over their
              allowance. Nothing was refused and nothing will be deleted, but they cannot upload anything more until
              their allowance is raised or they free up space.
            </FormBanner>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" size="sm" onClick={onDone}>
            Done
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── The question half ────────────────────────────────────────────────────
  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-transfer-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-transfer-title">
          Hand over {member.displayName}'s files
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

          <p className="pv-transfer__summary">
            Everything {member.displayName} owns moves to another member, spaces and all, keeping the structure they
            gave it. Do this before removing them — removal destroys what they own and cannot be undone.
          </p>

          {candidates.length === 0 ? (
            <FormBanner tone="warning">
              There is nobody else in the household to hand these files to. Add a member first.
            </FormBanner>
          ) : (
            <Select
              label="New owner"
              value={toUserId}
              options={[
                { value: '', label: 'Choose a member…' },
                ...candidates.map((c) => ({
                  value: c.id,
                  label: c.suspendedAt != null ? `${c.displayName} (suspended)` : c.displayName,
                })),
              ]}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setToUserId(event.target.value)}
              disabled={submitting}
            />
          )}

          {/* Refused by the server, so it is said before the request rather than reported after one. */}
          {recipientSuspended && (
            <FormBanner tone="warning">
              {recipient?.displayName} is suspended and cannot sign in, so they would not be able to reach these
              files. Reinstate them first, or choose somebody else.
            </FormBanner>
          )}

          {recipient && !recipientSuspended && (
            <p className="pv-transfer__consequence">
              {member.usedBytes > 0 ? formatBytes(member.usedBytes) : 'Nothing'} moves onto{' '}
              {recipient.displayName}'s {formatBytes(recipient.quotaBytes)} allowance, of which{' '}
              {formatBytes(recipient.usedBytes)} is already used.
              {member.usedBytes + recipient.usedBytes > recipient.quotaBytes && (
                <>
                  {' '}
                  That will put them over it — allowed, but they will not be able to upload anything more until it
                  is raised.
                </>
              )}
            </p>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canConfirm} loading={submitting}>
            Hand over
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
