import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { StatusPill } from '@/components/StatusPill';
import { QuotaBar } from '@/components/QuotaBar';
import { FormBanner } from '@/components/FormBanner';
import { EmptyState } from '@/components/EmptyState';
import { BottomSheet } from '@/components/BottomSheet';
import { AddMemberDialog } from '@/components/AddMemberDialog';
import { PageHeader } from '@/components/PageHeader';
import { ChangeAllowanceDialog } from '@/components/ChangeAllowanceDialog';
import { ResetPasswordDialog } from '@/components/ResetPasswordDialog';
import { RemoveMemberDialog } from '@/components/RemoveMemberDialog';
import { ToastStack } from '@/components/Toast';
import { useToasts } from '@/lib/useToasts';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes, formatRelativeTime, initials } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import * as settingsApi from '@/api/settings';
import type { PoolAccount } from '@/types/accounts';
import type { HouseholdMember, MemberInvite } from '@/types/members';
import type { UserRole } from '@/types/session';
import './Members.css';

interface NewMemberDetails {
  displayName: string;
  email: string;
  role: UserRole;
  quotaBytes: number;
}

interface CreatedMember {
  displayName: string;
  /** The handover is a single-use link now, not a spoken password (ARCHITECTURE.md §5). */
  inviteUrl: string;
  inviteExpiresAt: string;
}

function MoreIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="3.5" r="1" fill="currentColor" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
      <circle cx="8" cy="12.5" r="1" fill="currentColor" />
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
 * Screens.md Screen 13 — Members. Rendered only under RequireAdmin (App.tsx), so `user` here is
 * always the admin — used for AppShell's own identity/quota, unrelated to the roster below it.
 */
export default function Members() {
  const { user } = useAuthOutletContext();
  const { toasts, showToast, dismissToast } = useToasts();

  const [members, setMembers] = useState<HouseholdMember[]>([]);
  // Kept whole rather than reduced to a capacity figure on arrival: removing a member also has to know
  // whether any of these Drives is theirs, which blocks it (RemoveMemberDialog).
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  // `settings.memberNearQuotaPercent` — the household default QuotaBar falls back to for a member with
  // no `softQuotaBytes` of their own. Falls back to the component's own built-in 85% if this can't be
  // read, the same shape every other optional summary on the admin screens uses.
  const [memberNearQuotaPercent, setMemberNearQuotaPercent] = useState<number | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);

  const [addOpen, setAddOpen] = useState(false);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [createdMember, setCreatedMember] = useState<CreatedMember | null>(null);

  const [allowanceTarget, setAllowanceTarget] = useState<HouseholdMember | null>(null);
  const [allowanceSubmitting, setAllowanceSubmitting] = useState(false);
  const [allowanceError, setAllowanceError] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<HouseholdMember | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetInvite, setResetInvite] = useState<MemberInvite | null>(null);

  const [removeTarget, setRemoveTarget] = useState<HouseholdMember | null>(null);
  const [removeSubmitting, setRemoveSubmitting] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const [mobileActionMember, setMobileActionMember] = useState<HouseholdMember | null>(null);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, settingsRows] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          // Deliberately not allowed to take the page down with it — this only sharpens a bar's colour,
          // and QuotaBar's own default keeps it correct-if-plain when the setting can't be read.
          settingsApi.listSettings().catch(() => []),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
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
  }, [reloadToken]);

  function reload() {
    setReloadToken((t) => t + 1);
  }

  function retryLoad() {
    setLoadState('loading');
    reload();
  }

  const totalCapacity = accounts.reduce((sum, a) => sum + a.totalBytes, 0);
  const totalPromised = members.reduce((sum, m) => sum + m.quotaBytes, 0);
  const isOverAllocated = totalPromised > totalCapacity;

  function openAdd() {
    setAddError(null);
    setCreatedMember(null);
    setAddOpen(true);
  }

  async function handleCreateMember(details: NewMemberDetails) {
    setAddSubmitting(true);
    setAddError(null);
    try {
      const { invite } = await membersApi.createMember(details);
      setAddSubmitting(false);
      setCreatedMember({
        displayName: details.displayName,
        inviteUrl: invite.url,
        inviteExpiresAt: invite.expiresAt,
      });
      reload();
    } catch (err) {
      setAddSubmitting(false);
      setAddError(errorMessage(err));
    }
  }

  function handleAddDone() {
    setAddOpen(false);
    setCreatedMember(null);
    showToast('Added member');
  }

  function handleCancelAdd() {
    if (addSubmitting) return;
    setAddOpen(false);
    setAddError(null);
  }

  function openChangeAllowance(member: HouseholdMember) {
    setResetTarget(null);
    setResetError(null);
    setRemoveTarget(null);
    setAllowanceError(null);
    setAllowanceTarget(member);
  }

  async function handleSubmitAllowance(newQuotaBytes: number) {
    if (!allowanceTarget) return;
    setAllowanceSubmitting(true);
    setAllowanceError(null);
    try {
      await membersApi.updateQuota(allowanceTarget.id, newQuotaBytes);
      setAllowanceSubmitting(false);
      setAllowanceTarget(null);
      showToast(`Saved allowance for ${allowanceTarget.displayName}`);
      reload();
    } catch (err) {
      setAllowanceSubmitting(false);
      setAllowanceError(errorMessage(err));
    }
  }

  function handleCancelAllowance() {
    if (allowanceSubmitting) return;
    setAllowanceTarget(null);
    setAllowanceError(null);
  }

  function openResetPassword(member: HouseholdMember) {
    setAllowanceTarget(null);
    setAllowanceError(null);
    setRemoveTarget(null);
    setResetError(null);
    setResetInvite(null);
    setResetTarget(member);
  }

  async function handleConfirmReset() {
    if (!resetTarget) return;
    setResetSubmitting(true);
    setResetError(null);
    try {
      const invite = await membersApi.resetMemberPassword(resetTarget.id);
      setResetSubmitting(false);
      setResetInvite(invite);
    } catch (err) {
      setResetSubmitting(false);
      setResetError(errorMessage(err));
    }
  }

  function handleResetDone() {
    setResetTarget(null);
    setResetInvite(null);
    showToast('Reset password');
  }

  function handleCancelReset() {
    if (resetSubmitting) return;
    setResetTarget(null);
    setResetError(null);
  }

  function openRemove(member: HouseholdMember) {
    setAllowanceTarget(null);
    setAllowanceError(null);
    setResetTarget(null);
    setResetError(null);
    setRemoveError(null);
    setRemoveTarget(member);
  }

  async function handleConfirmRemove() {
    if (!removeTarget) return;
    setRemoveSubmitting(true);
    setRemoveError(null);
    try {
      await membersApi.removeMember(removeTarget.id);
      setRemoveSubmitting(false);
      setRemoveTarget(null);
      showToast(`Removed ${removeTarget.displayName}`);
      reload();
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
    setRemoveTarget(null);
    setRemoveError(null);
  }

  return (
    <AppShell
      role="admin"
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Members' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
      maintenanceMode={user.maintenanceMode}
    >
      <div className="pv-members">
        <PageHeader
          title="Members"
          description="People who log into the household vault and manage their own files within their allowance."
          actions={<Button onClick={openAdd}>Add member</Button>}
        />

        {loadState === 'error' && (
          <Card>
            <EmptyState
              tone="error"
              icon={<AlertEmptyIcon />}
              title="Couldn't load members"
              description="Something went wrong on our end. Check your connection and try again."
              action={{ label: 'Try again', onClick: retryLoad }}
            />
          </Card>
        )}

        {loadState !== 'error' && (
          <>
            <div className="pv-member-table-wrap">
              {/* Desktop table */}
              <table className="pv-member-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Role</th>
                    <th>Storage</th>
                    <th>Last active</th>
                    <th className="pv-member-table__actions-cell" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <tr key={member.id}>
                      <td>
                        <Link to={`/members/${member.id}`} className="pv-member-table__identity">
                          <span className="pv-member-avatar" aria-hidden="true">
                            {initials(member.displayName)}
                          </span>
                          <div className="pv-member-table__text">
                            <p className="pv-member-table__name">{member.displayName}</p>
                            <p className="pv-member-table__email">{member.email}</p>
                          </div>
                        </Link>
                      </td>
                      <td>
                        {/* Role plus whatever is limiting them, because a roster whose only column is the
                            role cannot answer the question an admin actually arrives with — "why can't they
                            do that". Suspended and read-only are independent of each other and of the role,
                            so all three can appear (Design.md §4.12). */}
                        <div className="pv-member-table__pills">
                          {member.role === 'admin' ? (
                            <StatusPill tone="info">Admin</StatusPill>
                          ) : (
                            <StatusPill tone="neutral">Member</StatusPill>
                          )}
                          {member.suspendedAt !== null && <StatusPill tone="danger">Suspended</StatusPill>}
                          {member.readOnlyAt !== null && <StatusPill tone="warning">Read-only</StatusPill>}
                        </div>
                      </td>
                      <td>
                        <div className="pv-member-table__quota">
                          <QuotaBar
                            usedBytes={member.usedBytes}
                            totalBytes={member.quotaBytes}
                            softQuotaBytes={member.softQuotaBytes}
                            nearFullPercent={memberNearQuotaPercent ?? undefined}
                          />
                        </div>
                      </td>
                      <td className="pv-member-table__muted">
                        {member.lastActiveAt ? formatRelativeTime(member.lastActiveAt) : 'Never logged in yet'}
                      </td>
                      <td>
                        <div className="pv-member-table__actions">
                          <Button variant="ghost" size="sm" onClick={() => openChangeAllowance(member)}>
                            Change allowance
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => openResetPassword(member)}>
                            Reset password
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => openRemove(member)}>
                            Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Mobile stacked cards */}
              <ul className="pv-member-cards">
                {members.map((member) => (
                  <li key={member.id} className="pv-member-cards__row">
                    <div className="pv-member-cards__top">
                      <Link to={`/members/${member.id}`} className="pv-member-cards__identity">
                        <span className="pv-member-avatar" aria-hidden="true">
                          {initials(member.displayName)}
                        </span>
                        <div className="pv-member-cards__text">
                          <p className="pv-member-cards__name">{member.displayName}</p>
                          <p className="pv-member-cards__email">{member.email}</p>
                        </div>
                      </Link>
                      <button
                        type="button"
                        className="pv-member-cards__more"
                        aria-label={`Actions for ${member.displayName}`}
                        onClick={() => setMobileActionMember(member)}
                      >
                        <MoreIcon />
                      </button>
                    </div>
                    <div className="pv-member-cards__row2">
                      {member.role === 'admin' ? (
                        <StatusPill tone="info">Admin</StatusPill>
                      ) : (
                        <StatusPill tone="neutral">Member</StatusPill>
                      )}
                      {member.suspendedAt !== null && <StatusPill tone="danger">Suspended</StatusPill>}
                      {member.readOnlyAt !== null && <StatusPill tone="warning">Read-only</StatusPill>}
                      <span className="pv-member-cards__active">
                        {member.lastActiveAt ? formatRelativeTime(member.lastActiveAt) : 'Never logged in yet'}
                      </span>
                    </div>
                    <QuotaBar
                      usedBytes={member.usedBytes}
                      totalBytes={member.quotaBytes}
                      softQuotaBytes={member.softQuotaBytes}
                      nearFullPercent={memberNearQuotaPercent ?? undefined}
                    />
                  </li>
                ))}
              </ul>
            </div>

            {isOverAllocated ? (
              <FormBanner tone="warning">
                {formatBytes(totalPromised)} is promised to members, but the pool only holds {formatBytes(totalCapacity)}.
                This is allowed, but members may meet a real limit sooner than their allowance suggests.
              </FormBanner>
            ) : (
              <p className="pv-members__allocation">
                {formatBytes(totalPromised)} promised to members, comfortably within the pool's {formatBytes(totalCapacity)}{' '}
                capacity.
              </p>
            )}
          </>
        )}
      </div>

      <BottomSheet
        open={!!mobileActionMember}
        onClose={() => setMobileActionMember(null)}
        title={mobileActionMember?.displayName}
      >
        <div className="pv-mobile-actions">
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionMember) openChangeAllowance(mobileActionMember);
              setMobileActionMember(null);
            }}
          >
            Change allowance
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item"
            onClick={() => {
              if (mobileActionMember) openResetPassword(mobileActionMember);
              setMobileActionMember(null);
            }}
          >
            Reset password
          </button>
          <button
            type="button"
            className="pv-mobile-actions__item pv-mobile-actions__item--danger"
            onClick={() => {
              if (mobileActionMember) openRemove(mobileActionMember);
              setMobileActionMember(null);
            }}
          >
            Remove
          </button>
        </div>
      </BottomSheet>

      <AddMemberDialog
        open={addOpen}
        submitting={addSubmitting}
        serverError={addError}
        createdMember={createdMember}
        onCreate={handleCreateMember}
        onDone={handleAddDone}
        onCancel={handleCancelAdd}
      />

      <ChangeAllowanceDialog
        open={!!allowanceTarget}
        memberName={allowanceTarget?.displayName ?? ''}
        currentQuotaBytes={allowanceTarget?.quotaBytes ?? 0}
        submitting={allowanceSubmitting}
        serverError={allowanceError}
        onSubmit={handleSubmitAllowance}
        onCancel={handleCancelAllowance}
      />

      <ResetPasswordDialog
        open={!!resetTarget}
        memberName={resetTarget?.displayName ?? ''}
        submitting={resetSubmitting}
        serverError={resetError}
        invite={resetInvite}
        onConfirm={handleConfirmReset}
        onDone={handleResetDone}
        onCancel={handleCancelReset}
      />

      <RemoveMemberDialog
        open={!!removeTarget}
        member={removeTarget}
        pooledDrives={accounts.filter((a) => a.ownerUserId === removeTarget?.id)}
        submitting={removeSubmitting}
        serverError={removeError}
        onConfirm={handleConfirmRemove}
        onCancel={handleCancelRemove}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
