// Test setup (frontend/) — runs before every test file.
//
// `@testing-library/react` unmounts what a test rendered only when vitest's `globals` are enabled, and
// this project keeps them off (tests import `describe`/`it`/`expect` explicitly, like the backend's do).
// So the cleanup is registered here instead: without it, one test's DOM stays in `document.body` and the
// next file's `getByLabelText` finds two matching fields and fails for a reason that has nothing to do
// with what it was testing.
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});
