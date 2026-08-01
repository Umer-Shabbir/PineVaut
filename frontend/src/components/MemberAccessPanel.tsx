import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Select } from '@/components/Select';
import { StatusPill } from '@/components/StatusPill';
import { Switch } from '@/components/Switch';
import { formatBytes, formatDate } from '@/lib/format';
import { bytesToQuotaValue, quotaValueToBytes, QUOTA_UNIT_OPTIONS } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import type { HouseholdMember, MemberLimits } from '@/types/members';
import './MemberAccessPanel.css';

interface MemberAccessPanelProps {
  member: HouseholdMember;
  /** True when this row is the signed-in admin — they cannot suspend themselves, and the panel says why. */
  isSelf: boolean;
  /** Suspending the last admin who is still signed-in-able is refused; the panel does not offer it. */
  isLastActiveAdmin: boolean;
  savingAccess?: boolean;
  savingLimits?: boolean;
  accessError?: string | null;
  limitsError?: string | null;
  onSetSuspended: (suspended: boolean) => void;
  onSetReadOnly: (readOnly: boolean) => void;
  onRequirePasswordChange: () => void;
  onSaveLimits: (limits: MemberLimits) => void;
}

/**
 * The per-member access controls on the One member page (Design.md §4.12, Screens.md Screen 14).
 *
 * **What this panel is for.** Until now an admin had exactly two answers to "this person shouldn't be doing
 * that": change their allowance, or remove them — and removal destroys everything they own and cannot be
 * undone. Everything here sits in that gap. Suspension is the reversible version of removal. Read-only is the
 * reversible version of "stop uploading". A forced password change is the light version of a reset. The
 * per-file cap and the warning threshold are the two things an allowance could never say, because an
 * allowance is one number that is either met or exceeded.
 *
 * Each control states its own consequence in a sentence, because none of them is guessable from its label:
 * "suspend" does not obviously preserve files, "read-only" does not obviously still permit renaming, and a
 * "warning threshold" that refused something would be a different feature.
 */
export function MemberAccessPanel({
  member,
  isSelf,
  isLastActiveAdmin,
  savingAccess = false,
  savingLimits = false,
  accessError = null,
  limitsError = null,
  onSetSuspended,
  onSetReadOnly,
  onRequirePasswordChange,
  onSaveLimits,
}: MemberAccessPanelProps) {
  const suspended = member.suspendedAt !== null;
  const readOnly = member.readOnlyAt !== null;

  // `''` is the empty field and means "no limit", which is a real value rather than an unfinished edit — so
  // the two are stored as strings and read as null when blank rather than being validated into existence.
  const initialUpload = member.maxUploadBytes === null ? null : bytesToQuotaValue(member.maxUploadBytes);
  const initialSoft = member.softQuotaBytes === null ? null : bytesToQuotaValue(member.softQuotaBytes);
  const [uploadAmount, setUploadAmount] = useState(initialUpload === null ? '' : String(initialUpload.value));
  const [uploadUnit, setUploadUnit] = useState<QuotaUnit>(initialUpload?.unit ?? 'GB');
  const [softAmount, setSoftAmount] = useState(initialSoft === null ? '' : String(initialSoft.value));
  const [softUnit, setSoftUnit] = useState<QuotaUnit>(initialSoft?.unit ?? 'GB');

  function parseField(amount: string, unit: QuotaUnit): number | null | 'invalid' {
    if (amount.trim() === '') return null;
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed < 0) return 'invalid';
    return quotaValueToBytes(parsed, unit);
  }

  const parsedUpload = parseField(uploadAmount, uploadUnit);
  const parsedSoft = parseField(softAmount, softUnit);
  const uploadInvalid = parsedUpload === 'invalid' || parsedUpload === 0;
  const softInvalid = parsedSoft === 'invalid';

  // Checked here as well as on the server, because it is the one refusal an admin can see coming: a threshold
  // above the allowance could never fire, so saying so before the request is more use than a server error
  // after it. The server still refuses it — this shapes what is offered, not what is permitted.
  const softAboveAllowance =
    typeof parsedSoft === 'number' && parsedSoft > member.quotaBytes;

  const limitsChanged =
    (typeof parsedUpload === 'number' ? parsedUpload : null) !== member.maxUploadBytes ||
    (typeof parsedSoft === 'number' ? parsedSoft : null) !== member.softQuotaBytes;
  const canSaveLimits = limitsChanged && !uploadInvalid && !softInvalid && !softAboveAllowance && !savingLimits;

  function handleSaveLimits() {
    if (!canSaveLimits) return;
    onSaveLimits({
      maxUploadBytes: typeof parsedUpload === 'number' ? parsedUpload : null,
      softQuotaBytes: typeof parsedSoft === 'number' ? parsedSoft : null,
    });
  }

  return (
    <div className="pv-member-access">
      {accessError && <FormBanner tone="danger">{accessError}</FormBanner>}

      {/* Stated at the top when either is in force, so an admin arriving to work out why somebody is stuck
          reads the answer before the controls. Both, when both are true — they are independent. */}
      {(suspended || readOnly) && (
        <div className="pv-member-access__current">
          {suspended && (
            <StatusPill tone="danger">Suspended since {formatDate(member.suspendedAt!)}</StatusPill>
          )}
          {readOnly && <StatusPill tone="warning">Read-only since {formatDate(member.readOnlyAt!)}</StatusPill>}
        </div>
      )}

      <div className="pv-member-access__control">
        <Switch
          label="Suspend this account"
          checked={suspended}
          disabled={savingAccess || isSelf || (isLastActiveAdmin && !suspended)}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onSetSuspended(event.target.checked)}
        />
        <p className="pv-member-access__help">
          {isSelf
            ? 'You cannot suspend your own account — there would be no way back in.'
            : isLastActiveAdmin && !suspended
              ? `${member.displayName} is the only admin who can still sign in. Suspending them would leave the household with no way to administer it.`
              : suspended
                ? `${member.displayName} cannot sign in. Every file they have is kept, and turning this off restores their access exactly as it was.`
                : `They will not be able to sign in. Nothing they have stored is touched — this is the reversible answer, unlike removing them.`}
        </p>
      </div>

      <div className="pv-member-access__control">
        <Switch
          label="Read-only"
          checked={readOnly}
          disabled={savingAccess}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onSetReadOnly(event.target.checked)}
        />
        <p className="pv-member-access__help">
          {readOnly
            ? `${member.displayName} can browse, search, preview and download. Uploading, copying and deleting are refused; renaming and organising still work.`
            : 'They keep browsing and downloading everything they have, but cannot upload, copy or delete. Renaming, moving and organising still work — the line is drawn at changing what the pool stores.'}
        </p>
      </div>

      <div className="pv-member-access__control">
        <Button variant="secondary" size="sm" disabled={savingAccess} onClick={onRequirePasswordChange}>
          Ask for a new password
        </Button>
        <p className="pv-member-access__help">
          {member.mustChangePassword
            ? 'They will be asked to choose a new password next time they sign in.'
            : 'Their current password keeps working and they choose a replacement next time they sign in. Nothing to hand over — unlike Reset password, which replaces it now and produces a link.'}
        </p>
      </div>

      <div className="pv-member-access__limits">
        <p className="pv-member-access__limits-label">Limits</p>
        {limitsError && <FormBanner tone="danger">{limitsError}</FormBanner>}

        <div className="pv-member-access__row">
          <div className="pv-member-access__amount">
            <Input
              label="Largest single upload"
              type="number"
              min={0}
              placeholder="No limit"
              value={uploadAmount}
              error={uploadInvalid ? 'Enter a size greater than zero, or leave it empty for no limit.' : undefined}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setUploadAmount(event.target.value)}
              disabled={savingLimits}
            />
          </div>
          <div className="pv-member-access__unit">
            <Select
              label="Unit"
              options={QUOTA_UNIT_OPTIONS}
              value={uploadUnit}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setUploadUnit(event.target.value as QuotaUnit)}
              disabled={savingLimits}
            />
          </div>
        </div>
        <p className="pv-member-access__help">
          A ceiling on one file, which is a different question from a total. Refused in the tray before the
          transfer starts. Empty means no limit.
        </p>

        <div className="pv-member-access__row">
          <div className="pv-member-access__amount">
            <Input
              label="Warn from"
              type="number"
              min={0}
              placeholder="Not set"
              value={softAmount}
              error={softInvalid ? 'Enter an amount, or leave it empty for no warning.' : undefined}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setSoftAmount(event.target.value)}
              disabled={savingLimits}
            />
          </div>
          <div className="pv-member-access__unit">
            <Select
              label="Unit"
              options={QUOTA_UNIT_OPTIONS}
              value={softUnit}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setSoftUnit(event.target.value as QuotaUnit)}
              disabled={savingLimits}
            />
          </div>
        </div>
        <p className="pv-member-access__help">
          Where {member.displayName} starts seeing that they are running out, short of their{' '}
          {formatBytes(member.quotaBytes)} allowance. Advisory only — nothing is ever refused for passing it.
        </p>

        {softAboveAllowance && (
          <FormBanner tone="warning">
            A threshold above the {formatBytes(member.quotaBytes)} allowance could never fire. Set it below the
            allowance, or leave it empty.
          </FormBanner>
        )}

        <div className="pv-member-access__save">
          <Button size="sm" disabled={!canSaveLimits} loading={savingLimits} onClick={handleSaveLimits}>
            Save limits
          </Button>
        </div>
      </div>
    </div>
  );
}
