import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { DriveEolDialog } from '@/components/DriveEolDialog';
import { DriveHeadroomDialog } from '@/components/DriveHeadroomDialog';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { PoolAccountCard } from '@/components/PoolAccountCard';
import { RemoveAccountDialog } from '@/components/RemoveAccountDialog';
import { RenewPermissionDialog } from '@/components/RenewPermissionDialog';
import { SectionLabel } from '@/components/SectionLabel';
import { SkeletonBlock } from '@/components/Skeleton';
import { ToastStack } from '@/components/Toast';
import { formatBytes } from '@/lib/format';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { useGoogleConsentPopup } from '@/lib/useGoogleConsentPopup';
import type { ConsentOutcome } from '@/lib/useGoogleConsentPopup';
import * as accountsApi from '@/api/accounts';
import type { PoolAccount } from '@/types/accounts';
import type { PoolReport } from '@/types/pool';
import './Accounts.css';

function NoAccountsIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M8 24a8 8 0 0 1 3.6-15.1 9 9 0 0 1 17 2.4A6.5 6.5 0 0 1 32 24H8Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M14 30h12M16 34h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function AlertEmptyIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M20 7l15.5 27H4.5L20 7Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M20 17v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="29" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** DESIGN.md §6.5: loading is a skeleton, never a blank page. Shaped like `PoolAccountCard` so the
    layout doesn't jump when the real cards land. */
function AccountCardSkeleton() {
  return (
    <Card>
      <div className="pv-account-card__header">
        <div className="pv-account-card__identity">
          <SkeletonBlock width="180px" height="16px" />
          <SkeletonBlock width="100px" height="12px" className="pv-accounts__skeleton-gap" />
        </div>
        <SkeletonBlock width="90px" height="22px" radius="var(--radius-full)" />
      </div>
      <SkeletonBlock height="8px" radius="var(--radius-full)" />
      <SkeletonBlock width="140px" height="11px" />
    </Card>
  );
}

/**
 * What a failed renewal says, in one sentence each. Shorter than AddAccount's equivalents on purpose:
 * these are toasts, and the card behind them still reads "permission expired", so the way to retry is
 * already on screen.
 */
const RENEW_FAILURE_COPY: Record<Exclude<ConsentOutcome, 'success' | 'cancelled'>, (account: PoolAccount) => string> = {
  declined: (a) => `Permission was declined at Google's screen, so ${a.googleEmail} still needs renewing.`,
  wrong_account: (a) => `A different Google account signed in. Renewing this Drive needs ${a.googleEmail} itself.`,
  already_linked: (a) => `That Google account is already another Drive in the pool, so ${a.googleEmail} wasn't renewed.`,
  no_offline_access: () =>
    "Google approved the sign-in but didn't grant the lasting access PineVault needs. Try again and approve the whole request.",
  unreadable_quota: () => "Google didn't report a storage limit for this Drive, so its capacity can't be read.",
  expired: () => 'The request expired before Google answered. Start it again and it should go through.',
  closed: () => 'The Google window closed before it finished. Nothing changed — you can try again.',
  blocked: () => 'This browser blocked the pop-up. Allow pop-ups for PineVault, then try again.',
  error: () => "PineVault couldn't finish renewing this Drive. Nothing changed — check the connection and try again.",
};

/**
 * Screens.md Screen 10 — Accounts in the pool. Rendered only under RequireAdmin (App.tsx). Also
 * hosts Screen 12's removal confirmation and the renewal handover for a Drive whose permission has
 * lapsed. Adding a Drive is its own page (AddAccount.tsx, reached from the primary action here).
 */
export default function Accounts() {
  const navigate = useNavigate();
  const { user } = useAuthOutletContext();
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  /**
   * The pool's headroom, read here for two things the account list cannot say on its own: what the household
   * reserve actually is (so a Drive following it can name the number), and whether the pool has enough
   * writable Drives left to accept an upload at all.
   *
   * Null when it could not be read, and the page carries on without it — the Drives are the point of this
   * screen and a failed summary must not take them down with it.
   */
  const [poolReport, setPoolReport] = useState<PoolReport | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [removeTarget, setRemoveTarget] = useState<PoolAccount | null>(null);
  const [renewTarget, setRenewTarget] = useState<PoolAccount | null>(null);
  const [renewingId, setRenewingId] = useState<string | null>(null);
  const [pausingId, setPausingId] = useState<string | null>(null);
  const [headroomTarget, setHeadroomTarget] = useState<PoolAccount | null>(null);
  const [headroomSubmitting, setHeadroomSubmitting] = useState(false);
  const [headroomError, setHeadroomError] = useState<string | null>(null);
  const [eolTarget, setEolTarget] = useState<PoolAccount | null>(null);
  const [eolSubmitting, setEolSubmitting] = useState(false);
  const [eolError, setEolError] = useState<string | null>(null);
  const [rebalancing, setRebalancing] = useState(false);
  const [dialogSubmitting, setDialogSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const { toasts, showToast, dismissToast } = useToasts();
  // Shared with the add-a-Drive wizard so there is one implementation of the pop-up and the
  // origin-checked message it listens for (src/lib/useGoogleConsentPopup.ts).
  const consent = useGoogleConsentPopup();

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        // `allSettled`, not `all`: the account list failing is a broken page, the summary failing is a
        // missing sentence. Folding them together would let the second take the first down.
        const [rows, report] = await Promise.allSettled([
          accountsApi.listAccounts(),
          accountsApi.getPoolReport(),
        ]);
        if (cancelled) return;
        if (rows.status === 'rejected') {
          setLoadState('error');
          return;
        }
        setAccounts(rows.value);
        setPoolReport(report.status === 'fulfilled' ? report.value : null);
        setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  function reload() {
    setReloadToken((t) => t + 1);
  }

  function retryLoad() {
    setLoadState('loading');
    reload();
  }

  function goToAddAccount() {
    navigate('/accounts/add');
  }

  function openRenew(account: PoolAccount) {
    setRenewTarget(account);
  }

  async function handleConfirmRenew() {
    const account = renewTarget;
    if (!account) return;
    setRenewingId(account.id);

    let result;
    try {
      // `consent.run` opens the pop-up synchronously before awaiting, so nothing may be awaited above
      // it in this handler (src/lib/useGoogleConsentPopup.ts).
      result = await consent.run(() => accountsApi.renewAccount(account.id));
    } catch (err) {
      setRenewingId(null);
      setRenewTarget(null);
      showToast(errorMessage(err), 'danger');
      return;
    }

    setRenewingId(null);
    // Cancelled from this side — handleCancelRenew has already closed the dialog.
    if (result.outcome === 'cancelled') return;

    setRenewTarget(null);
    if (result.outcome === 'success') {
      showToast(`Renewed permission for ${account.googleEmail}`);
    } else {
      showToast(RENEW_FAILURE_COPY[result.outcome](account), 'danger');
    }
    // Either way the pool may have changed — a renewal also re-reads that Drive's capacity.
    reload();
  }

  function handleCancelRenew() {
    consent.cancel();
    setRenewingId(null);
    setRenewTarget(null);
  }

  function openRemove(account: PoolAccount) {
    setDialogError(null);
    setRemoveTarget(account);
  }

  async function handleConfirmRemove() {
    if (!removeTarget) return;
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      const outcome = await accountsApi.removeAccount(removeTarget.id);
      setDialogSubmitting(false);
      // A Drive holding copies is still in the pool when this returns — the worker has to rebuild them
      // elsewhere first. Saying "removed" would be a lie the list immediately contradicts.
      showToast(
        outcome.status === 'removed'
          ? `Removed ${removeTarget.googleEmail} from the pool`
          : `Removing ${removeTarget.googleEmail} — rebuilding its copies on the other Drives first. It stays listed until that finishes.`,
      );
      setRemoveTarget(null);
      reload();
    } catch (err) {
      setDialogSubmitting(false);
      setDialogError(errorMessage(err));
    }
  }

  function handleCancelRemove() {
    if (dialogSubmitting) return;
    setRemoveTarget(null);
    setDialogError(null);
  }

  /**
   * Pausing and resuming. No confirmation on either: both are instant, reversible and move no bytes — the
   * confirmation idiom in this app is reserved for the things that aren't (Screens.md Screen 12).
   *
   * Pausing can be refused when it would leave the pool with fewer writable Drives than a chunk needs
   * copies. The refusal arrives as a toast carrying the server's own sentence rather than being predicted
   * here, because the answer depends on every other Drive's state and on the replica count, which this page
   * does not read.
   */
  async function handlePause(account: PoolAccount) {
    setPausingId(account.id);
    try {
      await accountsApi.pauseAccount(account.id);
      showToast(`Paused ${account.googleEmail}. No new copies will be written there.`);
      reload();
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setPausingId(null);
    }
  }

  async function handleResume(account: PoolAccount) {
    setPausingId(account.id);
    try {
      await accountsApi.resumeAccount(account.id);
      showToast(`Resumed ${account.googleEmail}. It can take new copies again.`);
      reload();
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setPausingId(null);
    }
  }

  function openHeadroom(account: PoolAccount) {
    setHeadroomError(null);
    setHeadroomTarget(account);
  }

  async function handleSaveHeadroom(reserveBytes: number | null) {
    if (!headroomTarget) return;
    setHeadroomSubmitting(true);
    setHeadroomError(null);
    try {
      await accountsApi.setAccountReserve(headroomTarget.id, reserveBytes);
      showToast(
        reserveBytes === null
          ? `${headroomTarget.googleEmail} now follows the household headroom setting.`
          : `PineVault will leave ${formatBytes(reserveBytes)} free on ${headroomTarget.googleEmail}.`,
      );
      setHeadroomTarget(null);
      reload();
    } catch (err) {
      setHeadroomError(errorMessage(err));
    } finally {
      setHeadroomSubmitting(false);
    }
  }

  function openEol(account: PoolAccount) {
    setEolError(null);
    setEolTarget(account);
  }

  async function handleSaveEol(eolAt: string | null) {
    if (!eolTarget) return;
    setEolSubmitting(true);
    setEolError(null);
    try {
      await accountsApi.setAccountEol(eolTarget.id, eolAt);
      showToast(
        eolAt === null
          ? `${eolTarget.googleEmail} no longer has an end-of-life date.`
          : `${eolTarget.googleEmail} is planned to leave the pool by ${new Date(eolAt).toLocaleDateString()}.`,
      );
      setEolTarget(null);
      reload();
    } catch (err) {
      setEolError(errorMessage(err));
    } finally {
      setEolSubmitting(false);
    }
  }

  /**
   * Evens out how full the Drives are. Refused when the pool has fewer than two writable Drives or is
   * already inside its tolerance, and both refusals are worth showing rather than hiding the button: an
   * admin who came here to rebalance is better served by being told there is nothing to move than by
   * finding no control at all.
   *
   * Nothing has moved when this resolves. The toast says so, and the Activity screen is where it is watched.
   */
  async function handleRebalance() {
    setRebalancing(true);
    try {
      const started = await accountsApi.rebalancePool();
      showToast(
        `Evening out the Drives — they were ${started.spreadPercent}% apart against a ${started.tolerancePercent}% tolerance. It runs in the background; watch it on Activity.`,
      );
      reload();
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setRebalancing(false);
    }
  }

  return (
    <AppShell
      role="admin"
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Accounts' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      <div className="pv-accounts">
        <PageHeader
          title="Accounts"
          description="A pooled account is a Google Drive that has joined the shared vault — its free space becomes part of everyone's storage."
          actions={
            <>
              {/* Only once there are two Drives to balance between — below that the server refuses, and
                  offering a button whose only outcome is a refusal is worse than not offering it. */}
              {accounts.length >= 2 && (
                <Button variant="secondary" loading={rebalancing} onClick={handleRebalance}>
                  Even out the Drives
                </Button>
              )}
              <Button onClick={goToAddAccount}>Add account to pool</Button>
            </>
          }
        />

        {/* The pool's headroom, in the two figures that decide whether the next upload succeeds. Placed above
            the Drives because it is a property of all of them together, and shown as a caution only when the
            pool genuinely cannot place a chunk — the same condition the server refuses on, so this cannot
            promise something the allocator then denies. */}
        {loadState === 'loaded' && poolReport && accounts.length > 0 && (
          <Card
            className={
              poolReport.headroom.accountsWithRoom < poolReport.headroom.replicaCount
                ? 'pv-accounts__headroom pv-accounts__headroom--short'
                : 'pv-accounts__headroom'
            }
          >
            <SectionLabel>Headroom</SectionLabel>
            <p className="pv-accounts__headroom-figures">
              {poolReport.headroom.accountsWithRoom} of {accounts.length} Drive
              {accounts.length === 1 ? '' : 's'} can take a new copy, and every file needs{' '}
              {poolReport.headroom.replicaCount}.{' '}
              {formatBytes(poolReport.headroom.reservedBytes)} is held back as free space across the pool
              {poolReport.headroom.overriddenAccounts > 0
                ? `, ${poolReport.headroom.overriddenAccounts} of them on their own setting rather than the household's ${formatBytes(poolReport.headroom.householdReserveBytes)}.`
                : `, following the household setting of ${formatBytes(poolReport.headroom.householdReserveBytes)} each.`}
            </p>
            {poolReport.headroom.accountsWithRoom < poolReport.headroom.replicaCount && (
              <p className="pv-accounts__headroom-warning">
                Uploads are being refused: a file needs {poolReport.headroom.replicaCount} Drives with room and
                the pool has {poolReport.headroom.accountsWithRoom}. Add a Drive, lower the headroom, or resume
                a paused one
                {poolReport.headroom.pausedAccounts > 0
                  ? ` — ${poolReport.headroom.pausedAccounts} ${poolReport.headroom.pausedAccounts === 1 ? 'is' : 'are'} paused.`
                  : '.'}
              </p>
            )}
          </Card>
        )}

        {loadState === 'error' && (
          <Card>
            <EmptyState
              tone="error"
              icon={<AlertEmptyIcon />}
              title="Couldn't load accounts"
              description="Something went wrong on our end. Check your connection and try again."
              action={{ label: 'Try again', onClick: retryLoad }}
            />
          </Card>
        )}

        {loadState === 'loading' && (
          <div className="pv-accounts__list">
            <AccountCardSkeleton />
            <AccountCardSkeleton />
          </div>
        )}

        {loadState === 'loaded' && accounts.length === 0 && (
          <Card>
            <EmptyState
              icon={<NoAccountsIcon />}
              title="No Drives have been added yet"
              description="Pool capacity comes from linked Google accounts. Add one to get started."
              action={{ label: 'Add account to pool', onClick: goToAddAccount }}
            />
          </Card>
        )}

        {loadState === 'loaded' && accounts.length > 0 && (
          <div className="pv-accounts__list">
            {accounts.map((account) => (
              <PoolAccountCard
                key={account.id}
                account={account}
                renewing={renewingId === account.id}
                pausing={pausingId === account.id}
                onRenew={openRenew}
                onRemove={openRemove}
                onPause={handlePause}
                onResume={handleResume}
                onEditHeadroom={openHeadroom}
                onEditEol={openEol}
                householdReserveBytes={poolReport?.headroom.householdReserveBytes}
              />
            ))}
          </div>
        )}
      </div>

      <RenewPermissionDialog
        open={!!renewTarget}
        account={renewTarget}
        waiting={renewingId !== null}
        onConfirm={handleConfirmRenew}
        onCancel={handleCancelRenew}
      />

      {/* Falls back to the registry's own default when the summary couldn't be read, so the dialog still
          opens and still describes the choice — it just can't name the number it is following. */}
      <DriveHeadroomDialog
        open={!!headroomTarget}
        account={headroomTarget}
        householdReserveBytes={poolReport?.headroom.householdReserveBytes ?? 0}
        submitting={headroomSubmitting}
        serverError={headroomError}
        onSubmit={handleSaveHeadroom}
        onCancel={() => {
          if (headroomSubmitting) return;
          setHeadroomTarget(null);
          setHeadroomError(null);
        }}
      />

      <DriveEolDialog
        open={!!eolTarget}
        account={eolTarget}
        submitting={eolSubmitting}
        serverError={eolError}
        onSubmit={handleSaveEol}
        onCancel={() => {
          if (eolSubmitting) return;
          setEolTarget(null);
          setEolError(null);
        }}
      />

      <RemoveAccountDialog
        open={!!removeTarget}
        account={removeTarget}
        allAccounts={accounts}
        submitting={dialogSubmitting}
        serverError={dialogError}
        onConfirm={handleConfirmRemove}
        onCancel={handleCancelRemove}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
