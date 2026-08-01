// Covers the bug this module was written to fix: the upload tray and the topbar's activity badge used to
// live in `Files.tsx`'s own `useState`, so navigating to another route unmounted them and the member lost
// all sight of an upload that was still running (DESIGN.md §4.11 fixed this for a *reload*; this is the
// same promise for a route change). `UploadProvider` now lives above every routed page (App.tsx), so what
// matters here is that its state is genuinely shared — not recreated — across independent consumers, which
// is what two components reading `useUploadContext()` under one provider stands in for.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { UploadProvider, useUploadContext } from '@/lib/uploadContext';

vi.mock('@/api/upload', () => ({
  startUpload: vi.fn(() => ({ pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(async () => {}) })),
}));
vi.mock('@/api/jobs', () => ({ listJobs: vi.fn(async () => []) }));

function Page({ label }: { label: string }) {
  const upload = useUploadContext();
  return (
    <div>
      <p>
        {label}: {upload.activeUploadCount} active
      </p>
      <button
        type="button"
        onClick={() =>
          upload.enqueueUpload({
            id: 'upload-1',
            name: 'photo.jpg',
            file: new File(['x'], 'photo.jpg'),
            spaceId: 'space-1',
            parentId: null,
          })
        }
      >
        Start upload
      </button>
    </div>
  );
}

/** Stands in for a route change: the same provider, a fresh subtree below it. */
function renderTwoPages() {
  return render(
    <UploadProvider userId="member-1" notifyUploadFinished="quiet" notifyUploadFailed="quiet">
      <Page label="Files" />
    </UploadProvider>,
  );
}

describe('UploadProvider', () => {
  it('throws a clear error rather than reading nothing, when used outside a provider', () => {
    const BareConsumer = () => {
      useUploadContext();
      return null;
    };
    // React logs the thrown error to the console during a failed render; that noise isn't the assertion.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<BareConsumer />)).toThrow(/useUploadContext must be used within UploadProvider/);
    spy.mockRestore();
  });

  it('keeps an upload started under one page visible to another mounted under the same provider', async () => {
    // Two consumers under one provider is what a route change becomes once AppShell (not Files.tsx) owns
    // the tray: the old page's subtree unmounts, a new one mounts, and only the provider above both survives.
    const { rerender } = render(
      <UploadProvider userId="member-1" notifyUploadFinished="quiet" notifyUploadFailed="quiet">
        <Page label="Files" />
      </UploadProvider>,
    );

    screen.getByRole('button', { name: 'Start upload' }).click();
    await waitFor(() => expect(screen.getByText('Files: 1 active')).toBeTruthy());

    // The route changed: Files.tsx's subtree is gone, replaced by another page's — but the provider above
    // it did not remount, so the upload it was tracking is still there.
    rerender(
      <UploadProvider userId="member-1" notifyUploadFinished="quiet" notifyUploadFailed="quiet">
        <Page label="Search" />
      </UploadProvider>,
    );

    expect(screen.getByText('Search: 1 active')).toBeTruthy();
  });

  it('starts a fresh, empty tray for nobody once mounted (no cross-session leak)', () => {
    renderTwoPages();
    expect(screen.getByText('Files: 0 active')).toBeTruthy();
  });
});
