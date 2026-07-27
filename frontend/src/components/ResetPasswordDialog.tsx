import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { TempPasswordReveal } from '@/components/TempPasswordReveal';

interface ResetPasswordDialogProps {
  open: boolean;
  memberName: string;
  submitting?: boolean;
  serverError?: string | null;
  tempPassword: string | null;
  onConfirm: () => void;
  onDone: () => void;
  onCancel: () => void;
}

const TITLE_ID = 'pv-reset-password-title';

/**
 * Screens.md Screen 13 — the reset-password row action. The screen names the
 * action without laying out its own dialog, saying only that it reuses the
 * same one-time temporary-password handover described for adding a member
 * (part two, once created). So this single Dialog instance covers a confirm
 * step (tempPassword is null) and, once the parent page has simulated the
 * reset, the identical reveal step from AddMemberDialog (tempPassword is set)
 * — Close is the only way out of that state.
 */
export function ResetPasswordDialog({
  open,
  memberName,
  submitting = false,
  serverError = null,
  tempPassword,
  onConfirm,
  onDone,
  onCancel,
}: ResetPasswordDialogProps) {
  return (
    <Dialog open={open} onClose={tempPassword ? onDone : onCancel} labelledBy={TITLE_ID}>
      {tempPassword ? (
        <>
          <h2 className="pv-dialog__title" id={TITLE_ID}>
            Temporary password for {memberName}
          </h2>
          <div className="pv-dialog__body">
            <TempPasswordReveal memberName={memberName} tempPassword={tempPassword} />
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
            They'll need a new temporary password to log in again, and their old one stops working
            immediately.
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
