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
import { processHousekeeping } from '@/jobs/housekeeping';
import { nodesRouter } from '@/routes/nodes';
import { spacesRouter } from '@/routes/spaces';
import { tusServer } from '@/routes/upload';
import { downloadRouter } from '@/routes/download';
import { membersRouter } from '@/routes/members';
import { accountsRouter } from '@/routes/accounts';
import { jobsRouter } from '@/routes/jobs';
import { meRouter } from '@/routes/me';
import { cronRouter } from '@/routes/cron';

const app = express();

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

// Better Auth owns raw request bodies for its own routes — must be mounted before express.json().
app.all('/api/auth/*splat', toNodeHandler(auth));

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
app.use('/api/me', meRouter);
// Machine-called, secret-authenticated, no session (src/routes/cron.ts).
app.use('/api/cron', cronRouter);

app.use(errorHandler);

const server = app.listen(config.apiPort, () => {
  console.log(`PineVault API listening on port ${config.apiPort}`);
});

// A queue that won't start is not a reason to refuse to serve: browsing, downloads and the admin
// screens all still work. Uploads report it honestly instead (src/services/upload.ts).
startJobRunner({
  onUpload: processUpload,
  onChunkCleanup: processChunkCleanup,
  onAccountEvacuation: processAccountEvacuation,
  onHousekeeping: processHousekeeping,
})
  .then(() => console.log('PineVault job runner started'))
  .catch((err: unknown) => {
    console.error('Job runner failed to start; uploads will be refused.', err instanceof Error ? err.message : err);
  });

// Free hosting stops instances with a signal (ARCHITECTURE.md §9). Draining the queue first stops
// an in-flight upload job from being cut off between writing chunks to Drive and recording them.
async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down.`);
  server.close();
  await stopJobRunner();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
