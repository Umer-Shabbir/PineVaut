import { DeadEndState } from '@/components/DeadEndState';

function CloudIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path
        d="M14 26a6 6 0 0 1 1.4-11.8 7.4 7.4 0 0 1 14 1.6A5.6 5.6 0 0 1 28 26H14Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M20 19.5v4.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="20" cy="27.2" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * Screens.md Screen 15 — reached when the server itself fails. Never a
 * numeric error code or anything technical (mirrors Design.md §6.5's "never a
 * raw stack trace"), just a way to try again.
 */
export default function ServerError() {
  function handleRetry() {
    window.location.reload();
  }

  return (
    <DeadEndState
      icon={<CloudIcon />}
      title="Something went wrong at our end"
      description="Give it another try — if this keeps happening, it isn't something you did."
      actionLabel="Try again"
      onAction={handleRetry}
      tone="error"
    />
  );
}
