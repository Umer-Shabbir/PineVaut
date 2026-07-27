// Fetches the logged-in user's own profile (GET /api/me, api/me.ts). requireSession (backend) rejects
// with 401 when there's no session, which this treats as "not logged in" rather than an error.
//
// It is also where offline support begins, because this hook decides whether the app opens at all: with
// no profile, RequireAuth (App.tsx) sends the browser to /login. Offline that would mean a member with a
// perfectly good session being shown a log-in form they cannot complete — so a *network* failure falls
// back to the profile last seen for them (Architecture.md §2, "the app opens and shows metadata").
import { useCallback, useEffect, useState } from 'react';
import { getMe } from '@/api/me';
import { ApiError, OfflineError } from '@/api/client';
import {
  cachedSessionOwner,
  forgetEverything,
  recall,
  remember,
  rememberSessionOwner,
} from '@/lib/offlineMetadata';
import type { CurrentUser } from '@/types/session';

export interface UseCurrentUserResult {
  user: CurrentUser | null;
  loading: boolean;
  /** True when this profile came from the cache because the server couldn't be reached. */
  offline: boolean;
  refresh: () => void;
}

export function useCurrentUser(): UseCurrentUserResult {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((me) => {
        if (cancelled) return;
        // A different member than the cache belongs to means somebody signed in without the previous
        // session signing out. Everything cached belongs to them, not to whoever is here now.
        if (cachedSessionOwner() !== me.id) forgetEverything();
        rememberSessionOwner(me.id);
        remember(me.id, 'profile', me);
        setUser(me);
        setOffline(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;

        // The server answered and refused — a 401, an expired session, a removed member. The cache must
        // not paper over that: falling back here would render a revoked session as signed in.
        if (err instanceof ApiError) {
          setUser(null);
          setOffline(false);
          return;
        }

        // Never reached the server. If this browser has a profile for whoever was last signed in, open
        // the app with it and say so; the session cookie is still theirs, and the API will refuse
        // anything they try that actually needs the network.
        const owner = err instanceof OfflineError ? cachedSessionOwner() : null;
        const cached = owner ? recall<CurrentUser>(owner, 'profile') : null;
        setUser(cached);
        setOffline(cached !== null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  const refresh = useCallback(() => {
    setLoading(true);
    setReloadToken((t) => t + 1);
  }, []);

  return { user, loading, offline, refresh };
}
