import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Radio } from '@/components/Radio';
import { Select } from '@/components/Select';
import { formatBytes } from '@/lib/format';
import { bytesToQuotaValue, quotaValueToBytes, QUOTA_UNIT_OPTIONS } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import type { PoolAccount } from '@/types/accounts';
import './DriveHeadroomDialog.css';

interface DriveHeadroomDialogProps {
  open: boolean;
  account: PoolAccount | null;
  /** The household setting, so "follow it" can name the number it is following. */
  householdReserveBytes: number;
  submitting?: boolean;
  serverError?: string | null;
  /** `null` means "follow the household setting" — a real choice, not an empty field. */
  onSubmit: (reserveBytes: number | null) => void;
  onCancel: () => void;
}

/**
 * How much free space PineVault leaves alone on one Drive (Architecture.md §11, Design.md §4.12).
 *
 * **Why the two-way choice is a radio rather than an empty field.** "Follow the household setting" and
 * "keep exactly this much" are different decisions with different futures: the first keeps tracking the
 * setting as an admin moves it, the second does not. A blank number box would collapse them — clearing the
 * field to mean "default" is indistinguishable from clearing it to type a new value, and the dialog could
 * not tell an admin which of the two they had chosen. So it is stated.
 *
 * Follows the ChangeAllowanceDialog idiom otherwise: one pre-filled amount-and-unit pair, inline
 * validation, a banner for whatever the server refuses.
 */
export function DriveHeadroomDialog({
  open,
  account,
  householdReserveBytes,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: DriveHeadroomDialogProps) {
  const [mode, setMode] = useState<'household' | 'own'>('household');
  const [amount, setAmount] = useState('0');
  const [unit, setUnit] = useState<QuotaUnit>('GB');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset on open by adjusting state during render rather than in an effect, as the other dialogs here do
  // (https://react.dev/learn/you-might-not-need-an-effect).
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      // Pre-filled with the household figure even when following it, so switching to "its own" starts from
      // what is in force rather than from zero — zero would be a reserve of nothing, which is a real and
      // quite different setting to fat-finger into place.
      const start = bytesToQuotaValue(account?.reserveBytes ?? householdReserveBytes);
      setMode(account?.reserveBytes === null || account === null ? 'household' : 'own');
      setAmount(String(start.value));
      setUnit(start.unit);
      setValidationError(null);
    }
  }

  useEffect(() => {
    if (!open || mode !== 'own') return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, mode]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'household') {
      onSubmit(null);
      return;
    }
    const parsed = Number(amount);
    if (!amount.trim() || !Number.isFinite(parsed) || parsed < 0) {
      setValidationError('Enter an amount of free space to keep, or zero to use the whole Drive.');
      return;
    }
    setValidationError(null);
    onSubmit(quotaValueToBytes(parsed, unit));
  }

  const freeBytes = account ? Math.max(account.totalBytes - account.usedBytes, 0) : 0;

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-headroom-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-headroom-title">
          Headroom on {account?.googleEmail ?? 'this Drive'}
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

          <p className="pv-headroom__intro">
            PineVault leaves this much of the Drive free, so its owner still has room for their own files. It is
            held back from the pool rather than used — raise it for a Drive somebody uses day to day.
          </p>

          <div className="pv-headroom__choices">
            <Radio
              name="pv-headroom-mode"
              label={`Follow the household setting (${formatBytes(householdReserveBytes)})`}
              checked={mode === 'household'}
              onChange={() => setMode('household')}
              disabled={submitting}
            />
            <Radio
              name="pv-headroom-mode"
              label="Keep its own amount free"
              checked={mode === 'own'}
              onChange={() => setMode('own')}
              disabled={submitting}
            />
          </div>

          {mode === 'own' && (
            <div className="pv-headroom__row">
              <div className="pv-headroom__amount">
                <Input
                  ref={inputRef}
                  label="Keep free"
                  type="number"
                  min={0}
                  value={amount}
                  error={validationError ?? undefined}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    setAmount(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  disabled={submitting}
                />
              </div>
              <div className="pv-headroom__unit">
                <Select
                  label="Unit"
                  options={QUOTA_UNIT_OPTIONS}
                  value={unit}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) => setUnit(event.target.value as QuotaUnit)}
                  disabled={submitting}
                />
              </div>
            </div>
          )}

          {/* Named rather than computed into a verdict. A reserve above the free space isn't an error — it
              just means the pool writes nothing more here until the owner frees something up, which is a
              legitimate way to wind a Drive down gently, and the admin is the one who can tell. */}
          {account && (
            <p className="pv-headroom__context">
              {account.googleEmail} has {formatBytes(freeBytes)} free of {formatBytes(account.totalBytes)}.
            </p>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={submitting}>
            Save headroom
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
