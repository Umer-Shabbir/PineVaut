// Covers `GET /api/download/:nodeId` — golden rule §2 #4 at the one route where getting it wrong hands
// somebody else's decrypted file to whoever asks. `AGENTS.md` §12 puts authorization checks first on the
// list of dangerous places, and `BUILD_PLAN.md` names the absence of this test as "the IDOR the golden
// rule exists to prevent".
//
// Deliberately tested over HTTP rather than against the service, because that is where the bug would
// live: `src/services/nodes.ts` refusing a foreign node (covered in nodes.test.ts) is worth nothing if
// the route forgets to ask it. So this mounts the real router behind the real session middleware and the
// real error handler, on an ephemeral port, and closes it again in `afterAll` (golden rule §2 #2).
//
// The Drive client is mocked — the bytes are sealed for real, under the file owner's own real data key
// (ARCHITECTURE.md §6 "Per-user data keys"), and the mock stands in only for the round trip to Google
// (AGENTS.md §11).
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const downloadChunk = vi.fn();

vi.mock('@/drive/client', () => ({
  uploadChunk: vi.fn(),
  downloadChunk,
  deleteChunk: vi.fn(async () => {}),
  revokeGrant: vi.fn(async () => {}),
  checkGrant: vi.fn(),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
}));

vi.mock('@/jobs/queue', () => ({
  enqueue: vi.fn(async () => 'queued'),
  QUEUE_UPLOAD: 'upload',
  QUEUE_CHUNK_CLEANUP: 'chunk-cleanup',
  QUEUE_ACCOUNT_EVACUATION: 'account-evacuation',
  QUEUE_HOUSEKEEPING: 'housekeeping',
  QUEUE_RESTORE_DRILL: 'restore-drill',
  HOUSEKEEPING_TASKS: [
    'rebuild-scan',
    'token-check',
    'reservation-sweep',
    'trash-purge',
    'metadata-backup',
    'integrity-scan',
    'token-rewrap',
  ],
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, nodes, spaces } = await import('@/db/schema');
const { auth } = await import('@/auth');
const { sealChunk } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { errorHandler } = await import('@/lib/errors');
const { downloadRouter } = await import('@/routes/download');
const { removeTestOwner } = await import('@/lib/testFixtures');
const { dataKeyFor } = await import('@/services/userKeys');

const PASSWORD = 'a-password-for-the-download-test-1';
/** Two chunks, so reassembly order is exercised rather than assumed. */
const PLAINTEXT = [Buffer.alloc(2048, 0x41), Buffer.alloc(1024, 0x42)];
const WHOLE_FILE = Buffer.concat(PLAINTEXT);

let server: Server;
let baseUrl = '';
let ownerId = '';
let ownerCookie = '';
let intruderId = '';
let intruderCookie = '';
let accountId = '';
let fileNodeId = '';
let folderNodeId = '';
let pendingNodeId = '';
/** remote path → the sealed blob that lives there, so the mock answers per location. */
const blobsByPath = new Map<string, Buffer>();

async function signUpAndIn(label: string, name: string): Promise<{ id: string; cookie: string }> {
  const email = `test-dl-${label}-${randomUUID()}@pinevault.test`;
  const created = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
  const response = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  const setCookie = response.headers.get('set-cookie') ?? '';
  return { id: created.user.id, cookie: setCookie.split(';')[0] };
}

async function spaceOf(userId: string): Promise<string> {
  const [row] = await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.ownerUserId, userId)).limit(1);
  return row.id;
}

async function addNode(
  userId: string,
  overrides: { type?: 'file' | 'folder'; state?: 'pending' | 'ready' | 'error' } = {},
): Promise<string> {
  const [row] = await db
    .insert(nodes)
    .values({
      spaceId: await spaceOf(userId),
      ownerUserId: userId,
      name: `holiday photos ${randomUUID()}.bin`,
      type: overrides.type ?? 'file',
      sizeBytes: overrides.type === 'folder' ? null : WHOLE_FILE.length,
      mimeType: overrides.type === 'folder' ? null : 'application/octet-stream',
      state: overrides.state ?? 'ready',
    })
    .returning({ id: nodes.id });
  return row.id;
}

/** Seals the two chunks for real, under the file's real owner's own data key, and records where their
 * (single) copies live. */
async function storeContent(nodeId: string, ownerUserId: string): Promise<void> {
  const userKey = await dataKeyFor(ownerUserId);
  for (const [index, plaintext] of PLAINTEXT.entries()) {
    const chunkId = randomUUID();
    const sealed = sealChunk(userKey, chunkId, plaintext);
    const remotePath = `drive-file-${chunkId}`;
    blobsByPath.set(remotePath, sealed.blob);

    await db.insert(chunks).values({
      id: chunkId,
      nodeId,
      index,
      sizeBytes: sealed.sizeBytes,
      nonce: sealed.nonce,
      checksum: sealed.checksum,
    });
    await db.insert(chunkLocations).values({ chunkId, googleAccountId: accountId, remotePath });
  }
}

function get(path: string, cookie?: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { headers: cookie ? { cookie } : {} });
}

/** The error envelope every refusal comes back in (src/lib/errors.ts). */
async function errorBody(response: Response): Promise<{ error: { code: string; message: string } }> {
  return (await response.json()) as { error: { code: string; message: string } };
}

beforeAll(async () => {
  const owner = await signUpAndIn('owner', 'File Owner');
  ownerId = owner.id;
  ownerCookie = owner.cookie;
  const intruder = await signUpAndIn('intruder', 'Curious Other Member');
  intruderId = intruder.id;
  intruderCookie = intruder.cookie;

  const [account] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: ownerId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes: 1024 ** 3,
      usedBytes: 0,
      status: 'active',
    })
    .returning({ id: googleAccounts.id });
  accountId = account.id;

  fileNodeId = await addNode(ownerId);
  await storeContent(fileNodeId, ownerId);
  folderNodeId = await addNode(ownerId, { type: 'folder' });
  pendingNodeId = await addNode(ownerId, { state: 'pending' });

  // The real router, the real requireSession, the real error handler — nothing about the path under
  // test is stubbed out.
  const app = express();
  app.use('/api/download', downloadRouter);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  // Golden rule §2 #2: the port this test opened is closed before it yields.
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  for (const id of [ownerId, intruderId]) {
    if (id) await removeTestOwner(id);
  }
  await pool.end();
});

beforeEach(() => {
  downloadChunk.mockReset();
  downloadChunk.mockImplementation(async (_session: unknown, remotePath: string) => {
    const blob = blobsByPath.get(remotePath);
    if (!blob) throw new Error('no such object');
    return blob;
  });
});

describe('the authorization check', () => {
  it("refuses another member's file, and says only that it isn't there", async () => {
    const response = await get(`/api/download/${fileNodeId}`, intruderCookie);

    expect(response.status).toBe(404);
    // 404 rather than 403 on purpose (src/lib/errors.ts ForbiddenError): a session must not be able to
    // tell "not yours" from "doesn't exist", or the id space becomes a directory of other people's files.
    expect(await response.json()).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
    // And not one byte of plaintext was fetched on the way to refusing.
    expect(downloadChunk).not.toHaveBeenCalled();
  });

  it('is indistinguishable from asking for a node that never existed', async () => {
    const foreign = await get(`/api/download/${fileNodeId}`, intruderCookie);
    const absent = await get(`/api/download/${randomUUID()}`, intruderCookie);

    expect(absent.status).toBe(foreign.status);
    expect(await absent.json()).toEqual(await foreign.json());
  });

  it('rejects a request with no session at all', async () => {
    const response = await get(`/api/download/${fileNodeId}`);

    expect(response.status).toBe(401);
    expect(downloadChunk).not.toHaveBeenCalled();
  });

  it('refuses a session whose cookie has been tampered with', async () => {
    const response = await get(`/api/download/${fileNodeId}`, `${ownerCookie}tampered`);

    expect(response.status).toBe(401);
    expect(downloadChunk).not.toHaveBeenCalled();
  });
});

describe('the owner’s own download', () => {
  it('streams the file back, decrypted and in order', async () => {
    const response = await get(`/api/download/${fileNodeId}`, ownerCookie);

    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    // Proves the refusals above are a real check rather than a blanket denial, and that the chunks are
    // reassembled in `index` order rather than whatever the database happened to return.
    expect(body).toEqual(WHOLE_FILE);
    expect(response.headers.get('content-length')).toBe(String(WHOLE_FILE.length));
    expect(downloadChunk).toHaveBeenCalledTimes(PLAINTEXT.length);
  });

  it('never lets a proxy keep a copy of somebody’s private file', async () => {
    const response = await get(`/api/download/${fileNodeId}`, ownerCookie);
    await response.arrayBuffer();

    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('offers the file as a download without letting its name break the header', async () => {
    const response = await get(`/api/download/${fileNodeId}`, ownerCookie);
    await response.arrayBuffer();

    const disposition = response.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(/^attachment; filename="/);
    expect(disposition).toContain("filename*=UTF-8''");
  });
});

describe('what cannot be downloaded', () => {
  it('refuses a folder in plain words', async () => {
    const response = await get(`/api/download/${folderNodeId}`, ownerCookie);

    expect(response.status).toBe(409);
    expect((await errorBody(response)).error.message).toMatch(/[Ff]olders/);
  });

  it('refuses a file that is still uploading', async () => {
    const response = await get(`/api/download/${pendingNodeId}`, ownerCookie);

    expect(response.status).toBe(409);
    expect(downloadChunk).not.toHaveBeenCalled();
  });

  it('refuses a ready file with no stored content rather than answering with nothing', async () => {
    const contentless = await addNode(ownerId);

    const response = await get(`/api/download/${contentless}`, ownerCookie);

    expect(response.status).toBe(404);
  });

  it('answers a malformed node id as a bad request, not a server fault', async () => {
    const response = await get('/api/download/not-a-uuid', ownerCookie);

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error.code).toBe('BAD_REQUEST');
  });
});
