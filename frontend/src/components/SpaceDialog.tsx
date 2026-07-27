import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Select } from '@/components/Select';
import { Switch } from '@/components/Switch';
import { formatBytes } from '@/lib/format';
import { bytesToQuotaValue, quotaValueToBytes, QUOTA_UNIT_OPTIONS } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import type { Space } from '@/types/spaces';
import './SpaceDialog.css';

interface SpaceDialogProps {
  open: boolean;
  /** Absent when creating. */
  space?: Space | null;
  existingNames: string[];
  /** The member's whole allowance, and what their other capped spaces have already claimed. */
  quotaBytes: number;
  otherCappedBytes: number;
  submitting?: boolean;
  serverError?: string | null;
  onSubmit: (values: { name: string; allowanceBytes: number | null }) => void;
  onCancel: () => void;
}

/**
 * Create or edit one of the member's own spaces (DESIGN.md §3). Follows the idiom of the other
 * small forms here — RenameDialog for the single field, ChangeAllowanceDialog for the amount+unit
 * pair — because a space is the same kind of small, reversible decision.
 *
 * The cap is opt-in. A space with no cap is the normal case and the one every member starts with;
 * setting one is how a member reserves room for something specific. The dialog states the
 * consequence live rather than only on submit, so "you've already promised it all" arrives before
 * the save, not after (DESIGN.md §5).
 */
export function SpaceDialog({
  open,
  space = null,
  existingNames,
  quotaBytes,
  otherCappedBytes,
  submitting = false,
  serverError = null,
  onSubmit,
  onCancel,
}: SpaceDialogProps) {
  const [name, setName] = useState('');
  const [capped, setCapped] = useState(false);
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<QuotaUnit>('GB');
  const [nameError, setNameError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the form when the dialog opens — adjusting state during render
  // (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      const initialCap = space?.allowanceBytes ?? null;
      const initialQuota = bytesToQuotaValue(initialCap ?? quotaBytes);
      setName(space?.name ?? '');
      setCapped(initialCap !== null);
      setAmount(String(initialQuota.value));
      setUnit(initialQuota.unit);
      setNameError(null);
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

  const parsedAmount = Number(amount);
  const amountIsValid = amount.trim() !== '' && Number.isFinite(parsedAmount) && parsedAmount > 0;
  const allowanceBytes = capped && amountIsValid ? quotaValueToBytes(parsedAmount, unit) : null;

  const unclaimedBytes = Math.max(quotaBytes - otherCappedBytes, 0);
  const overPromises = allowanceBytes !== null && allowanceBytes > unclaimedBytes;
  const belowUsage = allowanceBytes !== null && space !== null && allowanceBytes < space.usedBytes;

  const amountError =
    capped && amount.trim() !== '' && !amountIsValid ? 'Enter an amount greater than zero.' : undefined;
  const canSubmit = name.trim() !== '' && (!capped || amountIsValid) && !overPromises && !belowUsage;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('Enter a name.');
      return;
    }
    if (existingNames.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      setNameError('You already have a space with this name.');
      return;
    }
    if (!canSubmit) return;
    onSubmit({ name: trimmed, allowanceBytes });
  }

  const titleId = 'pv-space-dialog-title';

  return (
    <Dialog open={open} onClose={onCancel} labelledBy={titleId}>
      <form onSubmit={handleSubmit} noValidate>
        <h2 className="pv-dialog__title" id={titleId}>
          {space ? `Edit "${space.name}"` : 'New space'}
        </h2>
        <div className="pv-dialog__body">
          {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

          <Input
            ref={inputRef}
            label="Space name"
            placeholder="Photos"
            value={name}
            error={nameError ?? undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setName(event.target.value);
              if (nameError) setNameError(null);
            }}
            disabled={submitting}
          />

          <div className="pv-space-dialog__cap-toggle">
            <Switch
              label="Set aside a fixed amount for this space"
              checked={capped}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setCapped(event.target.checked)}
              disabled={submitting}
            />
            <p className="pv-space-dialog__hint">
              {capped
                ? 'Uploads into this space stop at this amount, even if your overall allowance has room.'
                : `No limit of its own — this space can use whatever is left of your ${formatBytes(quotaBytes)} allowance.`}
            </p>
          </div>

          {capped && (
            <>
              <div className="pv-space-dialog__row">
                <div className="pv-space-dialog__amount">
                  <Input
                    label="Amount"
                    type="number"
                    min={0}
                    value={amount}
                    error={amountError}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setAmount(event.target.value)}
                    disabled={submitting}
                  />
                </div>
                <div className="pv-space-dialog__unit">
                  <Select
                    label="Unit"
                    options={QUOTA_UNIT_OPTIONS}
                    value={unit}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) => setUnit(event.target.value as QuotaUnit)}
                    disabled={submitting}
                  />
                </div>
              </div>

              {overPromises && (
                <FormBanner tone="danger">
                  You have {formatBytes(unclaimedBytes)} left to set aside. Lower another space first, or ask
                  your admin for a bigger allowance.
                </FormBanner>
              )}

              {!overPromises && belowUsage && space && (
                <FormBanner tone="danger">
                  This space already holds {formatBytes(space.usedBytes)}. Remove some files before setting a
                  smaller limit.
                </FormBanner>
              )}

              {!overPromises && !belowUsage && (
                <p className="pv-space-dialog__hint">
                  {formatBytes(unclaimedBytes)} of your allowance is not yet set aside for any space.
                </p>
              )}
            </>
          )}
        </div>
        <div className="pv-dialog__footer">
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={submitting} disabled={!canSubmit}>
            {space ? 'Save changes' : 'Create space'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
