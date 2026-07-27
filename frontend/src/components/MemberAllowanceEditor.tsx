import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Select } from '@/components/Select';
import { formatBytes } from '@/lib/format';
import { bytesToQuotaValue, quotaValueToBytes, QUOTA_UNIT_OPTIONS } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import './MemberAllowanceEditor.css';

interface MemberAllowanceEditorProps {
  memberName: string;
  currentQuotaBytes: number;
  usedBytes: number;
  /** Sum of every other member's allowance — this member's own quota is added back in live as they type. */
  otherMembersQuotaBytes: number;
  poolCapacityBytes: number;
  submitting?: boolean;
  serverError?: string | null;
  onSave: (newQuotaBytes: number) => void;
}

/**
 * Screens.md Screen 14 — the inline allowance editor on the One member page.
 * Unlike the modal ChangeAllowanceDialog on the Members list (Screen 13), this
 * lives directly in the page and shows the household-wide consequence of the
 * edit live, before it's saved — the screen calls for a warn-but-allow path
 * (over-promising the pool) and a hard block (below what the member already
 * uses), and both have to update as the admin types, not just on submit.
 */
export function MemberAllowanceEditor({
  memberName,
  currentQuotaBytes,
  usedBytes,
  otherMembersQuotaBytes,
  poolCapacityBytes,
  submitting = false,
  serverError = null,
  onSave,
}: MemberAllowanceEditorProps) {
  const initialQuota = bytesToQuotaValue(currentQuotaBytes);
  const [amount, setAmount] = useState(String(initialQuota.value));
  const [unit, setUnit] = useState<QuotaUnit>(initialQuota.unit);

  const parsedAmount = Number(amount);
  const amountIsValid = amount.trim() !== '' && Number.isFinite(parsedAmount) && parsedAmount > 0;
  const validationError = !amountIsValid && amount.trim() !== '' ? 'Enter an allowance greater than zero.' : undefined;

  const newQuotaBytes = amountIsValid ? quotaValueToBytes(parsedAmount, unit) : null;
  const newHouseholdTotal = otherMembersQuotaBytes + (newQuotaBytes ?? currentQuotaBytes);
  const isBelowUsage = newQuotaBytes !== null && newQuotaBytes < usedBytes;
  const isOverPool = newHouseholdTotal > poolCapacityBytes;
  const hasChanged = newQuotaBytes !== null && newQuotaBytes !== currentQuotaBytes;
  const canSave = hasChanged && amountIsValid && !isBelowUsage && !submitting;

  function handleSubmit() {
    if (!canSave || newQuotaBytes === null) return;
    onSave(newQuotaBytes);
  }

  return (
    <div className="pv-allowance-editor">
      <p className="pv-allowance-editor__label">Change allowance</p>

      {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}

      <div className="pv-allowance-editor__row">
        <div className="pv-allowance-editor__amount">
          <Input
            label="Allowance"
            type="number"
            min={0}
            value={amount}
            error={validationError}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setAmount(event.target.value)}
            disabled={submitting}
          />
        </div>
        <div className="pv-allowance-editor__unit">
          <Select
            label="Unit"
            options={QUOTA_UNIT_OPTIONS}
            value={unit}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => setUnit(event.target.value as QuotaUnit)}
            disabled={submitting}
          />
        </div>
        <Button size="sm" onClick={handleSubmit} disabled={!canSave} loading={submitting}>
          Save allowance
        </Button>
      </div>

      <p className="pv-allowance-editor__preview">
        If saved, the household's total promised capacity becomes{' '}
        <strong>{formatBytes(newHouseholdTotal)}</strong> against the pool's {formatBytes(poolCapacityBytes)} capacity.
      </p>

      {isBelowUsage && newQuotaBytes !== null && (
        <FormBanner tone="danger">
          {memberName} is already using {formatBytes(usedBytes)}. Lower the allowance no further than that.
        </FormBanner>
      )}

      {!isBelowUsage && isOverPool && (
        <FormBanner tone="warning">
          This pushes the household {formatBytes(newHouseholdTotal - poolCapacityBytes)} past what the pool holds. This
          is allowed, but {memberName} may meet a real limit sooner than this allowance suggests.
        </FormBanner>
      )}
    </div>
  );
}
