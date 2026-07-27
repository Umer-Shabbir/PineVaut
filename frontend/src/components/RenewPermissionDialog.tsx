import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import type { PoolAccount } from '@/types/accounts';

interface RenewPermissionDialogProps {
  open: boolean;
  account: PoolAccount | null;
  waiting?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The step between Screens.md Screen 10's "Renew permission" action and Google's own screen.
 *
 * Screen 10 specifies the action but not the flow, and the flow has the same two-person problem
 * Screen 11 is built around: the admin clicks, but only that Drive's owner can sign in at Google.
 * Sending the admin straight to a pop-up would drop them into a sign-in for an account that isn't
 * theirs with no explanation, so this stages the handover the way step two of Screen 11 does — named
 * account, plain instruction, one primary action — and nothing more, because renewing is a single
 * action on a card rather than a wizard.
 *
 * Deliberately not the destructive dialog shell: renewing restores an account rather than risking one,
 * so it carries no danger mark and the primary action is the accent fill.
 */
export function RenewPermissionDialog({
  open,
  account,
  waiting = false,
  onConfirm,
  onCancel,
}: RenewPermissionDialogProps) {
  if (!account) {
    return (
      <Dialog open={false} onClose={onCancel} labelledBy="pv-renew-title">
        {null}
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-renew-title">
      <h2 className="pv-dialog__title" id="pv-renew-title">
        Renew permission for {account.googleEmail}
      </h2>
      <p className="pv-dialog__description">
        {account.ownerName} needs to sign in at Google&rsquo;s own screen, on this device, and approve the same
        access they gave when this Drive joined. Nothing about the pool changes — the files already stored here
        stay where they are.
      </p>
      <div className="pv-dialog__body">
        {waiting && (
          <FormBanner tone="info">
            Waiting for Google. Finish signing in in the window that opened, or close it to stop.
          </FormBanner>
        )}
      </div>
      <div className="pv-dialog__footer">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel}>
          {waiting ? 'Stop waiting' : 'Cancel'}
        </Button>
        <Button type="button" size="sm" onClick={onConfirm} loading={waiting}>
          Open Google&rsquo;s screen
        </Button>
      </div>
    </Dialog>
  );
}
