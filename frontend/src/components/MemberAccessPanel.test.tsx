// Covers the per-member access controls (Design.md §4.12, Screens.md Screen 14).
//
// What is asserted here is not that the switches toggle — it is the four things this panel exists to prevent,
// each of which is a way an admin could lock a household out or set a control that could never fire:
//
//   1. **An admin cannot suspend themselves**, and the panel says so rather than offering a switch that the
//      server will refuse. There would be no way back in.
//   2. **The last admin who can still sign in cannot be suspended.** Counted over *unsuspended* admins,
//      because an already-suspended admin is not a way back in either.
//   3. **A warning threshold above the allowance is refused before the request**, because it could never
//      fire — the server refuses it too, and hearing it first is more use than hearing it after.
//   4. **Empty means "no limit"**, which is a real value and not an unfinished edit. Clearing a field and
//      saving has to send `null`, not be treated as "leave it alone".
//
// Plus the property every control here shares: each states its own consequence in words. "Suspend" does not
// obviously preserve files and "read-only" does not obviously still permit renaming, so the help text is
// load-bearing and colour or a label alone would not carry it.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemberAccessPanel } from '@/components/MemberAccessPanel';
import type { HouseholdMember, MemberLimits } from '@/types/members';

const GIB = 1024 ** 3;

function member(overrides: Partial<HouseholdMember> = {}): HouseholdMember {
  return {
    id: 'member-1',
    displayName: 'Rin',
    email: 'rin@example.com',
    role: 'member',
    quotaBytes: 10 * GIB,
    usedBytes: 2 * GIB,
    lastActiveAt: null,
    suspendedAt: null,
    readOnlyAt: null,
    maxUploadBytes: null,
    softQuotaBytes: null,
    mustChangePassword: false,
    ...overrides,
  };
}

function renderPanel(
  overrides: Partial<HouseholdMember> = {},
  props: { isSelf?: boolean; isLastActiveAdmin?: boolean } = {},
) {
  const onSetSuspended = vi.fn();
  const onSetReadOnly = vi.fn();
  const onRequirePasswordChange = vi.fn();
  const onSaveLimits = vi.fn<(limits: MemberLimits) => void>();
  render(
    <MemberAccessPanel
      member={member(overrides)}
      isSelf={props.isSelf ?? false}
      isLastActiveAdmin={props.isLastActiveAdmin ?? false}
      onSetSuspended={onSetSuspended}
      onSetReadOnly={onSetReadOnly}
      onRequirePasswordChange={onRequirePasswordChange}
      onSaveLimits={onSaveLimits}
    />,
  );
  return { onSetSuspended, onSetReadOnly, onRequirePasswordChange, onSaveLimits };
}

describe('suspension cannot lock the household out', () => {
  it('refuses to offer self-suspension, and says why', () => {
    renderPanel({}, { isSelf: true });

    expect(screen.getByLabelText('Suspend this account')).toHaveProperty('disabled', true);
    expect(screen.getByText(/cannot suspend your own account/i)).toBeTruthy();
  });

  it('refuses to offer suspending the last admin who can still sign in', () => {
    renderPanel({ role: 'admin' }, { isLastActiveAdmin: true });

    expect(screen.getByLabelText('Suspend this account')).toHaveProperty('disabled', true);
    expect(screen.getByText(/only admin who can still sign in/i)).toBeTruthy();
  });

  // The switch has to keep working in the *other* direction, or a household that suspended its second-to-last
  // admin could never undo it.
  it('still offers reinstating an already-suspended last admin', () => {
    const { onSetSuspended } = renderPanel(
      { role: 'admin', suspendedAt: '2026-07-20T10:00:00.000Z' },
      { isLastActiveAdmin: true },
    );

    const toggle = screen.getByLabelText('Suspend this account');
    expect(toggle).toHaveProperty('disabled', false);
    fireEvent.click(toggle);
    expect(onSetSuspended).toHaveBeenCalledWith(false);
  });
});

describe('every control states its own consequence', () => {
  it('says suspension keeps their files', () => {
    renderPanel();

    expect(screen.getByText(/Nothing they have stored is touched/i)).toBeTruthy();
  });

  it('says read-only still permits renaming and organising', () => {
    renderPanel();

    expect(screen.getByText(/Renaming, moving and organising still work/i)).toBeTruthy();
  });

  it('distinguishes asking for a new password from resetting one', () => {
    renderPanel();

    expect(screen.getByText(/Their current password keeps working/i)).toBeTruthy();
  });

  it('says the warning threshold never refuses anything', () => {
    renderPanel();

    expect(screen.getByText(/Advisory only/i)).toBeTruthy();
  });

  // Both states are shown when both are true, because they are independent facts — a member who is suspended
  // *and* read-only is two decisions, and one pill could only report the last one taken.
  it('reports suspended and read-only together when both are set', () => {
    renderPanel({ suspendedAt: '2026-07-20T10:00:00.000Z', readOnlyAt: '2026-07-22T10:00:00.000Z' });

    expect(screen.getByText(/^Suspended since/)).toBeTruthy();
    expect(screen.getByText(/^Read-only since/)).toBeTruthy();
  });
});

describe('the limits', () => {
  it('refuses a warning threshold above the allowance, before the request', () => {
    const { onSaveLimits } = renderPanel({ quotaBytes: 10 * GIB });

    // 20 GB against a 10 GB allowance: a threshold that could never fire.
    fireEvent.change(screen.getByLabelText('Warn from'), { target: { value: '20' } });

    expect(screen.getByText(/could never fire/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save limits' })).toHaveProperty('disabled', true);
    expect(onSaveLimits).not.toHaveBeenCalled();
  });

  it('sends null for a cleared field, because empty is "no limit" rather than "unchanged"', () => {
    const { onSaveLimits } = renderPanel({ maxUploadBytes: 2 * GIB, softQuotaBytes: 8 * GIB });

    fireEvent.change(screen.getByLabelText('Largest single upload'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));

    expect(onSaveLimits).toHaveBeenCalledWith({ maxUploadBytes: null, softQuotaBytes: 8 * GIB });
  });

  it('sends the bytes for a filled field', () => {
    const { onSaveLimits } = renderPanel();

    fireEvent.change(screen.getByLabelText('Largest single upload'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));

    expect(onSaveLimits).toHaveBeenCalledWith({ maxUploadBytes: 2 * GIB, softQuotaBytes: null });
  });

  // A zero-byte per-file ceiling would refuse every upload, which no admin means to set — the server refuses
  // it and so does this, rather than saving a limit that turns the account off.
  it('refuses a per-file ceiling of zero', () => {
    renderPanel();

    fireEvent.change(screen.getByLabelText('Largest single upload'), { target: { value: '0' } });

    expect(screen.getByRole('button', { name: 'Save limits' })).toHaveProperty('disabled', true);
  });

  it('will not save until something has actually changed', () => {
    renderPanel({ maxUploadBytes: 2 * GIB });

    expect(screen.getByRole('button', { name: 'Save limits' })).toHaveProperty('disabled', true);
  });
});
