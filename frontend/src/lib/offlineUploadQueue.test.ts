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
  queuedFor,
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
