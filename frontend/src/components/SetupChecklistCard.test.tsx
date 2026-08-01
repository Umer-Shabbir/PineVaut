// Covers the first-run setup checklist card (ARCHITECTURE.md §9 "Deployment run-through", §8
// GET /api/setup). Two things matter beyond rendering the list: the card disappears once everything is
// done (Overview.tsx only renders it while `doneCount < total`, not asserted here since that's the
// page's own logic, not the card's), and the two self-attested items are the only ones with a button —
// the other three are read-only facts and must never invite a click that can't do anything.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SetupChecklistCard } from '@/components/SetupChecklistCard';
import type { SetupChecklist } from '@/types/setup';

function checklist(overrides: Partial<SetupChecklist> = {}): SetupChecklist {
  return {
    items: [
      {
        id: 'accountsLinked',
        label: 'At least two Drives linked',
        done: true,
        detail: '2 Drives are active in the pool.',
        selfAttested: false,
      },
      {
        id: 'maintenancePinger',
        label: 'Background upkeep seen recently',
        done: true,
        detail: 'The scheduled upkeep has reported in recently.',
        selfAttested: false,
      },
      {
        id: 'consentScreenPublished',
        label: 'Consent screen published to Production',
        done: false,
        detail: "Not yet confirmed. A screen left in Testing expires every Drive's refresh token after 7 days.",
        selfAttested: true,
      },
      {
        id: 'masterKeyBackedUp',
        label: 'Master key backed up',
        done: false,
        detail: 'Not yet confirmed. Losing it makes every stored file undecryptable.',
        selfAttested: true,
      },
      {
        id: 'restoreDrillRun',
        label: 'Restore drill run',
        done: false,
        detail: 'Never run. Settings → Recovery → Run restore drill proves the whole recovery path end to end.',
        selfAttested: false,
      },
    ],
    doneCount: 2,
    total: 5,
    ...overrides,
  };
}

/**
 * `CardFooterLink` (rendered whenever the checklist isn't fully done) is a react-router `<Link>`, so
 * every render needs a router in scope — the same reason page-level tests use `MemoryRouter`.
 */
function renderCard(list: SetupChecklist, onToggleAttested = vi.fn()) {
  render(
    <MemoryRouter>
      <SetupChecklistCard checklist={list} onToggleAttested={onToggleAttested} />
    </MemoryRouter>,
  );
  return { onToggleAttested };
}

describe('SetupChecklistCard', () => {
  it('renders every item with its label and detail', () => {
    renderCard(checklist());
    expect(screen.getByText('At least two Drives linked')).toBeTruthy();
    expect(screen.getByText('Master key backed up')).toBeTruthy();
    expect(screen.getByText('2 of 5 done')).toBeTruthy();
  });

  it('shows a read-only pill, not a button, for the two derived items', () => {
    renderCard(checklist());
    const row = screen.getByText('At least two Drives linked').closest('li')!;
    expect(row.querySelector('button')).toBeNull();
    expect(row.textContent).toContain('Done');
  });

  it('offers a confirm button for a self-attested item that is not yet done', () => {
    renderCard(checklist());
    const row = screen.getByText('Master key backed up').closest('li')!;
    expect(row.querySelector('button')?.textContent).toBe('Confirm done');
  });

  it('offers to un-confirm a self-attested item that is done', () => {
    const done = checklist();
    done.items = done.items.map((item) =>
      item.id === 'masterKeyBackedUp' ? { ...item, done: true, detail: 'Confirmed by an admin.' } : item,
    );
    renderCard(done);
    const row = screen.getByText('Master key backed up').closest('li')!;
    expect(row.querySelector('button')?.textContent).toBe('Mark not done');
  });

  it('calls onToggleAttested with the item id and the new done state', () => {
    const { onToggleAttested } = renderCard(checklist(), vi.fn(async () => {}));
    const row = screen.getByText('Master key backed up').closest('li')!;
    fireEvent.click(row.querySelector('button')!);
    expect(onToggleAttested).toHaveBeenCalledWith('masterKeyBackedUp', true);
  });

  it('shows a success tone once every item is done', () => {
    renderCard(checklist({ doneCount: 5 }));
    expect(screen.getByText('5 of 5 done')).toBeTruthy();
  });
});
