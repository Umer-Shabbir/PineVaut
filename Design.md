# DESIGN.md

> What PineVault does for people, how it should feel, and why the key choices were made.
> Pairs with `ARCHITECTURE.md` (how it's built) and `AGENTS.md` (how to work on it).

---

## 1. Product summary

PineVault turns the separate Google Drive accounts of a household into one shared, redundant storage space — without giving anyone access to anyone else's files. One person (the admin) sets it up and links each member's Drive once. After that, every member just logs into a normal web app: they see their own files, upload and download through the browser, and never think about which physical Drive their data actually lives on.

The point is to make several modest free/paid Drives *feel* like one bigger, safer drive, run entirely on hardware and accounts the family already controls.

---

## 2. Users & roles

- **Admin** — sets up the system, links Google accounts into the pool, creates members, sets each member's quota, monitors account health and capacity. Typically the technical person in the household.
- **Member** — logs in, manages their own files within their quota. Cannot see other members' files or the admin's, cannot link/unlink accounts, cannot change quotas.

There are only a handful of people total. The UI should assume a trusted, cooperative group — but the *data isolation* between members must still be technically enforced, not just hidden in the UI.

---

## 3. Core concepts (shared vocabulary)

- **Pool** — the combined capacity of all linked Google accounts.
- **Linked account** — one Google Drive contributing storage to the pool. Contributed once via OAuth consent.
- **Node** — an entry in a member's virtual file tree: a file or a folder.
- **Quota** — how much of the shared pool a given member is allowed to use. Set by the admin. The pool total can be over- or under-allocated at the admin's discretion.
- **Space** — a member's own named subdivision of their quota, e.g. "Photos", "Backups". Every file and folder lives in exactly one space, and a space belongs to exactly one member. Created and named by the member, never by the admin. See §4.5.

> A space is *not* a disk, a drive, or a partition of the pool. It says nothing about which Google account holds anything — that stays invisible plumbing (§5). It is a member-side organising device on top of their own quota, which is why the admin has no view of anyone's spaces: the admin sets the total, the member decides how to divide it.

---

## 4. Key user flows

### 4.1 First-run / admin setup
1. Admin logs in. *(This step originally read "Admin creates their account (first user becomes admin)" — superseded by §8: the admin account is seeded from the environment by `pnpm db:seed` before anyone opens the app, and there is no first-user-is-admin promotion. Corrected in place 2026-07-27 so the flow doesn't describe a step that cannot happen.)*
2. Admin links the first Google account(s) — completes Google OAuth with Drive scopes + offline access.
3. Admin sees pool capacity appear.

### 4.2 Adding an account to the pool (admin-only)
Adding a Google Drive to the pool is done **entirely from the admin interface**. Members never see or perform this — there is no account-linking screen in the member app.
1. Admin opens the admin panel and starts "add account to pool" for a given Drive.
2. The one-time Google OAuth consent for that Drive is completed at Google's own consent screen by the account's owner (the admin for their own Drives; a member sitting with the admin during setup for the member's Drive). This is the only moment Google's screen is involved.
3. The account's capacity joins the pool.
4. From then on, the member (if it was their Drive) just logs into the app and manages their files. The member does nothing to link, re-link, or manage the account.

> Design note: keeping linking admin-only — and members managing only their own files, never accounts — is deliberate. It keeps the security model clean and puts all pool/capacity management in one trusted place.

### 4.3 Everyday: browse / upload / download
- **Browse** — member sees their own file tree only, inside one space at a time (§4.5). Folders, sizes, quota usage bar.
- **Upload** — drag-and-drop; resumable so large files survive flaky connections. Both limits are checked before a single byte is accepted — the member's quota and, if the target space has one, its own allowance; the refusal names which of the two ran out. The actual processing runs in the background with a progress indicator, and is visibly a *different* phase from the transfer (nothing is moving, so there is no percentage).
- **Download** — click a file; it's authorized, reassembled from its chunks, decrypted and streamed back.

### 4.4 Admin: manage members & capacity
- Create member logins and set each member's quota (this is separate from adding Drives to the pool — see §4.2).
- See all members, their quotas, and usage.
- See each linked account's health (active / token-expired / errored) and free space.
- Add or remove accounts from the pool (admin-only, §4.2), and get warned when an account nears full or a token needs re-consent.
- The admin does **not** manage anyone's spaces (§4.5). Dividing an allowance is the member's business; the admin only decides how big the allowance is.

### 4.5 Member: organising with spaces

Folders alone don't answer "how much of my allowance is my photo archive allowed to eat before it starts crowding out everything else". Spaces do.

1. Every member starts with one space, named "Personal", with no limit of its own — which behaves exactly as if spaces didn't exist. A member who never opens this feature never notices it.
2. A member can create more spaces and give each a name.
3. A space can optionally be given a **fixed amount set aside for it**. Uploads into that space stop at that amount even when the member's overall allowance still has room. A space with no such amount is bounded only by the overall allowance.
4. The amounts set aside across a member's spaces may not add up to more than their quota — a limit that promises room the admin never granted isn't a limit. The member is told how much is still unclaimed as they type.
5. Files and folders move between spaces the same way they move between folders. A folder carries its whole contents with it, and the destination's limit is checked first.
6. **A space can only be deleted once it's empty**, and a member can't delete their last one. Deleting a space never deletes files — that has to be a separate, deliberate act (§5 "safe by default"). Whatever was set aside for a deleted space returns to the member's unclaimed allowance.

If the admin later lowers a member's quota below what their spaces already promise, nothing breaks and nothing is deleted: uploads keep being checked against both limits, so the member simply meets the real one sooner. This is the same warn-don't-block posture the admin's own over-allocation of the pool already takes (§4.4).

---

## 5. UX principles

- **Feels like a normal drive.** Members shouldn't need to understand pooling, chunks, or redundancy. Those are invisible plumbing.
- **Honest about being cloud-backed.** Don't imply local-disk speed. Long operations show progress; nothing appears to "hang."
- **Quota is visible, not punitive.** A clear usage bar; graceful, explained rejections when over quota — never a silent failure.
- **Admin surfaces are diagnostic.** The admin view is about *health and capacity*, so problems (expired token, account near full, failed replication) are obvious and actionable.
- **Safe by default.** Destructive actions (delete, unlink an account) confirm and explain consequences — especially unlinking, which affects redundancy.
- **PWA later, not now** — *and "later" arrived on 2026-07-27, once everything else shipped.* The principle held: a solid responsive web app first, then installability, an offline shell and queued uploads on top of it. Built as described in `ARCHITECTURE.md` §2, which also records why the offline caching lives in app code rather than in the service worker — on a browser a household shares, a cache that outlives the session is a way for one member to see another's file names.

---

## 6. Frontend design system

This is the **frontend** design system — it governs the look and feel of the React web app only. It does not describe the backend. The agent building `frontend/` follows this; nothing here implies shared code with `backend/`.

### 6.1 Personality
PineVault should feel **calm, trustworthy, and utilitarian** — it's a vault for the family's files, not a flashy consumer app. Quiet surfaces, generous whitespace, one restrained accent colour, and clear status. Function over decoration. Nothing should feel risky or noisy; the user should feel their files are in safe, orderly hands.

### 6.2 Design tokens

*This section previously described an earlier palette (`--bg #F7F8F6`, `--accent #2F6B4F`, flat neutrals, 6px radii, a 1rem body). `Screens.md`'s preamble superseded it while the sixteen screen prompts were being written and asked for this file to be updated once signed off. **Signed off and updated 2026-07-27** — what follows is the palette that actually ships, transcribed from `frontend/src/styles/tokens.css`, which remains the machine-readable source of truth. The identity is unchanged (pine green, calm, utilitarian); the execution is deeper and cleaner, with layered neutrals, softer radii, a 14px body appropriate to a dense tool, and tabular numerals so figures line up.*

Implemented as CSS custom properties defined once at the root, with a light set and a dark set. Components reference tokens, never raw hex or px values (§6.7). Dark mode is selected two ways — `:root[data-theme='dark']` for an explicit choice and `@media (prefers-color-scheme: dark)` for the system default — and both carry the same values.

**Colour — light**
- Surfaces: `--bg #F8FAF9` · `--surface #FFFFFF` · `--raised #F1F4F2` · `--sunken #EDF0EE`
- Text: `--text #0F1A15` · `--text-secondary #4A5A52` · `--text-muted #78877F`
- Lines: `--border #E3E8E5` · `--border-strong #CBD3CE`
- Accent: `--accent #0E7350` · `--accent-hover #0A5C40` · `--accent-pressed #084832` · `--accent-tint #E6F2EC` · `--accent-tint-border #BFDCCD`
- Semantic, each with a `--*-tint` background: `--success #0E7350` / `#E6F2EC` · `--warning #9A6410` / `#FCF3E4` · `--danger #B42318` / `#FDECEA` · `--info #1B5FA8` / `#E8F0F9`

**Colour — dark** (designed, not inverted)
- Surfaces: `--bg #0B0F0D` · `--surface #121815` · `--raised #1A211D` · `--sunken #0E1411`
- Text: `--text #E9EFEA` · `--text-secondary #A8B5AD` · `--text-muted #7C8A82`
- Lines: `--border #232C27` · `--border-strong #333E37`
- Accent: `--accent #4FC48D` · `--accent-hover #6BD3A2` · `--accent-pressed #38A873` · `--accent-tint #12291F` · `--accent-tint-border #1E4433`
- Semantic: `--success #4FC48D` / `#12291F` · `--warning #E0A94A` / `#2A2113` · `--danger #F97066` / `#2A1614` · `--info #6BA6E8` / `#12212F`

Every colour must meet AA contrast in both modes; dark mode is a first-class requirement, not an afterthought.

**Typography**
- Font: Inter, with the system stack behind it (`--font-sans`). `--font-mono` is used for credentials only — a temporary password, never an id.
- Scale: `--text-xs 12px`, `--text-sm 13px`, `--text-base 14px`, `--text-md 16px`, `--text-lg 20px`, `--text-xl 24px`, `--text-2xl 30px` (declared in rem). **Body is 14px**, because this is a dense working tool rather than a marketing page.
- Weights: 400 / 500 / 600 only. Line-height `--leading-body 1.55`, `--leading-heading 1.2`.
- **Tabular lining numerals** are on globally (`font-variant-numeric` on `body`), so every size, percentage and date lines up in a column.
- Sentence case for all UI labels — no Title Case, no ALL CAPS.

**Spacing** — 4px scale: `--space-1 4`, `-2 8`, `-3 12`, `-4 16`, `-6 24`, `-8 32`, `-12 48`, `-16 64`. Compose only from these steps. (The token is named for its pixel value ÷ 4, so there is no `--space-5`.)

**Radius** — `--radius-control 8px` (inputs, buttons) · `--radius-card 12px` · `--radius-overlay 16px` · `--radius-full` (pills, avatars).

**Elevation** — cards are defined by a 1px border, never a shadow. Shadow belongs only to things that float: `--shadow-sm`, `--shadow-md`, `--shadow-lg` (overlays).

**Focus** — `--focus-ring`: a 2px accent ring at 2px offset over a 3px accent-at-20% halo, on every interactive element, in both modes.

**Motion** — `--duration-fast 150ms` / `--duration-standard 200ms` on `--ease-standard` (`cubic-bezier(.2,0,0,1)`). Nothing decorative. `prefers-reduced-motion` collapses animation and transition durations globally.

### 6.3 Layout
- **App shell:** a left sidebar (navigation: Files, and for admins Members / Accounts / Health) plus a main content area with a top bar (breadcrumb + user menu + upload button).
- **Responsive breakpoints:** `sm 640`, `md 768`, `lg 1024`, `xl 1280`. Below `md` the sidebar collapses to a bottom nav or a hamburger drawer; the file list switches from a table to stacked rows. Mobile-friendly from day one (it becomes a PWA later).
- **Content width:** cap main content around 1100px on large screens; don't let file tables stretch edge-to-edge.

### 6.4 Core components
Build these as the shared component vocabulary (all in `frontend/src/components/`):
- **Buttons** — primary (accent fill), secondary (bordered), ghost (text only), and destructive (danger). One primary action per view.
- **Inputs** — text, password, select, with clear focus ring (`--accent`), inline validation messages, and disabled states.
- **File row / grid item** — name, type icon, size, modified date; row actions (download, rename, move, delete) revealed on hover/tap. Table on desktop, cards on mobile.
- **Breadcrumb** — folder path navigation in the top bar.
- **Quota bar** — a labelled progress bar showing used vs allowed; turns `--warning` near the limit and `--danger` at/over it, always with a text value (never colour alone).
- **Space switcher** — the member's spaces (§4.5) listed in the sidebar under Files, each with its own usage figure and, where an amount has been set aside, a slim bar against it. Selecting one re-roots the browser and the breadcrumb. Row actions (edit, delete) follow the file row's idiom: revealed on hover, permanently visible on touch.
- **Space dialog** — create or edit one space: a name, and an opt-in "set aside a fixed amount" with the amount+unit pair the allowance editor already uses. States the consequence live — how much of the allowance is still unclaimed — rather than only on submit.
- **Upload widget** — drag-and-drop zone plus per-file progress rows (resumable uploads); shows queued/uploading/processing/done/error states.
- **Status pill** — small badge for account/token health (active, token-expired, error) using semantic soft tints.
- **Modal / confirmation dialog** — for destructive actions; states the consequence (e.g. unlinking reduces redundancy) before confirming.
- **Toast** — transient success/error notifications, non-blocking.
- **Empty state** — friendly illustration/text for empty folders, no members yet, no accounts linked.
- **Skeleton/loading** — skeleton rows for lists while fetching; never a blank flash or a spinner-only screen for long operations.

### 6.5 States & feedback
Every data view must handle four states explicitly: **loading** (skeletons), **empty** (guidance on what to do next), **error** (plain-language message + retry, never a raw stack trace), and **over-quota / degraded** (clear, non-alarming explanation). Long-running work (uploads, processing) always shows progress — nothing appears to hang. Errors surfaced to the user must never leak internals or secrets (mirrors `AGENTS.md` §2 #5).

### 6.6 Accessibility
- All interactive elements are keyboard-reachable with a visible focus ring.
- Colour is never the only signal — pair it with text or an icon (especially the quota bar and status pills).
- Meet WCAG AA contrast in both light and dark modes.
- Proper labels/`aria` on icon-only buttons; respect `prefers-reduced-motion`.

### 6.7 Rules for the agent
- Reference tokens (§6.2), never hard-coded colours, fonts, or spacing values.
- Reuse the components in §6.4; don't reinvent a button or input per page.
- Support light and dark mode for anything you add.
- This system lives only in `frontend/` and shares nothing with `backend/` (golden rule §2 #10).

---

## 7. Open questions

**None open.** The two that stood here — whether `/signup` should stay public, and what a self-signed-up member's allowance should be — were both resolved on 2026-07-27 and are recorded in §8 with their reasoning.

Keep this section as the place unresolved product decisions live. `AGENTS.md` §11 is the rule that matters: if a task depends on something nobody has decided, it belongs here and gets asked, not guessed.

---

## 8. Resolved decisions

- **First admin bootstrap — the first admin is seeded from the environment.** The open question was how the *very first* admin comes into being, given §4.1 said "first user becomes admin" while the app also ships a public `/signup` page. Resolved: the admin's credentials live in the environment (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, optional `ADMIN_QUOTA_BYTES`) and `pnpm db:seed` in `backend/` creates the account. There is **no** first-user-is-admin promotion — every self-signup becomes a `member`, so being first to register grants nothing, and no promotion endpoint exists to be abused. The seed is safe to re-run: it re-confirms the admin role and never overwrites an existing password (use the admin UI to reset one). See `ARCHITECTURE.md` §5 "First admin".

  This supersedes §4.1 step 1 ("Admin creates their account — first user becomes admin"): the admin account already exists by the time anyone opens the app, so step 1 is really "the admin logs in". Everything from step 2 onward is unchanged.

- **`/signup` stays public** (decided 2026-07-27). The question was whether to close it, gate it behind an invite, or keep it — since neither documented flow uses it: the admin is seeded from the environment (above) and members are created by the admin from Screen 13 (§4.4). Resolved: **keep it, and treat it as a real, supported way in** rather than a leftover. It costs nothing to keep, it gives a household a self-service route that doesn't require the admin to be at a keyboard, and closing it would leave a dead `/signup` link on the login screen or a route to maintain as a 404. What it does *not* do is grant anything: a self-signup is always a `member` (`admin({ defaultRole: 'member' })`), there is no promotion path and no promotion endpoint, so being able to register is not a way to become an admin.

  Two consequences worth stating, because they are what "supported" has to mean. The allowance below stops being a placeholder. And `Screens.md` Screen 1 had to be reconciled — it described this page as a first-run admin bootstrap, which cannot happen under the seeded-admin decision.

- **A self-signed-up member starts with 5 GiB** (`DEFAULT_MEMBER_QUOTA_BYTES`, `backend/src/auth/index.ts`; decided 2026-07-27). Previously the same number, but flagged as a placeholder because the path it governs was unspecified. Now a chosen value: enough for someone to actually use the vault — upload, browse, download — without the admin having to grant anything first, which is the whole point of leaving signup open. The admin can change it at any time from Screen 13 or 14, and an allowance is a promise rather than a reservation (§4.4 permits the household to over-promise the pool's real capacity), so this number commits no storage on its own.