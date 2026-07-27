import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { EmptyState } from '@/components/EmptyState';
import { FormBanner } from '@/components/FormBanner';
import { useAuthOutletContext } from '@/lib/authContext';
import { formatBytes } from '@/lib/format';
import * as membersApi from '@/api/members';
import * as accountsApi from '@/api/accounts';
import type { HouseholdMember } from '@/types/members';
import type { PoolAccount, PoolHealth } from '@/types/accounts';
import './Health.css';

interface AttentionItem {
  id: string;
  message: string;
  actionLabel: string;
}

function pluralFiles(count: number): string {
  return count === 1 ? '1 file' : `${count} files`;
}

function ReassuringIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="20" r="13" stroke="currentColor" strokeWidth="1.4" />
      <path d="M14.5 20.5l3.6 3.6 7.4-8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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
 * Screens.md Screen 9 — admin overview. Rendered only under RequireAdmin (App.tsx).
 */
export default function Health() {
  const navigate = useNavigate();
  const { user } = useAuthOutletContext();
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  const [poolHealth, setPoolHealth] = useState<PoolHealth>({ underReplicatedFiles: 0, unrecoverableFiles: 0 });
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);

  // The fetch lives inside the effect and refreshes are requested by bumping `reloadToken`, so no
  // setState is ever called synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [memberRows, accountRows, health] = await Promise.all([
          membersApi.listMembers(),
          accountsApi.listAccounts(),
          accountsApi.getPoolHealth(),
        ]);
        if (cancelled) return;
        setMembers(memberRows);
        setAccounts(accountRows);
        setPoolHealth(health);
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

  function retryLoad() {
    setLoadState('loading');
    setReloadToken((t) => t + 1);
  }

  if (loadState === 'error') {
    return (
      <AppShell
        role="admin"
        displayName={user.displayName}
        email={user.email}
        usedBytes={user.usedBytes}
        quotaBytes={user.quotaBytes}
        breadcrumbItems={[{ id: null, label: 'Health' }]}
        onNavigateBreadcrumb={() => {}}
        onUploadClick={() => {}}
      >
        <EmptyState
          tone="error"
          icon={<AlertEmptyIcon />}
          title="Couldn't load health"
          description="Something went wrong on our end. Check your connection and try again."
          action={{ label: 'Try again', onClick: retryLoad }}
        />
      </AppShell>
    );
  }

  const totalCapacity = accounts.reduce((sum, a) => sum + a.totalBytes, 0);
  const totalUsed = accounts.reduce((sum, a) => sum + a.usedBytes, 0);
  const totalPromised = members.reduce((sum, m) => sum + m.quotaBytes, 0);
  const isOverAllocated = totalPromised > totalCapacity;

  // A Drive on its way out is counted separately rather than folded into either side. It isn't healthy —
  // it is leaving — but it also raises no item in the attention list below, and "1 needs attention" with
  // nothing listed is exactly the kind of unexplained number an admin surface must not produce
  // (DESIGN.md §5, "admin surfaces are diagnostic").
  const departingAccounts = accounts.filter((a) => a.status === 'leaving').length;
  const stayingAccounts = accounts.filter((a) => a.status !== 'leaving');
  const healthyAccounts = stayingAccounts.filter(
    (a) => a.status === 'active' && a.usedBytes / a.totalBytes < 0.9,
  ).length;
  const unhealthyAccounts = stayingAccounts.length - healthyAccounts;

  // Ordered by urgency (Screens.md Screen 9), not by symmetry or array order: a lapsed/broken
  // account (blocks replication entirely) outranks a capacity warning, which outranks redundancy.
  const accountIssues: AttentionItem[] = [];
  const capacityIssues: AttentionItem[] = [];
  accounts.forEach((account) => {
    const usedRatio = account.totalBytes > 0 ? account.usedBytes / account.totalBytes : 0;
    if (account.status === 'expired') {
      accountIssues.push({
        id: `${account.id}-expired`,
        message: `${account.googleEmail}'s permission has expired and needs renewing.`,
        actionLabel: 'Renew permission',
      });
    } else if (account.status === 'error') {
      accountIssues.push({
        id: `${account.id}-error`,
        message: `${account.googleEmail} is reporting an error.`,
        actionLabel: 'View account',
      });
    } else if (usedRatio >= 0.9) {
      capacityIssues.push({
        id: `${account.id}-full`,
        message: `${account.googleEmail} is at ${Math.round(usedRatio * 100)} percent full.`,
        actionLabel: 'View account',
      });
    }
  });
  // Redundancy last of the three, but the lost-file line first within it: "already gone" outranks
  // "one Drive away from gone". The two counts overlap — a file with a missing piece is also
  // under-replicated — so the second sentence subtracts the first rather than double-reporting it.
  const redundancyIssues: AttentionItem[] = [];
  if (poolHealth.unrecoverableFiles > 0) {
    redundancyIssues.push({
      id: 'unrecoverable',
      message: `${pluralFiles(poolHealth.unrecoverableFiles)} no longer have any copy in the pool and cannot be rebuilt.`,
      actionLabel: 'View accounts',
    });
  }
  const thinFiles = poolHealth.underReplicatedFiles - poolHealth.unrecoverableFiles;
  if (thinFiles > 0) {
    redundancyIssues.push({
      id: 'under-replicated',
      message: `${pluralFiles(thinFiles)} currently exist in only one copy, so losing one Drive would lose them.`,
      actionLabel: 'View accounts',
    });
  }
  const attentionItems: AttentionItem[] = [...accountIssues, ...capacityIssues, ...redundancyIssues];

  return (
    <AppShell
      role="admin"
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Health' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
    >
      <div className="pv-health">
        <section className="pv-health__card">
          <h2 className="pv-health__card-title">The pool</h2>
          <p className="pv-health__pool-figures">
            {formatBytes(totalUsed)} used of {formatBytes(totalCapacity)} · {formatBytes(totalPromised)} promised to members
          </p>

          <div
            className="pv-pool-bar"
            role="img"
            aria-label={`Pool capacity, ${formatBytes(totalCapacity)} total across ${accounts.length} accounts`}
          >
            {accounts.map((account) => (
              <div
                key={account.id}
                className="pv-pool-bar__segment"
                style={{ width: `${totalCapacity > 0 ? (account.totalBytes / totalCapacity) * 100 : 0}%` }}
              />
            ))}
          </div>

          <ul className="pv-pool-legend">
            {accounts.map((account) => (
              <li key={account.id} className="pv-pool-legend__item">
                <span className="pv-pool-legend__swatch" aria-hidden="true" />
                <span className="pv-pool-legend__name">{account.googleEmail}</span>
                <span className="pv-pool-legend__free">{formatBytes(account.totalBytes - account.usedBytes)} free</span>
              </li>
            ))}
          </ul>

          {isOverAllocated && (
            <div className="pv-health__over-allocated">
              <FormBanner tone="warning">
                {formatBytes(totalPromised - totalCapacity)} more has been promised to members than the pool provides. This
                is allowed, but worth knowing.
              </FormBanner>
            </div>
          )}
        </section>

        <section className="pv-health__card">
          <h2 className="pv-health__card-title">Needs attention</h2>
          {attentionItems.length === 0 ? (
            <EmptyState
              icon={<ReassuringIcon />}
              title="Everything looks healthy"
              description="No accounts or files need attention right now."
            />
          ) : (
            <ul className="pv-attention-list">
              {attentionItems.map((item) => (
                <li key={item.id} className="pv-attention-list__item">
                  <span className="pv-attention-list__message">{item.message}</span>
                  <Button variant="secondary" size="sm" onClick={() => navigate('/accounts')}>
                    {item.actionLabel}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="pv-health__summaries">
          <Link to="/members" className="pv-health__summary-card">
            <p className="pv-health__summary-label">Members</p>
            <p className="pv-health__summary-figure">{members.length}</p>
            <p className="pv-health__summary-detail">{formatBytes(totalPromised)} promised in total</p>
          </Link>
          <Link to="/accounts" className="pv-health__summary-card">
            <p className="pv-health__summary-label">Accounts</p>
            <p className="pv-health__summary-figure">{accounts.length}</p>
            <p className="pv-health__summary-detail">
              {healthyAccounts} healthy{unhealthyAccounts > 0 ? ` · ${unhealthyAccounts} need attention` : ''}
              {departingAccounts > 0 ? ` · ${departingAccounts} leaving` : ''}
            </p>
          </Link>
        </div>
      </div>
    </AppShell>
  );
}
