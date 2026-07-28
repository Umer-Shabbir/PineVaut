// GET /api/download/:nodeId (ARCHITECTURE.md §3 "Read", §8).
//
// Deliberately a browser navigation rather than a fetch: the backend streams the reassembled file
// with `Content-Disposition: attachment`, so the browser writes it straight to disk. Pulling it
// through `fetch` into a blob would hold the whole file in memory first, which is the wrong shape
// for a vault built for large, archival files (ARCHITECTURE.md §10).
//
// A top-level navigation carries the session cookie, so no separate auth step is needed — the
// backend still authorizes the node against that session on every request (golden rule §2 #4).
import { API_BASE_URL } from '@/api/client';
import type { FileNode } from '@/types/files';

/**
 * Whether this node can be downloaded right now, and why not if it can't. Checked in the UI so a
 * member never triggers a navigation that would answer with an error page instead of a file — the
 * backend enforces the same rules regardless.
 */
export function downloadUnavailableReason(node: FileNode): string | null {
  if (node.type !== 'file') return "Folders can't be downloaded.";
  if (node.state === 'pending') return 'This file is still being saved to your vault.';
  if (node.state === 'error') return "This file didn't finish uploading, so there's nothing to download.";
  return null;
}

export function downloadUrl(nodeId: string): string {
  return `${API_BASE_URL}/download/${nodeId}`;
}

/** The same bytes for the browser to render rather than save (DESIGN.md §4.8 "Preview"). */
export function previewUrl(nodeId: string): string {
  return `${API_BASE_URL}/download/${nodeId}?disposition=inline`;
}

/** A whole folder as one streaming zip (DESIGN.md §4.8). */
export function folderDownloadUrl(nodeId: string): string {
  return `${API_BASE_URL}/download/folder/${nodeId}`;
}

function startDownload(href: string): void {
  const link = document.createElement('a');
  link.href = href;
  // The server's Content-Disposition supplies the real name; this only asks the browser to save
  // rather than navigate, which matters when the two are on the same origin.
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function downloadNode(nodeId: string): void {
  startDownload(downloadUrl(nodeId));
}

/**
 * Downloads a folder and everything under it.
 *
 * Also a navigation rather than a fetch, and for a stronger version of the same reason: the archive is
 * assembled as it is sent, so its size isn't known in advance and there is no `Content-Length` — pulling
 * it through `fetch` would mean holding an entire folder in memory to save it.
 */
export function downloadFolder(nodeId: string): void {
  startDownload(folderDownloadUrl(nodeId));
}

/**
 * **What the browser will render inline, kept in step with the backend's allowlist**
 * (`backend/src/routes/download.ts`).
 *
 * Duplicated across the boundary rather than shared, per golden rule §2 #10 — the two are kept in sync by
 * hand against the API contract in ARCHITECTURE.md §8. The backend's copy is the one that *enforces*
 * anything: it decides the `Content-Type` it will serve and ignores what the client believes. This copy
 * only decides whether clicking a file name opens a preview or starts a download, so a disagreement
 * degrades to an unnecessary download rather than to something unsafe.
 *
 * SVG and HTML are deliberately absent on both sides: an inline SVG can carry a script, and rendering one
 * from the API origin would be stored XSS against the origin holding the session cookie.
 */
const PREVIEWABLE = new Map<string, PreviewKind>([
  ['image/png', 'image'],
  ['image/jpeg', 'image'],
  ['image/gif', 'image'],
  ['image/webp', 'image'],
  ['image/avif', 'image'],
  ['image/bmp', 'image'],
  ['application/pdf', 'pdf'],
  ['text/plain', 'text'],
  ['text/markdown', 'markdown'],
  ['text/csv', 'text'],
  ['application/json', 'text'],
]);

/** How the preview overlay should render a file. */
export type PreviewKind = 'image' | 'pdf' | 'text' | 'markdown';

/**
 * The preview kind for a node, or null when it can't be previewed.
 *
 * `maxBytes` comes from the server (`GET /api/me` → `previewMaxBytes`) rather than being a constant here:
 * it is a household setting (ARCHITECTURE.md §11), and a client-side copy of it would go stale the moment
 * an admin moved it.
 */
export function previewKindFor(node: FileNode, maxBytes: number): PreviewKind | null {
  if (node.type !== 'file' || node.state !== 'ready') return null;
  if ((node.sizeBytes ?? 0) > maxBytes) return null;
  const base = node.mimeType?.split(';')[0].trim().toLowerCase();
  // A markdown file uploaded as `text/plain` (which most browsers do) still deserves the markdown
  // renderer, so the extension gets a say where the type is the generic one.
  if (base === 'text/plain' && /\.(md|markdown)$/i.test(node.name)) return 'markdown';
  return base ? PREVIEWABLE.get(base) ?? null : null;
}
