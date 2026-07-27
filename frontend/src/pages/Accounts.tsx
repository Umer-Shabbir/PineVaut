import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { EmptyState } from '@/components/EmptyState';
import { PoolAccountCard } from '@/components/PoolAccountCard';
import { RemoveAccountDialog } from '@/components/RemoveAccountDialog';
import { RenewPermissionDialog } from '@/components/RenewPermissionDialog';
import { ToastStack } from '@/components/Toast';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { useGoogleConsentPopup } from '@/lib/useGoogleConsentPopup';
import type { ConsentOutcome } from '@/lib/useGoogleConsentPopup';
import * as accountsApi from '@/api/accounts';
import type { PoolAccount } from '@/types/accounts';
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
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [removeTarget, setRemoveTarget] = useState<PoolAccount | null>(null);
  const [renewTarget, setRenewTarget] = useState<PoolAccount | null>(null);
  const [renewingId, setRenewingId] = useState<string | null>(null);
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
        const rows = await accountsApi.listAccounts();
        if (cancelled) return;
        setAccounts(rows);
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
    >
      <div className="pv-accounts">
        <header className="pv-accounts__header">
          <div className="pv-accounts__heading">
            <h1 className="pv-accounts__title">Accounts</h1>
            <p className="pv-accounts__subtitle">
              A pooled account is a Google Drive that has joined the shared vault — its free space becomes part of
              everyone's storage.
            </p>
          </div>
          <Button onClick={goToAddAccount}>Add account to pool</Button>
        </header>

        {loadState === 'error' && (
          <EmptyState
            tone="error"
            icon={<AlertEmptyIcon />}
            title="Couldn't load accounts"
            description="Something went wrong on our end. Check your connection and try again."
            action={{ label: 'Try again', onClick: retryLoad }}
          />
        )}

        {loadState === 'loaded' && accounts.length === 0 && (
          <EmptyState
            icon={<NoAccountsIcon />}
            title="No Drives have been added yet"
            description="Pool capacity comes from linked Google accounts. Add one to get started."
            action={{ label: 'Add account to pool', onClick: goToAddAccount }}
          />
        )}

        {loadState === 'loaded' && accounts.length > 0 && (
          <div className="pv-accounts__list">
            {accounts.map((account) => (
              <PoolAccountCard
                key={account.id}
                account={account}
                renewing={renewingId === account.id}
                onRenew={openRenew}
                onRemove={openRemove}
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
