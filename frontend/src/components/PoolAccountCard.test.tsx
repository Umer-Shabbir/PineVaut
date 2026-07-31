// Covers the four states of a pooled Drive (Screens.md Screen 10, plus the `leaving` state added on
// 2026-07-27). Two things matter here beyond the label.
//
// One: Screen 10's universal rules say colour never carries meaning alone, and forbid ever depicting a
// token, secret or internal id — a card about a Google account is the most tempting place in the app to
// break that, so it is asserted.
//
// Two: `leaving` has to read as an operation going to plan rather than as a fault, because that is what it
// is, and it has to say what is actually happening — otherwise a Drive that looks normal quietly vanishes.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PoolAccountCard } from '@/components/PoolAccountCard';
import type { AccountStatus, PoolAccount } from '@/types/accounts';

const GIB = 1024 ** 3;

function account(overrides: Partial<PoolAccount> = {}): PoolAccount {
  return {
    id: 'account-1',
    googleEmail: 'rin@example.com',
    ownerName: 'Rin',
    ownerUserId: 'user-rin',
    totalBytes: 100 * GIB,
    usedBytes: 20 * GIB,
    status: 'active',
    pausedAt: null,
    reserveBytes: null,
    linkedAt: '2026-07-01T10:00:00.000Z',
    filesWithCopyHere: 12,
    storedBytes: 15 * GIB,
    ...overrides,
  };
}

function renderCard(overrides: Partial<PoolAccount> = {}) {
  const onRenew = vi.fn();
  const onRemove = vi.fn();
  render(<PoolAccountCard account={account(overrides)} onRenew={onRenew} onRemove={onRemove} />);
  return { onRenew, onRemove };
}

describe('the four states', () => {
  const labels: [AccountStatus, string][] = [
    ['active', 'Active'],
    ['expired', 'Permission expired'],
    ['error', 'Error'],
    ['leaving', 'Leaving the pool'],
  ];

  it.each(labels)('names %s in words, not in colour alone', (status, label) => {
    renderCard({ status });

    expect(screen.getByText(label)).toBeTruthy();
  });

  it('offers renewing only for a lapsed permission', () => {
    renderCard({ status: 'expired' });

    fireEvent.click(screen.getByRole('button', { name: 'Renew permission' }));
    expect(screen.getByText('Permission expired')).toBeTruthy();
  });

  it('offers no renew button for a healthy Drive', () => {
    renderCard({ status: 'active' });

    expect(screen.queryByRole('button', { name: 'Renew permission' })).toBeNull();
  });
});

describe('a Drive that is leaving', () => {
  it('says what is happening to the files that were on it', () => {
    renderCard({ status: 'leaving', filesWithCopyHere: 12 });

    expect(screen.getByText(/Rebuilding 12 files on the other Drives/)).toBeTruthy();
    // The reassuring half: it stops taking on new work, so this is finite.
    expect(screen.getByText(/takes on no new files meanwhile/)).toBeTruthy();
  });

  it('counts one file as one file', () => {
    renderCard({ status: 'leaving', filesWithCopyHere: 1 });

    expect(screen.getByText(/Rebuilding 1 file on the other Drives/)).toBeTruthy();
  });

  it('says so plainly once there is nothing left to move', () => {
    renderCard({ status: 'leaving', filesWithCopyHere: 0 });

    expect(screen.getByText(/Everything has been rebuilt elsewhere/)).toBeTruthy();
  });

  it('renames the destructive action to match what pressing it now does', () => {
    const { onRemove } = renderCard({ status: 'leaving' });

    // The removal is already under way, so "Remove from pool" would be a strange thing to read. Pressing
    // it again is how a stalled evacuation is nudged along (services/accounts.ts).
    expect(screen.queryByRole('button', { name: 'Remove from pool' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue removing' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('explains nothing of the sort for a Drive that is staying', () => {
    renderCard({ status: 'active' });

    expect(screen.queryByText(/Rebuilding/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove from pool' })).toBeTruthy();
  });
});

describe('what a card may never show', () => {
  it('shows the address and owner but no identifier of any kind', () => {
    renderCard({ status: 'active' });
    const text = document.body.textContent ?? '';

    expect(text).toContain('rin@example.com');
    expect(text).toContain('Rin');
    // Screens.md universal rules: never depict a token, key, secret or internal ID, even masked. Both ids
    // are props on this component, so it would be easy to render one by accident.
    expect(text).not.toContain('account-1');
    expect(text).not.toContain('user-rin');
  });

  it('reports capacity as figures beside the bar, so the bar is never the only signal', () => {
    renderCard({ status: 'active', totalBytes: 100 * GIB, usedBytes: 95 * GIB });

    const bar = screen.getByRole('progressbar', { name: /Storage used on rin@example.com/ });
    expect(bar.getAttribute('aria-valuenow')).toBe('95');
    // `GiB`, not `GB`, and the change is the point rather than an incidental rename (DESIGN.md §4.10).
    // `GIB` in this file is `1024 ** 3`, and `lib/format.ts` used to divide by 1024 and then label the result
    // `GB` — a binary figure wearing a decimal label, off by 7.4% from what those letters mean. A member who
    // prefers decimal now gets a real decimal figure; the default says what PineVault actually measures in.
    expect(screen.getByText(/95.0 GiB used/)).toBeTruthy();
  });
});
