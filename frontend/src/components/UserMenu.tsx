import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Meter } from '@/components/Meter';
import { formatBytes, initials } from '@/lib/format';
import type { ResolvedTheme } from '@/types/preferences';
import type { UserRole } from '@/types/session';
import './UserMenu.css';

interface UserMenuProps {
  displayName: string;
  email: string;
  role: UserRole;
  usedBytes: number;
  quotaBytes: number;
  theme: ResolvedTheme;
  onToggleTheme: () => void;
  onLogOut: () => void;
}

/**
 * The identity block at the foot of the sidebar, and the account menu behind it.
 *
 * It moved here from the top bar in the 2026-07-28 design pass. Two reasons, and the second is the
 * one that matters: the sidebar has room to say who you are signed in as in words rather than as a
 * two-letter circle, and the member's allowance — which DESIGN.md §5 asks to keep visible rather
 * than punitive — now sits with the identity it belongs to instead of floating loose above the nav.
 *
 * The panel opens upward, since the trigger is at the bottom of the viewport.
 */
export function UserMenu({
  displayName,
  email,
  role,
  usedBytes,
  quotaBytes,
  theme,
  onToggleTheme,
  onLogOut,
}: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const ratio = quotaBytes > 0 ? usedBytes / quotaBytes : 0;
  const quotaTone = ratio >= 1 ? 'danger' : ratio >= 0.85 ? 'warning' : 'accent';

  return (
    <div className="pv-user-menu" ref={rootRef}>
      <button
        type="button"
        className="pv-user-menu__trigger"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${displayName}`}
      >
        <span className="pv-user-menu__avatar" aria-hidden="true">
          {initials(displayName)}
        </span>
        <span className="pv-user-menu__identity">
          <span className="pv-user-menu__name">{displayName}</span>
          <span className="pv-user-menu__email">{email}</span>
        </span>
        <svg className="pv-user-menu__chevron" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="m3.6 8.6 3.4-3.4 3.4 3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="pv-user-menu__panel" role="menu">
          <div className="pv-user-menu__panel-identity">
            <p className="pv-user-menu__panel-name">{displayName}</p>
            <p className="pv-user-menu__panel-role">{role === 'admin' ? 'Admin' : 'Member'}</p>
          </div>

          <div className="pv-user-menu__quota">
            <Meter
              value={ratio}
              tone={quotaTone}
              size="sm"
              label={`Storage allowance used by ${displayName}`}
            />
            <p className="pv-user-menu__quota-label">
              {formatBytes(usedBytes)} of {formatBytes(quotaBytes)} used
            </p>
          </div>

          <div className="pv-user-menu__divider" role="separator" />

          {/**
           * The route to the member's own account (DESIGN.md §4.9).
           *
           * This menu is where somebody looks for "my settings", and until now the only things they could
           * do here were flick the theme and log out — a password change meant asking the admin for a
           * reset, which ends every session. It sits above the theme toggle because it is the substantive
           * entry and the toggle is a switch people flick.
           */}
          <Link to="/account" className="pv-user-menu__item" role="menuitem" onClick={() => setOpen(false)}>
            <span>Your account</span>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M5.2 3.4 8.8 7l-3.6 3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>

          <Link to="/preferences" className="pv-user-menu__item" role="menuitem" onClick={() => setOpen(false)}>
            <span>Preferences</span>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M5.2 3.4 8.8 7l-3.6 3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>

          {/**
           * Still a two-position switch, and still the resolved theme rather than the stored preference.
           *
           * A member whose preference is "match my device" sees this reflecting what is actually on screen,
           * which is the honest reading of a control labelled "Dark mode" — and flicking it states a
           * preference, so it pins light or dark and leaves `system` behind (`lib/preferences.ts` explains
           * why that is right rather than lossy). The third option lives on the screen linked above, which
           * is where a setting you *visit* belongs, as opposed to one you flick (DESIGN.md §6.3).
           */}
          <button
            type="button"
            className="pv-user-menu__item"
            role="menuitemcheckbox"
            aria-checked={theme === 'dark'}
            onClick={onToggleTheme}
          >
            <span>Dark mode</span>
            <span className="pv-user-menu__switch" data-on={theme === 'dark'} aria-hidden="true">
              <span className="pv-user-menu__switch-knob" />
            </span>
          </button>

          <div className="pv-user-menu__divider" role="separator" />

          <button type="button" className="pv-user-menu__item pv-user-menu__item--danger" role="menuitem" onClick={onLogOut}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
