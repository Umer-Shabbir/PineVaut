# AGENTS.md

> Operating instructions for any AI agent working on this codebase.
> Read this first, then `ARCHITECTURE.md` (how it's built) and `DESIGN.md` (why, and what it does for users).
> These three files are the **source of truth**. If code and docs disagree, the docs win — update the code, or update the docs deliberately and say so.

---

## 1. What we're building

**PineVault** — a self-hosted web app that pools the Google Drive storage of a small group (one family) into a single logical storage space, while keeping each member's data private. An admin links each member's Drive once; from then on members just log into the app. The app stores files across the pooled accounts with redundancy, enforces per-user quotas against the shared capacity, and presents everything through a browser UI (later installable as a PWA).

Scale: **~2–6 users**. This is a personal system, not a SaaS. Optimise for correctness, security, and simplicity over throughput or horizontal scale.

---

## 2. Golden rules (never violate these)

These are hard invariants. Do not "optimise" them away, and flag to the human if a task seems to require breaking one.

1. **Consult the docs before doing ANYTHING.** Before starting any task — planning, coding, answering, running commands — re-read this file and the relevant sections of `ARCHITECTURE.md` and `DESIGN.md`. These three files are the source of truth. Act on what they say, not on memory or assumption. When a task touches a documented area, state which doc section governs it. If the docs don't cover something, treat it as an open question (§11), don't invent an answer.
2. **Never leave a server or long-running process alive.** If you start a backend server, frontend dev server, local database, or any long-running/background process to test or verify something, you MUST kill it when done — in the same task, before yielding. Track every process you start and shut it all down (stop the process, free the port). Never leave orphaned servers, hanging ports, or background jobs running. Prefer short-lived checks (build, typecheck, a single test run) over starting a live server at all.
3. **No Google OAuth tokens ever reach the client.** Tokens live only in the backend, encrypted at rest. The browser holds an app session and opaque file references only. See `ARCHITECTURE.md` §Auth.
4. **Authorize every reference on every request.** A file/folder reference (node id) is meaningless without an authorization check against the current session: `session + reference → can this user access this node? → then act`. Never fetch, serve, delete, or move a node by id without that check. This is the single most important *security* rule — its absence is an IDOR vulnerability.
5. **Never log secrets.** No OAuth tokens, refresh tokens, encryption keys, passwords, or session tokens in logs, error messages, or responses. Redact.
6. **Encryption keys are never stored next to the ciphertext.** The master key comes from the environment/secret store, not from a Postgres column sitting beside the encrypted data.
7. **Heavy work goes on the queue, never inline in an HTTP handler.** Uploads, chunking, encryption, replication, rebuilds, and Drive transfers are background jobs (pg-boss). HTTP handlers stay fast and return job references.
8. **Respect Google API limits.** Every call that hits Google (via the `googleapis`-based Drive client, `src/drive/`) must tolerate rate limiting with exponential backoff + retry. Centralize this in the Drive client wrapper rather than re-implementing it per call site.
9. **Don't roll your own crypto.** Use vetted primitives (Node `crypto` / AES-256-GCM, `argon2` for password hashing). No custom ciphers, no custom KDFs.
10. **Frontend and backend share no code.** They are two independent projects in separate root folders (§4). Never import across the boundary; the only contract between them is the HTTP API documented in `ARCHITECTURE.md`.
11. **Account linking is admin-only.** Adding a Google Drive to the pool exists solely in the admin interface. There is NO member-facing flow to add, link, or unlink accounts — never build one, never expose an account-linking route or UI to members. Members only manage their own files within their quota. See `DESIGN.md` §Key user flows and `ARCHITECTURE.md` §Auth.

If a requested change conflicts with any golden rule, stop and ask.

---

## 3. Tech stack (authoritative)

Do not introduce alternatives without asking. These were chosen deliberately (rationale in `DESIGN.md` §Decision records).

| Layer | Choice |
|---|---|
| Frontend | React + Vite + TypeScript |
| PWA | `vite-plugin-pwa` (Workbox) — **built** as of 2026-07-27 (`ARCHITECTURE.md` §2). The service worker precaches the shell only and is given no `/api` route, on purpose |
| Backend | Node.js + Express + TypeScript |
| Auth | Better Auth (identity) + backend-mediated Google OAuth (Drive access) |
| Database | PostgreSQL, hosted free on [Neon](https://neon.tech) |
| ORM | Drizzle |
| Job queue | pg-boss (Postgres-backed queue, same database — no Redis) |
| Storage engine | `googleapis` (official Google Drive client), called in-process — no rclone, no daemon |
| Uploads | Resumable/chunked (tus protocol) |
| Password hashing | argon2 |
| Deployment | No Docker. One Node.js service (API + job runner) on a free host (e.g. Render); static `frontend/` build on a free static host (e.g. Render Static Site / Vercel / Cloudflare Pages). See `ARCHITECTURE.md` §9. |

TypeScript everywhere, `strict: true`. No JavaScript source files.

---

## 4. Repository layout

**Two fully independent projects** at the root: `frontend/` and `backend/`. They share **no code** — no shared package, no cross-imports, no symlinked types. Each has its own `package.json`, its own dependencies, its own build. The only thing connecting them is the HTTP API contract (documented in `ARCHITECTURE.md` §API surface). This is a golden rule (§2 #10), not a preference.

```
/
├── AGENTS.md              # this file
├── ARCHITECTURE.md
├── DESIGN.md
├── .env.example           # every required env var, with dummy values
│
├── frontend/              # React + Vite PWA — self-contained, no backend imports
│   ├── package.json
│   ├── src/
│   │   ├── pages/         # top-level views (browse, upload, admin, login)
│   │   ├── components/    # UI components
│   │   ├── api/           # typed client for the backend HTTP API
│   │   ├── types/         # frontend-owned types/DTOs (defined here, NOT imported from backend)
│   │   └── lib/           # frontend utils
│   └── ...
│
└── backend/               # Node + Express — API and in-process job runner, one entrypoint
    ├── package.json       # self-contained, no frontend imports
    ├── src/
    │   ├── index.ts       # the only entrypoint — starts the API and the pg-boss job runner
    │   ├── routes/        # HTTP route handlers (thin)
    │   ├── services/      # business logic (auth, storage, quota, drive)
    │   ├── jobs/          # pg-boss processors + queue definitions
    │   ├── db/            # Drizzle schema + migrations + client
    │   ├── drive/         # googleapis-based Google Drive client (chunk transfer, rate-limit/retry)
    │   ├── auth/          # Better Auth config + token broker
    │   ├── types/         # backend-owned types/DTOs
    │   └── lib/           # backend utils (crypto, errors, logging)
    └── ...
```

There is no `docker-compose.yml` and no Dockerfile anywhere in this repo — deployment is Docker-free (`ARCHITECTURE.md` §9). Don't reintroduce one without updating this doc and `ARCHITECTURE.md` §9 first.

- Handlers in `backend/src/routes/` must be thin: parse input, authorize, call a `service/`, shape the response. Business logic lives in `services/`.
- **Types are defined independently on each side.** The frontend does not import backend types and vice versa. When the API contract changes, update both sides to match it and update `ARCHITECTURE.md` §API surface — that doc is the shared reference, not shared code.

---

## 5. Running the project

No Docker, on the dev machine or in production (`ARCHITECTURE.md` §9). Each project (`frontend/`, `backend/`) runs with its own package manager scripts, straight on the host.

```bash
cp .env.example .env         # then fill in real values, including a Neon DATABASE_URL

# in backend/
pnpm install
pnpm db:migrate              # apply migrations
pnpm db:seed                 # create the admin account from ADMIN_* (DESIGN.md §8)
pnpm dev                     # starts the API + in-process job runner (tsx watch)

# in frontend/, separately
pnpm install
pnpm dev                     # Vite dev server, proxies /api to the backend (vite.config.ts)
```

`DATABASE_URL` points at a free [Neon](https://neon.tech) Postgres branch by default — there is no local Postgres container to start. A local Postgres install works too if you want to develop offline, but isn't required. There is no Redis and no `rclone` binary to install; the job queue (pg-boss) and the Drive client (`googleapis`) are both plain npm dependencies of `backend/`.

In production, `backend/` deploys as a single Node web service (`pnpm build` then `pnpm start`) and `frontend/` deploys as a static build (`pnpm build` → `dist/`) — see `ARCHITECTURE.md` §9 for the specific free-tier hosts and their constraints.

Never commit `.env`. Always keep `.env.example` in sync when you add a new variable.

---

## 6. Commands

Each project (`frontend/`, `backend/`) has its own `package.json` and is run from its own folder. Don't invent new script names without adding them to that project's `package.json` and noting it here.

```bash
# run inside frontend/ or backend/ as appropriate
pnpm dev          # run in watch mode  (LONG-RUNNING — see server rule below)
pnpm build        # production build — in backend/ this type-checks and emits nothing, because
                  #   production runs the sources through tsx (`pnpm start`). ARCHITECTURE.md §9.
pnpm typecheck    # tsc --noEmit, must pass with zero errors
pnpm lint         # eslint, must pass
pnpm test         # unit/integration tests

# backend only
pnpm db:generate  # generate Drizzle migration from schema changes
pnpm db:migrate   # apply migrations
pnpm db:seed      # create/confirm the admin account from ADMIN_* env vars (idempotent)
pnpm db:restore-metadata <file.pvbak>
                  # restore a sealed metadata backup into a fresh, empty, migrated database.
                  #   ARCHITECTURE.md §6, §9 "Restoring from a metadata backup". Refuses a database
                  #   that already holds any of the data it would write.
```

`pnpm db:seed` is the only way an `admin` comes into existence (`DESIGN.md` §8, `ARCHITECTURE.md` §5) — self-signup always produces a `member`. It is safe to re-run and never overwrites an existing password.

`pnpm` is the package manager. Do not mix in npm/yarn lockfiles.

**Server lifecycle (golden rule §2 #2).** `pnpm dev` (in either project) and anything else that stays alive are long-running processes. To verify your work, prefer `pnpm typecheck`, `pnpm lint`, `pnpm build`, and `pnpm test` — these exit on their own. If you genuinely must start a live server, start it, do the check, then **kill it and free the port before ending the task** (terminate the dev process). Never hand back with a server still running.

---

## 7. Coding conventions

- **TypeScript strict.** No `any` unless justified with a comment. Prefer explicit return types on exported functions.
- **Errors:** throw typed errors; a central Express error handler maps them to safe HTTP responses. Never leak internals (stack traces, SQL, tokens) to clients.
- **Validation:** validate all external input (HTTP bodies, params, query) at the boundary before it reaches a service. Use a schema validator (e.g. Zod). Untrusted input is never trusted.
- **Async:** always `await`; no floating promises. Handle rejections.
- **Naming:** `camelCase` for variables/functions, `PascalCase` for types/components, `snake_case` for DB columns.
- **Comments:** explain *why*, not *what*. No commented-out code in commits.
- **Secrets:** only from `process.env`, loaded once in a typed config module. Never hardcode.
- **No shared code across the boundary:** the frontend and backend never import from each other. DTOs are defined independently in each project's `types/` folder and kept consistent by hand against the API contract in `ARCHITECTURE.md`. If you're reaching for a shared package, stop — that violates golden rule §2 #10.

---

## 8. Git & workflow

- Small, focused commits. Conventional-commit style messages: `feat:`, `fix:`, `chore:`, `refactor:`, `docs:`, `test:`.
- One logical change per PR/commit. Don't bundle unrelated refactors with features.
- Before considering a task done, run the Definition of Done checklist (§9).
- If you change behaviour described in `ARCHITECTURE.md` or `DESIGN.md`, update that doc in the same change.

---

## 9. Definition of done

A task is complete only when:

- [ ] The relevant docs were consulted before starting (§2 #1).
- [ ] The change is within the scope that was asked for — no unrequested features, files, or refactors (§11).
- [ ] `pnpm typecheck` passes with zero errors.
- [ ] `pnpm lint` passes.
- [ ] Relevant tests exist and `pnpm test` passes.
- [ ] No golden rule (§2) is violated — re-read them for anything touching auth, tokens, file access, or crypto.
- [ ] **No server or long-running process was left running; every port opened was freed (§2 #2).**
- [ ] Frontend and backend still share no code (§2 #10).
- [ ] New env vars are in `.env.example`.
- [ ] Docs updated if architecture/design/behaviour changed.
- [ ] No secrets, tokens, or keys in code, logs, or responses.
- [ ] Nothing was invented that isn't grounded in the docs or verified against real sources (§11).

---

## 10. When to stop and ask the human

Ask before proceeding if a task would:

- Weaken or bypass any golden rule (§2).
- Change the security model (e.g. move from server-managed keys to end-to-end, or vice versa) — this is a product decision, see `DESIGN.md` §Security model.
- Add a new external dependency or swap a stack choice from §3.
- Store any secret in the database or client.
- Touch the OAuth/token-broker flow or the encryption/replication logic in a way not already specified in `ARCHITECTURE.md`.
- Require credentials, a Google Cloud project, or real Drive accounts you don't have — describe what's needed instead of faking it.

Default posture: when a change touches auth, tokens, encryption, or cross-user data access, be conservative and confirm.

---

## 11. Staying on scope & not hallucinating

The docs (`AGENTS.md`, `ARCHITECTURE.md`, `DESIGN.md`) define this project. Anything outside them is out of scope until a human adds it.

**Stay on scope:**
- Do only what the current task asks. Don't add features, endpoints, config, dependencies, or files that weren't requested and aren't in the docs.
- If you notice something worth doing that's outside the task, note it as a suggestion — don't just do it.
- Don't expand a small fix into a large refactor. One task, one focused change.
- If the request is ambiguous or seems to conflict with the docs, ask before building (§10). A wrong guess costs more than a question.

**Don't hallucinate — ground everything:**
- Don't invent library names, APIs, function signatures, config options, env var names, file paths, or CLI flags. If you're not certain something exists, verify it against the real, current documentation before using it — don't rely on memory. This is especially true for fast-moving libraries (Better Auth, Drizzle, pg-boss, `googleapis`, `vite-plugin-pwa`), whose APIs may have changed.
- Don't invent product behaviour. If `DESIGN.md` doesn't describe a feature, it doesn't exist yet.
- Don't fabricate values, credentials, IDs, or test data that must be real. If real credentials or a Google Cloud project are needed, say so and stop (§10) — never stub them in a way that looks functional but isn't.
- If you assume something, state the assumption explicitly and where it came from (which doc section, or "assumption — needs confirmation").
- Prefer "I don't know / this isn't specified" over a confident guess.

**Open questions:** the docs list unresolved decisions (`DESIGN.md` §Open questions). If a task depends on one of these, don't silently pick an answer — surface the open question and ask, or implement behind a clearly-marked, easily-changed default and flag it.

---

## 12. Development discipline

How to work well on this codebase, beyond the hard rules.

- **Plan before coding.** For any non-trivial task, briefly outline the approach (which files, which services, which doc sections govern it) before writing code. Confirm the plan fits the architecture.
- **Small increments.** Make the smallest change that satisfies the task, verify it, then move on. Don't write large amounts of unverified code.
- **Verify as you go.** Run `typecheck` and `lint` frequently. Prefer fast, self-terminating checks over live servers (§6).
- **Read before you edit.** Look at the existing code and conventions in the relevant folder before adding to it; match the established patterns rather than introducing new ones.
- **Test the risky parts.** Auth, authorization checks, quota enforcement, chunk/location mapping, and token handling are where bugs are dangerous — cover them with tests.
- **Keep handlers thin, logic in services.** (See §4.) Don't put business logic or Drive/crypto calls directly in route handlers.
- **Fail safe.** On any uncertainty in auth, access control, or crypto, choose the more restrictive behaviour (deny, don't expose) and flag it.
- **Leave the tree clean.** No dead code, no commented-out blocks, no stray debug logging (especially none that could print secrets), no orphaned files or processes.
- **Keep docs and code in lockstep.** If behaviour changes, update the governing doc in the same change (§8).