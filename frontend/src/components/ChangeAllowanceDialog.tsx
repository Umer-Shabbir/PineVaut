import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Select } from '@/components/Select';
import { bytesToQuotaValue, quotaValueToBytes, QUOTA_UNIT_OPTIONS } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import './ChangeAllowanceDialog.css';

interface ChangeAllowanceDialogProps {
  open: boolean;
  memberName: string;
  currentQuotaBytes: number;
  submitting?: boolean;
  serverError?: string | null;
  onSubmit: (newQuotaBytes: number) => void;
  onCancel: () => void;
}

/** "Mira Alden" -> "Mira Alden's", "Chris" -> "Chris'". */
function possessive(name: string): string {
  return name.endsWith('s') ? `${name}'` : `${name}'s`;
}

/**
 * Screens.md Screen 13 — the change-allowance row action on the Members page.
 * The screen names the action but doesn't lay out this small dialog in detail,
 * so it follows the RenameDialog idiom: one focused field (here, amount + unit),
 * pre-filled, with inline validation and a server-error banner.
 */
export function ChangeAllowanceDialog({
  open,
  memberName,
  currentQuotaBytes,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: ChangeAllowanceDialogProps) {
  const initialQuota = bytesToQuotaValue(currentQuotaBytes);
  const [amount, setAmount] = useState(String(initialQuota.value));
  const [unit, setUnit] = useState<QuotaUnit>(initialQuota.unit);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      const next = bytesToQuotaValue(currentQuotaBytes);
      setAmount(String(next.value));
      setUnit(next.unit);
      setValidationError(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = Number(amount);
    if (!amount.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setValidationError('Enter an allowance greater than zero.');
      return;
    }
    setValidationError(null);
    onSubmit(quotaValueToBytes(parsed, unit));
  }

  return (
    <Dialog open={open} onClose={onCancel} labelledBy="pv-change-allowance-title">
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id="pv-change-allowance-title">
          Change {possessive(memberName)} allowance
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
          <div className="pv-change-allowance__row">
            <div className="pv-change-allowance__amount">
              <Input
                ref={inputRef}
                label="Allowance"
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
            <div className="pv-change-allowance__unit">
              <Select
                label="Unit"
                options={QUOTA_UNIT_OPTIONS}
                value={unit}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => setUnit(event.target.value as QuotaUnit)}
                disabled={submitting}
              />
            </div>
          </div>
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={submitting}>
            Save allowance
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
