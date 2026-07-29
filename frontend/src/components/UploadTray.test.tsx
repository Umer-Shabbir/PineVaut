// Covers the over-allowance refusal (Screens.md Screen 6) — the one place the UI has to turn a member
// away, and Design.md §5 asks for "graceful, explained rejections" rather than a failure.
//
// What matters is that the refusal *carries its arithmetic* and names the right limit. There are two,
// and they read very differently to the person being turned away: the allowance the admin set, which
// they can't do anything about, and the amount they themselves set aside for one space, which they can
// (Design.md §3). Showing the wrong one sends them to the wrong place.
//
// Asserted with plain vitest matchers and Testing Library's own queries — no `@testing-library/jest-dom`,
// because only `@testing-library/react` was approved (AGENTS.md §10). `getBy*` throws when it finds
// nothing, so it is already an assertion; `queryBy*` returning null is how absence is checked.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { UploadTray } from '@/components/UploadTray';
import { formatBytes } from '@/lib/format';
import type { UploadItem } from '@/types/upload';

const MIB = 1024 * 1024;

/**
 * The refusal sentence is assembled from several text nodes, so `getByText` can't span it. Reading the
 * row's whole text is what a person sees anyway, and it keeps these tests about the sentence rather than
 * about how React happened to split it.
 */
function rowTextFor(name: string): string {
  return screen.getByText(name).closest('li')?.textContent ?? '';
}

function item(overrides: Partial<UploadItem> = {}): UploadItem {
  return {
    id: overrides.id ?? 'upload-1',
    name: 'holiday-video.mp4',
    sizeBytes: 900 * MIB,
    status: 'waiting',
    progress: 0,
    ...overrides,
  };
}

function renderTray(items: UploadItem[], collapsed = false) {
  const handlers = {
    onToggleCollapse: vi.fn(),
    onDismiss: vi.fn(),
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
  };
  const result = render(<UploadTray items={items} collapsed={collapsed} {...handlers} />);
  return { ...handlers, ...result };
}

describe('a refused upload', () => {
  it('states what the file needs and what is left', () => {
    renderTray([
      item({
        status: 'refused',
        requiredBytes: 900 * MIB,
        remainingBytes: 120 * MIB,
        quotaScope: 'account',
      }),
    ]);

    // Both figures present, so the member can see the size of the problem rather than just being told no.
    // Built with `formatBytes` rather than hard-coded, so this asserts the sentence and not the number
    // formatting, which belongs to that helper.
    const text = rowTextFor('holiday-video.mp4');
    expect(text).toContain(`needs ${formatBytes(900 * MIB)}`);
    expect(text).toContain(`${formatBytes(120 * MIB)} remains`);
  });

  it('names the whole allowance when that is the limit that ran out, and offers no false remedy', () => {
    renderTray([
      item({ status: 'refused', requiredBytes: 900 * MIB, remainingBytes: 120 * MIB, quotaScope: 'account' }),
    ]);

    expect(screen.getByText(/in your allowance/)).toBeTruthy();
    expect(screen.queryByText(/in this space/)).toBeNull();
    // Nothing the member can do about the admin's figure, so the space advice must not appear here.
    expect(screen.queryByText(/Raise the amount set aside/)).toBeNull();
  });

  it('names the space when that is the tighter limit, and says what can be done about it', () => {
    renderTray([
      item({ status: 'refused', requiredBytes: 900 * MIB, remainingBytes: 120 * MIB, quotaScope: 'space' }),
    ]);

    expect(screen.getByText(/in this space/)).toBeTruthy();
    // This one the member set themselves, so it comes with a way forward (Design.md §5).
    expect(screen.getByText(/Raise the amount set aside for it, or pick another space/)).toBeTruthy();
    expect(screen.queryByText(/in your allowance/)).toBeNull();
  });

  it('falls back to the file size when the server sent no arithmetic', () => {
    renderTray([item({ status: 'refused', sizeBytes: 300 * MIB })]);

    // A refusal with no numbers is still a refusal that has to read as a sentence.
    const text = rowTextFor('holiday-video.mp4');
    expect(text).toContain(`needs ${formatBytes(300 * MIB)}`);
    expect(text).toContain(`${formatBytes(0)} remains`);
  });

  it('offers no progress bar and no controls, because it never started', () => {
    renderTray([item({ status: 'refused', requiredBytes: MIB, remainingBytes: 0, quotaScope: 'account' })]);

    expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel holiday-video/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('is left out of the batch summary, which counts work actually in flight', () => {
    renderTray([
      item({ id: 'a', name: 'accepted.bin', sizeBytes: 10 * MIB, status: 'finished', progress: 100 }),
      item({ id: 'b', name: 'refused.bin', sizeBytes: 900 * MIB, status: 'refused' }),
    ]);

    // "1 of 1", not "1 of 2": the refused file was never taken on, and its 900 MB must not be counted
    // as bytes still to send.
    expect(screen.getByText(/1 of 1 files/)).toBeTruthy();
    expect(screen.getByText(/0 B remaining/)).toBeTruthy();
  });
});

/**
 * The name clash is a *question*, not a failure (DESIGN.md §4.6, §4.7). Uploading a new version of a file
 * used to mean deleting the old one first; Replace makes it one act, and the row has to say what
 * happens to what is already there — an undo the member can't see isn't one they'll trust.
 *
 * There are **two** answers now, and they are different intentions rather than a choice and its
 * confirmation: Replace means "a newer version of that", Keep both means "a different file that happens to
 * share a name". Offering only the first left the second reachable only by renaming the file on disk.
 */
describe('a name that is already taken', () => {
  it('offers both answers and says what each one does', () => {
    const { onReplace, onKeepBoth } = renderTray([
      item({ id: 'a', name: 'budget.xlsx', status: 'name-taken', existingIsFile: true }),
    ]);

    const text = rowTextFor('budget.xlsx');
    expect(text).toContain('already has this name');
    // The consequences, in the row itself rather than behind a confirmation dialog. *This assertion used to
    // read `moves to your trash`, which was Replace's behaviour before versions existed* (DESIGN.md §4.7):
    // the previous contents now stay attached to the file, and the sentence had to change with them.
    expect(text).toMatch(/keeps the old one as an earlier version/);
    expect(text).toMatch(/adds a number to this one/);

    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(onReplace).toHaveBeenCalledWith('a');

    fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
    expect(onKeepBoth).toHaveBeenCalledWith('a');
  });

  it('offers neither answer when a folder is in the way', () => {
    renderTray([item({ id: 'a', name: 'budget.xlsx', status: 'name-taken', existingIsFile: false })]);

    // Replacing a folder with a file would trash everything inside it to make room for one file, and keeping
    // both would put a file and a folder of one name in one place. The server refuses both, so the tray must
    // not appear to offer either.
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep both' })).toBeNull();
    expect(rowTextFor('budget.xlsx')).toContain('Rename the file');
  });

  it('is left out of the batch summary, like a refusal', () => {
    renderTray([
      item({ id: 'a', name: 'moving.bin', sizeBytes: 100 * MIB, status: 'finished' }),
      item({ id: 'b', name: 'clash.bin', sizeBytes: 900 * MIB, status: 'name-taken' }),
    ]);

    // An unanswered question is not a transfer in progress; counting it would leave "1 of 2" stuck
    // forever and claim 900 MB was still on its way.
    expect(screen.getByText(/1 of 1 files/)).toBeTruthy();
    expect(screen.getByText(/0 B remaining/)).toBeTruthy();
  });
});

/**
 * The batch controls (DESIGN.md §4.7).
 *
 * Worth testing for one property above the others: **a control is only offered when it would do something.**
 * The per-row buttons were always there and these were not, so a folder of two hundred files could be paused
 * only two hundred times — but a "Pause all" that pauses nothing is worse than no button, because it teaches
 * a member that the tray's controls are decorative.
 */
describe('the batch controls', () => {
  it('offers pause and cancel while something is moving, and not retry', () => {
    const { onPauseAll, onCancelAll } = renderTray([
      item({ id: 'a', name: 'one.bin', status: 'uploading', progress: 40 }),
      item({ id: 'b', name: 'two.bin', status: 'waiting' }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Pause all' }));
    expect(onPauseAll).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel all' }));
    expect(onCancelAll).toHaveBeenCalled();

    expect(screen.queryByRole('button', { name: 'Resume all' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry all failed' })).toBeNull();
  });

  it('offers resume only when something is paused', () => {
    const { onResumeAll } = renderTray([item({ id: 'a', name: 'one.bin', status: 'paused', progress: 40 })]);

    expect(screen.queryByRole('button', { name: 'Pause all' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume all' }));
    expect(onResumeAll).toHaveBeenCalled();
  });

  it('offers retry only when something failed, and nothing else once everything is done', () => {
    const { onRetryAllFailed } = renderTray([
      item({ id: 'a', name: 'one.bin', status: 'failed', errorMessage: 'Something went wrong.' }),
      item({ id: 'b', name: 'two.bin', status: 'finished' }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Retry all failed' }));
    expect(onRetryAllFailed).toHaveBeenCalled();
    // A finished transfer cannot be paused or cancelled, so neither is offered.
    expect(screen.queryByRole('button', { name: 'Pause all' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel all' })).toBeNull();
  });

  it('offers nothing at all when every row is settled', () => {
    renderTray([item({ id: 'a', name: 'one.bin', status: 'finished' })]);

    for (const label of ['Pause all', 'Resume all', 'Cancel all', 'Retry all failed']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });
});

describe('a failed upload', () => {
  it('offers a way to give up as well as a way to try again', () => {
    // Retry alone is half an answer: a member who has decided not to try again needs a way to say so, and
    // dismissing the whole tray would take the rows still working with it.
    const { onRetry, onCancel } = renderTray([
      item({ id: 'a', name: 'flaky.bin', status: 'failed', errorMessage: 'The connection stopped.' }),
    ]);

    expect(rowTextFor('flaky.bin')).toContain('The connection stopped.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onCancel).toHaveBeenCalledWith('a');
  });

  it('drops Retry when this browser no longer has the bytes to send', () => {
    // A failure put back after a reload, whose file had already reached the server in full: the local copy
    // is given back at hand-over (`lib/offlineUploadQueue.ts`), so there is nothing left to re-send. A
    // Retry that did nothing would teach a member that the tray's controls are decorative.
    renderTray([
      item({
        id: 'a',
        name: 'holiday.mp4',
        status: 'failed',
        errorMessage: 'The pool had nowhere to put it.',
        retryable: false,
      }),
    ]);

    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry all failed' })).toBeNull();
    // And it says why, rather than leaving a dead end (DESIGN.md §6.5).
    expect(rowTextFor('holiday.mp4')).toContain('Choose the file again');
    // Removing the row is still offered — it is the only thing left to do with it.
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('the rest of the tray', () => {
  it('shows nothing at all when there is nothing to report', () => {
    const { container } = render(
      <UploadTray
        items={[]}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        onDismiss={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onReplace={vi.fn()}
        onKeepBoth={vi.fn()}
        onPauseAll={vi.fn()}
        onResumeAll={vi.fn()}
        onCancelAll={vi.fn()}
        onRetryAllFailed={vi.fn()}
      />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('hides the list when collapsed but keeps the summary visible', () => {
    renderTray([item({ status: 'uploading', progress: 40 })], true);

    expect(screen.getByText(/0 of 1 files/)).toBeTruthy();
    expect(screen.queryByText('holiday-video.mp4')).toBeNull();
  });

  it('offers a retry on a failure, and reports its reason rather than a generic one', () => {
    const handlers = renderTray([
      item({ status: 'failed', errorMessage: "Couldn't reach Google just now. Try again in a moment." }),
    ]);

    expect(screen.getByText(/Couldn't reach Google just now/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(handlers.onRetry).toHaveBeenCalledWith('upload-1');
  });

  it('explains an upload held back by a missing connection, and lets it be cancelled', () => {
    const handlers = renderTray([item({ status: 'queued' })]);

    // The PWA phase's offline state (Architecture.md §2 "queues uploads"). It has to say *why* nothing is
    // moving, and that the file is safe meanwhile — otherwise it reads as a stall.
    expect(screen.getByText(/Waiting for a connection/)).toBeTruthy();
    expect(screen.getByText(/will go up on its own/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel holiday-video.mp4' }));
    expect(handlers.onCancel).toHaveBeenCalledWith('upload-1');
  });

  it('does not offer to pause or resume something that has not started', () => {
    renderTray([item({ status: 'queued' })]);

    expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('counts a queued file as still to send, unlike a refused one', () => {
    renderTray([item({ id: 'q', name: 'queued.bin', sizeBytes: 50 * MIB, status: 'queued' })]);

    // It is real work waiting to happen, so its bytes belong in the summary — the opposite of a refusal,
    // which was never taken on.
    expect(screen.getByText(/0 of 1 files/)).toBeTruthy();
    expect(screen.getByText(new RegExp(`${formatBytes(50 * MIB)} remaining`))).toBeTruthy();
  });

  it('says the member can walk away once the server has taken over', () => {
    renderTray([item({ status: 'working' })]);

    // Screen 6's second phase: no percentage, because there are no bytes in flight to measure.
    expect(screen.getByText(/you can close this window safely/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
  });
});
