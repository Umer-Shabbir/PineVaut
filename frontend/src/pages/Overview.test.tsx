// Covers Screens.md Screen 9 — the admin overview, rebuilt on 2026-07-28 against the design pass's
// reference screen. What is asserted here is the handful of things that screen is *for*, each of
// which the rebuild got wrong once before it got it right:
//
//   1. Over-allocation belongs to the pool block and stays put. Screen 9 puts the caution with the
//      pool's own figures; the first cut of the segmented control hid it behind a view, which meant
//      an admin looking at the problems could not see the pool was over-promised.
//   2. A Drive that is leaving is counted apart from both "healthy" and "needs attention"
//      (Screens.md Screen 10). It raises no attention item, so folding it into the second tally
//      prints a number with nothing behind it — exactly what an admin surface must not do.
//   3. A Drive that cannot be read is not drawn as empty space. Green for 0% used would be the pool
//      claiming capacity it may not have.
//   4. Colour never carries meaning alone (Screen 9's universal rules), so every state named by a
//      tone is also named in words.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PoolAccount } from '@/types/accounts';
import type { PoolReport } from '@/types/pool';
import type { HouseholdMember } from '@/types/members';
import type { CurrentUser } from '@/types/session';

const listMembers = vi.fn<() => Promise<HouseholdMember[]>>();
const listAccounts = vi.fn<() => Promise<PoolAccount[]>>();
const getPoolHealth = vi.fn();
// Rejects by default, which is the case worth having as the baseline: the page has to keep working from its
// own arithmetic when the pool summary is unavailable, and every assertion below is about a figure it can
// compute for itself. The tests that care about the guardrail threshold resolve it explicitly.
const getPoolReport = vi.fn<() => Promise<PoolReport>>();

vi.mock('@/api/members', () => ({ listMembers }));
vi.mock('@/api/accounts', () => ({ listAccounts, getPoolHealth, getPoolReport }));
vi.mock('@/api/auth', () => ({ signOut: vi.fn(async () => {}) }));
// Stands in for the RequireAdmin outlet the page really renders under (App.tsx), which is the only
// thing between it and a session — the routing itself is App.test.tsx's job.
vi.mock('@/lib/authContext', () => ({
  useAuthOutletContext: () => ({ user: ADMIN, refreshUser: vi.fn() }),
}));
// Stands in for the UploadProvider that really wraps every routed page (App.tsx, `lib/uploadContext.tsx`)
// so its tray/activity panel survive navigation — irrelevant to this page's own assertions, and a real
// provider would need a working IndexedDB and job-polling stack for no benefit here.
vi.mock('@/lib/uploadContext', () => ({
  useUploadContext: () => ({
    uploads: [],
    trayCollapsed: false,
    setTrayCollapsed: vi.fn(),
    activityPanelOpen: false,
    activityEntries: [],
    activeUploadCount: 0,
    hasUnseenFailure: false,
    toasts: [],
    dismissToast: vi.fn(),
    enqueueUpload: vi.fn(),
    enqueueOfflineUpload: vi.fn(),
    dismissTray: vi.fn(),
    openActivityPanel: vi.fn(),
    closeActivityPanel: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
    onReplace: vi.fn(),
    onKeepBoth: vi.fn(),
    onPauseAll: vi.fn(),
    onResumeAll: vi.fn(),
    onCancelAll: vi.fn(),
    onRetryAllFailed: vi.fn(),
    onSettled: vi.fn(() => () => {}),
  }),
}));

const Overview = (await import('@/pages/Overview')).default;

const GIB = 1024 ** 3;

const ADMIN: CurrentUser = {
  id: 'admin-1',
  displayName: 'Ada',
  email: 'ada@example.com',
  role: 'admin',
  quotaBytes: 20 * GIB,
  usedBytes: 4 * GIB,
  mustChangePassword: false,
  suspended: false,
  readOnly: false,
  maxUploadBytes: null,
  softQuotaBytes: null,
  previewMaxBytes: 25 * 1024 * 1024,
  memberNearQuotaPercent: 85,
  maintenanceMode: false,
};

function member(overrides: Partial<HouseholdMember> = {}): HouseholdMember {
  return {
    id: 'member-1',
    displayName: 'Rin',
    email: 'rin@example.com',
    role: 'member',
    quotaBytes: 10 * GIB,
    usedBytes: 1 * GIB,
    lastActiveAt: null,
    suspendedAt: null,
    readOnlyAt: null,
    maxUploadBytes: null,
    softQuotaBytes: null,
    mustChangePassword: false,
    ...overrides,
  };
}

function account(overrides: Partial<PoolAccount> = {}): PoolAccount {
  return {
    id: 'account-1',
    googleEmail: 'alice@example.com',
    ownerName: 'Alice',
    ownerUserId: 'member-1',
    totalBytes: 50 * GIB,
    usedBytes: 10 * GIB,
    status: 'active',
    pausedAt: null,
    reserveBytes: null,
    linkedAt: '2026-07-01T10:00:00.000Z',
    eolAt: null,
    filesWithCopyHere: 4,
    storedBytes: 8 * GIB,
    ...overrides,
  };
}

/**
 * A pool report, for the tests that need one. Built from a partial so each test states only the part it is
 * about — the other two sections are present but uninteresting, which is also their real shape most of the
 * time (`@/types/pool`).
 */
function poolReport(options: {
  allocation?: Partial<PoolReport['allocation']>;
  headroom?: Partial<PoolReport['headroom']>;
  consentScreen?: Partial<PoolReport['consentScreen']>;
  alerts?: Partial<PoolReport['alerts']>;
} = {}): PoolReport {
  return {
    allocation: {
      capacityBytes: 100 * GIB,
      usableFreeBytes: 50 * GIB,
      promisedBytes: 10 * GIB,
      usedBytes: 5 * GIB,
      members: 1,
      promisedPercent: 10,
      warnAtPercent: 100,
      state: 'ok',
      ...options.allocation,
    },
    headroom: {
      householdReserveBytes: 5 * GIB,
      overriddenAccounts: 0,
      reservedBytes: 5 * GIB,
      accountsWithRoom: 2,
      replicaCount: 2,
      pausedAccounts: 0,
      ...options.headroom,
    },
    consentScreen: {
      suspiciousGrants: 0,
      affectedAccounts: 0,
      likelyTesting: false,
      shortestLifetimeDays: null,
      ...options.consentScreen,
    },
    alerts: {
      accountNearFullPercent: 90,
      underReplicatedWarnCount: 0,
      ...options.alerts,
    },
  };
}

async function renderOverview(options: {
  members?: HouseholdMember[];
  accounts?: PoolAccount[];
  underReplicatedFiles?: number;
  unrecoverableFiles?: number;
  /** Omitted means the endpoint failed, which every existing assertion here is written against. */
  report?: PoolReport;
}) {
  listMembers.mockResolvedValue(options.members ?? [member()]);
  listAccounts.mockResolvedValue(options.accounts ?? [account()]);
  getPoolHealth.mockResolvedValue({
    underReplicatedFiles: options.underReplicatedFiles ?? 0,
    unrecoverableFiles: options.unrecoverableFiles ?? 0,
  });
  if (options.report) getPoolReport.mockResolvedValue(options.report);

  render(
    <MemoryRouter initialEntries={['/overview']}>
      <Routes>
        <Route path="/overview" element={<Overview />} />
      </Routes>
    </MemoryRouter>,
  );

  await waitFor(() => expect(listAccounts).toHaveBeenCalled());
}

beforeEach(() => {
  listMembers.mockReset();
  listAccounts.mockReset();
  getPoolHealth.mockReset();
  // Rejecting is the baseline, and it is the case worth defaulting to: the page has to keep working from its
  // own arithmetic when the pool summary is unavailable, and every assertion written before this endpoint
  // existed is about a figure it computes for itself. Tests that need the report resolve it explicitly.
  getPoolReport.mockReset();
  getPoolReport.mockRejectedValue(new Error('not available in this test'));
});

describe('the pool block', () => {
  it('leads with the plain numbers Screen 9 asks for', async () => {
    await renderOverview({
      accounts: [account({ totalBytes: 100 * GIB, usedBytes: 40 * GIB })],
      members: [member({ quotaBytes: 30 * GIB })],
    });

    expect(await screen.findByText('Total capacity')).toBeTruthy();
    expect(screen.getByText('Used')).toBeTruthy();
    expect(screen.getByText('Free')).toBeTruthy();
    expect(screen.getByText('Promised to 1 member')).toBeTruthy();
  });

  it('shows over-allocation with the pool, on whichever view is selected', async () => {
    await renderOverview({
      accounts: [account({ totalBytes: 10 * GIB, usedBytes: 1 * GIB })],
      members: [member({ quotaBytes: 30 * GIB })],
      // Something in the attention list, so the page opens on the problems view rather than on the
      // one the caution would be at home in anyway.
      underReplicatedFiles: 2,
    });

    expect(await screen.findByText(/more has been promised to members than the pool provides/)).toBeTruthy();
    expect(screen.getByText(/2 files exist in only one copy/)).toBeTruthy();
  });

  it('says nothing about over-allocation when the pool covers its promises', async () => {
    await renderOverview({
      accounts: [account({ totalBytes: 100 * GIB })],
      members: [member({ quotaBytes: 10 * GIB })],
    });

    await screen.findByText('Total capacity');
    expect(screen.queryByText(/more has been promised/)).toBeNull();
  });

  it('reports a Drive it cannot read as lost rather than as empty', async () => {
    await renderOverview({ accounts: [account({ status: 'expired' })] });

    // In words, not in grey alone.
    expect(await screen.findByText('Access lost')).toBeTruthy();
    // And with no percentage invented for it.
    expect(screen.queryByText('0%')).toBeNull();
  });
});

describe('what needs attention', () => {
  it('names the problem and offers one action for it', async () => {
    await renderOverview({ accounts: [account({ status: 'expired' })] });

    expect(await screen.findByText(/lost its Drive access/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect account' })).toBeTruthy();
  });

  it('counts the problems in the view switcher and in the summary line', async () => {
    await renderOverview({
      accounts: [account({ status: 'expired' }), account({ id: 'a2', googleEmail: 'b@example.com' })],
      unrecoverableFiles: 1,
      underReplicatedFiles: 3,
    });

    // One lapsed account, one unrecoverable-files line, one thin-files line.
    expect(await screen.findByText('3 items need your attention.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '3 problems' })).toBeTruthy();
  });

  it('opens on the reassuring view, with the problems segment unavailable, when nothing is wrong', async () => {
    await renderOverview({ accounts: [account()] });

    expect(await screen.findByText('Everything in the pool is healthy.')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '0 problems' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('radio', { name: 'Healthy' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('the accounts summary', () => {
  it('counts a departing Drive apart from both healthy and needing attention', async () => {
    await renderOverview({
      accounts: [
        account({ id: 'a1', googleEmail: 'ok@example.com' }),
        account({ id: 'a2', googleEmail: 'going@example.com', status: 'leaving' }),
        account({ id: 'a3', googleEmail: 'broken@example.com', status: 'error' }),
      ],
    });

    // By heading, not by text: the sidebar nav also says "Accounts".
    const accountsCard = (await screen.findByRole('heading', { name: 'Accounts' })).closest(
      '.pv-card',
    ) as HTMLElement;
    expect(within(accountsCard).getByText('1 healthy')).toBeTruthy();
    // The error, and only the error — the departing Drive raises no attention item, so counting it
    // here would print a number the list below cannot account for.
    expect(within(accountsCard).getByText('1 needs attention')).toBeTruthy();
    expect(within(accountsCard).getByText('1 leaving the pool')).toBeTruthy();
  });

  it('hands off to the page behind it', async () => {
    await renderOverview({});

    const manage = await screen.findByRole('link', { name: /Manage accounts/ });
    expect(manage.getAttribute('href')).toBe('/accounts');
    expect(screen.getByRole('link', { name: /Manage members/ }).getAttribute('href')).toBe('/members');
  });
});

// ── Added with the pool report (Design.md §4.12) ────────────────────────────────────────────────────
//
// Two banners the page could not previously raise, both of which come from the server because the browser
// has no way to know the household's policy or the pool's grant history.

// §4.4 has always permitted promising members more than the pool holds, and this page has always said so
// *once it had happened*. What was missing is the half that makes it a guardrail rather than an epitaph: a
// threshold, set by the admin, that speaks on the way there.
describe('the allocation guardrail', () => {
  it('warns before the line is crossed, and names the threshold it is measuring against', async () => {
    await renderOverview({
      report: poolReport({ allocation: { state: 'warning', promisedPercent: 85, warnAtPercent: 80 } }),
    });

    expect(await screen.findByText(/85% of the pool has been promised/)).toBeTruthy();
    expect(screen.getByText(/past the 80% you asked to be warned at/)).toBeTruthy();
    // The tier has to be distinguishable in words, not only by tone — Screen 9's universal rules.
    expect(screen.getByRole('radio', { name: 'Nearly allocated' })).toBeTruthy();
  });

  it('says nothing yet is wrong, because nothing is', async () => {
    await renderOverview({
      report: poolReport({ allocation: { state: 'warning', promisedPercent: 85, warnAtPercent: 80 } }),
    });

    expect(await screen.findByText(/Nothing is\s+wrong yet/)).toBeTruthy();
  });

  it('keeps the plain over-allocation caution when the report is unavailable', async () => {
    // The whole page has to survive this endpoint failing: it only sharpens figures already computed here.
    await renderOverview({
      accounts: [account({ totalBytes: 10 * GIB, usedBytes: 1 * GIB })],
      members: [member({ quotaBytes: 30 * GIB })],
    });

    expect(await screen.findByText(/more has been promised to members than the pool provides/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Over-allocated' })).toBeTruthy();
  });

  it('raises neither banner when allocation is comfortable', async () => {
    await renderOverview({ report: poolReport({ allocation: { state: 'ok', promisedPercent: 10 } }) });

    await screen.findByText('Total capacity');
    expect(screen.queryByText(/has been promised/)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Allocation' })).toBeTruthy();
  });
});

// Architecture.md §9 calls the OAuth consent screen's publishing status "the single most consequential
// setting on this list" and says plainly that nothing in the app can detect or compensate for it. The app
// cannot read the setting — it can read the signature, and this is the banner that does.
describe('the consent-screen heuristic', () => {
  it('names the setting to go and check, and shows the evidence', async () => {
    await renderOverview({
      report: poolReport({
        consentScreen: {
          likelyTesting: true,
          affectedAccounts: 3,
          suspiciousGrants: 4,
          shortestLifetimeDays: 6.8,
        },
      }),
    });

    const banner = await screen.findByText(/keep lapsing about a week after they are granted/);
    // The evidence, so the admin can judge the heuristic rather than take its word.
    expect(banner.textContent).toContain('3 Drives');
    expect(banner.textContent).toContain('6.8 days');
    // The remedy, and the warning against the one that looks like a remedy and is not.
    expect(banner.textContent).toContain('Testing');
    expect(banner.textContent).toContain('reconnecting Drives will not fix it');
  });

  // A grant lapsing once, on one Drive, is genuinely ambiguous — an owner may simply have revoked access
  // from their own Google settings. The server requires two distinct Drives before it says anything.
  it('stays quiet when the server has not made up its mind', async () => {
    await renderOverview({
      report: poolReport({
        consentScreen: { likelyTesting: false, affectedAccounts: 1, suspiciousGrants: 1, shortestLifetimeDays: 7 },
      }),
    });

    await screen.findByText('Total capacity');
    expect(screen.queryByText(/keep lapsing about a week/)).toBeNull();
  });

  // Placed with the pipeline issues rather than among the per-Drive ones, because it is the likely *cause*
  // of those: an admin who reconnects five Drives without being told this will be doing it again next week.
  it('is stated above the lapsed Drives it explains', async () => {
    await renderOverview({
      accounts: [account({ googleEmail: 'lapsed@example.com', status: 'expired' })],
      report: poolReport({
        consentScreen: { likelyTesting: true, affectedAccounts: 2, suspiciousGrants: 2, shortestLifetimeDays: 7 },
      }),
    });

    const text = (await screen.findByRole('heading', { name: 'Needs attention' })).closest(
      '.pv-overview__section',
    ) as HTMLElement;
    const body = text.textContent ?? '';
    expect(body.indexOf('keep lapsing about a week')).toBeLessThan(body.indexOf('lost its Drive access'));
  });
});
