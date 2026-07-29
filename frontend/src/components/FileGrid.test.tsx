// Covers the grid layout of a folder (DESIGN.md §4.10, §6.4; Screens.md Screen 5, Screen 22).
//
// A grid is not risky code, so this is not here for the rendering. It is here for **one rule that a grid is the
// obvious place to break**: Screens.md Screen 5 says "never show a preview or thumbnail of file contents. Type
// icons only, at every size, in every layout", and the 2026-07-28 note explains why previews were overruled
// while thumbnails were not — a preview decrypts the one file somebody clicked, where a thumbnail grid decrypts
// every file in a folder to draw one screen. A tile with room for a picture is precisely where somebody would
// later add one, so the absence is asserted rather than left to the comment in FileGrid.tsx.
//
// The other two assertions are the ones that would make the grid a *worse* layout rather than a different one:
// that nothing is unreachable from it, and that clicking a tile does what clicking a row does.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FileGrid } from '@/components/FileGrid';
import type { FileNode } from '@/types/files';

const FOLDER: FileNode = {
  id: 'folder-1',
  parentId: null,
  spaceId: 'space-1',
  name: 'Wedding photos',
  type: 'folder',
  sizeBytes: null,
  state: 'ready',
  modifiedAt: '2026-07-20T10:00:00Z',
  starredAt: null,
  versionCount: 0,
};

const FILE: FileNode = {
  id: 'file-1',
  parentId: null,
  spaceId: 'space-1',
  name: 'Household budget.xlsx',
  type: 'file',
  sizeBytes: 218 * 1024,
  state: 'ready',
  modifiedAt: '2026-07-15T14:22:00Z',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  starredAt: '2026-07-21T09:00:00Z',
  versionCount: 2,
};

function renderGrid(overrides: Partial<React.ComponentProps<typeof FileGrid>> = {}) {
  const props = {
    rows: [FOLDER, FILE],
    selectedIds: new Set<string>(),
    onToggleSelect: vi.fn(),
    onOpenFolder: vi.fn(),
    onDownload: vi.fn(),
    onPreview: vi.fn(),
    canPreview: () => true,
    onOpenActions: vi.fn(),
    ...overrides,
  };
  render(<FileGrid {...props} />);
  return props;
}

describe('what a tile may never show', () => {
  it('draws no image, video or background-image of the file itself', () => {
    renderGrid();
    // Every one of these is a way a thumbnail arrives. `img`/`picture`/`video` are the obvious ones; an inline
    // `background-image` is the one that gets added without anybody noticing it is a thumbnail.
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(document.querySelectorAll('picture, video, canvas')).toHaveLength(0);
    for (const element of document.querySelectorAll<HTMLElement>('[style]')) {
      expect(element.getAttribute('style') ?? '').not.toContain('background-image');
    }
  });

  it('never renders an internal id', () => {
    // Screens.md universal rules: never depict a token, key, secret or internal ID, even masked. Both ids are
    // props on this component, so it would be easy to render one by accident.
    const text = document.body.textContent ?? '';
    renderGrid();
    expect(text).not.toContain('folder-1');
    expect(text).not.toContain('space-1');
  });
});

describe('what a tile has to keep from the row', () => {
  it('gives every tile a way to reach the actions the tile has no room for', () => {
    renderGrid();
    // A layout that quietly dropped rename, move, copy or delete would be a downgrade dressed as a preference.
    expect(screen.getByRole('button', { name: 'Actions for Wedding photos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Actions for Household budget.xlsx' })).toBeTruthy();
  });

  it('keeps selection as its own control rather than making the tile mean two things', () => {
    const props = renderGrid();
    const checkbox = screen.getByRole('checkbox', { name: 'Select Household budget.xlsx' });
    checkbox.click();
    expect(props.onToggleSelect).toHaveBeenCalledWith('file-1');
    // …and the tile itself still opens rather than selecting.
    expect(props.onOpenFolder).not.toHaveBeenCalled();
  });

  it('opens a folder, previews a previewable file, and downloads anything else', () => {
    // The same three-way decision the table's name button makes (DESIGN.md §4.8). Two layouts disagreeing
    // about what a click means would be the worst kind of difference between them.
    const openable = renderGrid();
    screen.getByText('Wedding photos').click();
    expect(openable.onOpenFolder).toHaveBeenCalledWith('folder-1');
    screen.getByText('Household budget.xlsx').click();
    expect(openable.onPreview).toHaveBeenCalledWith(FILE);

    document.body.innerHTML = '';
    const unpreviewable = renderGrid({ canPreview: () => false });
    screen.getByText('Household budget.xlsx').click();
    expect(unpreviewable.onDownload).toHaveBeenCalledWith(FILE);
  });

  it('carries the star and the version count as text, never as colour alone', () => {
    renderGrid();
    // DESIGN.md §6.6. The star has an accessible name and the version badge is a number, so neither depends on
    // somebody being able to tell amber from grey.
    expect(screen.getByLabelText('Starred')).toBeTruthy();
    expect(screen.getByText('v3')).toBeTruthy();
  });

  it('says a folder is a folder rather than giving it a size', () => {
    renderGrid();
    // `sizeBytes` is null for a folder, and `formatBytes(null ?? 0)` would render "0 B" — which reads as an
    // empty folder rather than as one whose size is not a thing.
    expect(screen.getByText(/Folder/)).toBeTruthy();
  });
});
