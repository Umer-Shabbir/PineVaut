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
- **Browse** — member sees their own file tree only, inside one space at a time (§4.5). Folders, sizes, quota usage bar. **And, since 2026-07-28, across all of it at once**: search and three lenses over the whole tree (§4.8), because a browser that can only show one folder cannot answer "where did I put that" or "what is filling my allowance".
- **Upload** — drag-and-drop, files or **whole folders** (§4.7); resumable so large files survive flaky connections. Both limits are checked before a single byte is accepted — the member's quota and, if the target space has one, its own allowance; the refusal names which of the two ran out. The actual processing runs in the background with a progress indicator, and is visibly a *different* phase from the transfer (nothing is moving, so there is no percentage). A name already taken is a question with two answers rather than a refusal (§4.7).
- **Download** — click a file; it's authorized, reassembled from its chunks, decrypted and streamed back. A **folder** comes back as one archive, assembled as it is sent (§4.7). Clicking the *name* of something the app can render opens it in place instead (§4.8) — downloading is what you do with a file you want on your own disk, which is not always the question.

### 4.4 Admin: manage members & capacity
- Create member logins and set each member's quota (this is separate from adding Drives to the pool — see §4.2).
- See all members, their quotas, and usage.
- See each linked account's health (active / token-expired / errored) and free space.
- Add or remove accounts from the pool (admin-only, §4.2), and get warned when an account nears full or a token needs re-consent.
- The admin does **not** manage anyone's spaces (§4.5). Dividing an allowance is the member's business; the admin only decides how big the allowance is.
- **Set household-wide policy** (§4.6, `ARCHITECTURE.md` §11) — redundancy, upload behaviour, what a new member starts with, sign-in limits, how long the trash keeps things. Distinct from the per-member settings above: these apply to everyone, and there is one place for them.
- **See whether the background upkeep is actually running** (§4.6, `ARCHITECTURE.md` §8), and what it last did. This is the least glamorous item on the list and the one that most needed adding: the upkeep is what rebuilds a lost copy and notices a lapsed Drive permission, it depends on an external scheduler the household has to set up, and until 2026-07-28 nothing in the product could tell a pool repairing itself from one that had quietly stopped. "Admin surfaces are diagnostic" (§5) has to include *is this diagnosis current*.
- **Make it run now**, per task or all of it (§4.7). Seeing that something has not happened for six hours and having no way to make it happen is half a control. It is also how an admin finds out whether they wired the scheduler up correctly, instead of waiting to see.
- **Hold the proof rather than the promise** (§4.7) — download the file that makes the vault recoverable if the app's own database is ever lost, and press one button to prove the whole recovery path still works on the real Drives. Both are new on 2026-07-28, and both replace an instruction to a human with something the product does.

### 4.5 Member: organising with spaces

Folders alone don't answer "how much of my allowance is my photo archive allowed to eat before it starts crowding out everything else". Spaces do.

1. Every member starts with one space, named "Personal", with no limit of its own — which behaves exactly as if spaces didn't exist. A member who never opens this feature never notices it.
2. A member can create more spaces and give each a name.
3. A space can optionally be given a **fixed amount set aside for it**. Uploads into that space stop at that amount even when the member's overall allowance still has room. A space with no such amount is bounded only by the overall allowance.
4. The amounts set aside across a member's spaces may not add up to more than their quota — a limit that promises room the admin never granted isn't a limit. The member is told how much is still unclaimed as they type.
5. Files and folders move between spaces the same way they move between folders. A folder carries its whole contents with it, and the destination's limit is checked first.
6. **A space can only be deleted once it's empty**, and a member can't delete their last one. Deleting a space never deletes files — that has to be a separate, deliberate act (§5 "safe by default"). Whatever was set aside for a deleted space returns to the member's unclaimed allowance.

If the admin later lowers a member's quota below what their spaces already promise, nothing breaks and nothing is deleted: uploads keep being checked against both limits, so the member simply meets the real one sooner. This is the same warn-don't-block posture the admin's own over-allocation of the pool already takes (§4.4).

### 4.6 Changing your mind — Trash, Replace, and the settings that govern them

*Added 2026-07-28, against a plain observation: nothing in this system was recoverable from a mistake.* Delete was immediate and queued the copies for removal from Drive before the request even answered (`ARCHITECTURE.md` §3). Re-uploading a file under a name that already existed was refused outright, so "update this file" meant delete-then-upload — the destructive act first, with nothing to undo it. §5 already asked destructive actions to confirm and explain, and they did; but a confirmation dialog is not the same promise as being able to change your mind, and this is an app whose entire purpose is keeping a household's files.

**Delete means trash.** A deleted file or folder waits, restorable, until its time is up.

1. Deleting is unchanged as an action — same button, same place, same confirmation. What changes is that it can be undone.
2. A folder goes down with everything in it, and comes back the same way. The trash lists **one entry per delete**, not one per file: a folder deleted with fifty files in it is one thing the member did and one thing they can undo.
3. **Deleted files keep using the allowance**, and the Trash screen says so with the figure. They are still on the pooled Drives — showing space back that isn't back would be a lie, and it would make a restore something that can be *refused* for lack of room, which stops trash being a reliable undo. Emptying the trash gives the space back immediately; otherwise it returns when each item's time is up.
4. Restoring puts it back exactly where it was, and is refused rather than improvised in the two cases where "where it was" no longer exists: the folder it lived in is itself in the trash (restore that instead — this comes back with it), or something has taken its name since. Both refusals say what to do.
5. **Deleting for good** is the second, separate act, reachable only from the Trash. It is the only irreversible one, and the only one that frees pool space.
6. How long an item waits is the admin's to set (below). The Trash states the date, not a countdown: this is the last moment a decision can be made, and it should be a date.

**Replace.** Uploading a file over one of the same name is almost always an update, so that is what it offers: one action, with the previous contents still recoverable. Refusing is still the default; Replace only ever happens because the member pressed the button. A **folder** in the way gets no such offer, because replacing it would mean trashing everything inside it to make room for one file, which is not what anybody dragging a file means.

*Where the previous file goes changed later the same day (§4.7).* It shipped as "moves to the trash", and that was recoverable but slightly wrong — the old copy left the folder, landed in the screen a member visits to delete things, and expired on the trash's clock rather than when a newer version replaced it, so an edit looked like a deletion. It now becomes a **version** of the new file, attached to it. Setting the version count to zero restores this paragraph's original behaviour exactly, for a household that would rather have one clock than two.

*One honest consequence, accepted deliberately.* Because the replaced file keeps counting until it is purged — as a version or in the trash — replacing a large file can leave a member briefly over their allowance. The alternative is refusing an update that will obviously fit, and telling them to free space that the very act they are performing is about to stop using. §4.4 already permits over-allocation elsewhere; the same warn-don't-block posture applies. *(§4.7 fixed the half of this that was aspirational: the arithmetic now charges only the growth, so an update that genuinely fits is no longer refused.)*

**Settings — the admin surface this product did not have.** Every tunable in the system was an environment variable or a constant in a source file, and the admin's only levers were per-member quota and the four account actions. That was the largest "more control" gap in the product. There is now an admin Settings screen (`ARCHITECTURE.md` §11) covering how many copies a file gets, how large a piece is, how long an unfinished upload holds a quota, what a new member starts with, how hard the app retries Google, how fast a password can be guessed at, how long the trash keeps things, how long the background upkeep may go quiet before the Overview complains, and — added with §4.7 and §4.8 — how many earlier versions of a file are kept and how large a file may be before it downloads instead of opening in the app.

Three things shape it as a *product* surface rather than a config dump. Each field says what moving it **does**, in one sentence, in the same plain language as everything else here (§6.5) — a number with no consequence attached is not a control, it is a trap. Each saves on its own rather than behind one form-wide Save, because these are independent policies and a single button over eight of them makes changing the redundancy guarantee feel like the same act as changing the trash window. And the one setting that could break the promise the whole pool rests on — dropping below two copies — is simply not offered; the rest are bounded to ranges that cannot take the pool down.

It also carries the maintenance report, and that pairing is deliberate: the settings about the background upkeep sit beside the only screen that shows whether it is happening.

### 4.7 Being able to get it back — recovery, proof, and one number that protects a Drive

*Added 2026-07-28.* §4.6 made a mistake undoable. This is the same instinct applied one level down: to the things that would be lost if the app itself, rather than a member's click, went wrong. All four items were previously **instructions to a human in a document**, which is the weakest form a safeguard can take.

**Invitations instead of a spoken password.** Adding a member used to end with the app showing a temporary password and the admin reading it out. Everything around that existed to limit the damage — the member had to change it on first use, every other route refused them until they did — and none of it addressed the actual problem, which is that a password said out loud is overheard, written on a note, or forwarded by whoever was asked to pass it on, and works from anywhere until somebody uses it. The handover is now a **single-use link** the admin copies and sends by whatever channel the family already uses. Opening it lets that person choose their own password, once. Sending a new one cancels the old, which is what makes "I sent it to the wrong person" a thing you can fix. Resetting a forgotten password is the same act, and the member's old password stops working the moment the admin presses it rather than when the link is opened.

**A recovery file.** The files on the pooled Drives are encrypted, and the only record of how to read them back is this app's own database. Losing that database loses every file *even if the master key is safe* — a fact `ARCHITECTURE.md` had stated and nothing in the product had acted on. The admin can now download one sealed file that holds what a rebuild needs, and the screen says what is at stake in the numbers they recognise: how many files, how many pieces, how many copies. Keep it with the master key, because either one alone is useless. It can also be kept on the pooled Drives themselves, and that is deliberately **off** until an admin turns it on: it would make the vault rebuildable from the Drives and the key alone, which is the good half, and it would also make the key plus one Drive enough to read everything, which is the cost. That is a household's decision to make knowingly rather than a default to inherit.

**A restore drill.** "Test restore before trusting anything irreplaceable" has been in the docs since the beginning, and what satisfied it was a procedure somebody ran once. One button now does the whole thing on the real Drives, with a file the app makes for the purpose: store it, destroy one of its copies at Google, check the loss is noticed and rebuilt, read it back byte for byte, clean up. None of the household's files are involved. It says which step failed if one did — including "this pool currently has nowhere to rebuild a lost copy", which is not the drill failing but the drill working.

**Headroom on each Drive.** A pooled Drive is usually somebody's own, with their photos and documents already on it, and PineVault would happily fill it to the last byte — at which point their Google account stops working. One number now says how much to leave alone on every Drive. It starts at zero, because that is what the app did before, and turning it on is a sentence an admin can act on rather than a surprise.

*One honest note about the last two, in the spirit of §4.6's.* The drill spends a little of each Drive's bandwidth, and the reserve reduces the pool's usable capacity by however much is set aside. Both are visible costs paid for something that only matters on the worst day, which is the same trade the second copy of every file already makes.

### 4.7 Saying what you meant — versions, keep both, folders, and a retry that works

*Added 2026-07-28.* §4.6 made a mistake undoable. This is the same instinct applied to the ordinary business of putting files in and getting them back, where the app kept making a member do two things to express one intention.

**Replace keeps the previous file as a version of the new one.** §4.6 shipped Replace by sending the old file to the trash, which was recoverable and still slightly wrong: the previous copy *left the folder*, landed in the screen a member visits to delete things, and disappeared on the trash's clock rather than when a newer version replaced it. So "I edited this document" produced something that looked like a deletion. Now the file stays where it is and the last few of what it used to be stay attached to it, reachable from the file's own row.

1. Restoring a version puts it back as the current file and keeps today's as a version, so looking through history can never destroy anything and needs no confirmation (§5, "a confirmation should be proportionate").
2. A version can be **downloaded without restoring it** — the common reason to open history is to check, not to revert.
3. **Versions use the allowance**, for exactly the reason trashed files do (§4.6): they are really stored on the pooled Drives, and a usage bar that said otherwise would be lying. How many are kept is the admin's to set; the oldest beyond that is removed for good when a new one is made, which is the one place a version costs anything.
4. Setting it to **zero restores §4.6's behaviour exactly** — Replace sends the previous file to the trash. A household that would rather have one clock than two can have that.
5. A replace is now measured against the allowance as the **difference**, not the whole file. §4.6 already said an obvious update must not be refused with instructions to free space that the very act is about to stop using; that was not actually true, because the old copy keeps counting either way, so replacing a 3 GB file inside a 5 GB allowance was refused for needing 6 GB. Only the growth is charged now.

**Keep both.** Replace was the only answer to a name clash, which made a second, equally common intention unreachable: *this is a different file that happens to share a name.* Expressing it meant renaming the file on disk first. It is now a button beside Replace, and the row says what each one does — the new file lands next to the old one with a number added to its name. Neither is destructive, which is why both can be one click. A **folder** in the way still gets neither: replacing it would trash everything inside it, and keeping both would put a file and a folder of one name in one place.

**A retry that isn't fighting the thing it's retrying.** A failed upload deliberately leaves a marker behind so the member can find out and try again (§4.3, `ARCHITECTURE.md` §3) — and that marker also held the *name*, so the retry collided with it and was refused. The one button the row existed to offer was the one button that could not work. A failed upload holds nothing by construction, so a retry now takes its name back, and the row can also simply be removed: retry alone is half an answer for somebody who has decided not to.

**A whole folder at once, in both directions.** Uploading meant selecting files, one flat list at a time, and rebuilding the folder structure by hand afterwards. Dropping or choosing a folder now creates the tree as it goes. Downloading had the mirror problem — a folder could only be fetched one file at a time — and is now a single archive, assembled as it is sent so a folder larger than the server's memory is not a problem.

**Explicit control over a batch.** The upload tray could pause, resume, cancel and retry one row at a time, which for a folder of two hundred photos was two hundred clicks. Pause all, Resume all, Cancel all and Retry all failed sit in the tray, and each appears only when it would do something — a Pause all that pauses nothing is worse than no button, because it teaches a member that the controls are decorative.

### 4.8 Finding things — search, lenses, preview, and copy

*Added 2026-07-28.* The file browser could only ever show one folder, filtered by name within it. A household that has been using the vault for a year has no way to answer "where did I put that", and no way to see what is filling their allowance.

**Search across everything you own.** Part of a name, a kind, a size band, a date range, one space or all of them. Each result says the folder it lives in, because a global search that only gave names would be unusable — two files called `IMG_0431.jpg` would be indistinguishable — and it offers the two things somebody wants next: open it, or go to where it lives.

> *Worth recording as a constraint rather than a feature:* this is only possible because the server can read file names and sizes (`ARCHITECTURE.md` §6, Model 2). §6 lists "no server-side previews/search" among Model 3's costs, and search and preview are the two things that sentence turns out to mean. Choosing Model 3 later means deleting them or rebuilding them in the browser.

**Three lenses on the same tree.** Recent, Starred and Large files — the same query with different defaults, not new storage. Starred is the only one that needed anything new: a member marks a file or a folder, and it is a mark rather than a place, so nothing moves. Large files exists for one question in particular — "what is using my allowance" — which a per-folder browser cannot answer at all.

**Preview.** Clicking a file name opens images, PDFs, text and markdown in the app rather than downloading them. A preview is a whole download plus a decrypt, so files past a size the admin sets offer the download instead — and a kind the app will not render inline is offered as a download too, rather than opening an empty box. Stepping through a folder with the arrow keys works, because "find the right photo" is the reason previews exist.

**Copy.** Move existed; copy did not, so duplicating anything meant downloading it and uploading it again. It is now one action — and it is honest about its cost, because *a copy really does store the bytes twice*. That is a consequence of how the vault encrypts things rather than a choice about copying (`ARCHITECTURE.md` §3 "Copy"), and the toast says the copy is on its way rather than done, because it is queued like an upload.

### 4.9 Your own account

*Added 2026-07-28.* A member could change nothing about themselves. Changing a password meant asking the admin to *reset* it, which issues a new invite link and ends every session they had — an extremely heavy answer to "I'd like a new password". A display name could not be changed at all. And there was no way to see where you were signed in, or to end a session on a phone you no longer own.

1. **Change your own password**, with your current one, from your own account screen. It signs you out everywhere else, because the old one may have been seen.
2. **Change your display name.** The email stays fixed and the screen says why: it is how you sign in, and changing it needs a verification email this app cannot send (§8's decision about invites rests on the same limitation).
3. **See where you're signed in** — device, address, when — and sign out one, or everywhere but here. Signing out everywhere else asks first, because it affects devices the member isn't holding, but not with the danger-tinted dialog: nothing is destroyed and the remedy is to sign in again (§5).

> The admin's view of members is untouched by all of this. These are the member's own three things, scoped to whoever is asking, and deliberately not built on any endpoint that takes somebody else's id — `ARCHITECTURE.md` §5 closed that whole surface, and reopening a piece of it to serve a member-facing feature would undo the audit that closed it.

---

## 5. UX principles

- **Feels like a normal drive.** Members shouldn't need to understand pooling, chunks, or redundancy. Those are invisible plumbing.
- **Honest about being cloud-backed.** Don't imply local-disk speed. Long operations show progress; nothing appears to "hang."
- **Quota is visible, not punitive.** A clear usage bar; graceful, explained rejections when over quota — never a silent failure.
- **Admin surfaces are diagnostic.** The admin view is about *health and capacity*, so problems (expired token, account near full, failed replication) are obvious and actionable.
- **Safe by default.** Destructive actions (delete, unlink an account) confirm and explain consequences — especially unlinking, which affects redundancy. *Strengthened 2026-07-28:* confirming is not enough on its own. Deleting a file is now reversible (§4.6) — a confirmation asks you to be sure, where a trash lets you be wrong, and only one of those survives a mis-click. *And extended the same day to the things a member cannot undo for themselves* (§4.7): the database has a recovery file, the recovery path has a drill, and a pooled Drive has headroom its owner keeps.
- **A confirmation should be proportionate.** The restore drill asks before it runs, because it touches the real Drives, and it deliberately does **not** use the danger-tinted dialog with the red button that deleting uses: it destroys nothing of anybody's, and dressing it as though it might would teach an admin to hesitate over the one action this product wants them to repeat.
- **PWA later, not now** — *and "later" arrived on 2026-07-27, once everything else shipped.* The principle held: a solid responsive web app first, then installability, an offline shell and queued uploads on top of it. Built as described in `ARCHITECTURE.md` §2, which also records why the offline caching lives in app code rather than in the service worker — on a browser a household shares, a cache that outlives the session is a way for one member to see another's file names.

---

## 6. Frontend design system

This is the **frontend** design system — it governs the look and feel of the React web app only. It does not describe the backend. The agent building `frontend/` follows this; nothing here implies shared code with `backend/`.

### 6.1 Personality
PineVault should feel **calm, trustworthy, and utilitarian** — it's a vault for the family's files, not a flashy consumer app. Quiet surfaces, generous whitespace, one restrained accent colour, and clear status. Function over decoration. Nothing should feel risky or noisy; the user should feel their files are in safe, orderly hands.

The 2026-07-28 revision (§6.2) sharpens that without changing it: **white and grey, with green used only where it means something.** Calm now comes from neutral surfaces rather than from a tinted palette, which is what lets the accent read as *this is the action* instead of as the house colour.

A second pass the same day (recorded through §6.2–§6.4) took the same idea from the palette up into the layout: **a screen is a stack of labelled cards, and status is a colour that always arrives with a word.** Nothing about the tokens changed except one type pair; what changed is that the patterns built on them are now components rather than conventions.

### 6.2 Design tokens

*Revision history, because this section has been rewritten twice and the reasons matter more than the hexes. It first described a `--bg #F7F8F6` / `--accent #2F6B4F` palette; `Screens.md` superseded that, and it was updated on 2026-07-27 to a deeper pine-green system. **Rewritten again on 2026-07-28 as design system v2** — requested as "a lighter version with dark as optional… more professional and modern… the whole design system as new". `frontend/src/styles/tokens.css` remains the machine-readable source of truth; this section and that file describe the same thing and change together.*

Three things define v2, and each is a decision rather than a preference:

1. **The neutrals are neutral.** Every surface, border and line of body text in v1 carried a green cast, which made the accent compete with its own background. v2 uses a cool grey ramp (the blue channel runs ~9 points ahead of red) and reserves green for actions, links, focus and success. This is the "white and grey with a green accent" direction, chosen 2026-07-28.
2. **Light is the only default.** There is deliberately **no** `@media (prefers-color-scheme: dark)` block. Dark is reached through the toggle in the user menu, which writes `data-theme` (`frontend/src/lib/theme.ts`), and is remembered per browser. A member on a dark-preferring OS lands in light until they ask otherwise — the light mode is what the system is designed around, and being dropped into the secondary theme before expressing any opinion is the wrong first impression for a tool whose job is to look orderly. Dark remains first-class: fully designed rather than inverted, and AA in every pair (§6.6).
3. **Two AA failures inherited from v1 are fixed.** `--text-muted` was 3.5:1 where small text needs 4.5:1, and control borders were 1.5:1 where WCAG 1.4.11 needs 3:1 for the boundary of an interactive component. The greys below are the *lightest* values that pass against the darkest surface each is used on, so they are as quiet as AA permits rather than arbitrarily dark.

Implemented as CSS custom properties defined once at the root, with a light set and a dark override. Components reference tokens, never raw hex or px values (§6.7).

> **The two line tokens are not interchangeable, and this is load-bearing.**
> `--border` is a decorative hairline — a card edge, a table rule, a divider. It is not a UI component, 1.4.11 does not apply, and it stays light.
> `--border-strong` is the boundary of something you can interact with — an input, a secondary button, a checkbox, a radio, a switch track, the dropzone. It is held at ≥3:1.
> Using `--border` on a control is an accessibility regression that nothing else will catch.

**Colour — light** (the designed default)
- Surfaces: `--bg #F4F5F7` · `--surface #FFFFFF` · `--raised #EAECEF` · `--sunken #E2E5EA`
- Text: `--text #17181B` · `--text-secondary #55575E` · `--text-muted #64666D`
- Lines: `--border #D6D9DF` · `--border-strong #83868E`
- Accent: `--accent #067A55` · `--accent-hover #056848` · `--accent-pressed #04533A` · `--accent-tint #EBF7F1` · `--accent-tint-border #C2E5D5` · `--accent-on #FFFFFF`
- Semantic, each with a `--*-tint` background: `--success #067A55` / `#EBF7F1` · `--warning #8A5A00` / `#FDF5E6` · `--danger #C0261C` / `#FDECEA` (`--danger-on #FFFFFF`) · `--info #1B5FA8` / `#EAF1FA`
- Washes: `--scrim` behind a modal/drawer/sheet · `--overlay-subtle` for inset details

**Colour — dark** (designed, not inverted; entered only by explicit choice)
- Surfaces: `--bg #0C0D0F` · `--surface #14161A` · `--raised #1C1F24` · `--sunken #101215`
- Text: `--text #F0F1F3` · `--text-secondary #A9ADB5` · `--text-muted #84868D`
- Lines: `--border #24272D` · `--border-strong #676970`
- Accent: `--accent #3FCB92` · `--accent-hover #5FD9A8` · `--accent-pressed #2FB07C` · `--accent-tint #0F241B` · `--accent-tint-border #1D4232` · `--accent-on #04140D`
- Semantic: `--success #3FCB92` / `#0F241B` · `--warning #E3AD52` / `#2A2113` · `--danger #F97066` / `#2A1614` (`--danger-on #2A0B08`) · `--info #71AAEA` / `#12212F`

**`--accent-on` and `--danger-on` exist for one specific reason.** A label sitting on an accent *fill* cannot be a hard-coded white: in dark mode the accent is a bright green, and white on it is ~1.9:1. Six components had `color: #ffffff` written into them and were failing exactly that way. Anything on a coloured fill uses the matching `--*-on` token.

**Typography**
- Font: `--font-sans` names Inter first, then the platform UI face (`system-ui`, `-apple-system`, Segoe UI, Roboto). **No webfont is downloaded** — an app that is expected to open offline should not block first paint on a CDN, so on a machine without Inter this resolves to the native UI font, which is the right look anyway. `--font-mono` is used for credentials only — a temporary password, never an id.
- Scale: `--text-2xs 10px` (numeric badges only, never prose), `--text-eyebrow 11px` (section labels only — see the sentence-case bullet below), `--text-xs 12px`, `--text-sm 13px`, `--text-base 14px`, `--text-md 16px`, `--text-lg 20px`, `--text-xl 24px`, `--text-2xl 30px` (declared in rem). **Body is 14px**, because this is a dense working tool rather than a marketing page.
- Weights: 400 / 500 / 600 only. Line-height `--leading-body 1.55`, `--leading-heading 1.2`.
- **Optical tracking**, new in v2: `--tracking-tight -0.011em` and `--tracking-tighter -0.021em`, applied to `h1`–`h3` globally so no page can forget. Large type at default tracking is most of what makes an interface read as dated. Body stays at 0.
- **Tabular lining numerals** are on globally (`font-variant-numeric` on `body`), so every size, percentage and date lines up in a column.
- Sentence case for all UI labels — no Title Case, no ALL CAPS — **with exactly one exception, added 2026-07-28: the section eyebrow** (`--text-eyebrow 11px` + `--tracking-eyebrow +0.06em`, the only token in the system that opens tracking up rather than closing it). It is `<SectionLabel>`, it is the label above a card's contents or above a group of them, and it is nowhere else. The exception earns itself two ways round: because nothing else on a screen is uppercase, an eyebrow reads as a *label* rather than as a heading, which is what lets a card be titled without a second `<h2>` competing with the page's `<h1>`; and because 11px uppercase set solid reads as one grey block, the tracking token has to travel with the size token — the two are a pair, not two knobs.

**Spacing** — 4px scale: `--space-1 4`, `-2 8`, `-3 12`, `-4 16`, `-6 24`, `-8 32`, `-12 48`, `-16 64`. Compose only from these steps. (The token is named for its pixel value ÷ 4, so there is no `--space-5`.)

**Radius** — `--radius-sm 6px` (pills, chips, small badges, the focus ring on an inline text trigger) · `--radius-control 8px` (inputs, buttons) · `--radius-card 12px` · `--radius-overlay 16px` · `--radius-full` (pills, avatars).

**Elevation** — cards are defined by a 1px border, never a shadow. Shadow belongs only to things that float: `--shadow-xs`, `--shadow-sm`, `--shadow-md`, `--shadow-lg` (overlays). v2 makes them **neutral black instead of green-tinted**, two layers each (a tight contact shadow plus a wide diffuse one), and deeper/blacker in dark mode — on a dark surface a soft grey shadow reads as fog rather than height.

**Focus** — `--focus-ring`: a 2px accent ring at 2px offset. 4px total in v2, down from v1's 7px — crisper, and still far above the 3:1 that WCAG 1.4.11 asks of a focus indicator. The offset layer is its own token, `--focus-ring-offset` (default `--surface`), so a control on a non-white backdrop can override it locally instead of punching a white hole in the background. `--focus-ring-danger` is the same ring in `--danger`, for a field in an error state.

**Motion** — `--duration-fast 150ms` / `--duration-standard 200ms` on `--ease-standard` (`cubic-bezier(.2,0,0,1)`). Nothing decorative. `prefers-reduced-motion` collapses animation and transition durations globally, and disables smooth scrolling.

### 6.3 Layout
- **App shell:** a left sidebar plus a main content area with a top bar.
  - *Sidebar* — the brand lockup (`<Logo>`: an accent tile carrying a hexagon, plus the wordmark) over a hairline; then a **flat** nav, in the order an admin works down it: Overview / Members / Accounts / Settings / Files, with the member's spaces nested under Files and Trash below them. A member sees only Files, their spaces, and Trash. *(Settings joined the admin group on 2026-07-28 and sits last within it — household-wide policy is what you visit occasionally, not what you work down daily. Trash sits under the spaces rather than beside the admin entries because that is where it belongs in the member's mental model: it is where their files go, not a separate part of the app.)* *(Restructured 2026-07-28. The list used to be Files first with the three admin entries below an "Admin" section label; the label was dropped because on the only screens that render those entries, everyone reading it is an admin. Active state is the accent tint and accent ink — the 2px leading rail that used to accompany them was a second answer to a question already answered, and it broke the rounded rectangle the rest of the list is made of.)*
  - *(Extended 2026-07-28 with §4.8.)* Under the spaces, and above Trash, sit **Search / Recent / Starred / Large files** — four ways of looking at the same tree rather than four parts of the app, which is why they belong with Files and carry no space of their own. They share one route and differ by query, so the active state is worked out from the query rather than by `NavLink`, which matches on path alone and would light all four at once.
  - *Sidebar foot* — the identity block: avatar, name, email, and the account menu behind it (theme, log out, the member's own allowance, and — added 2026-07-28 — **Your account**, §4.9: the entry people look for here and, until then, the one thing this menu did not have). This moved out of the top bar on 2026-07-28: the sidebar has room to say who you are in words rather than as a two-letter circle, and the allowance — which §5 asks to keep visible rather than punitive — now sits with the identity it belongs to.
  - *Top bar* — breadcrumb, the activity indicator, the theme toggle, and Upload. The theme toggle came **out** of the account menu in the same pass: it is a control people flick, not a setting they visit.
  - *Naming.* Screens.md Screen 9 is "Admin overview" and always was; the screen was nonetheless called Health in the nav, the route and the filename. On 2026-07-28 all three were brought into line — `/overview`, `pages/Overview.tsx`, "Overview". The backend endpoint keeps its own name (`GET /api/accounts/pool-health`): it returns pool health, which is one input to the overview rather than the screen itself.
- **Every screen opens with `<PageHeader>`** — an `h1` at `--text-2xl`, one line of context under it, and the screen's actions right-aligned on the same row. Four pages had each hand-written their own header/heading/title/subtitle quadruple and they had already drifted to two title sizes and two tracking values; the top bar's breadcrumb says where you are *within* a screen, so the screen itself has to say what it *is*, loudly enough to be read first.
- **Responsive breakpoints:** `sm 640`, `md 768`, `lg 1024`, `xl 1280`. Below `md` the sidebar collapses to a bottom nav or a hamburger drawer; the file list switches from a table to stacked rows. Mobile-friendly from day one (it becomes a PWA later).
- **Content width:** capped at 1100px, on `.pv-shell__container` in `AppShell` — once, for every page, rather than per page, which is how every page except the component sheet came to be missing it. It sits on a wrapper inside the scroll container so the scrollbar stays at the window edge and a page's `position: fixed` overlay isn't caught by the cap.

### 6.4 Core components
Build these as the shared component vocabulary (all in `frontend/src/components/`).

*The first seven were added on 2026-07-28. They are not new inventions — every one of them was already being written out longhand on three to five pages, with the drift that implies. Naming them is what makes the system a system rather than a palette.*

- **Logo** — the brand lockup: an `--accent` tile at `--radius-control` carrying a hexagon in `--accent-on`, plus the wordmark. Drawn rather than imported so it inherits `currentColor` and needs no second asset for dark mode. `markOnly` hides the wordmark visually where the product name is already the page's `h1` (the auth card) but keeps it in the accessibility tree, so the mark is never an unlabelled graphic.
- **PageHeader** — see §6.3.
- **Card** — the panel every screen is built out of: `--surface`, a 1px `--border`, `--radius-card`, never a shadow. Optional eyebrow (`label`), an `aside` opposite it, and a `footer` — a full-width `--accent-tint` row set apart by a hairline, usually a `CardFooterLink` ("Manage members ›"). Padding lives on the head and body rather than the card, because the footer has to reach both edges.
- **SectionLabel** — the eyebrow (§6.2's one uppercase exception). Inside a card, or standing above a group of them.
- **SegmentedControl** — a small, stable set of mutually exclusive views of the same content, all worth seeing at a glance even when unselected. Implemented as a `radiogroup`: arrow keys move between segments, only the selected one is a tab stop. A select is still right for a long or growing list.
- **IconButton** — a square control carrying an icon and nothing else, at Button's two heights so the pair line up. `label` is required; an icon-only control with no accessible name is a dead end (§6.6).
- **Meter** — one bar showing one proportion, in four tones with an optional readout. The quota bar, an account's fullness and the overview's per-account rows were three hand-rolled copies with three different track heights; they are all this now. `readoutTone` can differ from the bar's tone, and this is a deliberate distinction rather than a loose end: a Drive whose access has lapsed draws a **grey** bar (there is no reading to give) with a **red** dash (and that is a problem).
- **Attention banner** — one thing that is wrong, what it means, and the single button that addresses it. A tinted row with a 3px rail down its leading edge in the tone's colour. The rail rather than a full border *because these stack*: four bordered boxes read as four unrelated dialogs, four rails read as one list ordered by urgency, which is what an overview is actually showing (§5, "admin surfaces are diagnostic"). The icon repeats what the colour says.
- **Buttons** — primary (accent fill), secondary (bordered), ghost (text only), and destructive (danger). One primary action per view. Secondary reads four `--pv-button-*` custom properties, each falling back to its neutral value, so a secondary button inside a tinted region takes that region's colour — this is how an attention banner's action comes out red or amber. It is a documented seam, and the alternative was either a `tone` prop nothing else wanted or another component reaching in with `.pv-attention .pv-button--secondary`, which is the fragile version of the same thing.
- **Inputs** — text, password, select, with clear focus ring (`--accent`), inline validation messages, and disabled states.
- **File row / grid item** — name, type icon, size, modified date; row actions (download, rename, move, delete) revealed on hover/tap. Table on desktop, cards on mobile.
- **Breadcrumb** — folder path navigation in the top bar.
- **Quota bar** — a Meter plus the sentence under it, showing used vs allowed; turns `--warning` near the limit and `--danger` at/over it, always with a text value (never colour alone).
- **Space switcher** — the member's spaces (§4.5) listed in the sidebar under Files, each with its own usage figure and, where an amount has been set aside, a slim bar against it. Selecting one re-roots the browser and the breadcrumb. Row actions (edit, delete) follow the file row's idiom: revealed on hover, permanently visible on touch.
- **Space dialog** — create or edit one space: a name, and an opt-in "set aside a fixed amount" with the amount+unit pair the allowance editor already uses. States the consequence live — how much of the allowance is still unclaimed — rather than only on submit.
- **Upload widget** — drag-and-drop zone plus per-file progress rows (resumable uploads); shows queued/uploading/processing/done/error states, plus **name-taken**, which is the odd one out and deliberately so: it is a *question*, not a failure. The row states that something of that name is there and offers **two** answers — **Replace**, which keeps the previous contents as an earlier version, and **Keep both**, which adds a number to the new file's name (§4.7). Two rather than one because they are different intentions, not a choice and its confirmation, and the row says what each does in the same breath rather than behind a dialog. A folder in the way gets the sentence without either button. A failed row offers **Remove** beside **Retry**, since retry alone is half an answer. The tray's head carries the batch controls — Pause all, Resume all, Cancel all, Retry all failed — each rendered only when it would do something. Neither a refusal nor an unanswered question counts toward the "3 of 5 files" summary; the count would never reach its total.
- **Preview overlay** (§4.8) — full-window rather than a dialog, because a photo or a PDF wants the room and the modal shell caps at 480px for reasons that don't apply. Images, PDFs, text and markdown; arrow keys step through the folder; anything it will not render offers the download instead of an empty box, which makes "unsupported" a state rather than an error (§6.5). The markdown is rendered from matched patterns into elements rather than into HTML — a member's file must not be able to inject markup into the app.
- **Versions dialog** (§4.7) — one row per earlier version, each with Download and Restore, and a sentence saying that versions use the allowance. No delete: versions fall off the end of the retention count on their own, and a second way to destroy bytes is not worth the button. No confirmation on Restore either, because it is not destructive — what is current becomes a version of what is restored, so the action is its own undo.
- **Search panel and result rows** (§4.8) — a filter grid inside a Card, a `<SegmentedControl>` switching between the search form and the three lenses, and results as rows rather than the file table: a result carries a *path* as well as a name, and the table's columns have nowhere to put one.
*Two patterns from the Settings screen (§4.6) are deliberately **not** in this list, and deliberately not in `components/` either — they are used on exactly one page, and a shared vocabulary that admits single-use pieces stops being a vocabulary. They are described here because the reasoning behind them is a design decision rather than an implementation detail, and because a second settings-shaped screen would be the moment to extract them.*

- **The setting field** (`pages/Settings.tsx`) — a label, one sentence saying what moving it does, the value with its unit, and its own Save. A "Default" pill when it has never been changed, and an inline "back to default (8 MB)" undo when it has, rather than a fourth button competing with Save. Out-of-range is caught in the field *and* refused by the server; the field never clamps, so the number shown is always the number in force (`ARCHITECTURE.md` §11).
- **The maintenance list** (`pages/Settings.tsx`) — one row per scheduled task: what it is, one already-worded sentence about its last pass, a `<StatusPill>`, when, and a **Run now**. Four pill states, each carrying its word as well as its colour (§6.6) — Done, **Left work** (finished but something is still outstanding, which is not a success and not a failure), Failed, and **Never run**, which is where a household with no scheduler sits and is the whole reason the list exists. The card's own head carries **Run everything now**: a report with no way to act on it is half a control (§4.7), and this is also how an admin checks that the scheduler they just wired up works.
- **The recovery-file card and the drill card** (`pages/Settings.tsx`, §4.7) — each is one paragraph saying what would be lost or proved, then a single button. They state numbers an admin recognises (files, pieces, copies; the date of the last drill) rather than bytes and durations, because the question behind both is "would I get my files back", not "how big is this".

- **InviteLinkReveal** (`components/InviteLinkReveal.tsx`) — the handover block on Screen 13/14, and the one component in this list that *replaced* another. It was `TempPasswordReveal`, showing a generated password in `--font-mono` for the admin to read out; it now shows a single-use link, at the smaller type step and allowed to wrap, because a URL whose end you cannot see is one you cannot check before sending. The warning under it changed from "this password won't be shown again" to something actionable: the link is not shown again either, but resetting the member's password issues a new one and cancels this — a dead end became a remedy.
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
- Meet WCAG AA contrast in both light and dark modes. **This is a test, not a promise** (added 2026-07-28): `frontend/src/styles/tokens.test.ts` parses `tokens.css` and asserts the ratio of every foreground/background pair a component can actually produce — 4.5:1 for text and meaningful icons (SC 1.4.3), 3:1 for the boundary of an interactive component and for the focus indicator (SC 1.4.11). It reads the CSS rather than restating the hexes, so a token cannot be changed without either keeping this passing or failing here. It also pins two structural properties: that dark overrides every colour token (an un-overridden one would render a light value on a dark background) and that no `prefers-color-scheme` block has crept back in to override the opt-in rule in §6.2.
- Dark being opt-in does **not** make it second-class. It is fully designed and equally AA; it is simply reached by choice rather than by inference.
- Proper labels/`aria` on icon-only buttons; respect `prefers-reduced-motion`.

### 6.7 Rules for the agent
- Reference tokens (§6.2), never hard-coded colours, fonts, or spacing values. As of 2026-07-28 there are **zero** raw colour, radius or font-size literals in any component or page CSS — and, since the same pass, zero raw `letter-spacing` values too. That is a property worth keeping, and the cheap way to check is `grep -rE '#[0-9a-fA-F]{3,8}|rgba?\(|border-radius:\s*[0-9]|font-size:\s*[0-9]|letter-spacing:\s*-?[0-9.]' frontend/src --include='*.css'` excluding `tokens.css`, which should return nothing.
- A screen is `<PageHeader>` followed by a stack of `<Card>`s (§6.3, §6.4). Do not hand-write a page title block or a `background/border/radius` panel — those are the two things every page had reinvented, and they are the two things that drifted.
- A label on a coloured fill uses `--accent-on` / `--danger-on`, never `#ffffff`. See §6.2 for why.
- A control's boundary uses `--border-strong`, not `--border`. See the callout in §6.2.
- Reuse the components in §6.4; don't reinvent a button or input per page. Every one of them is on `/component-sheet`, in every state, in both modes — add anything new there in the same pass.
- ALL CAPS is `<SectionLabel>` and nothing else (§6.2). If a label wants to shout somewhere else, the answer is a different component, not a `text-transform`.
- Support light and dark mode for anything you add, and add the pair to `tokens.test.ts` if you introduce a new colour token.
- This system lives only in `frontend/` and shares nothing with `backend/` (golden rule §2 #10).

---

## 7. Open questions

*Two were opened on 2026-07-28, both deliberately — each was raised, discussed with the user, and deferred rather than guessed at. They are here so the reasoning survives, not as a to-do list.*

**Deduplication by checksum.** A household backing up the same holiday photos twice pays for them twice, and `chunks.checksum` already exists — so this looks like a small feature and is not. Two identical files are sealed under two different chunk ids and therefore become two different ciphertexts (`ARCHITECTURE.md` §6): the per-chunk key is derived from the chunk's own id, which is exactly what makes a leaked Drive token a non-event. Sharing the bytes means sharing the `chunks` row, which means **chunk refcounting** — a real change to the delete path (`ARCHITECTURE.md` §3), the evacuation, the integrity scan, `key-rewrap`, and the metadata backup and its restore command.

Two questions have to be answered before it could be built, and the second is the one that matters. *Is the rewrite worth it* for a household of two to six people? And *may a chunk be shared across members* — because §2 says the data isolation between members must be technically enforced, and one blob backing two people's files couples them at the storage layer, however carefully the refcount is kept. Within-one-member deduplication avoids that question and gives up most of the capacity win, since the duplicates in a household are usually two people keeping the same photos. Deferred with the user, 2026-07-28, with copy built as an honest re-upload instead (§4.8).

**Two-factor authentication.** Not deferred because it is unimportant — deferred because §8's 2026-07-28 correction is precisely the lesson that applies to it. Enabling a Better Auth plugin does not add a capability; it **mounts a whole HTTP surface**, and the admin plugin's fifteen endpoints included four that contradicted guarantees stated in these docs. TOTP's plugin brings its own set, including send/verify OTP endpoints premised on an app that can send email, which this one cannot. Passkeys bring a WebAuthn relying-party configuration that has to match the split frontend and backend origins in `ARCHITECTURE.md` §9 — the one piece of configuration in this stack with no way to verify it locally.

So the decision is not "TOTP or passkeys" but "are we ready to do the audit-and-close pass again, and to keep doing it on every dependency bump". Deferred with the user, 2026-07-28. If it is picked up: one plugin at a time, and the surface it mounts gets closed to exactly what the product has a concept for before anything ships.

*Also still open, from earlier:* nothing. The two that stood here before — whether `/signup` should stay public, and what a self-signed-up member's allowance should be — were both resolved on 2026-07-27 and are recorded in §8 with their reasoning.

Keep this section as the place unresolved product decisions live. `AGENTS.md` §11 is the rule that matters: if a task depends on something nobody has decided, it belongs here and gets asked, not guessed.

---

## 8. Resolved decisions

- **The recovery file stays out of the pool unless an admin puts it there** (decided with the user, 2026-07-28). The question was where the sealed metadata backup (§4.7, `ARCHITECTURE.md` §6) should live, and it is a security question rather than a convenience one: a copy on the pooled Drives makes the vault rebuildable from the Drives and the master key alone — and, by exactly the same property, makes the master key plus access to one Drive enough to read everything, which today it is not. Resolved: **build both paths, download by default, pool copies behind a setting that starts at zero.** A household that wants the stronger recovery story can have it by choosing it, and the choice is described where it is made rather than buried in a default. The alternative — always writing it into the pool — was rejected for weakening `ARCHITECTURE.md` §6's "a leaked Drive token, or Google itself, is a non-event" permanently, for everybody, in exchange for something an admin can do with one click.

- **Invite links replace the spoken temporary password entirely** (decided with the user, 2026-07-28). The alternative considered was offering both, with the link first and "show a temporary password instead" as a fallback for a member who cannot receive a link. Resolved: **replace it.** Keeping the fallback would keep the hole the change exists to close — and the fallback's premise is thin, since a link can go by any channel a spoken password could, including being read out or typed in by hand. `Screens.md` Screen 13's "temporary password handover" is the invite handover now, and no password crosses the API in either direction.

- **The trash keeps a minimum of one day; "retention off" is not offered** (decided with the user, 2026-07-28). It was proposed as `0 = off, preserving today's behaviour` — written when today's behaviour was an immediate, irreversible delete. By the time it was asked, §4.6 had shipped and today's behaviour *is* the trash. Resolved: **leave the range at 1–365.** Offering zero would let an admin re-open the only protection against a mis-click in the whole product from a text field, which is precisely the shape of thing `ARCHITECTURE.md` §11 refuses for `replicaCount`, and for the same reason: a guarantee that can be switched off from a settings screen is weaker than one that needs a code change.

- **First admin bootstrap — the first admin is seeded from the environment.** The open question was how the *very first* admin comes into being, given §4.1 said "first user becomes admin" while the app also ships a public `/signup` page. Resolved: the admin's credentials live in the environment (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`, optional `ADMIN_QUOTA_BYTES`) and `pnpm db:seed` in `backend/` creates the account. There is **no** first-user-is-admin promotion — every self-signup becomes a `member`, so being first to register grants nothing, and no promotion endpoint exists to be abused. The seed is safe to re-run: it re-confirms the admin role and never overwrites an existing password (use the admin UI to reset one). See `ARCHITECTURE.md` §5 "First admin".

  This supersedes §4.1 step 1 ("Admin creates their account — first user becomes admin"): the admin account already exists by the time anyone opens the app, so step 1 is really "the admin logs in". Everything from step 2 onward is unchanged.

  **Correction, 2026-07-28.** The sentence above — "no promotion path and no promotion endpoint" — was *not true when it was written*, and the security review found it. It was true of everything this codebase writes, which is what it was checked against; it was false of what the framework mounted. Enabling Better Auth's `admin` plugin (needed for `auth.api.createUser` / `setUserPassword` / `removeUser`, which is how members are managed) also mounts that plugin's **fifteen HTTP endpoints** under `/api/auth/admin/*`, and `POST /api/auth/admin/set-role` is exactly a promotion endpoint. Three of its siblings were worse: `impersonate-user` hands the caller a working session as any member, and `remove-user` deletes a person without either of the two refusals `DELETE /api/members/:id` carries. That whole path is now closed at the Express layer and answers `404` (`backend/src/index.ts`, verified against a live server including with a real admin session). The claim is true again — but it is worth keeping this note, because the lesson generalises: **a guarantee about what the app does not expose has to be checked against the routes that are actually mounted, not only against the code we wrote.**

- **`/signup` stays public** (decided 2026-07-27). The question was whether to close it, gate it behind an invite, or keep it — since neither documented flow uses it: the admin is seeded from the environment (above) and members are created by the admin from Screen 13 (§4.4). Resolved: **keep it, and treat it as a real, supported way in** rather than a leftover. It costs nothing to keep, it gives a household a self-service route that doesn't require the admin to be at a keyboard, and closing it would leave a dead `/signup` link on the login screen or a route to maintain as a 404. What it does *not* do is grant anything: a self-signup is always a `member` (`admin({ defaultRole: 'member' })`), there is no promotion path and no promotion endpoint, so being able to register is not a way to become an admin.

  Two consequences worth stating, because they are what "supported" has to mean. The allowance below stops being a placeholder. And `Screens.md` Screen 1 had to be reconciled — it described this page as a first-run admin bootstrap, which cannot happen under the seeded-admin decision.

- **A self-signed-up member starts with 5 GiB** (`DEFAULT_MEMBER_QUOTA_BYTES`, `backend/src/auth/index.ts`; decided 2026-07-27). Previously the same number, but flagged as a placeholder because the path it governs was unspecified. Now a chosen value: enough for someone to actually use the vault — upload, browse, download — without the admin having to grant anything first, which is the whole point of leaving signup open. The admin can change it at any time from Screen 13 or 14, and an allowance is a promise rather than a reservation (§4.4 permits the household to over-promise the pool's real capacity), so this number commits no storage on its own.