import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/Button';
import { FormBanner } from '@/components/FormBanner';
import './TempPasswordReveal.css';

interface TempPasswordRevealProps {
  memberName: string;
  tempPassword: string;
}

const COPIED_RESET_MS = 1800;

/**
 * Screens.md Screen 13 — the one-time temporary-password handover block used
 * by both "add member" (part two, once created) and "reset password". Purely
 * presentational: the host dialog owns its own Close button as the only way
 * out of this state, since the password is never shown again after this.
 */
export function TempPasswordReveal({ memberName, tempPassword }: TempPasswordRevealProps) {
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
      // Best-effort only — the password stays visible on screen to copy by
      // hand either way, so a clipboard failure here is silent and harmless.
      navigator.clipboard.writeText(tempPassword).catch(() => {});
    } catch {
      // Ignore — clipboard access can be unavailable or blocked.
    }
    if (resetTimer.current !== undefined) window.clearTimeout(resetTimer.current);
    setCopied(true);
    resetTimer.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }

  return (
    <div className="pv-temp-password-reveal">
      <div className="pv-temp-password-reveal__block">
        <span className="pv-temp-password-reveal__label" id={labelId}>
          Temporary password
        </span>
        <div className="pv-temp-password-reveal__field" role="group" aria-labelledby={labelId}>
          <code className="pv-temp-password-reveal__value">{tempPassword}</code>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="pv-temp-password-reveal__copy"
            onClick={handleCopy}
          >
            <span className="pv-temp-password-reveal__copy-label" aria-live="polite">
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
      <p className="pv-temp-password-reveal__instruction">
        Pass this password to {memberName} however your family normally would. They'll be asked to
        choose their own password the first time they log in.
      </p>
      <FormBanner tone="warning">This temporary password won't be shown again.</FormBanner>
    </div>
  );
}
