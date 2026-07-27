import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/Button';
import { UserMenu } from '@/components/UserMenu';
import type { BreadcrumbItem } from '@/types/files';
import type { ThemeMode } from '@/lib/theme';
import './Topbar.css';

interface TopbarProps {
  breadcrumbItems: BreadcrumbItem[];
  onNavigateBreadcrumb: (id: string | null) => void;
  onMenuToggle: () => void;
  onUploadClick: () => void;
  activeUploadCount: number;
  hasUnseenFailure?: boolean;
  onActivityClick: () => void;
  displayName: string;
  email: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onLogOut: () => void;
}

export function Topbar({
  breadcrumbItems,
  onNavigateBreadcrumb,
  onMenuToggle,
  onUploadClick,
  activeUploadCount,
  hasUnseenFailure = false,
  onActivityClick,
  displayName,
  email,
  theme,
  onToggleTheme,
  onLogOut,
}: TopbarProps) {
  return (
    <header className="pv-topbar">
      <button
        type="button"
        className="pv-topbar__menu-toggle"
        onClick={onMenuToggle}
        aria-label="Open navigation"
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>

      <div className="pv-topbar__breadcrumb">
        <Breadcrumb items={breadcrumbItems} onNavigate={onNavigateBreadcrumb} />
      </div>

      <div className="pv-topbar__actions">
        <button
          type="button"
          className="pv-topbar__activity"
          onClick={onActivityClick}
          aria-label={
            hasUnseenFailure
              ? 'Activity — something needs your attention'
              : activeUploadCount > 0
                ? `${activeUploadCount} uploads in progress`
                : 'No activity in progress'
          }
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              d="M2.3 9.5h2.7l1.5-4.6L9.4 13l1.7-6.6 1.3 3.1h2.3"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {activeUploadCount > 0 && <span className="pv-topbar__activity-badge">{activeUploadCount}</span>}
          {hasUnseenFailure && <span className="pv-topbar__activity-error" aria-hidden="true" />}
        </button>

        <div className="pv-topbar__upload">
          <Button size="sm" onClick={onUploadClick}>
            Upload
          </Button>
        </div>

        <UserMenu
          displayName={displayName}
          email={email}
          theme={theme}
          onToggleTheme={onToggleTheme}
          onLogOut={onLogOut}
        />
      </div>
    </header>
  );
}
