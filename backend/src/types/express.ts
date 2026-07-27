// Express `Request` augmentation (backend/) — the authenticated app-domain user attached by
// src/auth/middleware.ts. Kept separate from frontend/src/types (AGENTS.md §2 #10, §7).
import type { AppUser } from '@/auth/middleware';

declare global {
  // Express's own type augmentation pattern requires a `namespace` block here — there is no
  // ES-module equivalent for merging into an ambient global namespace.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: AppUser;
    }
  }
}

export {};
