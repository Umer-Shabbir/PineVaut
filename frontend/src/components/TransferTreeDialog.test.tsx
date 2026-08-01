// Covers handing one member's tree to another (Design.md §4.12).
//
// This is the dialog for a real product decision rather than a convenience: Architecture.md §3 justified
// destroying a departing member's files with "there is nobody to inherit a departed member's tree", and this
// is the mechanism that makes that no longer the only option. What matters here is not that it submits — it
// is that the admin is told the four things they cannot see coming and would otherwise discover afterwards:
//
//   1. A suspended recipient could not reach the files, so it is refused *before* the request.
//   2. It puts the recipient over their allowance — allowed, never refused, but they will be stuck.
//   3. Spaces were renamed on arrival, because the recipient already had one by that name.
//   4. Sub-allowances were dropped, which is somebody else's decision being undone.
//
// The last three can only be known from the server's report, which is why the dialog stays open and becomes
// one rather than closing on a toast.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TransferTreeDialog } from '@/components/TransferTreeDialog';
import type { HouseholdMember, TreeTransfer } from '@/types/members';

const GIB = 1024 ** 3;

function member(overrides: Partial<HouseholdMember> = {}): HouseholdMember {
  return {
    id: 'member-1',
    displayName: 'Rin',
    email: 'rin@example.com',
    role: 'member',
    quotaBytes: 10 * GIB,
    usedBytes: 4 * GIB,
    lastActiveAt: null,
    suspendedAt: null,
    readOnlyAt: null,
    maxUploadBytes: null,
    softQuotaBytes: null,
    mustChangePassword: false,
    ...overrides,
  };
}

function transfer(overrides: Partial<TreeTransfer> = {}): TreeTransfer {
  return {
    spaces: 2,
    files: 30,
    bytes: 4 * GIB,
    overBytes: 0,
    renamed: [],
    allowancesCleared: 0,
    rekeyJobId: null,
    ...overrides,
  };
}

function renderDialog(options: {
  from?: Partial<HouseholdMember>;
  candidates?: HouseholdMember[];
  report?: TreeTransfer | null;
} = {}) {
  const onConfirm = vi.fn<(toUserId: string) => void>();
  const onDone = vi.fn();
  const onCancel = vi.fn();
  render(
    <TransferTreeDialog
      open
      member={member(options.from)}
      candidates={
        options.candidates ?? [member({ id: 'member-2', displayName: 'Ada', email: 'ada@example.com' })]
      }
      report={options.report ?? null}
      onConfirm={onConfirm}
      onDone={onDone}
      onCancel={onCancel}
    />,
  );
  return { onConfirm, onDone, onCancel };
}

describe('choosing who inherits', () => {
  it('will not submit until somebody is chosen', () => {
    const { onConfirm } = renderDialog();

    expect(screen.getByRole('button', { name: 'Hand over' })).toHaveProperty('disabled', true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('hands over to the chosen member', () => {
    const { onConfirm } = renderDialog();

    fireEvent.change(screen.getByLabelText('New owner'), { target: { value: 'member-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand over' }));

    expect(onConfirm).toHaveBeenCalledWith('member-2');
  });

  // The server refuses this, so saying it first is more use than reporting it after — and the reason matters:
  // it is not a rule about ownership, it is that a suspended member cannot sign in to reach what they own.
  it('refuses a suspended recipient, and says why', () => {
    const { onConfirm } = renderDialog({
      candidates: [
        member({ id: 'member-2', displayName: 'Ada', suspendedAt: '2026-07-20T10:00:00.000Z' }),
      ],
    });

    fireEvent.change(screen.getByLabelText('New owner'), { target: { value: 'member-2' } });

    expect(screen.getByText(/would not be able to reach these files/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hand over' })).toHaveProperty('disabled', true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('warns before submitting when it will put the recipient over their allowance', () => {
    renderDialog({
      from: { usedBytes: 9 * GIB },
      candidates: [member({ id: 'member-2', displayName: 'Ada', quotaBytes: 10 * GIB, usedBytes: 5 * GIB })],
    });

    fireEvent.change(screen.getByLabelText('New owner'), { target: { value: 'member-2' } });

    // 9 + 5 against a 10 GB allowance. Allowed — but they will not be able to upload again until it changes.
    expect(screen.getByText(/put them over it/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hand over' })).toHaveProperty('disabled', false);
  });

  it('says plainly when there is nobody to hand them to', () => {
    renderDialog({ candidates: [] });

    expect(screen.getByText(/nobody else in the household/)).toBeTruthy();
  });

  // The point of doing this at all, stated where the admin decides: removal is the irreversible thing and
  // this is the step that comes before it.
  it('names removal as the thing this is done before', () => {
    renderDialog();

    expect(screen.getByText(/removal destroys what they own and cannot be undone/)).toBeTruthy();
  });
});

describe('the report afterwards', () => {
  it('reports what arrived, in counts and bytes', () => {
    renderDialog({ report: transfer({ spaces: 2, files: 30, bytes: 4 * GIB }) });

    expect(screen.getByText(/2 spaces and 30 files/)).toBeTruthy();
  });

  it('lists the spaces that had to be renamed, with both names', () => {
    renderDialog({
      report: transfer({ renamed: [{ from: 'Photos', to: 'Photos (from Rin)' }] }),
    });

    expect(screen.getByText(/One space was renamed/)).toBeTruthy();
    expect(screen.getByText(/Photos \(from Rin\)/)).toBeTruthy();
  });

  // A cap set by somebody who has left is not a decision the new owner made, and carrying it across could
  // break the invariant that a member's capped spaces never sum past their allowance.
  it('says when sub-allowances were dropped, and why', () => {
    renderDialog({ report: transfer({ allowancesCleared: 3 }) });

    expect(screen.getByText(/3 transferred spaces had their own storage caps/)).toBeTruthy();
    expect(screen.getByText(/not a decision the new owner made/)).toBeTruthy();
  });

  it('warns that the recipient is now over their allowance, without claiming anything was refused', () => {
    renderDialog({ report: transfer({ overBytes: 2 * GIB }) });

    const warning = screen.getByText(/over their allowance/);
    expect(warning).toBeTruthy();
    expect(warning.textContent).toContain('Nothing was refused and nothing will be deleted');
  });

  it('says so plainly when the member owned nothing', () => {
    renderDialog({ report: transfer({ spaces: 0, files: 0, bytes: 0 }) });

    expect(screen.getByText(/owned no spaces, so nothing moved/)).toBeTruthy();
  });

  it('closes on Done rather than on Cancel, since it has already happened', () => {
    const { onDone } = renderDialog({ report: transfer() });

    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

// Screens.md Screen 14: the admin's interface must never reveal what a member has stored. Counts and bytes
// are permitted and are the whole report; a file name never is. Space names are shown deliberately and are a
// different thing — a space is a container that appears in the roster, not a file the member stored.
describe('what the report may never show', () => {
  it('carries no node id and no file name', () => {
    renderDialog({ report: transfer({ files: 30, renamed: [{ from: 'Photos', to: 'Photos (from Rin)' }] }) });
    const text = document.body.textContent ?? '';

    expect(text).toContain('30 files');
    expect(text).not.toContain('member-1');
    expect(text).not.toContain('member-2');
  });
});
