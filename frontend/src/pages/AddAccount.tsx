import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { FormBanner } from '@/components/FormBanner';
import { PageHeader } from '@/components/PageHeader';
import { SkeletonBlock } from '@/components/Skeleton';
import { StepIndicator } from '@/components/StepIndicator';
import { formatBytes } from '@/lib/format';
import { errorMessage } from '@/lib/errorMessage';
import { useGoogleConsentPopup } from '@/lib/useGoogleConsentPopup';
import type { ConsentOutcome } from '@/lib/useGoogleConsentPopup';
import { useAuthOutletContext } from '@/lib/authContext';
import * as accountsApi from '@/api/accounts';
import * as membersApi from '@/api/members';
import type { PoolAccount } from '@/types/accounts';
import './AddAccount.css';

type WizardStep = 'choose' | 'handover' | 'waiting' | 'outcome';

/**
 * Every ending this wizard displays. `cancelled` is excluded because the admin cancelling from our side
 * isn't an outcome to report back to them — it just returns them to the handover step.
 */
type WizardOutcome = Exclude<ConsentOutcome, 'cancelled'>;

interface Candidate {
  id: string;
  /** Plain name, used in sentences ("Sam Alden needs to sign in..."). */
  displayName: string;
  /** What's shown in the choice list ("Sam Alden (you)" for the admin). */
  label: string;
}

const STEP_LABELS = ['Whose Drive', 'Handover', 'Outcome'];

const FAILURE_COPY: Record<Exclude<WizardOutcome, 'success'>, { heading: string; message: (ownerName: string) => string }> = {
  declined: {
    heading: 'Permission declined',
    message: (ownerName) =>
      `Permission was declined at Google's screen. ${ownerName} needs to approve every part of the request for this Drive to join the pool.`,
  },
  already_linked: {
    heading: 'That Drive is already in the pool',
    message: () =>
      "The Google account that signed in is already one of the pooled Drives. Sign in with the Google account you meant this time — a Drive can only join once.",
  },
  // Not reachable when *adding* a Drive: nothing here records which address to expect, so signing in as
  // the wrong account surfaces as `already_linked` above or simply adds that Drive instead
  // (Architecture.md §5). It is the renewal flow's outcome, and this entry keeps the map exhaustive.
  wrong_account: {
    heading: 'A different Google account signed in',
    message: () => 'The Google account that signed in was not the one this step was for. Try again.',
  },
  no_offline_access: {
    heading: "Google didn't grant lasting access",
    message: (ownerName) =>
      `Google approved the sign-in but didn't grant the offline access PineVault needs to keep working once ${ownerName} is signed out. Try again and approve the whole request.`,
  },
  unreadable_quota: {
    heading: "Couldn't read this Drive's size",
    message: () =>
      "Google didn't report a storage limit for this Drive, so PineVault can't tell how much capacity it would add to the pool. A Drive with its own storage allowance — rather than one sharing an organisation's — can join.",
  },
  expired: {
    heading: 'This took too long',
    message: () => 'The request expired before Google sent an answer back. Start it again and it should go through.',
  },
  closed: {
    heading: 'The Google window closed',
    message: () => "The Google window was closed before it finished. Nothing was added to the pool — you can try again.",
  },
  blocked: {
    heading: "Couldn't open Google's window",
    message: () => 'This browser blocked the pop-up. Allow pop-ups for PineVault, then try again.',
  },
  error: {
    heading: 'Something went wrong',
    message: () =>
      "PineVault couldn't finish adding this Drive. Nothing was added to the pool. Check the connection and try again.",
  },
};

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3 7.2l2.7 2.7L11 4.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckCircleIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <circle cx="14" cy="14" r="10" stroke="currentColor" strokeWidth="1.6" />
      <path d="M9.5 14.3l2.8 2.8 6.2-6.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function AlertCircleIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <circle cx="14" cy="14" r="10" stroke="currentColor" strokeWidth="1.6" />
      <path d="M14 8.5v6.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="14" cy="18.7" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * Screens.md Screen 11 — Add a Drive to the pool. Admin-only wizard at /accounts/add, gated by
 * RequireAdmin (App.tsx) as well as by the backend (every /api/accounts route is admin-only).
 *
 * The handover between two people at one keyboard is the whole point of this screen: the admin
 * drives it, but only the Drive's owner can complete Google's consent. That happens in a pop-up
 * window, so this page can hold a real "waiting for Google" state with a way out — Google's own
 * screen is never rendered here, only left and returned from.
 *
 * The return leg comes back as a message from the backend's callback page
 * (backend/src/lib/oauthBridge.ts), carrying an outcome code and, on success, the id of the account
 * that joined. No token or Google response ever reaches this code (AGENTS.md §2 #3).
 */
export default function AddAccount() {
  const navigate = useNavigate();
  const { user } = useAuthOutletContext();
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  const [step, setStep] = useState<WizardStep>('choose');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<WizardOutcome | null>(null);
  const [linked, setLinked] = useState<PoolAccount | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // Owns the pop-up, the message listener and the closed-poll (src/lib/useGoogleConsentPopup.ts) —
  // shared with the renewal action on the Accounts page so there is one copy of that logic.
  const consent = useGoogleConsentPopup();

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [members, pool] = await Promise.all([membersApi.listMembers(), accountsApi.listAccounts()]);
        if (cancelled) return;
        // The admin's own Drive first, labelled "(you)", then everyone else in roster order
        // (Screens.md Screen 11 step one).
        const self = members.filter((member) => member.id === user.id);
        const others = members.filter((member) => member.id !== user.id);
        setCandidates(
          [...self, ...others].map((member) => ({
            id: member.id,
            displayName: member.displayName,
            label: member.id === user.id ? `${member.displayName} (you)` : member.displayName,
          })),
        );
        setAccounts(pool);
        setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadToken, user.id]);

  const selected = candidates.find((candidate) => candidate.id === selectedId) ?? null;
  const currentStepIndex = step === 'choose' ? 0 : step === 'outcome' ? 2 : 1;
  const poolTotalBytes = accounts.reduce((sum, account) => sum + account.totalBytes, 0);

  function settle(result: WizardOutcome, accountId: string | null) {
    setOutcome(result);
    setStep('outcome');
    // The pool changed, so re-read it: the success step names the account that joined and the new
    // pool total, and both come from the API rather than being assumed here.
    if (result === 'success' && accountId) {
      void accountsApi
        .listAccounts()
        .then((rows) => {
          setAccounts(rows);
          setLinked(rows.find((account) => account.id === accountId) ?? null);
        })
        .catch(() => setLinked(null));
    }
  }

  async function handleContinueToGoogle() {
    if (!selected) return;
    setStartError(null);
    setStep('waiting');

    let result;
    try {
      // `consent.run` opens the pop-up synchronously before it awaits anything, so this must not be
      // preceded by an await in this handler — see the note on the hook.
      result = await consent.run(() => accountsApi.startLink(selected.id));
    } catch (err) {
      // Only the backend refusing to start reaches here; every other ending is an outcome.
      setStartError(errorMessage(err));
      setStep('handover');
      return;
    }

    // The admin cancelled from this side — handleCancelWaiting has already moved the step.
    if (result.outcome === 'cancelled') return;
    settle(result.outcome, result.accountId);
  }

  function handleCancelWaiting() {
    consent.cancel();
    setStep('handover');
  }

  function handleChangeWhoseDrive() {
    setOutcome(null);
    setLinked(null);
    setStep('choose');
  }

  function handleTryAgain() {
    setOutcome(null);
    setLinked(null);
    setStep('handover');
  }

  function retryLoad() {
    setLoadState('loading');
    setReloadToken((token) => token + 1);
  }

  return (
    <AppShell
      role="admin"
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[
        { id: null, label: 'Accounts' },
        { id: 'add', label: 'Add account' },
      ]}
      onNavigateBreadcrumb={() => navigate('/accounts')}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      <div className="pv-add-account">
        <PageHeader
          title="Add account to pool"
          description="Linking a Google Drive adds its free space to the household's shared capacity. It is a one-time consent, given at Google's own screen by whoever owns the account."
        />

        <StepIndicator steps={STEP_LABELS} currentStep={currentStepIndex} />

        <Card className="pv-add-account__card">
          {loadState === 'loading' && (
            <div className="pv-add-account__step" aria-busy="true">
              <SkeletonBlock width="60%" height="20px" />
              <SkeletonBlock height="44px" radius="8px" />
              <SkeletonBlock height="44px" radius="8px" />
              <SkeletonBlock height="44px" radius="8px" />
              <span className="pv-visually-hidden">Loading the household</span>
            </div>
          )}

          {loadState === 'error' && (
            <EmptyState
              tone="error"
              icon={<AlertCircleIcon />}
              title="Couldn't load the household"
              description="The list of people whose Drive could join the pool didn't load. Check your connection and try again."
              action={{ label: 'Try again', onClick: retryLoad }}
            />
          )}

          {loadState === 'loaded' && step === 'choose' && (
            <div className="pv-add-account__step">
              <h2 className="pv-wizard__heading">Whose Drive is joining the pool?</h2>

              {candidates.length === 0 ? (
                <p className="pv-add-account__body-text">
                  There's nobody in the household yet. Add a member first, then come back to link their Drive.
                </p>
              ) : (
                <div className="pv-choice-list" role="radiogroup" aria-label="Whose Drive">
                  {candidates.map((candidate) => {
                    const isSelected = candidate.id === selectedId;
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`pv-choice-list__item${isSelected ? ' pv-choice-list__item--selected' : ''}`}
                        onClick={() => setSelectedId(candidate.id)}
                      >
                        <span className="pv-choice-list__label">{candidate.label}</span>
                        {isSelected && (
                          <span className="pv-choice-list__check">
                            <CheckIcon />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <p className="pv-add-account__note">
                This Drive's storage joins the shared pool — the owner's personal Drive files stay untouched and
                unseen by everyone else.
              </p>

              <div className="pv-add-account__actions">
                {candidates.length === 0 ? (
                  <Button onClick={() => navigate('/members')}>Go to members</Button>
                ) : (
                  <Button onClick={() => setStep('handover')} disabled={!selectedId}>
                    Continue
                  </Button>
                )}
              </div>
            </div>
          )}

          {loadState === 'loaded' && step === 'handover' && selected && (
            <div className="pv-add-account__step">
              <h2 className="pv-wizard__heading">Sign in as {selected.displayName}</h2>
              <p className="pv-add-account__body-text">
                {selected.displayName} needs to sign in at Google's own screen, right now, on this device, and
                approve the request.
              </p>
              <p className="pv-add-account__lead-in">They'll be asked to approve:</p>
              <ul className="pv-permission-list">
                <li>Letting PineVault create and manage its own files in this Google Drive</li>
                <li>Seeing their Google account email address</li>
                <li>Keeping working while they're signed out (offline access)</li>
              </ul>
              <p className="pv-add-account__note">
                PineVault only ever sees the files it stores itself — never anything already in this Drive.
              </p>
              {startError && <FormBanner tone="danger">{startError}</FormBanner>}
              <div className="pv-add-account__actions">
                <Button variant="secondary" onClick={() => setStep('choose')}>
                  Back
                </Button>
                <Button onClick={handleContinueToGoogle}>Continue to Google</Button>
              </div>
            </div>
          )}

          {step === 'waiting' && selected && (
            <div className="pv-add-account__step pv-add-account__step--centered">
              <div className="pv-spinner" aria-hidden="true" />
              <h2 className="pv-wizard__heading">Waiting for Google…</h2>
              <p className="pv-add-account__body-text">
                A Google sign-in window should have opened for {selected.displayName}. Complete it there, then come
                back to this page.
              </p>
              <div className="pv-add-account__actions">
                <Button variant="secondary" onClick={handleCancelWaiting}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {step === 'outcome' && outcome === 'success' && (
            <div className="pv-add-account__step pv-add-account__step--centered">
              <div className="pv-wizard__icon pv-wizard__icon--success">
                <CheckCircleIcon />
              </div>
              <h2 className="pv-wizard__heading">
                {linked ? `${linked.googleEmail} joined the pool` : 'The Drive joined the pool'}
              </h2>
              {linked && (
                <>
                  <p className="pv-add-account__body-text">
                    Adds {formatBytes(linked.totalBytes)} of capacity, {formatBytes(linked.totalBytes - linked.usedBytes)}{' '}
                    of it free.
                  </p>
                  <p className="pv-add-account__body-text">The pool now totals {formatBytes(poolTotalBytes)}.</p>
                </>
              )}
              <div className="pv-add-account__actions">
                <Button onClick={() => navigate('/accounts')}>Done</Button>
              </div>
            </div>
          )}

          {step === 'outcome' && outcome && outcome !== 'success' && (
            <div className="pv-add-account__step pv-add-account__step--centered">
              <div className="pv-wizard__icon pv-wizard__icon--danger">
                <AlertCircleIcon />
              </div>
              <h2 className="pv-wizard__heading">{FAILURE_COPY[outcome].heading}</h2>
              <p className="pv-add-account__body-text">
                {FAILURE_COPY[outcome].message(selected?.displayName ?? 'The Drive owner')}
              </p>
              <div className="pv-add-account__actions">
                <Button variant="secondary" onClick={handleChangeWhoseDrive}>
                  Change whose Drive
                </Button>
                <Button onClick={handleTryAgain}>Try again</Button>
              </div>
            </div>
          )}
        </Card>

        <p className="pv-add-account__standing-note">Only an admin can do this — members never see this screen.</p>
      </div>
    </AppShell>
  );
}
