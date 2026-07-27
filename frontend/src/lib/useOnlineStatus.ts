// Whether the browser thinks it has a connection, as React state.
//
// `navigator.onLine` is only ever trustworthy in one direction: `false` means there is definitely no
// connection, while `true` means "there is a network interface", which is not the same as "the server is
// reachable". So this is used to decide when to *try* — the app still finds out for certain from a request
// that either answers or throws `OfflineError` (`@/api/client`).
import { useEffect, useState } from 'react';

export function useOnlineStatus(): boolean {
  // Guarded for the environment rather than assumed: a test rendering this without a jsdom `navigator`
  // should get the optimistic answer, not a crash.
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));

  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return online;
}
