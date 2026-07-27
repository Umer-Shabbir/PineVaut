# PineVault — screen-by-screen design prompts

Sixteen prompts. **Each one is self-contained** — the full design system is repeated inside every prompt, so you paste one prompt, get one screen, and never need to prepend anything.

---

## Before you start

**The palette below superseded `DESIGN.md` §6.2 — and has now been signed off and moved into it (2026-07-27).** It keeps the pine-green identity and the calm, utilitarian personality, but modernises the execution: a deeper and cleaner accent, layered neutrals instead of flat ones, softer radii, a 14px body size appropriate to a dense tool, and tabular numerals so figures line up. `DESIGN.md` §6.2 now describes these tokens, and `frontend/src/styles/tokens.css` implements them — so the three agree, and the copies repeated inside each prompt below are for pasting convenience rather than authority.

**Product decisions baked into these prompts** (gaps the three docs left open — confirm or overrule):

| Decision | Reason |
|---|---|
| No email of any kind | A home server can't reliably send it. Admin hands over a one-time temporary password instead. |
| No self-service password reset | Follows from the above — members ask the admin. |
| Filter within the current folder, no global search | No search route exists in `ARCHITECTURE.md` §8. |
| No trash, no undo — delete is permanent | `nodes.state` has no deleted value; adding one is a schema change. |
| No previews or thumbnails, ever | Previews are impossible under security Model 3, which §6 keeps as a live upgrade. |
| Bulk move and delete, but no bulk download | Zipping server-side is heavy work — golden rule §2 #7. |
| Failure notices are in-app and persistent | Push needs the PWA phase; email is excluded above. |
| Admin uses the identical Files screen, with an allowance | `DESIGN.md` §2 — isolation between members is real, including for the admin. |

**Two states were added after these prompts were written (both 2026-07-27, both signed off).**

*Screen 6 and Screen 8 — a **`queued`** upload row.* The PWA phase lets a file chosen while offline be held in the browser and sent when the connection returns. These prompts enumerate the upload states without an offline one because offline was a later phase at the time. Reusing `waiting` was the alternative and it would have misled — `waiting` means "queued behind another transfer, moving shortly", and this means "nothing will happen until your connection comes back", so the row says exactly that and offers a cancel. See `ARCHITECTURE.md` §2.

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

Design the screen a member meets the first time they log in, after the admin has
handed them a temporary password in person. They cannot go anywhere else until
they have chosen their own.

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

Above the table, a toolbar: on the left a secondary "New folder" button, on the
right a text field labelled "Filter in this folder" that narrows the visible rows
as it is typed. This filters the current folder only. Do not design it as a
global search, do not add scopes, do not add recent searches, do not add a
command palette.

A checkbox at the head of each row allows selection. When anything is selected, a
bar replaces the toolbar stating how many items are chosen and offering move and
delete. There is no bulk download — do not add one.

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

First, uploads resume: a large file survives a dropped connection and picks up
where it stopped. Second, once the bytes have arrived the server keeps working on
the file for a while, securing it and writing duplicate copies. That second phase
has no bytes moving and no meaningful percentage, and it is exactly where a naive
design looks broken. Make the two phases visibly different from each other.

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
  failed      danger tint, one plain sentence of cause, and a retry

Also design the refusal. When a file would take a member past their allowance it
is turned away before a single byte uploads, with a row stating the arithmetic
plainly — this file needs 4.2 GB and 1.1 GB remains. Explained and graceful.
Never silent, never scolding.

FRAMES  drop target at rest · mid-drag · the tray with every condition visible at
once · the tray collapsed · the over-allowance refusal · the mobile bottom sheet.
Light and dark.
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

Delete — the only dangerous one, and it is permanent. There is no trash to
  recover from, so this dialog carries the entire weight of that. A danger-tinted
  icon, the exact name of the item, a plain statement that it cannot be undone,
  and for a folder, how many things go with it. Primary in the danger colour:
  "Delete permanently".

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

  Part two, once created: the handover. The dialog shows a temporary password
  once and once only, in a monospaced block with a copy control, above a plain
  instruction to pass it to that person however the family normally would, and a
  clear warning that it will not be shown again. The member will be required to
  choose their own password the first time they log in. Close is the only way out
  of this state.

Nothing on this page touches Google accounts. Creating a person and adding a
Drive to the pool are unrelated operations and must not sit visually adjacent.

FRAMES  the list · add member part one · the temporary password handover · the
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
in. Resetting produces the same one-time temporary password handover used when a
member is created — reuse that exact pattern rather than inventing a second one.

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