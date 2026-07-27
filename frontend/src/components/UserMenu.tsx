import { useEffect, useRef, useState } from 'react';
import { initials } from '@/lib/format';
import type { ThemeMode } from '@/lib/theme';
import './UserMenu.css';

interface UserMenuProps {
  displayName: string;
  email: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLogOut: () => void;
}

export function UserMenu({ displayName, email, theme, onToggleTheme, onLogOut }: UserMenuProps) {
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
        {initials(displayName)}
      </button>

      {open && (
        <div className="pv-user-menu__panel" role="menu">
          <div className="pv-user-menu__identity">
            <p className="pv-user-menu__name">{displayName}</p>
            <p className="pv-user-menu__email">{email}</p>
          </div>

          <div className="pv-user-menu__divider" role="separator" />

          <button type="button" className="pv-user-menu__item" role="menuitemcheckbox" aria-checked={theme === 'dark'} onClick={onToggleTheme}>
            <span>{theme === 'dark' ? 'Dark mode' : 'Light mode'}</span>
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
