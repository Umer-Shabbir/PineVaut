import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { StatusPill } from '@/components/StatusPill';
import { QuotaBar } from '@/components/QuotaBar';
import { EmptyState } from '@/components/EmptyState';
import { MemberAccessPanel } from '@/components/MemberAccessPanel';
import { MemberAllowanceEditor } from '@/components/MemberAllowanceEditor';
import { ResetPasswordDialog } from '@/components/ResetPasswordDialog';
import { RemoveMemberDialog } from '@/components/RemoveMemberDialog';
import { TransferTreeDialog } from '@/components/TransferTreeDialog';
import { ToastStack } from '@/components/Toast';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatRelativeTime, initials } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import * as settingsApi from '@/api/settings';
import type { PoolAccount } from '@/types/accounts';
import type {
  HouseholdMember,
  MemberActivityEntry,
  MemberInvite,
  MemberLimits,
  TreeTransfer,
} from '@/types/members';
import './MemberDetail.css';

function NoActivityIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M2.3 20h6.5l3.6-11 5.4 20 4.2-16.5 3.3 7.5h5.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const ACTION_LABEL: Record<MemberActivityEntry['action'], string> = {
  upload: 'Uploaded a file',
  delete: 'Deleted a file',
};

function ActivityRow({ entry }: { entry: MemberActivityEntry }) {
  return (
    <li className="pv-member-activity__row">
      <span className="pv-member-activity__label">{ACTION_LABEL[entry.action]}</span>
      <span className="pv-member-activity__time">{formatRelativeTime(entry.occurredAt)}</span>
      <StatusPill tone={entry.status === 'done' ? 'success' : 'danger'}>
        {entry.status === 'done' ? 'Done' : 'Failed'}
      </StatusPill>
    </li>
  );
}

/**
 * Screens.md Screen 14 — One member. Rendered only under RequireAdmin (App.tsx). There is no
 * GET /api/members/:id — the roster list (membersApi.listMembers, admin-only like this whole
 * page) is the only source, so this loads the full list and finds the one being viewed.
 */
export default function MemberDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [members, setMembers] = useState<HouseholdMember[]>([]);
  // Kept whole rather than reduced to a capacity figure on arrival: removing this member also has to
  // know whether any of these Drives is theirs, which blocks it (RemoveMemberDialog).
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  const [activity, setActivity] = useState<MemberActivityEntry[]>([]);
  // `settings.memberNearQuotaPercent` — see Members.tsx's identical field for why this is optional and
  // read alongside the roster rather than through a dedicated route.
  const [memberNearQuotaPercent, setMemberNearQuotaPercent] = useState<number | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [prevId, setPrevId] = useState(id);

  const [allowanceSubmitting, setAllowanceSubmitting] = useState(false);
  const [allowanceError, setAllowanceError] = useState<string | null>(null);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetInvite, setResetInvite] = useState<MemberInvite | null>(null);

  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeSubmitting, setRemoveSubmitting] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const [accessSaving, setAccessSaving] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [limitsSaving, setLimitsSaving] = useState(false);
  const [limitsError, setLimitsError] = useState<string | null>(null);

  const [transferOpen, setTransferOpen] = useState(false);
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferReport, setTransferReport] = useState<TreeTransfer | null>(null);
  const [transferToUserId, setTransferToUserId] = useState<string | null>(null);
  // Null once nothing is left to re-key, or when there was never anything to (an empty tree needs no
  // background pass). While set, the dialog shows progress instead of the completion report — the
  // ownership move already happened, but a transferred file isn't really usable by its new owner until
  // its ciphertext catches up (Architecture.md §6 "Per-user data keys").
  const [rekeyRemaining, setRekeyRemaining] = useState<number | null>(null);
  const [rekeyError, setRekeyError] = useState<string | null>(null);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, activityRows, settingsRows] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          membersApi.getMemberActivity(id!),
          settingsApi.listSettings().catch(() => []),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
        setActivity(activityRows);
        setMemberNearQuotaPercent(
          settingsRows.find((s) => s.key === 'memberNearQuotaPercent')?.value ?? null,
        );
        setLoadState('loaded');
      } catch {
        if (!cancelled) setLoadState('error');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id, reloadToken]);

  function reload() {
    setReloadToken((t) => t + 1);
  }

  function retryLoad() {
    setLoadState('loading');
    reload();
  }

  // Navigating between two members keeps this component mounted, so the previous member's data is
  // cleared as the id changes rather than lingering under the new name. Adjusting state during
  // render (not in an effect) per https://react.dev/learn/you-might-not-need-an-effect — the same
  // idiom the dialogs in components/ use.
  if (id !== prevId) {
    setPrevId(id);
    setMembers([]);
    setActivity([]);
    setLoadState('loading');
  }

  const member = members.find((m) => m.id === id);

  if (loadState === 'loaded' && !member) {
    return <Navigate to="/members" replace />;
  }

  const totalCapacity = accounts.reduce((sum, a) => sum + a.totalBytes, 0);

  const otherMembersQuotaBytes = member
    ? members.filter((m) => m.id !== member.id).reduce((sum, m) => sum + m.quotaBytes, 0)
    : 0;
  const remainingBytes = member ? Math.max(member.quotaBytes - member.usedBytes, 0) : 0;

  /**
   * Whether suspending this member would leave the household with no administrator who can sign in.
   *
   * The same rule the server enforces (`setMemberSuspended`), mirrored here so the switch can explain rather
   * than fail — and counted over *unsuspended* admins rather than all of them, because an already-suspended
   * admin is not a way back in.
   */
  const isLastActiveAdmin =
    member?.role === 'admin' &&
    members.filter((m) => m.role === 'admin' && m.suspendedAt === null).length <= 1;

  /** Everyone a tree could go to. Not this member, and not somebody who no longer exists in the roster. */
  const transferCandidates = member ? members.filter((m) => m.id !== member.id) : [];

  async function handleSaveAllowance(newQuotaBytes: number) {
    if (!member) return;
    setAllowanceSubmitting(true);
    setAllowanceError(null);
    try {
      await membersApi.updateQuota(member.id, newQuotaBytes);
      setAllowanceSubmitting(false);
      showToast('Saved allowance');
      reload();
    } catch (err) {
      setAllowanceSubmitting(false);
      setAllowanceError(errorMessage(err));
    }
  }

  function openResetPassword() {
    setResetError(null);
    setResetInvite(null);
    setResetOpen(true);
  }

  async function handleConfirmReset() {
    if (!member) return;
    setResetSubmitting(true);
    setResetError(null);
    try {
      const invite = await membersApi.resetMemberPassword(member.id);
      setResetSubmitting(false);
      setResetInvite(invite);
    } catch (err) {
      setResetSubmitting(false);
      setResetError(errorMessage(err));
    }
  }

  function handleResetDone() {
    setResetOpen(false);
    setResetInvite(null);
    showToast('Reset password');
  }

  function handleCancelReset() {
    if (resetSubmitting) return;
    setResetOpen(false);
    setResetError(null);
  }

  function openRemove() {
    setRemoveError(null);
    setRemoveOpen(true);
  }

  async function handleConfirmRemove() {
    if (!member) return;
    setRemoveSubmitting(true);
    setRemoveError(null);
    try {
      await membersApi.removeMember(member.id);
      navigate('/members');
    } catch (err) {
      // Stays in the dialog rather than becoming a toast: a refusal here is something the admin has to
      // act on (take a Drive out of the pool, promote another admin), and the dialog is where the rest
      // of that explanation already is.
      setRemoveSubmitting(false);
      setRemoveError(errorMessage(err));
    }
  }

  function handleCancelRemove() {
    if (removeSubmitting) return;
    setRemoveOpen(false);
    setRemoveError(null);
  }

  /**
   * The four access controls. No confirmation on any of them: every one is reversible with the same control
   * that set it, and none destroys anything. The confirmation idiom in this app is for the things that are
   * neither of those (removal, taking a Drive out of the pool).
   *
   * The refusals — suspending yourself, suspending the last admin who can still sign in, a warning threshold
   * above the allowance — arrive as a banner in the panel rather than a toast, because they are answers to
   * the control the admin is still looking at.
   */
  async function handleSetSuspended(suspended: boolean) {
    if (!member) return;
    setAccessSaving(true);
    setAccessError(null);
    try {
      await membersApi.setMemberSuspended(member.id, suspended);
      showToast(
        suspended
          ? `${member.displayName} can no longer sign in. Their files are kept.`
          : `${member.displayName} can sign in again.`,
      );
      reload();
    } catch (err) {
      setAccessError(errorMessage(err));
    } finally {
      setAccessSaving(false);
    }
  }

  async function handleSetReadOnly(readOnly: boolean) {
    if (!member) return;
    setAccessSaving(true);
    setAccessError(null);
    try {
      await membersApi.setMemberReadOnly(member.id, readOnly);
      showToast(
        readOnly
          ? `${member.displayName} can browse and download, but no longer upload or delete.`
          : `${member.displayName} can upload and delete again.`,
      );
      reload();
    } catch (err) {
      setAccessError(errorMessage(err));
    } finally {
      setAccessSaving(false);
    }
  }

  async function handleRequirePasswordChange() {
    if (!member) return;
    setAccessSaving(true);
    setAccessError(null);
    try {
      await membersApi.requirePasswordChange(member.id);
      showToast(`${member.displayName} will be asked for a new password next time they sign in.`);
      reload();
    } catch (err) {
      setAccessError(errorMessage(err));
    } finally {
      setAccessSaving(false);
    }
  }

  async function handleSaveLimits(limits: MemberLimits) {
    if (!member) return;
    setLimitsSaving(true);
    setLimitsError(null);
    try {
      await membersApi.setMemberLimits(member.id, limits);
      showToast('Saved limits');
      reload();
    } catch (err) {
      setLimitsError(errorMessage(err));
    } finally {
      setLimitsSaving(false);
    }
  }

  function openTransfer() {
    setTransferError(null);
    setTransferReport(null);
    setTransferOpen(true);
  }

  async function handleConfirmTransfer(toUserId: string) {
    if (!member) return;
    setTransferSubmitting(true);
    setTransferError(null);
    try {
      const report = await membersApi.transferMemberTree(member.id, toUserId);
      setTransferReport(report);
      setTransferToUserId(toUserId);
      // Ownership already moved; if there's a background re-key, the dialog shows its progress before
      // showing the completion report below — a transferred file isn't really theirs to open yet until
      // the ciphertext catches up (Architecture.md §6 "Per-user data keys").
      setRekeyRemaining(report.rekeyJobId ? Infinity : null);
      setRekeyError(null);
    } catch (err) {
      setTransferError(errorMessage(err));
    } finally {
      setTransferSubmitting(false);
    }
  }

  // Polls the re-key job every couple of seconds while the transfer dialog has one in flight. Stops the
  // moment it's done (remaining reaches 0), fails, or the dialog is closed/unmounted.
  useEffect(() => {
    if (!member || !transferReport?.rekeyJobId || !transferToUserId) return;
    if (rekeyRemaining === null || rekeyRemaining === 0) return;

    let cancelled = false;
    const jobId = transferReport.rekeyJobId;
    const fromUserId = member.id;
    const toUserId = transferToUserId;

    async function poll() {
      try {
        const progress = await membersApi.getTransferRekeyProgress(fromUserId, jobId, toUserId);
        if (cancelled) return;
        if (progress.status === 'failed') {
          setRekeyError(progress.error ?? 'Re-keying the transferred files failed.');
          return;
        }
        setRekeyRemaining(progress.remaining);
      } catch {
        // A transient read failure here isn't worth surfacing over the transfer itself — the next tick
        // just tries again.
      }
    }

    void poll();
    const interval = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [member, transferReport, transferToUserId, rekeyRemaining]);

  function handleTransferDone() {
    setTransferOpen(false);
    setTransferReport(null);
    setTransferToUserId(null);
    setRekeyRemaining(null);
    setRekeyError(null);
    // Both members' figures moved, so the whole roster is re-read rather than one row patched.
    reload();
  }

  return (
    <AppShell
      role="admin"
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[
        { id: 'members', label: 'Members' },
        { id: null, label: member?.displayName ?? '' },
      ]}
      onNavigateBreadcrumb={() => navigate('/members')}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      {loadState === 'loading' && <p>Loading…</p>}

      {loadState === 'error' && (
        <Card>
          <EmptyState
            tone="error"
            icon={<NoActivityIcon />}
            title="Couldn't load this member"
            description="Something went wrong on our end. Check your connection and try again."
            action={{ label: 'Try again', onClick: retryLoad }}
          />
        </Card>
      )}

      {loadState === 'loaded' && member && (
        <div className="pv-member-detail">
          <header className="pv-member-detail__header">
            <div className="pv-member-detail__identity">
              <span className="pv-member-avatar pv-member-avatar--lg" aria-hidden="true">
                {initials(member.displayName)}
              </span>
              <div className="pv-member-detail__text">
                <div className="pv-member-detail__name-row">
                  <h1 className="pv-member-detail__name">{member.displayName}</h1>
                  {member.role === 'admin' ? (
                    <StatusPill tone="info">Admin</StatusPill>
                  ) : (
                    <StatusPill tone="neutral">Member</StatusPill>
                  )}
                </div>
                <p className="pv-member-detail__email">{member.email}</p>
              </div>
            </div>
            <Button variant="ghost" size="sm" onClick={openRemove}>
              Remove member
            </Button>
          </header>

          <Card label="Storage" className="pv-member-detail__card">
            <div className="pv-member-detail__stats">
              <div className="pv-member-detail__stat">
                <p className="pv-member-detail__stat-label">Used</p>
                <p className="pv-member-detail__stat-figure">{formatBytes(member.usedBytes)}</p>
              </div>
              <div className="pv-member-detail__stat">
                <p className="pv-member-detail__stat-label">Allowed</p>
                <p className="pv-member-detail__stat-figure">{formatBytes(member.quotaBytes)}</p>
              </div>
              <div className="pv-member-detail__stat">
                <p className="pv-member-detail__stat-label">Remaining</p>
                <p className="pv-member-detail__stat-figure">{formatBytes(remainingBytes)}</p>
              </div>
            </div>

            <QuotaBar
              usedBytes={member.usedBytes}
              totalBytes={member.quotaBytes}
              softQuotaBytes={member.softQuotaBytes}
              nearFullPercent={memberNearQuotaPercent ?? undefined}
            />

            <MemberAllowanceEditor
              memberName={member.displayName}
              currentQuotaBytes={member.quotaBytes}
              usedBytes={member.usedBytes}
              otherMembersQuotaBytes={otherMembersQuotaBytes}
              poolCapacityBytes={totalCapacity}
              submitting={allowanceSubmitting}
              serverError={allowanceError}
              onSave={handleSaveAllowance}
            />
          </Card>

          <Card label="Recent activity" className="pv-member-detail__card">
            {activity.length === 0 ? (
              <EmptyState
                icon={<NoActivityIcon />}
                title="Nothing yet"
                description="Uploads and deletions will show up here once this member starts using their vault."
              />
            ) : (
              <ul className="pv-member-activity__list">
                {activity.map((entry) => (
                  <ActivityRow key={entry.id} entry={entry} />
                ))}
              </ul>
            )}
          </Card>

          <Card label="Access" className="pv-member-detail__card">
            <dl className="pv-member-detail__facts">
              <div className="pv-member-detail__fact">
                <dt>Role</dt>
                <dd>{member.role === 'admin' ? 'Admin' : 'Member'}</dd>
              </div>
              <div className="pv-member-detail__fact">
                <dt>Last logged in</dt>
                <dd>{member.lastActiveAt ? formatRelativeTime(member.lastActiveAt) : 'Never logged in yet'}</dd>
              </div>
            </dl>

            <MemberAccessPanel
              member={member}
              isSelf={member.id === user.id}
              isLastActiveAdmin={isLastActiveAdmin}
              savingAccess={accessSaving}
              savingLimits={limitsSaving}
              accessError={accessError}
              limitsError={limitsError}
              onSetSuspended={handleSetSuspended}
              onSetReadOnly={handleSetReadOnly}
              onRequirePasswordChange={handleRequirePasswordChange}
              onSaveLimits={handleSaveLimits}
            />

            <div className="pv-member-detail__access-actions">
              <Button variant="secondary" size="sm" onClick={openResetPassword}>
                Reset password
              </Button>
              {/* Beside the reset rather than up beside "Remove member", even though it is usually done just
                  before one: it is not itself destructive, and putting it next to the irreversible action
                  would read as part of it. */}
              <Button variant="secondary" size="sm" onClick={openTransfer}>
                Hand over their files
              </Button>
            </div>
          </Card>
        </div>
      )}

      {member && (
        <>
          <ResetPasswordDialog
            open={resetOpen}
            memberName={member.displayName}
            submitting={resetSubmitting}
            serverError={resetError}
            invite={resetInvite}
            onConfirm={handleConfirmReset}
            onDone={handleResetDone}
            onCancel={handleCancelReset}
          />

          <TransferTreeDialog
            open={transferOpen}
            member={member}
            candidates={transferCandidates}
            submitting={transferSubmitting}
            serverError={transferError}
            report={transferReport}
            rekeyRemaining={rekeyRemaining}
            rekeyError={rekeyError}
            onConfirm={handleConfirmTransfer}
            onDone={handleTransferDone}
            onCancel={() => {
              if (transferSubmitting) return;
              setTransferOpen(false);
              setTransferError(null);
            }}
          />

          <RemoveMemberDialog
            open={removeOpen}
            member={member}
            pooledDrives={accounts.filter((a) => a.ownerUserId === member.id)}
            submitting={removeSubmitting}
            serverError={removeError}
            onConfirm={handleConfirmRemove}
            onCancel={handleCancelRemove}
          />
        </>
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
