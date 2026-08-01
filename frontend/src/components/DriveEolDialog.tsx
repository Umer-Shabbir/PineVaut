import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Radio } from '@/components/Radio';
import { formatDate } from '@/lib/format';
import type { PoolAccount } from '@/types/accounts';
import './DriveEolDialog.css';

interface DriveEolDialogProps {
  open: boolean;
  account: PoolAccount | null;
  submitting?: boolean;
  serverError?: string | null;
  /** `null` clears the date — a real choice, not an empty field, exactly as DriveHeadroomDialog's null. */
  onSubmit: (eolAt: string | null) => void;
  onCancel: () => void;
}

/** `<input type="date">`'s own format, and what the server accepts back as a date-only ISO string. */
function toDateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}

/**
 * A Drive's planned end of life (Architecture.md §7 "Drive lifecycle", Design.md §4.12-adjacent).
 *
 * **Why the two-way choice is a radio rather than an empty field**, the same reasoning
 * DriveHeadroomDialog gives for its own pair: "no date set" and "set a date" are different decisions,
 * and a blank date field cannot tell the two apart — clearing it to mean "no schedule" looks identical to
 * clearing it to type a new one. So it is stated outright.
 *
 * Setting a date does not start anything by itself. It only tells the scheduled maintenance when to
 * begin emptying this Drive ahead of that day — the copy under the field says so, because a date field
 * beside a Drive's storage figures could otherwise read as an immediate action.
 */
export function DriveEolDialog({
  open,
  account,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: DriveEolDialogProps) {
  const [mode, setMode] = useState<'none' | 'set'>('none');
  const [date, setDate] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);

  // Reset on open by adjusting state during render, as the sibling dialogs in this folder do
  // (https://react.dev/learn/you-might-not-need-an-effect).
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      const existing = toDateInputValue(account?.eolAt ?? null);
      setMode(existing ? 'set' : 'none');
      setDate(existing);
      setValidationError(null);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'none') {
      onSubmit(null);
      return;
    }
    if (!date) {
      setValidationError('Choose a date, or switch back to "No end-of-life date".');
      return;
    }
    setValidationError(null);
    onSubmit(`${date}T00:00:00.000Z`);
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-eol-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-eol-title">
          End of life for {account?.googleEmail ?? 'this Drive'}
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

          <p className="pv-eol__intro">
            If this Drive is going away on a schedule — a rental ending, an account closing — set the date
            here. PineVault starts moving its files to other Drives automatically ahead of that day, the
            same way "Remove from pool" does on demand, and removes it from the pool once everything is
            safely elsewhere. Nothing changes about this Drive today just because a date is set.
          </p>

          <div className="pv-eol__choices">
            <Radio
              name="pv-eol-mode"
              label="No end-of-life date"
              checked={mode === 'none'}
              onChange={() => setMode('none')}
              disabled={submitting}
            />
            <Radio
              name="pv-eol-mode"
              label="Set a date"
              checked={mode === 'set'}
              onChange={() => setMode('set')}
              disabled={submitting}
            />
          </div>

          {mode === 'set' && (
            <div className="pv-eol__row">
              <Input
                label="End of life"
                type="date"
                value={date}
                error={validationError ?? undefined}
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  setDate(event.target.value);
                  if (validationError) setValidationError(null);
                }}
                disabled={submitting}
              />
            </div>
          )}

          {account?.eolAt && (
            <p className="pv-eol__context">Currently set to {formatDate(account.eolAt)}.</p>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={submitting}>
            Save end of life
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
