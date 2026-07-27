import type { ReactNode } from 'react';
import type { FileNode } from '@/types/files';
import './FileTypeIcon.css';

type Kind = 'folder' | 'image' | 'archive' | 'pdf' | 'spreadsheet' | 'video' | 'file';

function kindOf(node: Pick<FileNode, 'type' | 'name' | 'mimeType'>): Kind {
  if (node.type === 'folder') return 'folder';

  const mime = node.mimeType ?? '';
  const ext = node.name.split('.').pop()?.toLowerCase() ?? '';

  if (mime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) return 'image';
  if (mime.startsWith('video/') || ['mp4', 'mov', 'mkv'].includes(ext)) return 'video';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (['zip', 'gz', 'tar', 'rar', '7z'].includes(ext) || mime.includes('zip') || mime.includes('gzip')) return 'archive';
  if (['xlsx', 'xls', 'csv'].includes(ext) || mime.includes('spreadsheet')) return 'spreadsheet';
  return 'file';
}

const PATHS: Record<Kind, ReactNode> = {
  folder: (
    <path
      d="M2.5 5.2c0-.66.54-1.2 1.2-1.2h3.1l1.3 1.5h6.2c.66 0 1.2.54 1.2 1.2v6.1c0 .66-.54 1.2-1.2 1.2H3.7c-.66 0-1.2-.54-1.2-1.2V5.2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  ),
  file: (
    <path
      d="M5 2.5h5l3 3v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  ),
  image: (
    <>
      <rect x="3" y="3.5" width="12" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="6.6" cy="7" r="1.1" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4 13l3.4-3.6 2 2 2.2-2.6L15 12.5" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </>
  ),
  video: (
    <>
      <rect x="2.5" y="4" width="9" height="10" rx="1.1" stroke="currentColor" strokeWidth="1.3" />
      <path d="M11.5 8l4-2.4v8.8l-4-2.4" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </>
  ),
  pdf: (
    <>
      <path
        d="M5 2.5h5l3 3v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M5.8 11.2V8.4h1a.9.9 0 1 1 0 1.8h-1" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  spreadsheet: (
    <>
      <path
        d="M5 2.5h5l3 3v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M5.6 8.2h6.2M5.6 10.6h6.2M8.7 8.2v4.6" stroke="currentColor" strokeWidth="0.9" />
    </>
  ),
  archive: (
    <>
      <path
        d="M5 2.5h5l3 3v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8 2.5v10" stroke="currentColor" strokeWidth="1" strokeDasharray="1.4 1.4" />
    </>
  ),
};

interface FileTypeIconProps {
  node: Pick<FileNode, 'type' | 'name' | 'mimeType'>;
  size?: number;
}

export function FileTypeIcon({ node, size = 16 }: FileTypeIconProps) {
  const kind = kindOf(node);
  return (
    <svg
      className="pv-file-icon"
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
    >
      {PATHS[kind]}
    </svg>
  );
}
