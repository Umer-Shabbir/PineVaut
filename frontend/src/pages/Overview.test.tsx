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
import type { HouseholdMember } from '@/types/members';
import type { CurrentUser } from '@/types/session';

const listMembers = vi.fn<() => Promise<HouseholdMember[]>>();
const listAccounts = vi.fn<() => Promise<PoolAccount[]>>();
const getPoolHealth = vi.fn();
// Rejects by default, which is the case worth having as the baseline: the page has to keep working from its
// own arithmetic when the pool summary is unavailable, and every assertion below is about a figure it can
// compute for itself. The tests that care about the guardrail threshold resolve it explicitly.
const getPoolReport = vi.fn(() => Promise.reject(new Error('not available in this test')));

vi.mock('@/api/members', () => ({ listMembers }));
vi.mock('@/api/accounts', () => ({ listAccounts, getPoolHealth, getPoolReport }));
vi.mock('@/api/auth', () => ({ signOut: vi.fn(async () => {}) }));
// Stands in for the RequireAdmin outlet the page really renders under (App.tsx), which is the only
// thing between it and a session — the routing itself is App.test.tsx's job.
vi.mock('@/lib/authContext', () => ({
  useAuthOutletContext: () => ({ user: ADMIN, refreshUser: vi.fn() }),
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
    filesWithCopyHere: 4,
    storedBytes: 8 * GIB,
    ...overrides,
  };
}

async function renderOverview(options: {
  members?: HouseholdMember[];
  accounts?: PoolAccount[];
  underReplicatedFiles?: number;
  unrecoverableFiles?: number;
}) {
  listMembers.mockResolvedValue(options.members ?? [member()]);
  listAccounts.mockResolvedValue(options.accounts ?? [account()]);
  getPoolHealth.mockResolvedValue({
    underReplicatedFiles: options.underReplicatedFiles ?? 0,
    unrecoverableFiles: options.unrecoverableFiles ?? 0,
  });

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
