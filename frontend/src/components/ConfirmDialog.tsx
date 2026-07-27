import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import './ConfirmDialog.css';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  /**
   * Greys out the destructive action while the description explains what has to happen first —
   * used when the thing being confirmed genuinely can't proceed yet (e.g. a space that still holds
   * files). Better than letting the click through to a server error, which teaches nothing.
   */
  confirmDisabled?: boolean;
  loading?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The delete dialog from Screens.md Screen 7 — the only dangerous one, and
 * permanent, so it carries a danger-tinted icon and states the consequence
 * plainly. Shares the Dialog shell with Rename/New folder/Move.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  confirmDisabled = false,
  loading = false,
  error = null,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-confirm-title" role="alertdialog">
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
      <h2 className="pv-dialog__title" id="pv-confirm-title">
        {title}
      </h2>
      <p className="pv-dialog__description">{description}</p>
      {error && (
        <div className="pv-dialog__body">
          <FormBanner tone="danger">{error}</FormBanner>
        </div>
      )}
      <div className="pv-dialog__footer">
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
        <Button variant="destructive" size="sm" onClick={onConfirm} loading={loading} disabled={confirmDisabled}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
