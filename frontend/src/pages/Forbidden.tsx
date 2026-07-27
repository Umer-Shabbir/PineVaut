import { useNavigate } from 'react-router';
import { DeadEndState } from '@/components/DeadEndState';

function LockIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="11" y="18" width="18" height="14" rx="2.4" stroke="currentColor" strokeWidth="1.4" />
      <path d="M14.5 18v-4a5.5 5.5 0 0 1 11 0v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="24.5" r="1.3" fill="currentColor" />
    </svg>
  );
}

/**
 * Screens.md Screen 15 — reached when a member follows a link to a file that
 * isn't theirs, or wanders into an admin-only page. Says only that access
 * isn't available, never that the thing exists — a member must learn nothing
 * about another member's files from this page, not even that a given file is
 * real (Screens.md Screen 15, Architecture.md §3's authorize-every-reference
 * rule reflected in what the UI is allowed to admit).
 */
export default function Forbidden() {
  const navigate = useNavigate();

  return (
    <DeadEndState
      icon={<LockIcon />}
      title="You don't have access to this"
      description="This page isn't available to you. Head back to your own files."
      actionLabel="Go to your files"
      onAction={() => navigate('/files')}
    />
  );
}
