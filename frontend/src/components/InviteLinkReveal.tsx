import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import './InviteLinkReveal.css';

interface InviteLinkRevealProps {
  memberName: string;
  inviteUrl: string;
  /** ISO date the link stops working. Stated as a date, like the Trash does (DESIGN.md §4.6). */
  expiresAt: string;
}

const COPIED_RESET_MS = 1800;

/**
 * Screens.md Screen 13 — the handover block, used by both "add member" (part two, once created) and
 * "reset password".
 *
 * *This replaced the temporary-password reveal on 2026-07-28.* That block existed because the app cannot
 * send email, so the admin read a generated password out loud and the member typed it — and everything
 * around it (forced change on first login, the route gate) was mitigation for a credential that had been
 * spoken in a kitchen. A single-use link removes the premise instead: it can be sent by whatever channel
 * the household already uses, it stops working once used, and issuing a new one revokes it.
 *
 * Purely presentational. The host dialog owns its own Close button as the only way out of this state,
 * because the link is not shown again — the admin can always issue a fresh one, which is the honest
 * recovery and the reason this doesn't try to be re-openable.
 */
export function InviteLinkReveal({ memberName, inviteUrl, expiresAt }: InviteLinkRevealProps) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  const labelId = useId();

  useEffect(() => {
    return () => {
      if (resetTimer.current !== undefined) window.clearTimeout(resetTimer.current);
    };
  }, []);

  function handleCopy() {
    try {
      // Best-effort only — the link stays selectable on screen either way, so a clipboard failure here is
      // silent and harmless.
      navigator.clipboard.writeText(inviteUrl).catch(() => {});
    } catch {
      // Ignore — clipboard access can be unavailable or blocked.
    }
    if (resetTimer.current !== undefined) window.clearTimeout(resetTimer.current);
    setCopied(true);
    resetTimer.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }

  const expiryDate = new Date(expiresAt);
  const expiryLabel = Number.isNaN(expiryDate.getTime())
    ? null
    : expiryDate.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="pv-invite-reveal">
      <div className="pv-invite-reveal__block">
        <span className="pv-invite-reveal__label" id={labelId}>
          Invite link
        </span>
        <div className="pv-invite-reveal__field" role="group" aria-labelledby={labelId}>
          <code className="pv-invite-reveal__value">{inviteUrl}</code>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="pv-invite-reveal__copy"
            onClick={handleCopy}
          >
            <span className="pv-invite-reveal__copy-label" aria-live="polite">
              {copied ? (
                <>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <circle cx="8" cy="8" r="6.3" stroke="currentColor" strokeWidth="1.3" />
                    <path
                      d="M5.2 8.3l1.8 1.8 3.6-4"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Copied
                </>
              ) : (
                <>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <rect x="6.2" y="6.2" width="7.3" height="7.3" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
                    <path d="M3.8 9.8V3.8a1 1 0 0 1 1-1h6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                  Copy
                </>
              )}
            </span>
          </Button>
        </div>
      </div>
      <p className="pv-invite-reveal__instruction">
        Send this link to {memberName} however your family normally would. Opening it lets them choose their
        own password — nobody else's password is needed, and the link stops working once they have used it
        {expiryLabel ? `, or on ${expiryLabel}` : ''}.
      </p>
      <FormBanner tone="warning">
        This link won't be shown again. If it goes astray, reset their password to issue a new one — that
        cancels this link.
      </FormBanner>
    </div>
  );
}
