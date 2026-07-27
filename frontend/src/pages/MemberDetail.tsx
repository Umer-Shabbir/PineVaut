import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { StatusPill } from '@/components/StatusPill';
import { QuotaBar } from '@/components/QuotaBar';
import { EmptyState } from '@/components/EmptyState';
import { MemberAllowanceEditor } from '@/components/MemberAllowanceEditor';
import { ResetPasswordDialog } from '@/components/ResetPasswordDialog';
import { RemoveMemberDialog } from '@/components/RemoveMemberDialog';
import { ToastStack } from '@/components/Toast';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatRelativeTime, initials } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import type { PoolAccount } from '@/types/accounts';
import type { HouseholdMember, MemberActivityEntry } from '@/types/members';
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
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [prevId, setPrevId] = useState(id);

  const [allowanceSubmitting, setAllowanceSubmitting] = useState(false);
  const [allowanceError, setAllowanceError] = useState<string | null>(null);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetTempPassword, setResetTempPassword] = useState<string | null>(null);

  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeSubmitting, setRemoveSubmitting] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, activityRows] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          membersApi.getMemberActivity(id!),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
        setActivity(activityRows);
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
    setResetTempPassword(null);
    setResetOpen(true);
  }

  async function handleConfirmReset() {
    if (!member) return;
    setResetSubmitting(true);
    setResetError(null);
    try {
      const tempPassword = await membersApi.resetMemberPassword(member.id);
      setResetSubmitting(false);
      setResetTempPassword(tempPassword);
    } catch (err) {
      setResetSubmitting(false);
      setResetError(errorMessage(err));
    }
  }

  function handleResetDone() {
    setResetOpen(false);
    setResetTempPassword(null);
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
    >
      {loadState === 'loading' && <p>Loading…</p>}

      {loadState === 'error' && (
        <EmptyState
          tone="error"
          icon={<NoActivityIcon />}
          title="Couldn't load this member"
          description="Something went wrong on our end. Check your connection and try again."
          action={{ label: 'Try again', onClick: retryLoad }}
        />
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

          <section className="pv-member-detail__card">
            <h2 className="pv-member-detail__card-title">Storage</h2>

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

            <QuotaBar usedBytes={member.usedBytes} totalBytes={member.quotaBytes} />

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
          </section>

          <section className="pv-member-detail__card">
            <h2 className="pv-member-detail__card-title">Recent activity</h2>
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
          </section>

          <section className="pv-member-detail__card">
            <h2 className="pv-member-detail__card-title">Access</h2>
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
            <Button variant="secondary" size="sm" onClick={openResetPassword}>
              Reset password
            </Button>
          </section>
        </div>
      )}

      {member && (
        <>
          <ResetPasswordDialog
            open={resetOpen}
            memberName={member.displayName}
            submitting={resetSubmitting}
            serverError={resetError}
            tempPassword={resetTempPassword}
            onConfirm={handleConfirmReset}
            onDone={handleResetDone}
            onCancel={handleCancelReset}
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
