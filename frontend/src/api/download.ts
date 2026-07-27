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

export function downloadNode(nodeId: string): void {
  const link = document.createElement('a');
  link.href = downloadUrl(nodeId);
  // The server's Content-Disposition supplies the real name; this only asks the browser to save
  // rather than navigate, which matters when the two are on the same origin.
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
