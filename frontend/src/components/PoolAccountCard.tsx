import type { ReactNode } from 'react';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Meter } from '@/components/Meter';
import { StatusPill } from '@/components/StatusPill';
import type { StatusTone } from '@/components/StatusPill';
import { formatBytes, formatDate } from '@/lib/format';
import type { AccountStatus, PoolAccount } from '@/types/accounts';
import './PoolAccountCard.css';

interface PoolAccountCardProps {
  account: PoolAccount;
  renewing?: boolean;
  /** The pause or resume request in flight for this card, so the right button shows the spinner. */
  pausing?: boolean;
  onRenew: (account: PoolAccount) => void;
  onRemove: (account: PoolAccount) => void;
  /**
   * Pausing and resuming, and opening the headroom editor. All optional so the card still renders
   * unchanged where it is used without them — `Overview` shows these cards read-only.
   */
  onPause?: (account: PoolAccount) => void;
  onResume?: (account: PoolAccount) => void;
  onEditHeadroom?: (account: PoolAccount) => void;
  /** Opening the end-of-life editor (Architecture.md §7 "Drive lifecycle"). Optional for the same reason
   * the other edit callbacks are — Overview shows these cards read-only. */
  onEditEol?: (account: PoolAccount) => void;
  /** The household default, so a Drive following it can say what it is following rather than just "default". */
  householdReserveBytes?: number;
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

function PauseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M4.4 2.6v6.8M7.6 2.6v6.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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
export function PoolAccountCard({
  account,
  renewing = false,
  pausing = false,
  onRenew,
  onRemove,
  onPause,
  onResume,
  onEditHeadroom,
  onEditEol,
  householdReserveBytes,
}: PoolAccountCardProps) {
  const { tone, label, icon } = STATUS_CONFIG[account.status];
  const ratio = account.totalBytes > 0 ? account.usedBytes / account.totalBytes : 0;
  const barTone: 'accent' | 'warning' = ratio >= 0.9 ? 'warning' : 'accent';
  const freeBytes = Math.max(account.totalBytes - account.usedBytes, 0);
  const paused = account.pausedAt !== null;
  // A Drive on its way out cannot be paused, and pausing it would mean nothing: the evacuation is already
  // writing its copies elsewhere. Offering the button would be offering a refusal.
  const canPause = account.status !== 'leaving';

  return (
    <Card className="pv-account-card">
      <div className="pv-account-card__header">
        <div className="pv-account-card__identity">
          <p className="pv-account-card__email">{account.googleEmail}</p>
          <p className="pv-account-card__owner">{account.ownerName}</p>
        </div>
        {/* Two pills when two things are true. Paused sits *beside* the health pill rather than replacing
            it, because they are independent facts (`PoolAccount.pausedAt`) — a Drive whose permission has
            lapsed and which an admin paused needs both said, and one pill could only say the last one to
            happen. `neutral`, not warning: pausing is a decision somebody made, not a fault. */}
        <div className="pv-account-card__pills">
          <StatusPill tone={tone} icon={icon}>
            {label}
          </StatusPill>
          {paused && (
            <StatusPill tone="neutral" icon={<PauseIcon />}>
              Paused
            </StatusPill>
          )}
        </div>
      </div>

      <div className="pv-account-card__bar">
        <Meter
          value={ratio}
          tone={barTone}
          size="md"
          label={`Storage used on ${account.googleEmail}`}
          readout={`${Math.round(Math.min(ratio, 1) * 100)}%`}
        />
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

      {/* Says what pausing actually costs and what it doesn't, because the words alone don't settle it: an
          admin has to know the files on this Drive are still readable and still counted, or pausing reads as
          a half-removal. Only shown when a Drive isn't also leaving — that sentence is the louder one. */}
      {paused && account.status !== 'leaving' && (
        <p className="pv-account-card__paused">
          Paused {formatDate(account.pausedAt!)}. No new copies are written here. Everything already on it stays
          readable and still counts towards the pool, so nothing was moved and resuming takes effect at once.
        </p>
      )}

      {/* Headroom, shown only where it can be changed. Its whole value is telling the admin which of the two
          things is true — this Drive follows the household setting, or it doesn't — because the number alone
          can't distinguish "50 GB, tracking the setting" from "50 GB, pinned here". */}
      {onEditHeadroom && (
        <div className="pv-account-card__headroom">
          <p className="pv-account-card__headroom-text">
            {account.reserveBytes === null
              ? householdReserveBytes === undefined
                ? 'Keeps the household amount of free space in reserve.'
                : `Keeps ${formatBytes(householdReserveBytes)} free, following the household setting.`
              : `Keeps ${formatBytes(account.reserveBytes)} free — its own setting, not the household's.`}
          </p>
          <Button variant="ghost" size="sm" onClick={() => onEditHeadroom(account)}>
            Change headroom
          </Button>
        </div>
      )}

      {/* End of life, shown only where it can be changed — Overview's read-only cards omit it, the same
          way they omit the headroom row above. A date here is a schedule, not a status: it says nothing
          about whether this Drive is currently being emptied (that's the "Leaving the pool" pill). */}
      {onEditEol && (
        <div className="pv-account-card__eol">
          <p className="pv-account-card__eol-text">
            {account.eolAt
              ? `Planned to leave the pool by ${formatDate(account.eolAt)}.`
              : 'No end-of-life date set.'}
          </p>
          <Button variant="ghost" size="sm" onClick={() => onEditEol(account)}>
            {account.eolAt ? 'Change end of life' : 'Set end of life'}
          </Button>
        </div>
      )}

      <div className="pv-account-card__footer">
        <p className="pv-account-card__joined">Joined {formatDate(account.linkedAt)}</p>
        <div className="pv-account-card__actions">
          {account.status === 'expired' && (
            <Button variant="secondary" size="sm" loading={renewing} onClick={() => onRenew(account)}>
              Renew permission
            </Button>
          )}
          {/* The gentler action, so it comes before removal. Pausing can be refused when it would leave the
              pool with too few writable Drives — the toast carries that reason rather than this button
              trying to predict it, since the answer depends on every other Drive's state. */}
          {canPause && paused && onResume && (
            <Button variant="secondary" size="sm" loading={pausing} onClick={() => onResume(account)}>
              Resume
            </Button>
          )}
          {canPause && !paused && onPause && (
            <Button variant="secondary" size="sm" loading={pausing} onClick={() => onPause(account)}>
              Pause
            </Button>
          )}
          {/* Still offered while leaving, because it is the way to nudge a stalled removal along
              (services/accounts.ts `beginAccountRemoval` is safe to repeat), so the verb stays true. */}
          <Button variant="secondary" size="sm" onClick={() => onRemove(account)}>
            {account.status === 'leaving' ? 'Continue removing' : 'Remove from pool'}
          </Button>
        </div>
      </div>
    </Card>
  );
}
