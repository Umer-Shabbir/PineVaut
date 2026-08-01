import { Link, NavLink, useLocation } from 'react-router';
import { Logo } from '@/components/Logo';
import { SpaceSwitcher } from '@/components/SpaceSwitcher';
import { UserMenu } from '@/components/UserMenu';
import type { ResolvedTheme } from '@/types/preferences';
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
  spaces?: SidebarSpacesProps;
  theme: ResolvedTheme;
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

/* A pulse rather than a list or a clock: this is the screen for "what has been happening", and both of the
   obvious alternatives are taken — the clock is Recent and a list would read as another file view. */
const ActivityIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path
      d="M2.2 9.6h3l1.7-4.4 2.6 8 2-5.2 1.2 1.6h3.1"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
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

const SearchIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.3" />
    <path d="M11.5 11.5 15 15" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

const RecentIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <circle cx="9" cy="9" r="6.4" stroke="currentColor" strokeWidth="1.3" />
    <path d="M9 5.4V9l2.6 1.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const StarIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path
      d="M9 2.8l1.9 3.9 4.3.6-3.1 3 .8 4.3L9 12.5l-3.9 2.1.8-4.3-3.1-3 4.3-.6L9 2.8Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
);

const TrashIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d="M3.4 5.1h11.2M7 5.1V4a.9.9 0 0 1 .9-.9h2.2A.9.9 0 0 1 11 4v1.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <path d="M4.7 5.1 5.5 14a.9.9 0 0 0 .9.8h5.2a.9.9 0 0 0 .9-.8l.8-8.9" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

/* Deliberately not the cog `SettingsIcon` above: two entries can share a name in speech but not a glyph in a
   list, and the sliders read as "adjust how this looks" where a cog reads as "configure the system". */
const PreferencesIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d="M3 5.4h12M3 12.6h12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <circle cx="7" cy="5.4" r="1.9" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="11.6" cy="12.6" r="1.9" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

const LargeFilesIcon = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
    <path d="M3.4 13.6h2.8V8H3.4v5.6Zm4.2 0h2.8V4.4H7.6v9.2Zm4.2 0h2.8V10h-2.8v3.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

/**
 * The four ways of looking at the whole tree (DESIGN.md §4.8). `mode` is null for the search form itself,
 * which is the page's default — so the absence of the query parameter is what makes it the active one.
 */
const LENS_LINKS = [
  { mode: null, label: 'Search', icon: SearchIcon },
  { mode: 'recent', label: 'Recent', icon: RecentIcon },
  { mode: 'starred', label: 'Starred', icon: StarIcon },
  { mode: 'large', label: 'Large files', icon: LargeFilesIcon },
] as const;

function navClass({ isActive }: { isActive: boolean }) {
  return `pv-sidebar__link${isActive ? ' pv-sidebar__link--active' : ''}`;
}

export function Sidebar({
  role,
  displayName,
  email,
  spaces,
  theme,
  onToggleTheme,
  onLogOut,
  onNavigate,
}: SidebarProps) {
  const location = useLocation();
  const onSearch = location.pathname === '/search';
  const searchMode = new URLSearchParams(location.search).get('mode');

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

            {/* After the two things an admin *manages* and before the policy they occasionally adjust: this
                is where they come to find out what happened, which is a step you take after looking at the
                pool and before changing how it behaves (DESIGN.md §4.12). */}
            <NavLink to="/activity" onClick={onNavigate} className={navClass}>
              <ActivityIcon />
              <span>Activity</span>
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

        {/* The search and the lenses, under the spaces (DESIGN.md §4.8). They belong with Files rather than
            beside it: each is a different way of looking at the same tree, not a different part of the app —
            which is also why they carry no space of their own and reach across all of them.

            Plain `Link` with the active state worked out by hand, because these four share one pathname and
            differ only by query — `NavLink` matches on pathname, so all four would light up at once. */}
        {LENS_LINKS.map(({ mode, label, icon: Icon }) => (
          <Link
            key={label}
            to={mode ? `/search?mode=${mode}` : '/search'}
            onClick={onNavigate}
            className={navClass({ isActive: onSearch && (searchMode ?? null) === (mode ?? null) })}
          >
            <Icon />
            <span>{label}</span>
          </Link>
        ))}

        {/* Under Files and under the spaces, because that is where it belongs in the member's mental
            model: it is where their files go, not a separate part of the app (DESIGN.md §4.6). */}
        <NavLink to="/trash" onClick={onNavigate} className={navClass}>
          <TrashIcon />
          <span>Trash</span>
        </NavLink>

        {/* Last, and below everything that is about files, because that is what it is *for* — a screen you
            visit occasionally to shape the ones above it, which is the same argument that puts the admin's
            Settings last within its own group (DESIGN.md §4.10, §6.3).

            Everybody has this, admin included: it is one person's own view of their own files, where
            `/settings` above is household-wide policy. Two entries with two names rather than one that means
            different things to different people. */}
        <NavLink to="/preferences" onClick={onNavigate} className={navClass}>
          <PreferencesIcon />
          <span>Preferences</span>
        </NavLink>
      </nav>

      <div className="pv-sidebar__footer">
        <UserMenu
          displayName={displayName}
          email={email}
          role={role}
          theme={theme}
          onToggleTheme={onToggleTheme}
          onLogOut={onLogOut}
        />
      </div>
    </div>
  );
}
