// PineVault entrypoint (backend/) — the only deployable process. Express app: mounts /api/auth/*
// (Better Auth) BEFORE express.json() (ARCHITECTURE.md §5), then the route groups in
// src/routes/ (ARCHITECTURE.md §8). Handlers stay thin and delegate to src/services/
// (AGENTS.md §4).
//
// The in-process pg-boss job runner (src/jobs/) starts here too, in this same process — the free
// hosting tier has no second always-on service to put a worker in (ARCHITECTURE.md §9). Wiring the
// processors here rather than inside src/jobs/queue.ts is what keeps the queue module from
// importing Drive and file-tree code, and so keeps the import graph acyclic.
import express from 'express';
import { toNodeHandler } from 'better-auth/node';
import { config } from '@/lib/config';
import { auth } from '@/auth';
import { errorHandler } from '@/lib/errors';
import { startJobRunner, stopJobRunner } from '@/jobs/queue';
import { processChunkCleanup, processUpload } from '@/jobs/uploadProcessor';
import { processAccountEvacuation } from '@/jobs/accountEvacuation';
import { processMemberTreeRekey } from '@/jobs/memberTreeRekey';
import { processNodeCopy } from '@/jobs/nodeCopy';
import { processHousekeeping } from '@/jobs/housekeeping';
import { processPoolRebalance } from '@/jobs/poolRebalance';
import { processRestoreDrill } from '@/jobs/restoreDrill';
import { healthRouter } from '@/routes/health';
import { nodesRouter } from '@/routes/nodes';
import { spacesRouter } from '@/routes/spaces';
import { tusServer } from '@/routes/upload';
import { downloadRouter } from '@/routes/download';
import { membersRouter } from '@/routes/members';
import { accountsRouter } from '@/routes/accounts';
import { jobsRouter } from '@/routes/jobs';
import { auditRouter } from '@/routes/audit';
import { reportsRouter } from '@/routes/reports';
import { meRouter } from '@/routes/me';
import { cronRouter } from '@/routes/cron';
import { invitesRouter } from '@/routes/invites';
import { maintenanceRouter } from '@/routes/maintenance';
import { setupRouter } from '@/routes/setup';
import { applyRuntimeSettings, settingsRouter } from '@/routes/settings';
import { getSetting } from '@/services/settings';
import { SignUpDisabledError } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { sendAlert } from '@/services/alerts';

const app = express();

// Mounted before anything else in this file, on purpose: a health probe (a host's own check, an uptime
// monitor) should not depend on CORS, the auth-admin closure below, or any other middleware being
// correct — it is the one route that has to answer even if something else here is misconfigured. No
// session, and it exposes no user data (src/routes/health.ts, src/services/health.ts).
app.use('/api/health', healthRouter);

// Response hardening. Small, and each line earns its place rather than being a copied helmet block:
//
//   nosniff          two routes hand a member's own bytes back with a content type derived from what
//                    they uploaded (/api/download, and tus's GET before it is refused below). Without
//                    this a browser may sniff those bytes into HTML and run them *on the API origin*,
//                    which is where the session cookie lives.
//   frame-ancestors  the API emits exactly one HTML page — the OAuth popup bridge (src/lib/
//                    oauthBridge.ts). Nothing should ever frame it.
//   Referrer-Policy  URLs here carry node and account ids; they do not belong in a Referer header
//                    sent to Google or anywhere else the browser navigates next.
//
// No HSTS: the platform terminates TLS and owns that header (ARCHITECTURE.md §9), and emitting it
// from behind a proxy on a plain-HTTP hop is how a stale max-age outlives the deployment that set it.
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// CORS (ARCHITECTURE.md §9: "CORS is handled in the Express app" — no reverse proxy owns this).
// A single trusted frontend origin, credentialed (session cookie) — no `cors` package needed for
// a one-origin allowlist.
//
// /api/upload is skipped on purpose: the tus protocol needs its own set of allowed and exposed
// headers, and @tus/server already emits them from the same trusted origin (src/routes/upload.ts).
// Two layers both writing Access-Control-* headers would produce duplicates the browser rejects.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/upload')) {
    next();
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', config.frontendOrigin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

/**
 * The admin plugin's HTTP surface is closed. It stays *enabled* because three of its handlers are
 * how this app manages members (`auth.api.createUser` / `setUserPassword` / `removeUser`, called
 * in-process from src/services/members.ts) — but enabling a plugin also mounts every one of its
 * routes under /api/auth/admin/*, and in better-auth@1.6.25 that is fifteen endpoints this product
 * does not want: `impersonate-user`, `set-role`, `remove-user`, `set-user-password`, `list-users`,
 * `ban-user`/`unban-user`, `update-user`, `revoke-user-session(s)`, `list-user-sessions`, `get-user`.
 *
 * Each of the first four contradicts something one of the three docs states as a guarantee:
 *
 *   impersonate-user   hands the caller a genuine session as any member, which reads their whole
 *                      tree. ARCHITECTURE.md §8 goes as far as keeping a *file count* out of the
 *                      admin's interface; a login as that member is the opposite of that intent.
 *   set-role           DESIGN.md §8: "no promotion path and no promotion endpoint" — and this one
 *                      writes better-auth's `user.role` while our middleware reads `users.role`
 *                      (src/auth/middleware.ts), so it also desynchronises the two columns
 *                      ARCHITECTURE.md §4 says must agree. Our own gate fails closed on that
 *                      split, but better-auth's admin gate does not, which is a way to reach the
 *                      endpoint above with a member's `users.role`.
 *   remove-user        ARCHITECTURE.md §3 calls DELETE /api/members/:id "the *only* path by which a
 *                      member's files can be destroyed", and it carries two refusals (keep one
 *                      admin; a Drive of theirs still in the pool must be evacuated first). This
 *                      endpoint has neither.
 *   set-user-password  resets a password without setting `must_change_password`, so the forced
 *                      first-login change in ARCHITECTURE.md §5 is skipped.
 *
 * Closing the path rather than the plugin is what keeps those docs true while leaving the
 * in-process calls untouched: `auth.api.*` is a function call and never travels through Express.
 * The 404 is deliberate — the same answer as a route that was never mounted (src/lib/errors.ts).
 */
app.all(/^\/api\/auth\/admin(\/|$)/, (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
});

/**
 * Public self-signup, gated by `settings.allowSelfSignup` (DESIGN.md §8 "`/signup` stays public",
 * §11's list of things an admin should be able to turn off).
 *
 * Better Auth has its own `emailAndPassword.disableSignUp` option, but it is read once from the object
 * passed to `betterAuth()` at import time (`ctx.context.options`, verified against the installed
 * better-auth@1.6.25 `dist/api/routes/sign-up.mjs`) — it has no per-request hook, so it cannot follow a
 * setting an admin changes at runtime without restarting the process. Gating the route at the Express
 * layer instead is the same shape already used above for the admin plugin's surface: closed here,
 * before Better Auth ever sees the request, rather than inside it.
 *
 * `403`, not the `404` the admin plugin closure above answers with: that closure is permanent and the
 * route was never meant to exist on this deployment, where this one is a real, working feature an
 * admin has switched off — and `disableSignUp`'s own message ("Email and password sign up is not
 * enabled") is the wording this mirrors. Sign-in is untouched; only account *creation* is gated.
 */
app.post('/api/auth/sign-up/email', async (_req, _res, next) => {
  try {
    if ((await getSetting('allowSelfSignup')) === 0) throw new SignUpDisabledError();
    next();
  } catch (err) {
    next(err);
  }
});

// Better Auth owns raw request bodies for its own routes — must be mounted before express.json().
app.all('/api/auth/*splat', toNodeHandler(auth));

/**
 * tus's GET is refused before the protocol handler sees it.
 *
 * `@tus/server` registers a GET handler that streams a completed upload back off the scratch disk.
 * It is authorized (our `onIncomingRequest` runs for it, src/routes/upload.ts) but it is not part of
 * the tus protocol, no client here asks for it, and what it serves is the one copy of a member's file
 * that exists as **plaintext** (ARCHITECTURE.md §9). It also sets no `Cache-Control`, which puts it
 * outside the rule in ARCHITECTURE.md §2: "Not cached anywhere, by any mechanism: /api/download/*.
 * File plaintext does not belong in a browser cache."
 *
 * Downloads have a route that does this properly, with authorization, decryption from Drive, and
 * `private, no-store` (src/routes/download.ts). So this is a second way to read plaintext that the
 * design does not ask for — 405, and the surface is gone. HEAD stays: tus needs it for the offset.
 *
 * Matched with `app.all` plus an explicit method test rather than `app.get`, because Express routes
 * HEAD to a GET handler — and HEAD is the tus request that reports the current offset, so `app.get`
 * here answers 405 to the one call a *resumed* upload begins with. Caught by the live probe rather
 * than by reading, which is the argument for running one.
 */
app.all(/^\/api\/upload(\/|$)/, (req, res, next) => {
  if (req.method !== 'GET') {
    next();
    return;
  }
  res.setHeader('Allow', 'HEAD, POST, PATCH, DELETE, OPTIONS');
  res.status(405).json({
    error: { code: 'METHOD_NOT_ALLOWED', message: 'Download a file through /api/download instead.' },
  });
});

// So does tus: a PATCH carries raw file bytes, and any body parser in front of it would consume
// the stream the datastore is supposed to receive.
const handleTus = tusServer.handle.bind(tusServer);
app.all('/api/upload', handleTus);
app.all('/api/upload/*splat', handleTus);

app.use(express.json());

app.use('/api/nodes', nodesRouter);
app.use('/api/spaces', spacesRouter);
app.use('/api/download', downloadRouter);
app.use('/api/members', membersRouter);
app.use('/api/accounts', accountsRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/audit', auditRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/me', meRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/maintenance', maintenanceRouter);
app.use('/api/setup', setupRouter);
// No session, on purpose: the person accepting an invite has no way to have one, and the signed
// single-use link is the credential (src/routes/invites.ts, ARCHITECTURE.md §5 "Invite links").
app.use('/api/invites', invitesRouter);
// Machine-called, secret-authenticated, no session (src/routes/cron.ts).
app.use('/api/cron', cronRouter);

app.use(errorHandler);

const server = app.listen(config.apiPort, () => {
  logger.info('PineVault API listening', { port: config.apiPort });
});

// Settings that live in a module variable rather than being read per use — currently just the Drive
// client's retry ceiling, which cannot import `db` (src/routes/settings.ts explains why). Pushed in at
// boot so a cold start picks up what an admin saved before it, and again after every save.
//
// Not awaited before `listen`, and not fatal: every one of these has a documented default, so a
// database that is still waking up must not keep the API from starting (ARCHITECTURE.md §9).
applyRuntimeSettings().catch((err: unknown) =>
  logger.warn('Could not apply saved settings at boot; defaults are in use', {
    error: err instanceof Error ? err.message : String(err),
  }),
);

// A queue that won't start is not a reason to refuse to serve: browsing, downloads and the admin
// screens all still work. Uploads report it honestly instead (src/services/upload.ts). That silence was
// exactly ARCHITECTURE.md §2's own gap — "nothing reports that it failed" — so a failure here now also
// reaches the alert webhook (src/services/alerts.ts), best-effort, for the admin who isn't watching the
// Overview at the moment their free instance came up broken.
startJobRunner({
  onUpload: processUpload,
  onChunkCleanup: processChunkCleanup,
  onAccountEvacuation: processAccountEvacuation,
  onHousekeeping: processHousekeeping,
  onRestoreDrill: processRestoreDrill,
  onNodeCopy: processNodeCopy,
  onPoolRebalance: processPoolRebalance,
  onMemberTreeRekey: processMemberTreeRekey,
})
  .then(() => logger.info('PineVault job runner started'))
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Job runner failed to start; uploads will be refused', { error: message });
    void sendAlert('critical', `The background job runner failed to start. Uploads and maintenance will be refused. (${message})`);
  });

// Free hosting stops instances with a signal (ARCHITECTURE.md §9). Draining the queue first stops
// an in-flight upload job from being cut off between writing chunks to Drive and recording them.
async function shutdown(signal: string): Promise<void> {
  logger.info('Shutting down', { signal });
  server.close();
  await stopJobRunner();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
