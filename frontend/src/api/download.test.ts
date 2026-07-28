// Covers what the app will and will not open inline (`previewKindFor`, DESIGN.md §4.8).
//
// This is a short test about a security-shaped decision, which is why it exists at all: the allowlist is the
// only thing standing between "a member uploaded a file" and "the browser renders that file". The server
// enforces its own copy (`backend/src/routes/download.ts`) and is the one that matters — but a client that
// decided to preview an SVG would produce a request the server answers as an attachment, and the mismatch
// would show up as a broken feature rather than as the refusal it is. Keeping the two lists in step is a
// hand-maintained property (golden rule §2 #10 forbids sharing the code), so it is worth pinning.
import { describe, expect, it } from 'vitest';
import { previewKindFor } from '@/api/download';
import type { FileNode } from '@/types/files';

const CAP = 25 * 1024 * 1024;

function file(overrides: Partial<FileNode> = {}): FileNode {
  return {
    id: 'node-1',
    parentId: null,
    spaceId: 'space-1',
    name: 'photo.jpg',
    type: 'file',
    sizeBytes: 1024,
    state: 'ready',
    modifiedAt: '2026-07-28T10:00:00Z',
    mimeType: 'image/jpeg',
    starredAt: null,
    versionCount: 0,
    ...overrides,
  };
}

describe('previewKindFor', () => {
  it('recognises the image, PDF and text kinds', () => {
    expect(previewKindFor(file({ mimeType: 'image/png' }), CAP)).toBe('image');
    expect(previewKindFor(file({ mimeType: 'image/webp' }), CAP)).toBe('image');
    expect(previewKindFor(file({ mimeType: 'application/pdf' }), CAP)).toBe('pdf');
    expect(previewKindFor(file({ mimeType: 'text/plain', name: 'notes.txt' }), CAP)).toBe('text');
    expect(previewKindFor(file({ mimeType: 'text/csv', name: 'rows.csv' }), CAP)).toBe('text');
    expect(previewKindFor(file({ mimeType: 'text/markdown', name: 'README.md' }), CAP)).toBe('markdown');
  });

  it('refuses SVG and HTML, which are the two that could carry a script', () => {
    // An inline SVG can hold a `<script>`, and rendering one from the API origin would be stored XSS against
    // the origin that holds the session cookie. Absent from both allowlists, on purpose.
    expect(previewKindFor(file({ mimeType: 'image/svg+xml', name: 'chart.svg' }), CAP)).toBeNull();
    expect(previewKindFor(file({ mimeType: 'text/html', name: 'page.html' }), CAP)).toBeNull();
  });

  it('ignores the charset and other parameters on a content type', () => {
    // `text/plain; charset=windows-1252` is one type, not an unknown one — a member's upload decides the
    // parameters and they must not be able to fall out of the allowlist by adding one.
    expect(previewKindFor(file({ mimeType: 'text/plain; charset=windows-1252', name: 'a.txt' }), CAP)).toBe('text');
    expect(previewKindFor(file({ mimeType: 'IMAGE/PNG' }), CAP)).toBe('image');
  });

  it('gives a markdown file the markdown renderer even when its type is the generic one', () => {
    // Most browsers upload `.md` as `text/plain`, so going by the type alone would never render markdown.
    expect(previewKindFor(file({ mimeType: 'text/plain', name: 'NOTES.MD' }), CAP)).toBe('markdown');
    expect(previewKindFor(file({ mimeType: 'text/plain', name: 'notes.markdown' }), CAP)).toBe('markdown');
    // ...but a file that merely mentions md is still plain text.
    expect(previewKindFor(file({ mimeType: 'text/plain', name: 'md-notes.txt' }), CAP)).toBe('text');
  });

  it('refuses anything over the household cap', () => {
    // A preview pulls the whole file back out of Google and decrypts it, so a click on a 4 GB video must offer
    // the download instead of quietly spending minutes of Drive traffic (ARCHITECTURE.md §11).
    expect(previewKindFor(file({ mimeType: 'image/jpeg', sizeBytes: CAP + 1 }), CAP)).toBeNull();
    expect(previewKindFor(file({ mimeType: 'image/jpeg', sizeBytes: CAP }), CAP)).toBe('image');
  });

  it('refuses a folder, an unfinished upload and a file with no type', () => {
    expect(previewKindFor(file({ type: 'folder', mimeType: undefined, sizeBytes: null }), CAP)).toBeNull();
    expect(previewKindFor(file({ state: 'pending' }), CAP)).toBeNull();
    expect(previewKindFor(file({ state: 'error' }), CAP)).toBeNull();
    expect(previewKindFor(file({ mimeType: undefined }), CAP)).toBeNull();
  });
});
