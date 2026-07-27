import { useNavigate } from 'react-router';
import { DeadEndState } from '@/components/DeadEndState';

function MissingIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M13 10h10l5 5v13a1.6 1.6 0 0 1-1.6 1.6H13A1.6 1.6 0 0 1 11.4 28V11.6A1.6 1.6 0 0 1 13 10Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M23 10v5h5" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M17.2 22.8l5.6 5.6m0-5.6l-5.6 5.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Screens.md Screen 15 — reached when a bookmarked or linked file/folder has
 * since been moved or deleted (there's no trash or undo in this product, so
 * this is the only outcome once something's gone — see Screens.md "Before
 * you start" table).
 */
export default function NotFound() {
  const navigate = useNavigate();

  return (
    <DeadEndState
      icon={<MissingIcon />}
      title="This file or folder isn't here any more"
      description="It may have been moved or deleted."
      actionLabel="Go to your files"
      onAction={() => navigate('/files')}
    />
  );
}
