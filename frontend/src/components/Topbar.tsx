import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/Button';
import { IconButton } from '@/components/IconButton';
import type { BreadcrumbItem } from '@/types/files';
import type { ResolvedTheme } from '@/types/preferences';
import './Topbar.css';

interface TopbarProps {
  breadcrumbItems: BreadcrumbItem[];
  onNavigateBreadcrumb: (id: string | null) => void;
  onMenuToggle: () => void;
  onUploadClick: () => void;
  /**
   * False for a member an admin has made read-only (Design.md §4.12). The button is **absent** rather than
   * disabled: a disabled primary action invites the member to work out what they did wrong, where its absence
   * plus the notice on the page says the thing that is actually true. The server refuses uploads regardless.
   */
  canUpload?: boolean;
  activeUploadCount: number;
  hasUnseenFailure?: boolean;
  onActivityClick: () => void;
  theme: ResolvedTheme;
  onToggleTheme: () => void;
}

function MoonIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M15 10.6A6.6 6.6 0 0 1 7.4 3a6.7 6.7 0 1 0 7.6 7.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="3.3" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M9 1.8v1.7M9 14.5v1.7M16.2 9h-1.7M3.5 9H1.8m11.6-4.4-1.2 1.2m-6.4 6.4-1.2 1.2m0-8.8 1.2 1.2m6.4 6.4 1.2 1.2"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * The bar above the content: where you are, what is running, and the two controls that belong to
 * every screen rather than to any one of them.
 *
 * The account menu is no longer here — it is the identity block at the foot of the sidebar
 * (UserMenu.tsx). The theme toggle came the other way, out of that menu and onto the bar, because
 * it is a control people flick rather than a setting they visit, and two clicks was one too many.
 */
export function Topbar({
  breadcrumbItems,
  onNavigateBreadcrumb,
  onMenuToggle,
  onUploadClick,
  canUpload = true,
  activeUploadCount,
  hasUnseenFailure = false,
  onActivityClick,
  theme,
  onToggleTheme,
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

        <IconButton
          size="sm"
          variant="bare"
          label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          icon={theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          onClick={onToggleTheme}
        />

        {canUpload && (
          <div className="pv-topbar__upload">
            <Button size="sm" onClick={onUploadClick}>
              Upload
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}
