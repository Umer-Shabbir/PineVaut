import { useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AttentionBanner } from '@/components/AttentionBanner';
import { Sidebar } from '@/components/Sidebar';
import type { SidebarSpacesProps } from '@/components/Sidebar';
import { Topbar } from '@/components/Topbar';
import { UploadTray } from '@/components/UploadTray';
import { ActivityPanel } from '@/components/ActivityPanel';
import { ToastStack } from '@/components/Toast';
import { useTheme } from '@/lib/preferences';
import { useUploadContext } from '@/lib/uploadContext';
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
  /** The member's own warning threshold, shown beside their allowance in the identity menu. */
  softQuotaBytes?: number | null;
  /** The household default when `softQuotaBytes` is unset (`settings.memberNearQuotaPercent`). */
  memberNearQuotaPercent?: number;
  breadcrumbItems: BreadcrumbItem[];
  onNavigateBreadcrumb: (id: string | null) => void;
  onUploadClick: () => void;
  /** False for a read-only member — the Upload button and the mobile FAB go rather than being disabled. */
  canUpload?: boolean;
  /**
   * Whole-app maintenance mode (`settings.maintenanceMode`, `CurrentUser.maintenanceMode`). Shown to
   * every member, admin included — this is not the per-member read-only banner, it is the household-wide
   * one, so it says so in its own words rather than reusing read-only's message.
   */
  maintenanceMode?: boolean;
  children: ReactNode;
}

/**
 * The upload tray, the activity panel and their toasts live here rather than on the page that starts an
 * upload — `useUploadContext` (`lib/uploadContext.tsx`) is what makes them survive navigating away from
 * `/files` to another route, not only a page reload. Before this, each of `Files.tsx`, `Trash.tsx`, and
 * every other page held nothing here at all (or held its own dead copy), so leaving the file browser mid
 * upload silently dropped the tray and the topbar's activity badge, even though the transfer itself kept
 * running.
 */
export function AppShell({
  role,
  displayName,
  email,
  spaces,
  breadcrumbItems,
  onNavigateBreadcrumb,
  onUploadClick,
  canUpload = true,
  maintenanceMode = false,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const upload = useUploadContext();

  async function handleLogOut() {
    await signOut().catch(() => {});
    navigate('/login');
  }

  return (
    <div className="pv-shell">
      <div className={`pv-shell__sidebar${drawerOpen ? ' pv-shell__sidebar--open' : ''}`}>
        <Sidebar
          role={role}
          displayName={displayName}
          email={email}
          spaces={spaces}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLogOut={handleLogOut}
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
          canUpload={canUpload}
          activeUploadCount={upload.activeUploadCount}
          hasUnseenFailure={upload.hasUnseenFailure}
          onActivityClick={upload.openActivityPanel}
          theme={theme}
          onToggleTheme={toggleTheme}
        />
        <main className="pv-shell__content">
          {/* The cap lives on this wrapper rather than on the scroll container, so the scrollbar
              stays at the window edge — and rather than on the children, so a `position: fixed`
              overlay a page renders (the drag-and-drop scrim) isn't caught by it. */}
          <div className="pv-shell__container">
            {maintenanceMode && (
              <div className="pv-shell__maintenance-banner">
                <AttentionBanner tone="warning">
                  PineVault is in maintenance mode. Browsing and downloading still work, but nothing can be
                  uploaded, copied or deleted right now.
                </AttentionBanner>
              </div>
            )}
            {children}
          </div>
        </main>
      </div>

      {canUpload && (
        <button type="button" className="pv-fab" onClick={onUploadClick} aria-label="Upload files">
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
            <path d="M11 4.5v13M4.5 11h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      )}

      <UploadTray
        items={upload.uploads}
        collapsed={upload.trayCollapsed}
        onToggleCollapse={() => upload.setTrayCollapsed((v) => !v)}
        onDismiss={upload.dismissTray}
        onPause={upload.onPause}
        onResume={upload.onResume}
        onCancel={upload.onCancel}
        onRetry={upload.onRetry}
        onReplace={upload.onReplace}
        onKeepBoth={upload.onKeepBoth}
        onPauseAll={upload.onPauseAll}
        onResumeAll={upload.onResumeAll}
        onCancelAll={upload.onCancelAll}
        onRetryAllFailed={upload.onRetryAllFailed}
      />

      <ActivityPanel
        open={upload.activityPanelOpen}
        onClose={upload.closeActivityPanel}
        entries={upload.activityEntries}
        onRetry={upload.onRetry}
      />

      <ToastStack toasts={upload.toasts} onDismiss={upload.dismissToast} />
    </div>
  );
}
