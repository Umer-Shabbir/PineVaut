import { NavLink } from 'react-router';
import { QuotaBar } from '@/components/QuotaBar';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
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
  usedBytes: number;
  quotaBytes: number;
  spaces?: SidebarSpacesProps;
  onNavigate?: () => void;
}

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

const HealthIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d="M2.3 9h2.6l1.4-3.4L8.6 12l1.7-6 1.3 3h2.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function Sidebar({ role, usedBytes, quotaBytes, spaces, onNavigate }: SidebarProps) {
  return (
    <div className="pv-sidebar">
      <div className="pv-sidebar__brand">PineVault</div>

      <nav className="pv-sidebar__nav" aria-label="Primary">
        <NavLink
          to="/files"
          onClick={onNavigate}
          className={({ isActive }) => `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`}
        >
          <FilesIcon />
          <span>Files</span>
        </NavLink>

        {spaces && (
          <>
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
          </>
        )}

        {role === 'admin' && (
          <>
            <div className="pv-sidebar__divider" role="separator" />
            <p className="pv-sidebar__section">Admin</p>

            <NavLink
              to="/members"
              onClick={onNavigate}
              className={({ isActive }) => `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`}
            >
              <MembersIcon />
              <span>Members</span>
            </NavLink>

            <NavLink
              to="/accounts"
              onClick={onNavigate}
              className={({ isActive }) => `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`}
            >
              <AccountsIcon />
              <span>Accounts</span>
            </NavLink>

            <NavLink
              to="/health"
              onClick={onNavigate}
              className={({ isActive }) => `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`}
            >
              <HealthIcon />
              <span>Health</span>
            </NavLink>
          </>
        )}
      </nav>

      <div className="pv-sidebar__footer">
        <QuotaBar usedBytes={usedBytes} totalBytes={quotaBytes} />
      </div>
    </div>
  );
}
