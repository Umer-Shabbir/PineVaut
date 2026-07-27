import { useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Sidebar } from '@/components/Sidebar';
import type { SidebarSpacesProps } from '@/components/Sidebar';
import { Topbar } from '@/components/Topbar';
import { useTheme } from '@/lib/theme';
import { signOut } from '@/api/auth';
import type { BreadcrumbItem } from '@/types/files';
import type { UserRole } from '@/types/session';
import './AppShell.css';

interface AppShellProps {
  role: UserRole;
  displayName: string;
  email: string;
  usedBytes: number;
  quotaBytes: number;
  /** Only the file browser passes this — see SidebarSpacesProps. */
  spaces?: SidebarSpacesProps;
  breadcrumbItems: BreadcrumbItem[];
  onNavigateBreadcrumb: (id: string | null) => void;
  onUploadClick: () => void;
  activeUploadCount?: number;
  hasUnseenFailure?: boolean;
  onActivityClick?: () => void;
  children: ReactNode;
}

export function AppShell({
  role,
  displayName,
  email,
  usedBytes,
  quotaBytes,
  spaces,
  breadcrumbItems,
  onNavigateBreadcrumb,
  onUploadClick,
  activeUploadCount = 0,
  hasUnseenFailure = false,
  onActivityClick,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  async function handleLogOut() {
    await signOut().catch(() => {});
    navigate('/login');
  }

  return (
    <div className="pv-shell">
      <div className={`pv-shell__sidebar${drawerOpen ? ' pv-shell__sidebar--open' : ''}`}>
        <Sidebar
          role={role}
          usedBytes={usedBytes}
          quotaBytes={quotaBytes}
          spaces={spaces}
          onNavigate={() => setDrawerOpen(false)}
        />
      </div>

      {drawerOpen && (
        <button
          type="button"
          className="pv-shell__scrim"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close navigation"
        />
      )}

      <div className="pv-shell__main">
        <Topbar
          breadcrumbItems={breadcrumbItems}
          onNavigateBreadcrumb={onNavigateBreadcrumb}
          onMenuToggle={() => setDrawerOpen(true)}
          onUploadClick={onUploadClick}
          activeUploadCount={activeUploadCount}
          hasUnseenFailure={hasUnseenFailure}
          onActivityClick={onActivityClick ?? (() => {})}
          displayName={displayName}
          email={email}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLogOut={handleLogOut}
        />
        <main className="pv-shell__content">{children}</main>
      </div>

      <button type="button" className="pv-fab" onClick={onUploadClick} aria-label="Upload files">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
          <path d="M11 4.5v13M4.5 11h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
