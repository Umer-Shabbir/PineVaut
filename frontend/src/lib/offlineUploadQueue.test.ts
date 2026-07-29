// @vitest-environment node
//
// Covers the offline upload queue's rules — ordering, retrying, giving up, and whose entries may be sent.
// Storage is an in-memory `UploadQueueStore`, which is exactly why the logic was kept out of the
// IndexedDB adapter: jsdom has no IndexedDB, so anything written inside that adapter could not be tested
// without a browser or another dependency.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ATTEMPTS,
  drain,
  enqueue,
  forget,
  heldFor,
  mark,
  queuedFor,
  releaseBytes,
  forgetQueuedUploads,
  type QueuedUpload,
  type UploadQueueStore,
} from '@/lib/offlineUploadQueue';

const RIN = 'user-rin';
const ADA = 'user-ada';

function memoryStore(): UploadQueueStore & { entries: Map<string, QueuedUpload> } {
  const entries = new Map<string, QueuedUpload>();
  return {
    entries,
    all: () => Promise.resolve([...entries.values()]),
    put: (entry) => {
      entries.set(entry.id, entry);
      return Promise.resolve();
    },
    clear: () => {
      entries.clear();
      return Promise.resolve();
    },
    remove: (id) => {
      entries.delete(id);
      return Promise.resolve();
    },
  };
}

/** A stand-in for a File — the queue only ever passes it through to the sender. */
function fileNamed(name: string): File {
  return { name, size: 1024, type: 'application/octet-stream' } as unknown as File;
}

/** One unfinished upload in a phase other than `offline` — what a reload has to put back. */
async function hold(id: string, phase: QueuedUpload['phase'], name = `${id}.bin`) {
  return enqueue(store, {
    id,
    file: fileNamed(name),
    name,
    spaceId: 'space-1',
    parentId: null,
    ownerUserId: RIN,
    queuedAt: 100,
    phase,
  });
}

let store: ReturnType<typeof memoryStore>;

async function add(id: string, ownerUserId: string, queuedAt: number, name = `${id}.bin`) {
  return enqueue(store, {
    id,
    file: fileNamed(name),
    spaceId: 'space-1',
    parentId: null,
    ownerUserId,
    queuedAt,
  });
}

beforeEach(() => {
  store = memoryStore();
});

describe('queueing', () => {
  it('keeps the file itself, because the bytes have to survive the wait', async () => {
    const entry = await add('u1', RIN, 100, 'holiday.mp4');

    expect(entry.file.name).toBe('holiday.mp4');
    expect(entry.attempts).toBe(0);
    expect(store.entries.get('u1')?.spaceId).toBe('space-1');
  });

  it('hands back one member’s queue oldest first, in the order they picked the files', async () => {
    await add('third', RIN, 300);
    await add('first', RIN, 100);
    await add('second', RIN, 200);

    expect((await queuedFor(store, RIN)).map((e) => e.id)).toEqual(['first', 'second', 'third']);
  });

  it("never includes another member's entries", async () => {
    await add('mine', RIN, 100);
    await add('theirs', ADA, 100);

    expect((await queuedFor(store, RIN)).map((e) => e.id)).toEqual(['mine']);
    expect((await queuedFor(store, ADA)).map((e) => e.id)).toEqual(['theirs']);
  });

  it('drops one the member cancelled rather than waiting for', async () => {
    await add('u1', RIN, 100);

    await forget(store, 'u1');

    expect(await queuedFor(store, RIN)).toHaveLength(0);
  });
});

/**
 * The phases a reload reads (Architecture.md §2, DESIGN.md §4.3).
 *
 * The property worth pinning is the *separation*: `drain` sends things, and it must never be handed an
 * upload whose bytes the server already has. Getting that wrong stores a file twice and reserves the
 * member's allowance twice with it, and nothing in the UI would say so.
 */
describe('holding an upload across a reload', () => {
  it('keeps every unfinished upload, whatever phase it is in', async () => {
    await add('waiting', RIN, 100);
    await hold('mid-transfer', 'sending');
    await hold('server-side', 'handed-over');
    await hold('broken', 'failed');

    expect((await heldFor(store, RIN)).map((e) => e.phase).sort()).toEqual([
      'failed',
      'handed-over',
      'offline',
      'sending',
    ]);
  });

  it('offers only the offline ones for sending, so nothing is uploaded twice', async () => {
    await add('waiting', RIN, 100);
    await hold('mid-transfer', 'sending');
    await hold('server-side', 'handed-over');
    const send = vi.fn(async () => {});

    expect((await queuedFor(store, RIN)).map((e) => e.id)).toEqual(['waiting']);
    await drain(store, RIN, send);
    expect(send).toHaveBeenCalledTimes(1);
    // The two it left alone are still held — a reload resumes or follows them; draining is not their path.
    expect(store.entries.has('mid-transfer')).toBe(true);
    expect(store.entries.has('server-side')).toBe(true);
  });

  it("never puts back another member's uploads", async () => {
    await hold('mine', 'sending');
    await enqueue(store, {
      id: 'theirs',
      file: fileNamed('theirs.bin'),
      spaceId: 'space-1',
      parentId: null,
      ownerUserId: ADA,
      queuedAt: 100,
      phase: 'sending',
    });

    // A household browser holds whoever was signed in before. Resuming their transfer under this session
    // would file the bytes in the wrong person's vault, and showing the row would show their file names.
    expect((await heldFor(store, RIN)).map((e) => e.id)).toEqual(['mine']);
  });

  it('moves one to another phase in place', async () => {
    await hold('u1', 'sending');

    await mark(store, 'u1', { phase: 'failed', errorMessage: 'The pool had nowhere to put it.' });

    const [entry] = await heldFor(store, RIN);
    expect(entry.phase).toBe('failed');
    expect(entry.errorMessage).toBe('The pool had nowhere to put it.');
  });

  it('does not resurrect an entry the member has already cancelled', async () => {
    await mark(store, 'never-existed', { phase: 'failed' });
    expect(store.entries.size).toBe(0);
  });

  it('gives the bytes back at hand-over while keeping what the row displays', async () => {
    await hold('u1', 'sending', 'Holiday/2024/IMG_0431.jpg');

    await releaseBytes(store, 'u1', 'job-7');

    const [entry] = await heldFor(store, RIN);
    expect(entry.phase).toBe('handed-over');
    expect(entry.jobId).toBe('job-7');
    // The member's plaintext bytes stop occupying their disk the moment a resume could no longer use them.
    expect(entry.bytesHeld).toBe(false);
    expect(entry.file.size).toBe(0);
    // And the row still reads correctly, which is why the size and the path are recorded rather than read
    // off the file.
    expect(entry.sizeBytes).toBe(1024);
    expect(entry.name).toBe('Holiday/2024/IMG_0431.jpg');
  });

  it('reads an entry written before phases existed as one waiting for a connection', async () => {
    // This store is one browser's own IndexedDB, so there is nothing to migrate — only to read correctly.
    store.entries.set('legacy', {
      id: 'legacy',
      file: fileNamed('old.bin'),
      spaceId: 'space-1',
      parentId: null,
      ownerUserId: RIN,
      queuedAt: 1,
      attempts: 0,
    } as unknown as QueuedUpload);

    const [entry] = await heldFor(store, RIN);
    expect(entry.phase).toBe('offline');
    expect(entry.name).toBe('old.bin');
    expect(entry.sizeBytes).toBe(1024);
    expect(entry.onConflict).toBe('reject');
    expect(entry.bytesHeld).toBe(true);
    expect((await queuedFor(store, RIN)).map((e) => e.id)).toEqual(['legacy']);
  });
});

describe('draining on reconnect', () => {
  it('sends each queued upload and clears it', async () => {
    await add('u1', RIN, 100);
    await add('u2', RIN, 200);
    const send = vi.fn(async () => {});

    const report = await drain(store, RIN, send);

    expect(send).toHaveBeenCalledTimes(2);
    expect(report.outcomes).toEqual([
      { id: 'u1', result: 'sent' },
      { id: 'u2', result: 'sent' },
    ]);
    expect(report.remaining).toBe(0);
  });

  it('sends them one at a time, in order', async () => {
    await add('u1', RIN, 100);
    await add('u2', RIN, 200);
    const inFlight: string[] = [];
    let concurrent = 0;
    let peak = 0;

    await drain(store, RIN, async (entry) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      inFlight.push(entry.id);
      await Promise.resolve();
      concurrent -= 1;
    });

    // Large files on a household connection, and the server's allowance check is sequential — firing
    // them together makes "which one was refused" arbitrary.
    expect(peak).toBe(1);
    expect(inFlight).toEqual(['u1', 'u2']);
  });

  it("leaves another member's queue completely untouched", async () => {
    await add('mine', RIN, 100);
    await add('theirs', ADA, 100);
    // Typed so `mock.calls[0][0]` is the entry rather than an empty tuple.
    const send = vi.fn<(entry: QueuedUpload) => Promise<void>>(async () => {});

    const report = await drain(store, RIN, send);

    // Sending somebody else's queued file under this session would file it in the wrong person's vault.
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ id: 'mine' });
    expect(store.entries.has('theirs')).toBe(true);
    expect(report.remaining).toBe(1);
  });

  it('does nothing at all on an empty queue', async () => {
    const send = vi.fn(async () => {});

    const report = await drain(store, RIN, send);

    expect(send).not.toHaveBeenCalled();
    expect(report).toEqual({ outcomes: [], remaining: 0 });
  });
});

describe('when a queued upload fails', () => {
  it('keeps it for another try and counts the attempt', async () => {
    await add('u1', RIN, 100);

    const report = await drain(store, RIN, async () => {
      throw new Error('still offline');
    });

    expect(report.outcomes).toEqual([{ id: 'u1', result: 'retry', attempts: 1, message: 'still offline' }]);
    expect(store.entries.get('u1')?.attempts).toBe(1);
    expect(report.remaining).toBe(1);
  });

  it('gives up after enough attempts, so the queue can empty and the member be told', async () => {
    await add('u1', RIN, 100);
    const send = async () => {
      throw new Error('this file needs more space than your allowance has left');
    };

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      const report = await drain(store, RIN, send);
      expect(report.outcomes[0]).toMatchObject({ result: 'retry', attempts: attempt });
    }
    const final = await drain(store, RIN, send);

    // A queued upload that keeps failing is usually failing for a reason retrying cannot fix.
    expect(final.outcomes[0]).toMatchObject({ id: 'u1', result: 'abandoned' });
    expect(final.outcomes[0]).toHaveProperty('message', expect.stringContaining('allowance'));
    expect(store.entries.has('u1')).toBe(false);
    expect(final.remaining).toBe(0);
  });

  it('carries on through the rest of the queue after one fails', async () => {
    await add('bad', RIN, 100);
    await add('good', RIN, 200);

    const report = await drain(store, RIN, async (entry) => {
      if (entry.id === 'bad') throw new Error('refused');
    });

    // One bad file must not strand everything queued behind it.
    expect(report.outcomes).toEqual([
      { id: 'bad', result: 'retry', attempts: 1, message: 'refused' },
      { id: 'good', result: 'sent' },
    ]);
    expect(store.entries.has('good')).toBe(false);
  });

  it('describes a non-Error failure without leaking whatever was thrown', async () => {
    await add('u1', RIN, 100);

    const report = await drain(store, RIN, () => Promise.reject({ token: 'not-a-real-error' }));

    expect(report.outcomes[0]).toMatchObject({ result: 'retry', message: 'This upload could not be sent.' });
    expect(JSON.stringify(report)).not.toContain('not-a-real-error');
  });
});

// ARCHITECTURE.md §2's shared-browser scenario, for the store that was missed by it. A queued entry
// holds a real File — the member's plaintext bytes and file name — and sign-out has to take those with
// it, or member A's files sit in IndexedDB waiting for member B to sign in on the same browser.
describe('forgetting queued uploads on sign-out', () => {
  it('drops every entry, not only the signed-out member’s', async () => {
    await add('a1', RIN, 1);
    await add('a2', ADA, 2);
    expect(store.entries.size).toBe(2);

    await forgetQueuedUploads(store);

    // Unscoped on purpose: sign-out is exactly when we may not know whose data is lying around (an
    // expired session, a member removed while signed in), so it clears rather than filters.
    expect(store.entries.size).toBe(0);
    expect(await queuedFor(store, RIN)).toEqual([]);
    expect(await queuedFor(store, ADA)).toEqual([]);
  });

  it('is safe on an already-empty store', async () => {
    await expect(forgetQueuedUploads(store)).resolves.toBeUndefined();
    expect(store.entries.size).toBe(0);
  });
});
