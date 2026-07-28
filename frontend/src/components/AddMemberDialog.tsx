import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { FormBanner } from '@/components/FormBanner';
import { Input } from '@/components/Input';
import { Select } from '@/components/Select';
import { InviteLinkReveal } from '@/components/InviteLinkReveal';
import { QUOTA_UNIT_OPTIONS, quotaValueToBytes } from '@/lib/quotaUnits';
import type { QuotaUnit } from '@/lib/quotaUnits';
import type { UserRole } from '@/types/session';
import './AddMemberDialog.css';

interface NewMemberDetails {
  displayName: string;
  email: string;
  role: UserRole;
  quotaBytes: number;
}

interface CreatedMember {
  displayName: string;
  /** The single-use link the admin hands over — see InviteLinkReveal for why this is not a password. */
  inviteUrl: string;
  inviteExpiresAt: string;
}

interface AddMemberDialogProps {
  open: boolean;
  submitting?: boolean;
  serverError?: string | null;
  createdMember: CreatedMember | null;
  onCreate: (member: NewMemberDetails) => void;
  onDone: () => void;
  onCancel: () => void;
}

interface FormErrors {
  displayName?: string;
  email?: string;
  allowance?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_OPTIONS: { value: UserRole; label: string }[] = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
];

const DEFAULT_ALLOWANCE = '50';
const DEFAULT_UNIT: QuotaUnit = 'GB';

const TITLE_ID = 'pv-add-member-title';

function validate(displayName: string, email: string, allowance: string): FormErrors {
  const errors: FormErrors = {};

  if (!displayName.trim()) {
    errors.displayName = 'Enter their name.';
  }

  if (!email.trim()) {
    errors.email = 'Enter their email.';
  } else if (!EMAIL_PATTERN.test(email.trim())) {
    errors.email = 'Enter a valid email address.';
  }

  const parsedAllowance = Number(allowance);
  if (!allowance.trim() || !Number.isFinite(parsedAllowance) || parsedAllowance <= 0) {
    errors.allowance = 'Enter an allowance greater than zero.';
  }

  return errors;
}

/**
 * Screens.md Screen 13 — Add member, the two-part dialog. Part one collects
 * the new person's details; once the server has created them it passes back
 * `createdMember` and this same Dialog instance switches to part two, the
 * one-time handover, whose only way out is Close. Nothing here references
 * Google accounts or Drives — creating a person and adding a Drive to the
 * pool are unrelated operations.
 *
 * *Part two used to be a temporary password* — this screen's own note said
 * "this app cannot send email, so there is no invite link", which was true
 * of email and not of links. It is a single-use invite link now
 * (`InviteLinkReveal`): still handed over by whatever channel the household
 * uses, and no longer a credential that works from anywhere until somebody
 * gets round to using it.
 */
export function AddMemberDialog({
  open,
  submitting = false,
  serverError = null,
  createdMember,
  onCreate,
  onDone,
  onCancel,
}: AddMemberDialogProps) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [amount, setAmount] = useState(DEFAULT_ALLOWANCE);
  const [unit, setUnit] = useState<QuotaUnit>(DEFAULT_UNIT);
  const [errors, setErrors] = useState<FormErrors>({});
  const [prevOpen, setPrevOpen] = useState(open);
  const displayNameRef = useRef<HTMLInputElement>(null);

  // Reset part one's form when the dialog opens — adjusting state during
  // render (rather than in an effect) per https://react.dev/learn/you-might-not-need-an-effect.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setDisplayName('');
      setEmail('');
      setRole('member');
      setAmount(DEFAULT_ALLOWANCE);
      setUnit(DEFAULT_UNIT);
      setErrors({});
    }
  }

  useEffect(() => {
    if (!open || createdMember) return;
    const timer = window.setTimeout(() => displayNameRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, createdMember]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const nextErrors = validate(displayName, email, amount);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    onCreate({
      displayName: displayName.trim(),
      email: email.trim(),
      role,
      quotaBytes: quotaValueToBytes(Number(amount), unit),
    });
  }

  return (
    <Dialog open={open} onClose={createdMember ? onDone : onCancel} labelledBy={TITLE_ID}>
      {createdMember ? (
        <>
          <h2 className="pv-dialog__title" id={TITLE_ID}>
            Invite {createdMember.displayName}
          </h2>
          <div className="pv-dialog__body">
            <InviteLinkReveal
              memberName={createdMember.displayName}
              inviteUrl={createdMember.inviteUrl}
              expiresAt={createdMember.inviteExpiresAt}
            />
          </div>
          <div className="pv-dialog__footer">
            <Button type="button" size="sm" onClick={onDone}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          <h2 className="pv-dialog__title" id={TITLE_ID}>
            Add member
          </h2>
          <div className="pv-dialog__body">
            {serverError && <FormBanner tone="danger">{serverError}</FormBanner>}
            <Input
              ref={displayNameRef}
              label="Display name"
              value={displayName}
              error={errors.displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                if (errors.displayName) setErrors((prev) => ({ ...prev, displayName: undefined }));
              }}
              disabled={submitting}
            />
            <Input
              label="Email"
              type="email"
              value={email}
              error={errors.email}
              onChange={(event) => {
                setEmail(event.target.value);
                if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
              }}
              disabled={submitting}
            />
            <Select
              label="Role"
              options={ROLE_OPTIONS}
              value={role}
              onChange={(event) => setRole(event.target.value as UserRole)}
              disabled={submitting}
            />
            <div className="pv-allowance-row">
              <div className="pv-allowance-row__amount">
                <Input
                  label="Allowance"
                  type="number"
                  min={0}
                  value={amount}
                  error={errors.allowance}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    if (errors.allowance) setErrors((prev) => ({ ...prev, allowance: undefined }));
                  }}
                  disabled={submitting}
                />
              </div>
              <div className="pv-allowance-row__unit">
                <Select
                  label="Unit"
                  options={QUOTA_UNIT_OPTIONS}
                  value={unit}
                  onChange={(event) => setUnit(event.target.value as QuotaUnit)}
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
              Add member
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
