import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { InviteLinkReveal } from '@/components/InviteLinkReveal';
import type { MemberInvite } from '@/types/members';

interface ResetPasswordDialogProps {
  open: boolean;
  memberName: string;
  submitting?: boolean;
  serverError?: string | null;
  invite: MemberInvite | null;
  onConfirm: () => void;
  onDone: () => void;
  onCancel: () => void;
}

const TITLE_ID = 'pv-reset-password-title';

/**
 * Screens.md Screen 13 — the reset-password row action. The screen names the action without laying out its
 * own dialog, saying only that it reuses the same one-time handover described for adding a member (part
 * two, once created). So this single Dialog instance covers a confirm step (`invite` is null) and, once the
 * server has done it, the identical reveal step from AddMemberDialog — Close is the only way out of that
 * state.
 *
 * The confirm copy says the two things that are actually true of the reset now: the old password stops
 * working straight away, and any invite already outstanding is cancelled by this one.
 */
export function ResetPasswordDialog({
  open,
  memberName,
  submitting = false,
  serverError = null,
  invite,
  onConfirm,
  onDone,
  onCancel,
}: ResetPasswordDialogProps) {
  return (
    <Dialog open={open} onClose={invite ? onDone : onCancel} labelledBy={TITLE_ID}>
      {invite ? (
        <>
          <h2 className="pv-dialog__title" id={TITLE_ID}>
            New invite link for {memberName}
          </h2>
          <div className="pv-dialog__body">
            <InviteLinkReveal memberName={memberName} inviteUrl={invite.url} expiresAt={invite.expiresAt} />
          </div>
          <div className="pv-dialog__footer">
            <Button type="button" size="sm" onClick={onDone}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 className="pv-dialog__title" id={TITLE_ID}>
            Reset password for {memberName}?
          </h2>
          <p className="pv-dialog__description">
            Their current password stops working immediately, and you'll get a link to send them so they can
            choose a new one. Any invite link they already have stops working too.
          </p>
          {serverError && (
            <div className="pv-dialog__body">
              <FormBanner tone="danger">{serverError}</FormBanner>
            </div>
          )}
          <div className="pv-dialog__footer">
            <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
              Cancel
            </Button>
            <Button type="button" size="sm" loading={submitting} onClick={onConfirm}>
              Reset password
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
