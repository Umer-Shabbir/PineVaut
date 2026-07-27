// Driving Google's consent screen in a pop-up, and hearing the result back (Architecture.md §5).
//
// Two screens need this: adding a Drive to the pool (Screens.md Screen 11) and renewing one whose
// permission has lapsed (Screen 10). It lives here rather than in either page because the fiddly parts
// are easy to get subtly wrong and worse to have two copies of — the pop-up has to open inside the
// click that triggered it, the result arrives as a `postMessage` from another origin, and a pop-up that
// simply closes has to be told apart from one that closed *because* it succeeded.
import { useCallback, useEffect, useRef } from 'react';
import { readAccountLinkMessage } from '@/lib/accountLinkMessage';
import type { AccountLinkOutcome, StartedAccountLink } from '@/types/accounts';

const POPUP_FEATURES = 'popup,width=520,height=680';
/** Grace period after the pop-up closes, so a result already in flight still wins the race. */
const RESULT_GRACE_MS = 600;

/**
 * Everything a caller can be told. The three beyond `AccountLinkOutcome` are about this window rather
 * than about Google: the browser refused to open the pop-up, it was closed before Google finished, or
 * the admin cancelled from our side.
 */
export type ConsentOutcome = AccountLinkOutcome | 'blocked' | 'closed' | 'cancelled';

export interface ConsentResult {
  outcome: ConsentOutcome;
  /** Present only on success, and only ever used to look the account up over the API. */
  accountId: string | null;
}

export interface GoogleConsentPopup {
  /**
   * Opens the pop-up, asks the backend for the consent URL, and resolves once the outcome is known.
   *
   * **Call this first in the click handler, before any `await`.** The pop-up is opened synchronously
   * and blank, then pointed at Google once `start` resolves — a pop-up opened after an await has lost
   * the user gesture and some browsers block it.
   *
   * Rejects only if `start` itself rejects (the backend refused to begin), so a caller can show that
   * error where it belongs. Every other ending arrives as an outcome.
   */
  run: (start: () => Promise<StartedAccountLink>) => Promise<ConsentResult>;
  /** Abandons the attempt from this side. The pending `run` resolves as `cancelled`. */
  cancel: () => void;
}

export function useGoogleConsentPopup(): GoogleConsentPopup {
  const popupRef = useRef<Window | null>(null);
  // Removes the message listener, the closed-poll and the grace timer. Held in a ref so the unmount
  // cleanup can reach whatever the latest attempt installed.
  const teardownRef = useRef<(() => void) | null>(null);
  const settleRef = useRef<((result: ConsentResult) => void) | null>(null);

  const finish = useCallback((result: ConsentResult) => {
    const settle = settleRef.current;
    // Only the first ending counts: a real result and the closed-poll can both fire for one attempt.
    if (!settle) return;
    settleRef.current = null;
    teardownRef.current?.();
    teardownRef.current = null;
    popupRef.current?.close();
    popupRef.current = null;
    settle(result);
  }, []);

  useEffect(() => {
    return () => {
      teardownRef.current?.();
      popupRef.current?.close();
    };
  }, []);

  const run = useCallback(
    async (start: () => Promise<StartedAccountLink>): Promise<ConsentResult> => {
      const popup = window.open('', 'pinevault-google-link', POPUP_FEATURES);
      if (!popup) return { outcome: 'blocked', accountId: null };

      popupRef.current = popup;

      let started: StartedAccountLink;
      try {
        started = await start();
      } catch (err) {
        popup.close();
        popupRef.current = null;
        throw err;
      }

      if (popup.closed) {
        popupRef.current = null;
        return { outcome: 'closed', accountId: null };
      }

      return new Promise<ConsentResult>((resolve) => {
        settleRef.current = resolve;

        function onMessage(event: MessageEvent) {
          const result = readAccountLinkMessage(event, started.callbackOrigin);
          if (!result) return;
          finish({ outcome: result.outcome, accountId: result.accountId });
        }

        let graceTimer: number | null = null;
        // A closed pop-up usually means whoever was at Google's screen gave up. It also happens moments
        // after a real result, because the bridge page closes itself — hence the grace period before
        // concluding that nothing came back.
        const closedPoll = window.setInterval(() => {
          if (!popup.closed || graceTimer !== null) return;
          window.clearInterval(closedPoll);
          graceTimer = window.setTimeout(() => finish({ outcome: 'closed', accountId: null }), RESULT_GRACE_MS);
        }, 400);

        window.addEventListener('message', onMessage);
        teardownRef.current = () => {
          window.removeEventListener('message', onMessage);
          window.clearInterval(closedPoll);
          if (graceTimer !== null) window.clearTimeout(graceTimer);
        };

        popup.location.replace(started.authUrl);
      });
    },
    [finish],
  );

  const cancel = useCallback(() => finish({ outcome: 'cancelled', accountId: null }), [finish]);

  return { run, cancel };
}
