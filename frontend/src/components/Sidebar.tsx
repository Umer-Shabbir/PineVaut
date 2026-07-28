import { NavLink } from 'react-router';
import { Logo } from '@/components/Logo';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
import { UserMenu } from '@/components/UserMenu';
import type { ThemeMode } from '@/lib/theme';
import type { UserRole } from '@/types/session';
import type { Space } from '@/types/spaces';
import './Sidebar.css';

/**
 * The member's spaces (DESIGN.md §3), passed together because they only make sense together and
 * only the file browser has them — the admin screens render the same sidebar without this, since a
 * space is a member's own organising device and has no admin view.
 */
export interface SidebarSpacesProps {
  spaces: Space[];
  activeSpaceId: string | null;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace: () => void;
  onEditSpace: (space: Space) => void;
  onDeleteSpace: (space: Space) => void;
}

interface SidebarProps {
  role: UserRole;
  displayName: string;
  email: string;
  usedBytes: number;
  quotaBytes: number;
  spaces?: SidebarSpacesProps;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLogOut: () => void;
  onNavigate?: () => void;
}

const OverviewIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <rect x="2.6" y="2.6" width="5.6" height="5.6" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
    <rect x="9.8" y="2.6" width="5.6" height="5.6" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
    <rect x="2.6" y="9.8" width="5.6" height="5.6" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
    <rect x="9.8" y="9.8" width="5.6" height="5.6" rx="1.3" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

const MembersIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <circle cx="6.5" cy="6" r="2.2" stroke="currentColor" strokeWidth="1.3" />
    <path d="M2.3 14c.5-2.4 2.2-3.8 4.2-3.8s3.7 1.4 4.2 3.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <circle cx="12.3" cy="6.6" r="1.7" stroke="currentColor" strokeWidth="1.3" />
    <path d="M11.2 10.4c1.7.1 3 1.3 3.4 3.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

const AccountsIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <rect x="2.6" y="4" width="12.8" height="9.4" rx="1.4" stroke="currentColor" strokeWidth="1.3" />
    <path d="M2.6 7.2h12.8" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

const FilesIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path
      d="M2.5 5.2c0-.66.54-1.2 1.2-1.2h3.1l1.3 1.5h6.2c.66 0 1.2.54 1.2 1.2v6.1c0 .66-.54 1.2-1.2 1.2H3.7c-.66 0-1.2-.54-1.2-1.2V5.2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
);

const SettingsIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <circle cx="9" cy="9" r="2.4" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M9 2.2v1.6M9 14.2v1.6M15.8 9h-1.6M3.8 9H2.2M13.8 4.2l-1.1 1.1M5.3 12.7l-1.1 1.1M13.8 13.8l-1.1-1.1M5.3 5.3 4.2 4.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

const TrashIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d="M3.4 5.1h11.2M7 5.1V4a.9.9 0 0 1 .9-.9h2.2A.9.9 0 0 1 11 4v1.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <path d="M4.7 5.1 5.5 14a.9.9 0 0 0 .9.8h5.2a.9.9 0 0 0 .9-.8l.8-8.9" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

function navClass({ isActive }: { isActive: boolean }) {
  return `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`;
}

export function Sidebar({
  role,
  displayName,
  email,
  usedBytes,
  quotaBytes,
  spaces,
  theme,
  onToggleTheme,
  onLogOut,
  onNavigate,
}: SidebarProps) {
  return (
    <div className="pv-sidebar">
      <div className="pv-sidebar__brand">
        <Logo />
      </div>

      {/* Flat, in the order an admin actually works down it: the pool's state first, then the two
          things they administer, then their own files. A member sees only the last entry, so the
          "Admin" section label the list used to carry had nobody left to inform. */}
      <nav className="pv-sidebar__nav" aria-label="Primary">
        {role === 'admin' && (
          <>
            <NavLink to="/overview" onClick={onNavigate} className={navClass}>
              <OverviewIcon />
              <span>Overview</span>
            </NavLink>

            <NavLink to="/members" onClick={onNavigate} className={navClass}>
              <MembersIcon />
              <span>Members</span>
            </NavLink>

            <NavLink to="/accounts" onClick={onNavigate} className={navClass}>
              <AccountsIcon />
              <span>Accounts</span>
            </NavLink>

            {/* Last of the admin entries: household-wide policy is the thing you visit occasionally,
                not the thing you work down every day. */}
            <NavLink to="/settings" onClick={onNavigate} className={navClass}>
              <SettingsIcon />
              <span>Settings</span>
            </NavLink>
          </>
        )}

        <NavLink to="/files" onClick={onNavigate} className={navClass}>
          <FilesIcon />
          <span>Files</span>
        </NavLink>

        {spaces && (
          <div className="pv-sidebar__spaces">
            <SpaceSwitcher
              spaces={spaces.spaces}
              activeSpaceId={spaces.activeSpaceId}
              quotaBytes={quotaBytes}
              onSelect={(id) => {
                spaces.onSelectSpace(id);
                onNavigate?.();
              }}
              onCreate={spaces.onCreateSpace}
              onEdit={spaces.onEditSpace}
              onDelete={spaces.onDeleteSpace}
            />
          </div>
        )}

        {/* Under Files and under the spaces, because that is where it belongs in the member's mental
            model: it is where their files go, not a separate part of the app (DESIGN.md §4.6). */}
        <NavLink to="/trash" onClick={onNavigate} className={navClass}>
          <TrashIcon />
          <span>Trash</span>
        </NavLink>
      </nav>

      <div className="pv-sidebar__footer">
        <UserMenu
          displayName={displayName}
          email={email}
          role={role}
          usedBytes={usedBytes}
          quotaBytes={quotaBytes}
          theme={theme}
          onToggleTheme={onToggleTheme}
          onLogOut={onLogOut}
        />
      </div>
    </div>
  );
}
