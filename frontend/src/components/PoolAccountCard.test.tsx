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
    eolAt: null,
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

/**
 * The same card as an admin sees it on the Accounts page, where the pause and headroom controls are wired.
 * Kept separate from `renderCard` above so every existing assertion still covers the read-only rendering —
 * the Overview renders these cards without any of these callbacks, and that has to keep working.
 */
function renderManageableCard(overrides: Partial<PoolAccount> = {}, householdReserveBytes = 5 * GIB) {
  const onRenew = vi.fn();
  const onRemove = vi.fn();
  const onPause = vi.fn();
  const onResume = vi.fn();
  const onEditHeadroom = vi.fn();
  const onEditEol = vi.fn();
  render(
    <PoolAccountCard
      account={account(overrides)}
      onRenew={onRenew}
      onRemove={onRemove}
      onPause={onPause}
      onResume={onResume}
      onEditHeadroom={onEditHeadroom}
      onEditEol={onEditEol}
      householdReserveBytes={householdReserveBytes}
    />,
  );
  return { onRenew, onRemove, onPause, onResume, onEditHeadroom, onEditEol };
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

// Pausing is a fifth thing a card can say, and deliberately *not* a fifth status: it travels beside the
// health pill because the two are independent facts about the same Drive (`PoolAccount.pausedAt`, mirroring
// `google_accounts.paused_at`). The tests here are the two ways collapsing them would lose information, plus
// the one thing an admin must not be able to misread about pausing — that it moves nothing.
describe('a Drive that is paused', () => {
  it('says so in words as well as in a pill', () => {
    renderManageableCard({ pausedAt: '2026-07-25T10:00:00.000Z' });

    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText(/No new copies are written here/)).toBeTruthy();
  });

  // The reassuring half, and the reason pausing is not a half-removal: nothing moved and nothing is
  // unreachable. An admin who reads this as "the files here are now at risk" would evacuate a Drive they
  // only meant to rest.
  it('says what has not happened to the files already on it', () => {
    renderManageableCard({ pausedAt: '2026-07-25T10:00:00.000Z' });

    expect(screen.getByText(/stays\s+readable and still counts towards the pool/)).toBeTruthy();
    expect(screen.getByText(/nothing was moved/)).toBeTruthy();
  });

  it('reports health and paused together, because one pill could only say the newer one', () => {
    renderManageableCard({ status: 'expired', pausedAt: '2026-07-25T10:00:00.000Z' });

    expect(screen.getByText('Permission expired')).toBeTruthy();
    expect(screen.getByText('Paused')).toBeTruthy();
  });

  it('offers resuming rather than pausing again', () => {
    const { onResume, onPause } = renderManageableCard({ pausedAt: '2026-07-25T10:00:00.000Z' });

    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onPause).not.toHaveBeenCalled();
  });

  it('offers pausing for a Drive that is not paused', () => {
    const { onPause } = renderManageableCard();

    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  // A Drive on its way out is already having its copies rebuilt elsewhere, so pausing it would mean nothing
  // — the server refuses it, and offering the button would be offering a refusal.
  it('offers neither for a Drive that is leaving', () => {
    renderManageableCard({ status: 'leaving' });

    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  // The leaving explanation is the louder of the two, and a card carrying both paragraphs would be saying
  // two things about the same Drive's future.
  it('says nothing about being paused while it is also leaving', () => {
    renderManageableCard({ status: 'leaving', pausedAt: '2026-07-25T10:00:00.000Z' });

    expect(screen.getByText(/Everything has been rebuilt elsewhere|Rebuilding/)).toBeTruthy();
    expect(screen.queryByText(/No new copies are written here/)).toBeNull();
  });
});

// The headroom line's whole job is distinguishing "50 GB, tracking the household setting" from "50 GB, pinned
// on this Drive" — two states the number alone cannot tell apart, and the difference is whether it keeps
// following the setting as an admin moves it.
describe('a Drive’s headroom', () => {
  it('names the household figure it is following', () => {
    renderManageableCard({ reserveBytes: null }, 5 * GIB);

    expect(screen.getByText(/following the household setting/)).toBeTruthy();
  });

  it('says plainly when a Drive carries its own', () => {
    renderManageableCard({ reserveBytes: 20 * GIB }, 5 * GIB);

    expect(screen.getByText(/its own setting, not the household's/)).toBeTruthy();
  });

  it('offers no headroom control where the card is read-only', () => {
    renderCard();

    expect(screen.queryByRole('button', { name: 'Change headroom' })).toBeNull();
  });
});

// Architecture.md §7 "Drive lifecycle" — a date is a schedule, not a status, so the card states it
// plainly and the button's own verb says whether one exists yet.
describe('a Drive’s end of life', () => {
  it('says plainly when none is set', () => {
    renderManageableCard({ eolAt: null });

    expect(screen.getByText('No end-of-life date set.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set end of life' })).toBeTruthy();
  });

  it('names the date once one is set', () => {
    renderManageableCard({ eolAt: '2027-03-01T00:00:00.000Z' });

    expect(screen.getByText(/Planned to leave the pool by/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change end of life' })).toBeTruthy();
  });

  it('offers no end-of-life control where the card is read-only', () => {
    renderCard();

    expect(screen.queryByRole('button', { name: /end of life/i })).toBeNull();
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
