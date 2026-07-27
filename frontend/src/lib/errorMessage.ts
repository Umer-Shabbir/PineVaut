// Every ApiError/AuthApiError already carries a safe, user-facing message (the backend's central
// error handler never leaks internals — backend/src/lib/errors.ts) — this just extracts it with
// a generic fallback for anything unexpected (e.g. a network failure).
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong. Try again.';
}
