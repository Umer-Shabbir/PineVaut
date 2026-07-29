# PineVault — screen-by-screen design prompts

Eighteen prompts. **Each one is self-contained** — the full design system is repeated inside every prompt, so you paste one prompt, get one screen, and never need to prepend anything. *(Screens 17 onward, added from 2026-07-28, are the exception and say why at the top of their section: they reference `DESIGN.md` §6.2 for tokens instead of repeating a palette block that was superseded the same day. There are twenty-two now; the count in the sentence above is the original set.)*

---

## Before you start

**The palette below superseded `DESIGN.md` §6.2 — and has now been signed off and moved into it (2026-07-27).** It keeps the pine-green identity and the calm, utilitarian personality, but modernises the execution: a deeper and cleaner accent, layered neutrals instead of flat ones, softer radii, a 14px body size appropriate to a dense tool, and tabular numerals so figures line up. `DESIGN.md` §6.2 now describes these tokens, and `frontend/src/styles/tokens.css` implements them — so the three agree, and the copies repeated inside each prompt below are for pasting convenience rather than authority.

**Product decisions baked into these prompts** (gaps the three docs left open — confirm or overrule):

| Decision | Reason |
|---|---|
| No email of any kind | A home server can't reliably send it. **Amended 2026-07-28:** the reason still holds and what followed from it does not. The handover is a one-time **invite link** the admin sends by any channel the family already uses — not a temporary password read out loud. Screen 13, Screen 3a, `ARCHITECTURE.md` §5 "Invite links". |
| No self-service password reset | Follows from the above — members ask the admin. |
| Filter within the current folder, no global search | No search route exists in `ARCHITECTURE.md` §8. |
| ~~No trash, no undo — delete is permanent~~ **Overruled 2026-07-28 — see below.** | ~~`nodes.state` has no deleted value; adding one is a schema change.~~ |
| ~~No previews or thumbnails, ever~~ **Overruled 2026-07-28 — see below.** | ~~Previews are impossible under security Model 3, which §6 keeps as a live upgrade.~~ |
| ~~Bulk move and delete, but no bulk download~~ **Overruled 2026-07-28 — see below.** | ~~Zipping server-side is heavy work — golden rule §2 #7.~~ |
| Failure notices are in-app and persistent | Push needs the PWA phase; email is excluded above. |
| Admin uses the identical Files screen, with an allowance | `DESIGN.md` §2 — isolation between members is real, including for the admin. |

**Two states were added after these prompts were written (both 2026-07-27, both signed off).**

*Screen 6 and Screen 8 — a **`queued`** upload row.* The PWA phase lets a file chosen while offline be held in the browser and sent when the connection returns. These prompts enumerate the upload states without an offline one because offline was a later phase at the time. Reusing `waiting` was the alternative and it would have misled — `waiting` means "queued behind another transfer, moving shortly", and this means "nothing will happen until your connection comes back", so the row says exactly that and offers a cancel. See `ARCHITECTURE.md` §2.

**Three structural gaps closed on 2026-07-28, one of which overrules a decision in the table above.**

*"No trash, no undo — delete is permanent" is no longer the product.* The reason given for it was accurate — "`nodes.state` has no deleted value; adding one is a schema change" — and that is exactly what was done (migration `0006` adds `nodes.deleted_at` and `nodes.trashed_root_id`; `state` was the wrong column for it, since a trashed file is still `ready`). What changed is the weighting: the cost was one migration, and the thing being bought was the only protection against a mis-click in an app whose entire purpose is keeping a household's files. **Screen 17** is the new screen; **Screen 5**'s delete now means "move to the trash" with no change to the action or its confirmation; **Screen 7**'s delete dialog keeps its wording, since it is still the confirmation for an act with a consequence; and **Screen 6** gains a *name-taken* row that offers **Replace**, because "update this file" used to mean delete-then-upload and now does not. See `DESIGN.md` §4.6.

**Two more non-goals overruled on 2026-07-28, with the member-facing work in `DESIGN.md` §4.7–§4.9. Both reasons in the table were true; neither was a reason not to build the thing.**

*"No previews or thumbnails, ever" — the reason was a cost accounted to the wrong model.* It said previews are impossible under Model 3, and that is correct (`ARCHITECTURE.md` §6 lists "no server-side previews/search" among that model's costs). But PineVault ships **Model 2**, where the server holds the keys and can decrypt on request — so what the table recorded was a reason to keep previews out of Model 3, applied to a product that isn't running it. Read the other way round, §6's cost list is a statement that previews *are* a Model 2 entitlement. **Screen 20** is the new screen, and it is deliberately narrow: four kinds, a size cap, and an allowlist that leaves out SVG and HTML because either can carry a script and rendering one from the API origin would reach the session cookie. Thumbnails are still not built — a thumbnail means decrypting every file in a folder to draw a grid, which is a different and much heavier proposition than opening the one file somebody clicked.

*"No bulk download" — the reason was right about the work and wrong about where it goes.* Zipping is heavy, and golden rule §2 #7 keeps heavy work off HTTP handlers. But an archive is *streamed to a client*, and `ARCHITECTURE.md` §8 already settles this exact question for single downloads: "a background job has no HTTP response to stream into". So the folder zip runs where the download runs, with the same backpressure, and holds one chunk in memory at a time rather than a folder — which is what made the original objection reasonable and is the thing that isn't true of this implementation. **Screen 5**'s folder rows gain a download, and it is the same button and the same icon as a file's, because from the member's side it is the same act.

*And the two smaller corrections those brought with them.* **Screen 6**'s name-taken row now offers **two** answers, not one: Replace, and **Keep both** — a member with a genuinely different file that happens to share a name previously had to rename it on disk first. Its failed row gains **Remove** beside Retry, because retry alone is half an answer. **Screen 7**'s delete dialog no longer "keeps its wording" as the note above promised it would; see Screen 7 for why that promise was the wrong one.

**One more gap closed on 2026-07-29, and this one was member-side (`DESIGN.md` §4.10, Screen 22).** The paragraph above says there was no settings surface anywhere in the product and then describes only the admin's half. The member's half stayed missing for another day: every decision about how the app looks and behaves was made once, for everybody, in a source file, and the theme was the only exception. **Screen 22** is the new screen. Three things in the table above are touched by it and none is overruled:

*"Failure notices are in-app and persistent" is now a preference rather than a constant, and still in-app.* Push is still not built and email is still excluded, so the three notification switches choose between a toast and the activity panel — both in-app, both persistent in the panel. The reason given in the table is unchanged; what changed is that a member can decide which of the two an event gets.

*"No previews or thumbnails, ever" stays half-overruled in exactly the place it already was.* Screen 22 adds a **grid** layout to Screen 5, and a grid is the obvious place a thumbnail would go — so it is worth saying plainly that it does not have one. Previews were overruled because they decrypt *the one file somebody clicked*; a thumbnail grid decrypts every file in a folder to draw one screen, which is the cost the 2026-07-28 note kept as a reason. The grid is type icons, at a larger size. Screen 5's "type icons only, at every size, in every layout" is load-bearing rather than rhetorical.

*And one correction that was nobody's decision, just wrong.* Every size in the app was computed in binary and labelled in decimal — 1024³ bytes rendered as "5.0 GB", which is 7.4% off what those letters mean. Both conventions are now offered and both are honest. Any frame in these prompts showing a size in `GB` is a binary figure unless it says `GiB`.

*Two other gaps, both admin-side.* There was **no settings surface anywhere in the product** — every tunable was an environment variable or a constant in the source, so the admin's only levers were per-member quota and the four account actions. And **nothing could tell whether the background maintenance was running**: it depends on an external scheduler the household has to set up, and a pool that had silently stopped repairing itself looked identical to a healthy one on Screen 9. Both are **Screen 18**, and Screen 9 gains one attention item — maintenance overdue — which is ordered *above* every other item on that screen, because the rest of its figures are computed from the data the maintenance is supposed to be correcting.

**And two corrections to Screen 6 itself, from running the app on 2026-07-29 (`DESIGN.md` §4.11).** Neither adds a state; both change what an existing one means.

*The tray now survives a page reload.* Screen 6's second sentence — "uploads resume: a large file survives a dropped connection and picks up where it stopped" — was true of the network and untrue of the page: a refresh destroyed every transfer in flight and emptied the tray as though nothing had been happening. Every row in the list of conditions below now comes back after a reload, in the condition it was in, and an *uploading* row picks up from the offset the server already has rather than from zero. Nothing about the frames changes; what changes is that they are reachable after a refresh, which is the more common of the two interruptions the screen was designed for.

*The failed row's **Retry** is now conditional, and the row says why when it is absent.* A failure put back after a reload, whose file had already reached the server in full, has no bytes left in this browser to send again — they are given back the moment the server has them all, because they are the member's own data sitting on their device. So the row offers Remove alone, plus one sentence: *"Nothing was stored. Choose the file again to send it."* This is the same rule as the batch controls two paragraphs down — a control that would do nothing is not rendered — and the same rule makes **Retry all failed** disappear when no failed row can be retried. Frame it: a failed row with both buttons, and one with only Remove.

*One thing the screen no longer has to depict anywhere else.* Screen 5's file rows had a **"Didn't finish"** state for a file whose upload failed. A failed upload now leaves no file at all, so that pill is a leftover for a household upgrading across the change rather than a state the app produces — worth knowing before drawing it as though it were ordinary.

*Screen 10 — a fourth Drive state, **"Leaving the pool"**.* Screen 10 lists three (active, permission expired, error), which left a gap: a Drive whose removal has been started spends the whole evacuation looking exactly like a healthy one, so an admin who reloads mid-removal is told nothing. The pill is `info`-toned, not warning or danger, because the operation is going to plan; beneath it the card says how many files are still being rebuilt elsewhere and that the Drive takes on no new ones meanwhile. The destructive button becomes "Continue removing", since pressing it again is how a stalled evacuation is nudged along rather than a second removal. Screen 9's account summary counts these separately from both "healthy" and "need attention" — they raise no attention item, and a count with nothing behind it is exactly what an admin surface must not print.

---
---

# SCREEN 1 — Sign up

> **Reconciled 2026-07-27, deliberately** (`AGENTS.md` §2 #1 — when a doc and a decision disagree, say
> so rather than leaving both standing). This prompt was written as *First run*: "the very first time
> PineVault is opened, when the app has no users at all. Whoever registers here becomes the
> administrator", with three steps beneath the card. That screen cannot exist. `DESIGN.md` §8 seeds the
> first admin from the environment via `pnpm db:seed`, so an admin already exists before anyone opens a
> browser, and there is **no** first-user-is-admin promotion — every self-signup is a `member`. A screen
> promising otherwise would have been a lie at the most important moment.
>
> What the page really is, and what ships (`frontend/src/pages/Signup.tsx`): the public sign-up that
> creates a **member** account. `DESIGN.md` §8 records the decision to keep it public and why. The screen
> body below has been rewritten to match; the design system above it is untouched.

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the screen where somebody creates their own PineVault account. It is
reached from a link on the log-in screen, and it produces an ordinary member of
the household — never an administrator. The administrator already exists before
this page is ever opened; there is no path from here to that role, and nothing on
the page may imply one.

A single card, centred, around 440px wide, sitting on the page background with a
1px border and the small shadow. Inside it: the PineVault name set purely in
type — resist adding a pine tree or any mark. One sentence saying plainly what
this account is for — storing your own files in the household's vault, within the
allowance you are given. Fields for display name, email, password and
confirmation. The password field shows strength as it is typed, with a reveal
control. One primary button: "Create account".

Beneath the card, one quiet line back to logging in for anyone who already has an
account. Nothing else — no onboarding checklist, no promise of what comes next,
because what comes next is simply their own empty file browser.

Nothing here may suggest signing in with Google. This creates a local identity and
has nothing to do with granting access to a Drive; conflating the two would
mislead the person at the most important moment. Members never see any
Google-account control at all.

FRAMES  default · a field failing validation inline · the button mid-submission ·
the form carrying a server error. All four in light and dark.
```

---

# SCREEN 2 — Log in

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the log-in screen for the family's returning members.

Reuse the centred 440px card from first run so the two read as one place. Email,
password with a reveal control, a remember-me choice, and a primary "Log in".

Beneath it, one line of secondary text: anyone who has forgotten their password
asks the household admin to reset it. There is deliberately no self-service
reset, because this app cannot send email. Write that line so it reads as an
ordinary fact about a family system, not as a missing feature and not as an
apology.

FRAMES  default · wrong credentials, shown as one plain message above the form
that does not reveal which field was wrong · the button mid-submission. Light and
dark.
```

---

# SCREEN 3 — Choose your own password

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

*Two screens now, and this one changed role on 2026-07-28.* Since the handover is
a single-use link rather than a spoken password (Screen 13, `ARCHITECTURE.md` §5
"Invite links"), the screen a new member actually meets is **Screen 3a** below —
reached from the link, with no session behind it. This screen stays as the
backstop it now is: the flag it answers can still be set on a session that
survived an admin reset, and while it is set the app refuses every other route.
Build both; expect to see 3a.

Design the screen a member meets the first time they log in with a password
somebody else set for them. They cannot go anywhere else until they have chosen
their own.

The same centred card. A short line of context — their account is ready, the
password they just used was set by the admin, now they choose their own. Fields
for the new password and its confirmation, with strength shown live and a reveal
control. Primary button: "Set password".

There is no way past this screen — no skip, no dismiss, no navigation, and the
app shell is not visible behind it. Make that read as reassurance rather than as
a lockout: the tone is "let's finish setting you up", not "you may not proceed".

FRAMES  default · passwords not matching · password too weak · mid-submission.
Light and dark.
```

---

# SCREEN 3a — Accepting an invitation

```
CONTEXT
Same product and tone as Screen 3 above. This is the screen a new member — or one
whose access an admin has reset — actually arrives on, by opening the single-use
link they were sent (`ARCHITECTURE.md` §5 "Invite links", `DESIGN.md` §4.7).
Added 2026-07-28.

── THE SCREEN ──────────────────────────────────────────────────────────

The same centred card as logging in. Nobody is signed in here and there is no
password to sign in with: the link is the credential, and it buys exactly one
thing — choosing a password for this one account, once.

Three states, and the middle one carries the weight.

  **The link works.** Greet them by the name the admin gave, name the email
  address the account is for so a wrong address is caught before they commit, and
  ask for a password and its confirmation — strength live, reveal control, exactly
  as Screen 3. Primary button: "Set password and continue". On success they are
  signed in and land in their files; asking somebody to type a brand-new password
  twice and then log in with it is a step with no purpose.

  **The link does not work.** One plain sentence, and deliberately the *same*
  sentence whether it was already used, has expired, was replaced by a newer one,
  or never existed: the person reading it can only do one thing about any of them,
  which is ask for a fresh link, so that is what it says. It must not be possible
  to learn from this screen whether an account exists — see the universal rules
  above on never confirming what a stranger has guessed.

  **Mid-submission.** As Screen 3.

No app shell, no navigation, no mention of the household, the pool, or anybody
else. This is the least contextual screen in the product on purpose: the person
reading it has not yet been told what PineVault is.

FRAMES  the link works · the link does not · passwords not matching ·
mid-submission. Light and dark.
```

---

# SCREEN 4 — App shell

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the shell that frames every screen once someone is logged in. Show it as
a member sees it and again as the admin sees it, because the navigation differs
and that difference is a security boundary, not a preference.

Down the left, a 240px panel on the surface colour with a hairline along its
right edge. The PineVault name at the top, set in type. A member's navigation
contains exactly one destination: files. An admin sees that same destination,
then a divider, a small muted section label, then three more — members, accounts,
health. At the foot of the panel, a compact bar showing how much of their
allowance the current person has used, with the figure always spelled out.
Admins have an allowance too and see it here as well.

The selected destination is marked three ways at once — the accent tint behind
it, a 2px accent rule down its left edge, and medium rather than regular weight.
Never by colour alone.

Across the top, a 56px bar with a hairline beneath it. On the left, the path
through the folder tree, with the root named "My files" and the middle collapsed
behind an ellipsis control once the path runs deeper than three levels. On the
right: a small activity indicator, then a primary "Upload" button, then a round
pill carrying the person's initials which opens a compact menu — their name and
email, a light and dark switch, and log out.

Below 768px the side panel becomes a drawer sliding in over a dimmed page, the
upload button becomes a floating action button in the bottom-right corner, and
the path collapses to the current folder name behind a back chevron.

FRAMES  desktop as a member · desktop as an admin · the user menu open ·
mobile closed · mobile with the drawer open. Light and dark.
```

---

# SCREEN 5 — File browser

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the file browser. This is where members spend all of their time and it is
the screen the whole product will be judged on. A member sees only their own
files; other people's do not appear and nothing hints that they exist.

On a wide screen, a table inside a bordered card. Columns for name preceded by a
muted file-type icon, size, last changed, and a right-aligned space for actions.
The header row sits on the sunken colour in 12px muted medium-weight text, and
each of the three data columns sorts on click, the active one marked by a small
directional arrow. Folders always sort above files regardless of the column
chosen. Rows are 44px tall — this is a dense tool — separated by hairlines, with
the raised colour on hover.

Row actions — download, rename, move, delete — appear as quiet ghost icon
buttons when the pointer is over the row, and are permanently present but
recessive on touch. Delete only takes its danger colour on hover.

*Four joined them on 2026-07-28* (`DESIGN.md` §4.7, §4.8), and one of them is not
like the others. **Star** is *state*, not an action waiting to be found, so a
starred row keeps its star lit rather than revealing it on hover — and the star
appears beside the name as well, because the Starred lens needs a reason to be
visible on a row in a mixed list. **Preview** shows only for a file the app can
render inline (Screen 20). **Earlier versions** shows only when there are some — a
menu item that opens an empty dialog is how a feature stops being trusted — and a
file with history carries a small "v3" badge beside its name. **Copy** shows for
everything.

And **download appears on a folder row too**, with the same icon: a folder comes
back as one archive (`DESIGN.md` §4.7), and from the member's side that is the same
act rather than an export. The **name itself is now a control**: clicking a folder
opens it, clicking a file the app can render previews it, and clicking anything
else downloads it. Downloading is what you do with a file you want on your own
disk, which is not always the question being asked.

Above the table, a toolbar: on the left a secondary "New folder" button — joined
2026-07-28 by "Upload a folder", since not everyone drags — and on the right a text
field labelled "Filter in this folder" that narrows the visible rows as it is
typed. This filters the current folder only. Do not design it as a global search,
do not add scopes, do not add recent searches, do not add a command palette.

*That instruction stands, and it is the reason for the one thing beside the field.*
The filter deliberately looks at one folder, and the moment it comes up empty is
exactly the moment somebody wants to look everywhere — so a ghost "Search
everywhere" sits next to it and goes to **Screen 19**, which is where the scopes
and the date ranges live. The way out sits next to the thing that fell short; it
does not turn this field into that screen.

A checkbox at the head of each row allows selection. When anything is selected, a
bar replaces the toolbar stating how many items are chosen and offering move and
delete. *There is still no bulk download of a **selection**, and that is unchanged:*
what shipped on 2026-07-28 is downloading a **folder**, which has a name to give the
archive and a shape to put inside it. An arbitrary set of ticked rows has neither,
so the answer would have to be invented rather than derived.

Below 768px the table becomes stacked cards: icon and name on the first line,
size and date in 12px muted text beneath, an overflow control on the right
opening an action sheet from the bottom of the screen. Sorting moves into a
select in the toolbar.

Never show a preview or thumbnail of file contents. Type icons only, at every
size, in every layout.

FRAMES, all of them, light and dark
  loaded, with believable family content — "Tax returns 2025", "Wedding photos",
    "Scanned documents", "Laptop backup.tar.gz" — plausible sizes and dates
  loading, as skeleton rows matching the real row geometry exactly, never a
    bare spinner
  an empty folder — a light line icon, "This folder is empty", one line of
    guidance, and a primary invitation to upload. A starting point, not a dead end
  a filter that matched nothing, which is a different feeling from an empty
    folder and needs its own words
  failed to load, in plain language with a way to try again
  rows selected, with the bulk bar showing
  mobile loaded, and the mobile action sheet open
```

---

# SCREEN 6 — Uploading

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the upload experience. Two things make it unusual and both must be legible
in the design.

First, uploads resume: a large file survives a dropped connection — and, since
2026-07-29, a page reload — and picks up where it stopped. Second, once the bytes
have arrived the server keeps working on the file for a while, securing it and
writing duplicate copies. That second phase has no bytes moving and no meaningful
percentage, and it is exactly where a naive design looks broken. Make the two
phases visibly different from each other.

The drop target: a dashed 2px outline inside the file area which fills with the
accent tint and firms to a solid accent border when files are dragged over it.
"Drop files here or browse". Show it at rest and mid-drag.

The tray: a panel docked to the bottom-right corner, becoming a bottom sheet
below 768px, dismissible, with a collapsible header summarising the whole batch
at once — something in the shape of "3 of 5 files · 240 MB remaining". Each file
gets a row with its name, size, a 4px progress bar and one of these conditions:

  waiting     recessive, nothing in motion
  uploading   accent bar with a percentage, offering pause and cancel
  paused      warning tint, offering resume
  working     an indeterminate accent shimmer, with words that explain the
              silence — the server is finishing this off and the window can be
              closed safely
  finished    a success mark
  failed      danger tint, one plain sentence of cause, and a retry — plus, since
              2026-07-28, a **Remove** beside it. Retry alone is half an answer:
              somebody who has decided not to try again needs a way to say so, and
              dismissing the whole tray would take the rows still working with it.
              Since 2026-07-29 the **retry is conditional** (`DESIGN.md` §4.11): a
              failure put back after a page reload, whose bytes the server had
              already taken in full, has nothing left in this browser to re-send, so
              the row offers Remove alone and one sentence saying to choose the file
              again. Nothing was stored either way — a failed upload leaves no file.
  name-taken  the odd one out, and deliberately so: it is a **question**, not a
              failure (added 2026-07-28, `DESIGN.md` §4.6, §4.7). The row says
              something of that name is there and offers **two** answers, because
              they are different intentions rather than a choice and its
              confirmation: **Replace** — this is a newer version of that, and the
              previous contents stay attached to the file as an earlier version —
              and **Keep both** — this is a different file that happens to share a
              name, so a number is added to this one's. Say what each does in the
              row itself rather than behind a dialog; neither is destructive, which
              is exactly why both can be one click. A **folder** in the way gets
              the sentence and neither button.

Also design the batch controls in the tray's head (added 2026-07-28): Pause all,
Resume all, Cancel all, Retry all failed. The per-row buttons were always there
and these were not, so a folder of two hundred photos could be paused only two
hundred times. Each appears **only when it would do something** — a Pause all that
pauses nothing is worse than no button, because it teaches a member that the
tray's controls are decorative.

And a folder drop. Dropping or choosing a whole folder creates the tree as it goes
(`DESIGN.md` §4.7), so a row's name is its **path** rather than its bare name — in
a tray of forty photos called IMG_0431.jpg the folder is the only thing telling
them apart. The dropzone says both things it accepts, and there is a separate
"Upload a folder" beside "New folder" in Screen 5's toolbar, because not everyone
drags.

Also design the refusal. When a file would take a member past their allowance it
is turned away before a single byte uploads, with a row stating the arithmetic
plainly — this file needs 4.2 GB and 1.1 GB remains. Explained and graceful.
Never silent, never scolding.

Neither a refusal nor an unanswered question counts toward the header's "3 of 5
files" — the count would never reach its total.

FRAMES  drop target at rest · mid-drag · the tray with every condition visible at
once · a name-taken row for a file and for a folder · the batch controls with only
some of them applicable · a folder upload showing paths · the tray collapsed · the
over-allowance refusal · the mobile bottom sheet. Light and dark.
```

---

# SCREEN 7 — File action dialogs

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the set of dialogs for acting on a file or folder. They share one shell:
centred, no wider than 480px, on the surface colour, 16px corners, the large
overlay shadow, the page dimmed behind, and the primary action on the right of
the footer.

Rename — one field pre-filled with the current name and pre-selected.
  Primary: "Rename".

New folder — one field, placeholder "Folder name". Primary: "Create folder".
  This one completes instantly, so give it no progress state — nothing heavy is
  happening behind it. Include the inline error for a name already in use here.

Move — a compact folder tree inside the dialog body with expandable branches and
  the current location marked as such. The primary action stays disabled until
  somewhere different is chosen. Primary: "Move here".

Delete — still the dangerous-looking one, and still the confirmation for an act
  with a consequence, but **what it says had to change on 2026-07-28** and the
  paragraph that stood here is kept below because the correction is the point.
  It read: *"it is permanent. There is no trash to recover from, so this dialog
  carries the entire weight of that... Primary in the danger colour: 'Delete
  permanently'."* Screen 17 shipped, and from that moment those sentences were
  describing a product PineVault no longer was — the note at the top of this file
  said "Screen 7's delete dialog keeps its wording", and keeping it left the app
  warning about a consequence it no longer had. A dialog that overstates what it
  is about to do teaches a member to distrust every other warning in the app.

  So: a danger-tinted icon still, the exact name still, and for a folder how many
  things go with it — but the statement is what actually happens. It moves to the
  trash, it can be restored, and it keeps using the allowance until the trash is
  emptied. Primary: **"Move to trash"**. The genuinely irreversible version of
  this dialog lives on Screen 17, where the member can see what is about to go.

Each needs a mid-action state on its primary button and a place inside the body
where an error can appear.

Then design the toasts that follow: small, transient, bottom centre, never
blocking, each carrying both an icon and a word, and each reusing the verb from
the button that caused it — renamed, moved, deleted, created.

FRAMES  all four dialogs · one mid-action · one carrying an error · the four
toasts. Light and dark.
```

---

# SCREEN 8 — Activity panel

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the panel that shows what the server is still doing. After an upload
finishes the file continues to be processed in the background, so a member may
close the tab and return to find work still under way — or to find that something
failed while they were away.

A panel sliding in from the right, 420px wide, becoming a full sheet below 768px.
It opens from a small indicator in the top bar which carries a count while work
is running and holds a persistent error mark when something has failed. That mark
survives closing the browser and clears only when the member has actually looked.
There is no email and no push notification anywhere in this product, so this
indicator is the only way anyone ever learns something went wrong. It has to be
trustworthy without being alarming.

Each entry: an icon for the kind of work, the file name, a status pill, a 4px
progress bar with a percentage while running, and a relative time. Grouped under
work in progress and recently finished. A failure shows one plain sentence and
offers to try again.

Write the status words for someone with no technical vocabulary. "Saving to your
vault", never "replicating chunk 4 of 12". Nothing in this panel may reveal that
files are split into pieces or stored in more than one place.

FRAMES  the panel with work running · with a failure present · empty, saying
nothing is running · the top-bar indicator idle, active with a count, and holding
an error · the mobile sheet. Light and dark.
```

---

# SCREEN 9 — Admin overview

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the admin's overview. Its only purpose is to make problems visible and
fixable. It is a diagnostic instrument, not a dashboard to be proud of — no large
gradient statistic tiles, no sparklines, no invented growth charts, no metric that
exists because the space looked empty.

At the top, the pool. One horizontal bar showing total capacity divided into
segments, one per contributing Google account, with a legend beneath naming each
account and its free space. Above the bar, the plain numbers: how much is used of
how much exists, and how much has been promised to members. Promises may exceed
capacity — an admin is allowed to over-allocate — so show that honestly in the
warning tint with a sentence of explanation. It is a caution, not a failure.

In the middle, the part that matters: what needs attention. When everything is
healthy this list is empty and quietly reassuring. When it is not, each entry is
one specific problem with one specific action beside it — an account whose
permission has lapsed and needs renewing, an account at 94 percent, files that
currently exist in only one copy. Real sentences with real numbers, not counters.

At the bottom, two compact summaries side by side: members, with how many and how
much has been promised to them; and accounts, with how many are healthy and how
many are not. Each links onward to its own page.

Order this page by urgency, never by visual symmetry.

FRAMES  everything healthy · three problems needing attention · the pool
over-allocated · mobile. Light and dark.
```

---

# SCREEN 10 — Accounts in the pool

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the admin's view of the Google Drives that make up the pool. This page is
admin-only and no part of it may ever appear to a member.

A header with the page name, one sentence explaining what a pooled account is,
and a primary "Add account to pool" on the right.

One card per Drive, listed on desktop and stacked below 768px, each carrying: the
Google account address, with the household member who owns it in muted text
beneath; a status pill reading active, permission expired, or error, each with an
icon as well as the word; a capacity bar with used, total and free written out;
when it joined the pool; and two quiet actions — "Renew permission", which appears
only when permission has lapsed, and "Remove from pool".

Never depict a token, a fragment of one, a client secret, or an internal
identifier. The health of an account is a single word and an icon and nothing
else — not even partially masked credentials.

FRAMES  several accounts in mixed health · one with lapsed permission, showing
its renew action · the empty state for a fresh install, which says no Drives have
been added yet, explains in one line that pool capacity comes from linked Google
accounts, and offers the primary action · mobile. Light and dark.
```

---

# SCREEN 11 — Add a Drive to the pool

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the flow for adding a Google Drive to the pool. This is the most delicate
moment in the product, because of an unusual constraint: the admin drives the
entire flow, but only the Drive's actual owner can complete Google's own
permission screen. When the Drive belongs to a member, that member is physically
sitting beside the admin while it happens. The design has to stage that handover
between two people at one keyboard — a generic "Connect Google" button would be
the wrong answer here.

Three steps with a step indicator, on its own page.

Step one, whose Drive. A choice between the admin's own Drive and each household
member, with a muted note that the storage joins the shared pool while the
owner's personal Drive files remain untouched and unseen by anyone.

Step two, the handover. A clear instruction block: the owner of this Drive needs
to sign in at Google's own screen, now, on this device. List in plain words what
they will be asked to approve. A primary button that opens Google's screen, then
a waiting state — waiting for Google — with a way to cancel.

Step three, the outcome. On success: which account joined, how much capacity it
adds, what the pool now totals, and a way to finish. On failure, name the
plausible causes separately — permission was declined, the wrong Google account
was signed into, the connection timed out — each with its own way to try again.

Do not design Google's own screen; represent it as leaving the app and coming
back. Do not display anything Google returns. Keep a quiet standing note in the
flow that only an admin can do this and members never see it.

FRAMES  step one · step two at rest · step two waiting · success · each of the
three failures. Light and dark.
```

---

# SCREEN 12 — Remove a Drive from the pool

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the confirmation for removing a Google account from the pool. This is the
most consequential action in the entire product: it shrinks total capacity, and
it weakens safety, because every file keeping a copy on that Drive loses one.

A dialog with a danger-tinted header mark, stating specifically and in plain
words: which account is going; how much capacity the pool loses and what remains;
how many files currently keep a copy there and that those copies have to be
rebuilt elsewhere first; and whether the rest of the pool has room to rebuild
them.

When there isn't room, the action is blocked outright — a warning block explains
why and the destructive button stays disabled. Do not offer any way to proceed
anyway.

When there is room, require the admin to type the account address before the
button becomes live. Primary in the danger colour: "Remove from pool".

FRAMES  the permitted variant before the address is typed · after it is typed,
button live · the blocked variant · mid-action. Light and dark.
```

---

# SCREEN 13 — Members

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the admin's page for the household's people.

A header with the page name, one sentence, and a primary "Add member".

A row per person on desktop, cards below 768px: an initials pill, their name with
their email in muted text beneath, a pill marking them admin or member, their
storage use as a compact bar with the figures written out beside it, when they
were last active, and three quiet actions — change allowance, reset password,
remove.

The storage bar turns warning as it nears the allowance and danger at or past it,
always with the numbers present so colour never carries the meaning alone.

Beneath the list, one honest line comparing everything promised to members against
what the pool actually holds, tinted with warning when promises exceed capacity,
and explained in a sentence: over-allocation is permitted, but members may meet a
real limit sooner than their allowance suggests.

Then design adding a member, which is a two-part dialog because this app cannot
send email.

  Part one: display name, email, whether they are a member or an admin, and an
  allowance with a unit select beside it.

  Part two, once created: the handover. *Rewritten 2026-07-28 — this described a
  temporary password, and the app no longer has one.* The dialog shows a
  **single-use invite link** once and once only, in a monospaced block with a
  copy control, above a plain instruction to send it to that person however the
  family normally would, and the date it stops working. Opening it is where they
  choose their own password. The warning under it is actionable rather than
  final: the link is not shown again, and resetting their password issues a new
  one, which cancels this. Close is the only way out of this state.

  *Why the change, since this screen's own preamble says the app cannot send
  email:* email was never the point. A password read out loud is overheard,
  written on a note, or forwarded by whoever was asked to pass it on, and works
  from anywhere until somebody uses it. A link goes by exactly the channels a
  spoken password could, and is single-use, expiring and revocable. See
  `ARCHITECTURE.md` §5 "Invite links" and `DESIGN.md` §4.7.

Nothing on this page touches Google accounts. Creating a person and adding a
Drive to the pool are unrelated operations and must not sit visually adjacent.

FRAMES  the list · add member part one · the invite-link handover · the
mobile list. Light and dark.
```

---

# SCREEN 14 — One member

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the page an admin reaches by opening a single member.

A header with their initials pill, name, email, role pill, and a quiet remove
action pushed to the right.

Storage first. A large bar with used, allowed and remaining all written out. An
inline way to change the allowance — a number with a unit select — showing live
what the household's total promised capacity becomes once the change is saved.
If the new figure pushes the household past what the pool holds, warn but allow
it. If the new figure falls below what this person is already storing, block it
and say exactly how much they are using.

Then their recent activity: a short read-only list of uploads and deletions with
times and status pills.

Then access: their role, a way to reset their password, and when they last logged
in. Resetting produces the same one-time **invite-link** handover used when a
member is created — reuse that exact pattern rather than inventing a second one.
Its confirmation says the two things that are true of it: their current password
stops working immediately, and any link they already have stops working too.

This page must never show what files the member has. Not their names, not their
types, not their folder structure, not a count. The admin manages capacity and
access; the isolation between members is real and enforced, and the admin's own
interface is the first place that has to respect it.

FRAMES  default · changing the allowance with the live preview showing · the
warning when the household becomes over-promised · the block when the new
allowance sits below actual use · mobile. Light and dark.
```

---

# SCREEN 15 — Dead ends

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Design three full-page states sharing one restrained layout.

When someone reaches a file that isn't theirs, or a member wanders into an admin
page: they don't have access to this, and there is one way back to their own
files. Do not confirm that the thing exists — a member should learn nothing about
another member's files from this page, not even that a given file is real.

When something has been moved or deleted: this file or folder isn't here any more.

When the server itself fails: something went wrong at our end, with a way to try
again.

At most a single line-drawn icon. Muted text. One primary action each. Never lead
with a numeric error code, never expose anything technical, and never apologise
excessively — a member who mistypes an address should feel gently redirected, not
accused or alarmed.

FRAMES  all three, light and dark.
```

---

# SCREEN 16 — Component sheet

```
CONTEXT
PineVault is a self-hosted web app for one household of 2–6 people. It pools the
family's separate Google Drive accounts into a single shared, redundant storage
space. One person — the admin — links each Drive once and sets each member's
allowance; everyone else just logs in and manages their own files. The pooling,
the splitting of files across accounts and the duplicate copies are invisible
plumbing that members never encounter.

TONE
Calm, precise, trustworthy. A modern professional tool — closer to a well-made
engineering dashboard than to a consumer cloud app. Restrained and confident. No
gradients, no glassmorphism, no 3D renders, no illustration heavier than a line
icon. Function over decoration, but executed sharply.

COLOUR — light
bg #F8FAF9 · surface #FFFFFF · raised #F1F4F2 · sunken #EDF0EE
text #0F1A15 · secondary #4A5A52 · muted #78877F
border #E3E8E5 · border-strong #CBD3CE
accent #0E7350 · hover #0A5C40 · pressed #084832 · tint #E6F2EC · tint-border #BFDCCD
success #0E7350 · warning #9A6410 · danger #B42318 · info #1B5FA8
their tints  #E6F2EC · #FCF3E4 · #FDECEA · #E8F0F9

COLOUR — dark (first-class, designed properly, not inverted)
bg #0B0F0D · surface #121815 · raised #1A211D · sunken #0E1411
text #E9EFEA · secondary #A8B5AD · muted #7C8A82
border #232C27 · border-strong #333E37
accent #4FC48D · hover #6BD3A2 · pressed #38A873 · tint #12291F · tint-border #1E4433
success #4FC48D · warning #E0A94A · danger #F97066 · info #6BA6E8
their tints  #12291F · #2A2113 · #2A1614 · #12212F

TYPE
Inter. Sizes 12 / 13 / 14 / 16 / 20 / 24 / 30px — body is 14, because this is a
dense working tool, not a marketing page. Tracking -0.01em at 20px, -0.02em at
24px and above, 0 below. Weights 400, 500, 600 only. Body line-height 1.55,
headings 1.2. Tabular lining numerals on every figure, size, percentage and date
so columns align. Monospace only for credentials. Sentence case everywhere.

SPACE  4px scale — 4 8 12 16 24 32 48 64. Compose only from these steps.
RADIUS 8 on inputs and buttons · 12 on cards · 16 on overlays · full on pills.
DEPTH  Cards are defined by 1px borders, never shadows. Shadow belongs only to
things that float: sm 0 1px 2px rgba(15,26,21,.06) · md 0 4px 12px rgba(15,26,21,.08)
plus 0 1px 3px rgba(15,26,21,.06) · lg 0 16px 40px rgba(15,26,21,.14) for overlays.
FOCUS  A 2px accent ring at 2px offset over a 3px accent-at-20% halo. On every
interactive element, in both modes.
MOTION 150–200ms, cubic-bezier(.2,0,0,1). Nothing decorative. Show the still
equivalent for reduced motion.

UNIVERSAL RULES
Deliver light and dark · AA contrast in both · colour never carries meaning alone,
always pair it with a word or icon · never depict a token, key, secret or internal
ID, even masked · members never see any Google-account control · no previews or
thumbnails of file contents, type icons only · no sharing, public links or comments
· errors are plain language with a way forward · a button names what happens
("Save changes", not "Submit") and the same verb returns in the toast that follows.

── THE SCREEN ──────────────────────────────────────────────────────────

Produce one sheet showing every reusable piece of PineVault in every condition,
in both modes, laid out for reference rather than for display.

Buttons in four kinds — primary filled with the accent, secondary outlined, ghost
as text alone, destructive — each at rest, hovered, keyboard-focused, pressed,
disabled, and mid-action, at 32px and 36px heights.
Fields — text, password with reveal, select, multi-line, checkbox, radio, switch
— each at rest, focused, filled, carrying an inline error, and disabled.
Status pills — active, permission expired, error; and waiting, running, finished,
failed. An icon and a word on every single one.
The storage bar at normal, nearing the limit, and past it, always with figures.
A file row as a desktop table row and as a mobile card, at rest and hovered.
The folder path, short and collapsed behind an ellipsis.
Toasts in success, error and neutral.
The dialog shell with header, body and its pair of footer actions.
Skeletons for a file row, a card and a summary block.
The reusable empty state pattern: light icon, headline, one line of guidance, one
action.

Show every piece with its keyboard focus treatment. Label each with the name the
team will use for it in code.

Then add a contrast audit: text, secondary text, muted text, the accent, and each
of the four meaning colours, checked against every surface they sit on, in both
modes. Flag anything that fails AA rather than nudging a value to make it pass.
```

---

> **Screens 17 and 18 were added on 2026-07-28**, with the three structural gaps they close
> (`DESIGN.md` §4.6, `ARCHITECTURE.md` §11). They deliberately do **not** repeat the COLOUR / TYPE /
> SPACE preamble the screens above carry: those blocks describe the v1 palette, which `DESIGN.md` §6.2
> superseded on 2026-07-28 with design system v2, and copying a stale palette into two new prompts is
> how it would come back. The CONTEXT, TONE and UNIVERSAL RULES blocks apply unchanged; for tokens,
> read `DESIGN.md` §6.2 and `frontend/src/styles/tokens.css`, which are the machine-readable truth.

# SCREEN 17 — Trash

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2) — not the palette blocks above.

── THE SCREEN ──────────────────────────────────────────────────────────

Design where a member's deleted files wait. Every member has one, including the
admin; there is no admin view of anyone else's.

The point of this screen is that a mistake is survivable. Until now deleting was
final the moment it was confirmed, and this is the answer to that — so it should
feel unhurried and reassuring rather than like a warning area.

One row per delete, newest first, not one per file: a folder deleted with fifty
files in it is one thing the member did and one thing they can undo. Each row
carries a type icon, the name, when it was deleted, what it holds (a size for a
file; a file count and a size for a folder), and the date it will be removed for
good. State that as a date, never as a countdown — it is the last moment a
decision can be made.

Two actions per row, both permanently visible rather than revealed on hover: a
secondary "Restore" and a ghost "Delete for good". The file row idiom elsewhere
hides its actions until hover, and that is wrong here — these are the two
decisions the screen exists to offer, and hiding either leaves a touch user
unable to restore anything.

Above the list, state plainly how much of the member's allowance the deleted
files are still holding, and that emptying the trash returns it immediately.
This is the one thing about the screen that would otherwise surprise someone:
they deleted 4 GB and the usage bar did not move. Say it before they wonder.

"Empty trash" sits with the page title as a secondary action, not a destructive
one — the confirmation is where the danger lives.

Deleting for good confirms, in the Screen 7 dialog: name the thing, say it is
removed from PineVault and from the Drives holding it, quote the space freed,
and say it cannot be undone. Emptying confirms the same way over the whole set.
Restoring never confirms — it is the safe direction.

Restore can fail for two reasons and both are ordinary: the folder it lived in is
in the trash too, or something has taken its name since. Say which, and what to
do about it. Neither is an error state for the screen.

FRAMES  several items including a folder · empty · loading as skeleton rows ·
the delete-for-good confirmation · a failed restore. Light and dark.
```

---

# SCREEN 18 — Settings and maintenance

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2) — not the palette blocks above.

── THE SCREEN ──────────────────────────────────────────────────────────

Design the admin's settings screen. Until now there was no settings surface
anywhere in this product: every tunable was an environment variable or a constant
in the source, and the admin's only levers were per-member quota and the four
account actions. This is the largest piece of control the admin was missing.

A stack of cards, in the order an admin works down them: Maintenance first
(below), then **Recovery file** and **Restore drill** (both below, added
2026-07-28), then Redundancy, Uploads and deleted files, New members, Sign-in.
Each card opens with one line saying what the whole group is for, so a field's own
help can stay one sentence about that field.

Each setting is a label, that one sentence about what moving it does, the value
with its unit beside it, and its own Save. Not a form-wide Save — these are
independent policies, and one button over eight of them makes changing the
redundancy guarantee feel like the same act as changing the trash window.

A setting nobody has touched carries a quiet "Default" pill. One that has been
changed carries an inline text undo instead — "back to default (8 MB)" — never a
third button competing with Save. Where a change only shapes future work, say so
under the field rather than leaving anyone to assume it is retroactive.

Values are typed in units a person uses: 8 MB, not 8388608; 1 day, not 86400000.
Out of range is caught in the field and named as a range in the same units. The
field never silently corrects a number — what is shown is always what is in force.

The Maintenance card is first because it is the one that reports rather than
configures. It lists the seven scheduled tasks, each with one already-worded
sentence about its last pass, a status pill, when, and a **Run now** (added
2026-07-28). Four pill states, each carrying its word as well as its colour:
Done, Left work, Failed, Never run. "Left work" is the important one — a pass
that finished and still left something outstanding is neither a success nor a
failure, and collapsing it into either is how a pool stops repairing itself while
this screen says it is fine.

The card's head carries **Run everything now** beside its own pill. A report with
no way to act on it is half a control, and this is also how an admin finds out
whether the external scheduler they just set up actually works. Both buttons say
what they really do: the work goes on a queue, so the answer is "queued — it will
run within a minute", never a result that has not happened yet.

When nothing has reported in for too long — or ever — the card leads with a
warning banner saying so and what it means in consequences rather than in
mechanism: missing copies are not being rebuilt, lapsed permissions are not being
noticed, deleted files are never cleared. A household that never set up the
external scheduler is the common case, and it should read as a thing to go and
do, not as a fault.

When the master key is being rotated, an informational banner reports the
progress in pieces remaining and says plainly that nothing is unreadable while it
runs, and that the previous key must stay configured until it reaches zero. Show
the key *labels* only. Never a key, never anything derived from one.

**The Recovery file card** (added 2026-07-28, `DESIGN.md` §4.7). The files on the
pooled Drives are encrypted, and the only record of how to read them back is this
app's database — so losing it loses every file even if the master key is safe.
This card says that in the numbers an admin recognises (how many files, pieces and
copies are at stake), and gives them one file to download and keep beside the key.
Its pill says where the file lives: "Download only" or "Kept in the pool". When
pool copies are on, the card states both halves of that trade in a sentence each —
the vault becomes rebuildable from the Drives and the key alone, *and* the key
plus one Drive becomes enough to read everything. Never a key, never a label,
never a byte of the file's contents on screen.

**The Restore drill card** (added 2026-07-28, `ARCHITECTURE.md` §7). One paragraph
saying what pressing it does to the real Drives — store a small test file of the
app's own making, destroy one of its copies at Google, check the loss is noticed
and rebuilt, read it back byte for byte, clean up — and that none of the
household's files are involved. Then the last result as a sentence and a date, and
one button: "Run the drill", or "Run it again" once there is a date. Five pill
states: Passed, Found a problem, Could not finish, Running, and **Never run**,
which is where every household starts and is the reason the card exists.

It confirms before it runs, and the confirmation is deliberately **not** the
danger-tinted dialog with the red button that deleting uses: this destroys nothing
of anybody's, and dressing it as though it might would teach an admin to hesitate
over the one action this product wants them to repeat.

FRAMES  the full screen with maintenance healthy · with maintenance never run ·
a single setting card in detail, at default and changed and mid-error · the
rotation banner · the recovery-file card in both states · the drill card never-run
and passed, plus its confirmation. Light and dark.
```

---

# SCREEN 19 — Search and the lenses

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2).

── THE SCREEN ──────────────────────────────────────────────────────────

Design the one screen that looks at a member's whole tree rather than one folder
(DESIGN.md §4.8). Every member has one; there is no admin view of anyone else's.

The file browser could only ever show a single folder, filtered by name within it.
So a household a year into using the vault had no way to answer "where did I put
that", and no way at all to see what was filling an allowance. This screen is both
of those questions.

One page, four views, switched by a <SegmentedControl> in the page header: Search,
Recent, Starred, Large files. They are one thing rather than four, because each is
the same query with different defaults — and two screens would mean two
definitions of "recent" that drift apart.

In Search, a card of filters: name contains, kind (files/folders/both), size as
named bands rather than two byte fields, space, changed-after and changed-before.
Bands because "bigger than 100 MB" is the question somebody actually has, and
"minBytes = 104857600" is the same question written so nobody types it right. A
Clear appears in the card's head only once something is set.

Until a filter is set, the results card is an empty state that says what can be
searched — not a list of everything, which is what Recent already is.

Each result row carries the type icon, the name, a star if it is starred, and
underneath: **the folder path**, the size, the date. The path is the load-bearing
part. Without it two results called IMG_0431.jpg are indistinguishable and the
screen is useless; with it a member can tell which one they meant. At the top
level of a space, say "Top level" rather than leaving it blank.

Actions per row, and they are about getting somewhere rather than doing something:
Preview when the app can render it, Download, and Show — which opens the browser
at the folder the file lives in, in the right space. A folder result gets one
action, Open.

Say how many matched, and be honest when the page is capped: "Showing 100 of 214",
never "100 items". Rows, not the file table — a result has a path and the table's
columns have nowhere to put one.

Starred, when nothing is starred, is not an error and not the same empty state as
a search that missed: it says how starring works, because a member arriving from
the sidebar has not tried and failed, they have not started.

FRAMES  Search with no filters set · Search with results including two same-named
files in different folders · Recent · Starred empty · Large files · loading as
skeleton rows · a failed search. Light and dark.
```

---

# SCREEN 20 — Preview

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2).

── THE SCREEN ──────────────────────────────────────────────────────────

Design opening a file without downloading it (DESIGN.md §4.8).

Full-window, not the Screen 7 dialog. That shell caps at 480px for good reasons
and none of them apply to a photo. A bar across the top: the name, the size and
date under it, a secondary Download, and a close. The file itself fills the rest.

Four kinds: images, PDF, plain text, markdown. Nothing else — and the ones left
out are left out on purpose. Say so in the frame notes: an SVG can carry a script,
so rendering one from the API's own origin would hand a member's file the session
cookie. It downloads instead.

Two states that are not errors and must not look like them:

  · **too large** — a preview pulls the whole file back out of Google and
    decrypts it, so past a size the admin sets, clicking offers the download
    instead. Say the size, so the sentence explains itself.
  · **a kind we don't render** — the same shape of answer. One line, and a
    primary "Download instead".

Loading is worth designing rather than hiding. The bytes are coming from Google
and being decrypted, which is genuinely slow (DESIGN.md §5, honest about being
cloud-backed): a skeleton the shape of the content, and one line saying the file
is being fetched from the vault.

Stepping matters. Left and right arrows, and arrow keys, move to the previous and
next previewable file *in the folder as it is currently sorted* — skipping the
ones that cannot be previewed, because a chevron that opens a "can't show this"
panel is worse than no chevron. Hide each arrow when there is nothing that way.

Escape closes. Focus starts on the close button, so a keyboard user is never
stranded inside an image.

FRAMES  an image · a PDF · markdown · plain text · loading · too large · a kind
that can't be shown · first and last file in a folder (one arrow each). Light and
dark.
```

---

# SCREEN 21 — Your account

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2).

── THE SCREEN ──────────────────────────────────────────────────────────

Design the screen a member reaches from "Your account" in the sidebar identity
menu (DESIGN.md §4.9). It is the only screen in the app that is entirely about the
person looking at it.

Until this existed a member could change nothing about themselves. A new password
meant asking the admin to *reset* it — which issues a fresh invite link and ends
every session they had, an enormous answer to a small request. A display name
could not be changed at all. And nobody could see where they were signed in.

Three cards, each with its own Save. Independent things, and one button over all
of them would make renaming yourself feel like the same act as changing a
password — the same argument Screen 18 makes for per-setting saves.

**Who you are.** Display name, editable, with a line saying it doesn't change how
you sign in. Email, shown and disabled — and the disabled state carries a reason
rather than being silently grey: it is your sign-in identity, and changing it needs
a verification email this app cannot send. Save is disabled until the name differs.

**Password.** Current, new, new again, with the strength meter from Screen 3 under
the new one. Before the button, say the consequence plainly: changing it signs you
out everywhere else, in case somebody else knew the old one. That is reassurance,
not a warning.

**Where you're signed in.** One row per session: the device said the way a person
would recognise it ("Chrome on Windows"), the address, when it started and when it
expires. The one you are using carries a "This device" pill and no sign-out button
— offering it would be offering to log you out of the screen you are on. Every
other row gets a ghost "Sign out". The card's head carries "Sign out everywhere
else", and only when there is somewhere else.

Never show a session token, or anything that could be one. A list of sessions must
not be a list of ways to become them.

Signing out everywhere else confirms, and says how many places it affects — but
**not** in the danger-tinted dialog: nothing is destroyed, and the remedy is to
sign in again (DESIGN.md §5, "a confirmation should be proportionate").

Close with the sentence that makes the card actionable rather than merely
informative: if you see somewhere you don't recognise, sign it out and change your
password.

FRAMES  the full screen · sessions loading as skeleton rows · one session only
(no "everywhere else" button) · several including an unfamiliar one · the
confirmation · a rejected current password. Light and dark.
```

---

# SCREEN 22 — Preferences

```
CONTEXT, TONE, UNIVERSAL RULES  as Screen 12.
TOKENS  DESIGN.md §6.2 (design system v2), plus the three layers added with this
        screen: --row-height/--row-pad-y (data-density), data-motion, and the
        two higher-contrast palettes (data-contrast).

── THE SCREEN ──────────────────────────────────────────────────────────

Design the screen a member reaches from "Preferences" in the sidebar, and from
the identity menu beside "Your account" (DESIGN.md §4.10). Screen 21 is the one
screen about *who* the person is; this is the one about how the app should behave
*for* them.

Until this existed, every decision about how PineVault looks and behaves was
made once, for everybody, in a source file. The theme was the only exception and
it was a two-position toggle. A household of two to six people does not share one
pair of eyes.

**It is not Screen 18.** That screen is household-wide policy — copies per file,
trash retention, sign-in limits — and it is admin-only. This affects nobody but
the person setting it, which is what makes it member-facing at all. An admin has
both and sees both in the nav, under two different names and two different
glyphs: a cog for the system, sliders for how it looks.

Seven cards, in the order somebody is likely to have come for them: Appearance,
File browser, Sizes and dates, Confirmations, Notifications, Offline data, Motion
and contrast. Each opens with one line saying what the whole group is for, so a
field's own help can stay one sentence about that field — the same structure
Screen 18 uses, for the same reason.

**No Save button anywhere on the screen, and that is the one place this
deliberately departs from Screen 18.** That screen gives each setting its own
Save and the argument is sound: independent policies should not share a button.
Here each control is *already* independent, and one thing more is true — a
preference has no dangerous value. There is nothing to review before committing,
and the result is visible the instant it lands, because the screen is drawn with
it. So the control **is** the save. It applies immediately and rolls back with
the reason if the server refuses.

Each row: the label on the left with a quiet "Default" pill when nobody has
touched it, the one sentence under it, and the control right-aligned at a fixed
column width so a card's worth of them line up down one edge — a column of
switches at four different widths reads as four unrelated settings. A row that
has been changed carries an inline "Back to default" instead of the pill. Never a
third button competing with the control it would undo.

Controls are segmented controls, because every choice here is two or three
mutually exclusive options all worth seeing at a glance. The one exception is
"Open in", which lists the member's own spaces and so is a select, with
"Whichever comes first" as its first entry rather than an empty state.

**Appearance** — theme with *three* options, light / dark / match my device. The
third is the reason this screen exists at all and it does not overturn
DESIGN.md §6.2: that rule is about not *inferring* a theme before anybody has
said anything, and somebody choosing "match my device" has said something. When
it is selected, the card adds a line saying which one is showing right now and
that it will change with the device. Then row height, comfortable or compact.

**File browser** — what a folder opens as (table or grid), what it is sorted on,
which direction, and which space. Say under the group that these decide how a
folder *opens*: the toolbar still switches layout and the column headers still
sort, for this visit. Default means default, not mandatory.

**Sizes and dates** — binary (KiB, MiB, GiB) or decimal (KB, MB, GB), timestamps
relative or exact, and the date format as three unambiguous samples: "5 Mar
2026", "Mar 5, 2026", "2026-03-05". Show the samples as the labels themselves,
because a format is the one thing a name describes worse than an example does.

**Confirmations** — ask before deleting, on or off. The help has to carry the
whole reason it is safe to turn off: it goes straight to Trash, where it can
still be restored, and deleting for good always asks whichever way this is set.
Do not dress this as a warning. It is a member declining a click, not disabling a
safety net.

**Notifications** — three events, each with "Tell me" or "Stay quiet": an upload
finished, an upload failed, nearing the allowance. The group line says that
everything is recorded in the activity panel either way and this is only about
the pop-up. Close the card with the member's actual usage as a figure and a
percentage, because a threshold you cannot see is a promise you cannot check.

**Offline data** — one switch and one button, in that order and in the same card.
The switch is "keep file names on this device", and its help says both halves of
what off means: nothing is stored between sessions, and the app will say it
cannot reach the server rather than showing a stale listing. The button is "clear
offline data on this device" and it names what it is about to remove, counting
any uploads still waiting for a connection, because those are the one thing
genuinely lost. Scope every sentence to *this device* — that is the only truthful
scope. Its confirmation is **not** the danger-tinted dialog: nothing in the vault
is destroyed and the remedy is to open the app with a connection.

**Motion and contrast** — reduce motion and higher contrast, each with three
options: match my device / always / never. The group line says these follow the
device unless told otherwise. "Never" is not a mistake in the list — a member
whose device asks for reduced motion and who would rather it didn't here is
exactly who an override is for.

There is deliberately **no "reset everything"** button. Each row has its own way
back, which is where somebody actually wants to go; one button that undid seven
unrelated decisions is the shape of thing Screen 18 already rejected.

FRAMES, light and dark
  the full screen at every default
  the full screen with several changed, showing the pills replaced by undos
  the Appearance card with "match my device" selected, showing the extra line
  one card mid-save, and one with a rejected save reported
  the whole screen loading, as skeleton rows matching the real field geometry
  the offline-data card with uploads queued, and its confirmation
  the whole app in higher contrast, light and dark, so the palette can be judged
  the file browser in both layouts and both row heights — the four states this
    screen is really about
  mobile, where the control drops under its own label
```
