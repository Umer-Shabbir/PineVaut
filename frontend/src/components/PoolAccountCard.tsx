import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import { StatusPill } from '@/components/StatusPill';
import type { StatusTone } from '@/components/StatusPill';
import { formatBytes, formatDate } from '@/lib/format';
import type { AccountStatus, PoolAccount } from '@/types/accounts';
import './PoolAccountCard.css';

interface PoolAccountCardProps {
  account: PoolAccount;
  renewing?: boolean;
  onRenew: (account: PoolAccount) => void;
  onRemove: (account: PoolAccount) => void;
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 6.4l2.3 2.3L9.5 3.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="4.6" stroke="currentColor" strokeWidth="1.2" />
      <path d="M6 3.6v2.6l1.9 1.1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M6 1.5l5 8.9H1L6 1.5z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M6 4.9v2.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="6" cy="8.6" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}

function LeavingIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M7 2.2H9.3v7.6H7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M1.6 6h4.6M4.5 4.1L6.4 6 4.5 7.9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// `info` rather than warning or danger on purpose: a Drive being emptied is an operation going to plan,
// not a fault. Colour never carries it alone — the word "Leaving the pool" and the icon say it too
// (Screens.md universal rules).
const STATUS_CONFIG: Record<AccountStatus, { tone: StatusTone; label: string; icon: ReactNode }> = {
  active: { tone: 'success', label: 'Active', icon: <CheckIcon /> },
  expired: { tone: 'warning', label: 'Permission expired', icon: <ClockIcon /> },
  error: { tone: 'danger', label: 'Error', icon: <WarningIcon /> },
  leaving: { tone: 'info', label: 'Leaving the pool', icon: <LeavingIcon /> },
};

/**
 * Screens.md Screen 10 — one card per linked Google Drive. Health is a single
 * word plus icon and nothing else: never a token, client secret or internal id.
 */
export function PoolAccountCard({ account, renewing = false, onRenew, onRemove }: PoolAccountCardProps) {
  const { tone, label, icon } = STATUS_CONFIG[account.status];
  const ratio = account.totalBytes > 0 ? account.usedBytes / account.totalBytes : 0;
  const barTone: 'accent' | 'warning' = ratio >= 0.9 ? 'warning' : 'accent';
  const freeBytes = Math.max(account.totalBytes - account.usedBytes, 0);

  return (
    <article className="pv-account-card">
      <div className="pv-account-card__header">
        <div className="pv-account-card__identity">
          <p className="pv-account-card__email">{account.googleEmail}</p>
          <p className="pv-account-card__owner">{account.ownerName}</p>
        </div>
        <StatusPill tone={tone} icon={icon}>
          {label}
        </StatusPill>
      </div>

      <div className="pv-account-card__bar">
        <div
          className="pv-account-card__bar-track"
          role="progressbar"
          aria-valuenow={Math.round(Math.min(ratio, 1) * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Storage used on ${account.googleEmail}`}
        >
          <div
            className={`pv-account-card__bar-fill pv-account-card__bar-fill--${barTone}`}
            style={{ width: `${Math.min(ratio, 1) * 100}%` }}
          />
        </div>
        <p className="pv-account-card__figures">
          {formatBytes(account.usedBytes)} used · {formatBytes(account.totalBytes)} total · {formatBytes(freeBytes)} free
        </p>
      </div>

      {account.status === 'leaving' && (
        <p className="pv-account-card__leaving">
          {account.filesWithCopyHere > 0
            ? `Rebuilding ${account.filesWithCopyHere} file${account.filesWithCopyHere === 1 ? '' : 's'} on the other Drives. This Drive leaves the pool once they are safely elsewhere, and takes on no new files meanwhile.`
            : 'Everything has been rebuilt elsewhere. This Drive leaves the pool on the next pass.'}
        </p>
      )}

      <div className="pv-account-card__footer">
        <p className="pv-account-card__joined">Joined {formatDate(account.linkedAt)}</p>
        <div className="pv-account-card__actions">
          {account.status === 'expired' && (
            <Button variant="secondary" size="sm" loading={renewing} onClick={() => onRenew(account)}>
              Renew permission
            </Button>
          )}
          {/* Still offered while leaving, because it is the way to nudge a stalled removal along
              (services/accounts.ts `beginAccountRemoval` is safe to repeat), so the verb stays true. */}
          <Button variant="secondary" size="sm" onClick={() => onRemove(account)}>
            {account.status === 'leaving' ? 'Continue removing' : 'Remove from pool'}
          </Button>
        </div>
      </div>
    </article>
  );
}
