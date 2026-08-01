// Covers removing a member (Screens.md Screen 13, Screen 14) — destructive by decision rather than by
// accident, which puts it squarely in AGENTS.md §12's "where bugs are dangerous": it deletes one
// person's whole tree and must not touch anybody else's.
//
// The Drive client and the queue are mocked, because this path ends in Google API calls and a test must
// never need real credentials (AGENTS.md §11). Everything else is real — including Better Auth and the
// database, so the `ON DELETE RESTRICT` chain that made this operation answer 409 for every member is
// actually in play rather than described.
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const enqueue = vi.fn(async () => 'queued-job-id' as string | null);

vi.mock('@/jobs/queue', () => ({
  enqueue,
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

vi.mock('@/drive/client', () => ({
  uploadChunk: vi.fn(),
  downloadChunk: vi.fn(),
  deleteChunk: vi.fn(async () => {}),
  revokeGrant: vi.fn(async () => {}),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
  checkGrant: vi.fn(),
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, nodes, spaces, user, users } = await import('@/db/schema');
const { auth } = await import('@/auth');
const { sealedSizeOf } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { ConflictError } = await import('@/lib/errors');
const { removeTestOwner } = await import('@/lib/testFixtures');
const membersService = await import('@/services/members');

const PLAINTEXT_BYTES = 4096;
const STORED_BYTES = sealedSizeOf(PLAINTEXT_BYTES);
const ONE_GIB = 1024 ** 3;

/** The admin doing the removing, plus the two members it must tell apart. */
let adminId = '';
let leaverId = '';
let bystanderId = '';
/** A real admin session, because Better Auth's `removeUser` authorizes against the caller's role. */
let adminHeaders = new Headers();
/** Kept only so the `afterAll` can release the accounts these fixtures charge. */
let poolAccountA = '';
let poolAccountB = '';
/** Members created inside a test rather than in `beforeAll` — cleaned up with the rest. */
const adHocIds: string[] = [];

const PASSWORD = 'handed-over-in-person-1';

/**
 * A real signed-up account rather than a hand-inserted row: `removeMember` ends in Better Auth's own
 * `removeUser`, so the fixture has to be something Better Auth recognises. Its id is minted by Better
 * Auth and so carries no `test-` prefix — `reapStrayTestFixtures` cannot find these, and the `afterAll`
 * below is the only thing that cleans them up. A stranded row is identifiable by its address.
 */
async function signUp(label: string, name: string): Promise<{ id: string; email: string }> {
  const email = `test-member-${label}-${randomUUID()}@pinevault.test`;
  const created = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
  return { id: created.user.id, email };
}

async function addPoolAccount(ownerUserId: string): Promise<string> {
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes: ONE_GIB,
      usedBytes: STORED_BYTES,
      status: 'active',
    })
    .returning({ id: googleAccounts.id });
  return row.id;
}

/** One stored file in the owner's starter space, with a copy on each given account. */
async function addStoredFile(ownerUserId: string, accountIds: string[]): Promise<string> {
  const [space] = await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.ownerUserId, ownerUserId)).limit(1);

  const [node] = await db
    .insert(nodes)
    .values({
      spaceId: space.id,
      ownerUserId,
      name: `file-${randomUUID()}.bin`,
      type: 'file',
      sizeBytes: PLAINTEXT_BYTES,
      state: 'ready',
    })
    .returning({ id: nodes.id });

  const [chunk] = await db
    .insert(chunks)
    .values({
      nodeId: node.id,
      index: 0,
      sizeBytes: PLAINTEXT_BYTES,
      nonce: Buffer.alloc(12).toString('base64'),
      checksum: 'b'.repeat(64),
    })
    .returning({ id: chunks.id });

  for (const accountId of accountIds) {
    await db
      .insert(chunkLocations)
      .values({ chunkId: chunk.id, googleAccountId: accountId, remotePath: `drive-file-${randomUUID()}` });
  }

  return node.id;
}

async function countRows(table: typeof nodes | typeof spaces, ownerUserId: string): Promise<number> {
  const rows = await db.select({ id: table.id }).from(table).where(eq(table.ownerUserId, ownerUserId));
  return rows.length;
}

async function userExists(id: string): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.id, id));
  return rows.length === 1;
}

beforeAll(async () => {
  const admin = await signUp('admin', 'Removal Test Admin');
  adminId = admin.id;
  leaverId = (await signUp('leaver', 'Departing Member')).id;
  bystanderId = (await signUp('bystander', 'Staying Member')).id;

  // Better Auth's admin plugin reads the role off its own `user` row; our own middleware reads
  // `users.role` (ARCHITECTURE.md §4). Both have to say admin for this to behave like a real request.
  await db.update(user).set({ role: 'admin' }).where(eq(user.id, adminId));
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, adminId));

  const signedIn = await auth.api.signInEmail({
    body: { email: admin.email, password: PASSWORD },
    asResponse: true,
  });
  const cookie = signedIn.headers.get('set-cookie');
  adminHeaders = new Headers();
  if (cookie) adminHeaders.set('cookie', cookie.split(';')[0]);

  // The pool is owned by the admin here, so it survives the member removals under test. A Drive owned
  // by the *leaver* is its own case, set up inside that test.
  poolAccountA = await addPoolAccount(adminId);
  poolAccountB = await addPoolAccount(adminId);
});

afterAll(async () => {
  // Nodes before accounts: chunks cascade from nodes and chunk_locations from chunks, which is what has
  // to clear before `google_accounts` (ON DELETE RESTRICT) will release.
  for (const id of [...adHocIds, leaverId, bystanderId, adminId]) {
    if (id) await removeTestOwner(id);
  }
  await pool.end();
});

beforeEach(() => {
  enqueue.mockClear();
  enqueue.mockResolvedValue('queued-job-id');
});

describe('removeMember — guards', () => {
  it('refuses to remove the last admin', async () => {
    // The guard counts admins across the whole household, and this database has the seeded one
    // (`pnpm db:seed`) besides the fixture. Standing every other admin down for the length of the
    // assertion is what makes "the last admin" true, and it is restored either way.
    //
    // Only `users.role` is touched, not Better Auth's own `user.role` — our guard reads the former and
    // refuses before Better Auth is ever called, so the real admin's ability to sign in is never in
    // play. If a crash ever did strand a demoted row, `pnpm db:seed` re-asserts the admin role on both
    // tables and leaves the password alone (src/db/seed.ts).
    const others = (await db.select({ id: users.id }).from(users).where(eq(users.role, 'admin'))).filter(
      (a) => a.id !== adminId,
    );
    const otherIds = others.map((o) => o.id);
    if (otherIds.length > 0) {
      await db.update(users).set({ role: 'member' }).where(inArray(users.id, otherIds));
    }

    try {
      await expect(membersService.removeMember(adminHeaders, adminId)).rejects.toBeInstanceOf(ConflictError);
      await expect(membersService.removeMember(adminHeaders, adminId)).rejects.toThrow(
        /At least one admin must remain/,
      );
      expect(await userExists(adminId)).toBe(true);
    } finally {
      if (otherIds.length > 0) {
        await db.update(users).set({ role: 'admin' }).where(inArray(users.id, otherIds));
      }
    }
  });

  it('refuses while a Drive they linked is still in the pool', async () => {
    const theirDrive = await addPoolAccount(leaverId);

    await expect(membersService.removeMember(adminHeaders, leaverId)).rejects.toBeInstanceOf(ConflictError);
    await expect(membersService.removeMember(adminHeaders, leaverId)).rejects.toThrow(/Remove it from the pool first/);

    // Nothing of theirs was touched on the way to that refusal.
    expect(await userExists(leaverId)).toBe(true);
    expect(await countRows(spaces, leaverId)).toBe(1);

    await db.delete(googleAccounts).where(eq(googleAccounts.id, theirDrive));
  });

  it('answers plainly for a member who is already gone', async () => {
    await expect(membersService.removeMember(adminHeaders, `test-missing-${randomUUID()}`)).rejects.toThrow(
      /no longer exists/,
    );
  });
});

describe('removeMember — the happy path', () => {
  it('deletes their tree, their spaces and their login, and queues their copies for removal', async () => {
    const leaverNodeId = await addStoredFile(leaverId, [poolAccountA, poolAccountB]);
    const bystanderNodeId = await addStoredFile(bystanderId, [poolAccountA, poolAccountB]);
    expect(await countRows(nodes, leaverId)).toBe(1);

    await membersService.removeMember(adminHeaders, leaverId);

    // Gone: login, app-domain row, spaces, tree.
    expect(await userExists(leaverId)).toBe(false);
    const identity = await db.select({ id: user.id }).from(user).where(eq(user.id, leaverId));
    expect(identity).toHaveLength(0);
    expect(await countRows(spaces, leaverId)).toBe(0);
    expect(await countRows(nodes, leaverId)).toBe(0);
    const orphanNode = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, leaverNodeId));
    expect(orphanNode).toHaveLength(0);

    // Their copies were read before the delete and handed to the queue, charged at the ciphertext
    // length the accounts were originally billed for — not the plaintext length on `chunks`.
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [queueName, payload] = enqueue.mock.calls[0] as unknown as [
      string,
      { locations: { googleAccountId: string; sizeBytes: number }[] },
    ];
    expect(queueName).toBe('chunk-cleanup');
    expect(payload.locations).toHaveLength(2);
    expect(payload.locations.map((l) => l.googleAccountId).sort()).toEqual([poolAccountA, poolAccountB].sort());
    for (const location of payload.locations) expect(location.sizeBytes).toBe(STORED_BYTES);

    // And the member who stayed is untouched — the point of the whole exercise.
    expect(await userExists(bystanderId)).toBe(true);
    expect(await countRows(nodes, bystanderId)).toBe(1);
    const bystanderCopies = await db
      .select({ id: chunkLocations.id })
      .from(chunkLocations)
      .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
      .where(eq(chunks.nodeId, bystanderNodeId));
    expect(bystanderCopies).toHaveLength(2);
  });

  it('removes a member who has nothing stored without queueing any cleanup', async () => {
    const { id: emptyId } = await signUp('empty', 'Never Uploaded Anything');
    adHocIds.push(emptyId);

    await membersService.removeMember(adminHeaders, emptyId);

    expect(await userExists(emptyId)).toBe(false);
    // Their starter space went with them even though it was empty (auth/index.ts creates one for
    // everybody, and it is exactly what used to make this operation impossible).
    expect(await countRows(spaces, emptyId)).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('createMember — the admin sets role and allowance', () => {
  async function create(role: 'admin' | 'member', quotaBytes: number) {
    const created = await membersService.createMember(adminHeaders, {
      displayName: `Created ${role} ${randomUUID().slice(0, 8)}`,
      email: `test-member-created-${randomUUID()}@pinevault.test`,
      role,
      quotaBytes,
    });
    adHocIds.push(created.member.id);
    return created;
  }

  it('applies the role and quota the admin chose, not the self-signup defaults', async () => {
    // Better Auth's create hook inserts every new `users` row as a `member` with the signup default
    // (auth/index.ts); createMember has to overwrite both, or an admin-created admin would come out a
    // member with somebody else's allowance.
    const { member } = await create('admin', 3 * ONE_GIB);

    expect(member.role).toBe('admin');
    expect(member.quotaBytes).toBe(3 * ONE_GIB);

    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.role).toBe('admin');
    expect(row.quotaBytes).toBe(3 * ONE_GIB);
  });

  it('holds the new member behind the password gate until they choose their own', async () => {
    const { member } = await create('member', ONE_GIB);

    // Screens.md Screen 13 part two promises exactly this. It is belt-and-braces now that nobody is given
    // a working password at all — but it is the barrier if a session ever exists while the flag is set.
    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.mustChangePassword).toBe(true);
  });

  it('hands back an invite link instead of a password, and no usable password exists', async () => {
    const { member, invite } = await create('member', ONE_GIB);
    const [identity] = await db.select({ email: user.email }).from(user).where(eq(user.id, member.id));

    expect(invite.url).toContain('/invite/');
    expect(new Date(invite.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // The whole point of the change (ARCHITECTURE.md §5 "Invite links"): there is no spoken credential,
    // so the one an admin would previously have read out cannot be signed in with — because it does not
    // exist. Only the invite can set one.
    await expect(
      auth.api.signInEmail({ body: { email: identity.email, password: PASSWORD } }),
    ).rejects.toThrow();
  });

  it('stores only a hash of the invite, never anything a link can be rebuilt from', async () => {
    const { member, invite } = await create('member', ONE_GIB);
    const token = invite.url.split('/invite/')[1];

    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.inviteTokenHash).toBeTruthy();
    // AGENTS.md §2 #6's posture applied to a credential rather than a key: a database row on its own must
    // not be turnable into a working link, so neither the token nor its nonce is in it.
    expect(JSON.stringify(row)).not.toContain(token);

    const roster = await membersService.listMembers();
    expect(JSON.stringify(roster)).not.toContain(token);
    // And no field on the roster is a credential in the first place.
    const mine = roster.find((m) => m.id === member.id);
    expect(Object.keys(mine ?? {})).toEqual(
      expect.not.arrayContaining(['password', 'tempPassword', 'passwordHash', 'inviteTokenHash']),
    );
  });

  it('never logs the invite either', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { invite } = await create('member', ONE_GIB);
    const token = invite.url.split('/invite/')[1];

    // AGENTS.md §2 #5. A link that sets somebody's password is a credential for as long as it is unused,
    // and a host's log outlives the invite by months.
    const everything = [...log.mock.calls, ...warn.mock.calls, ...error.mock.calls].flat().map(String).join(' ');
    expect(everything).not.toContain(token);

    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
  });

  it('gives a different link to every member', async () => {
    const first = await create('member', ONE_GIB);
    const second = await create('member', ONE_GIB);

    expect(first.invite.url).not.toBe(second.invite.url);
  });

  it('refuses an email that is already in the household', async () => {
    const { member } = await create('member', ONE_GIB);
    const [identity] = await db.select({ email: user.email }).from(user).where(eq(user.id, member.id));

    await expect(
      membersService.createMember(adminHeaders, {
        displayName: 'Duplicate',
        email: identity.email,
        role: 'member',
        quotaBytes: ONE_GIB,
      }),
    ).rejects.toThrow();
  });
});

describe('updateQuota', () => {
  it('changes the allowance and leaves the role alone', async () => {
    const updated = await membersService.updateQuota(bystanderId, 7 * ONE_GIB);

    expect(updated.quotaBytes).toBe(7 * ONE_GIB);
    expect(updated.role).toBe('member');
  });

  it('permits an allowance below what the member is already storing, and says so in the roster', async () => {
    // Deliberate: Screen 14 puts that block in the UI where the admin can see the figure, and the
    // service must not silently clamp a number the admin typed. The roster is what shows the overrun.
    await membersService.updateQuota(bystanderId, 1);

    const mine = (await membersService.listMembers()).find((m) => m.id === bystanderId);
    expect(mine?.quotaBytes).toBe(1);
    expect(mine?.usedBytes).toBeGreaterThan(1);

    await membersService.updateQuota(bystanderId, ONE_GIB);
  });

  it('derives usedBytes from the tree rather than a stored counter', async () => {
    const mine = (await membersService.listMembers()).find((m) => m.id === bystanderId);

    // One stored file of PLAINTEXT_BYTES, added by the happy-path test above.
    expect(mine?.usedBytes).toBe(PLAINTEXT_BYTES);
  });
});

describe('reissueMemberInvite', () => {
  it('issues a fresh link and puts the member back behind the gate', async () => {
    const { id } = await signUp('resettable', 'Forgot Their Password');
    adHocIds.push(id);
    await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, id));

    const invite = await membersService.reissueMemberInvite(adminHeaders, id);

    expect(invite.url).toContain('/invite/');
    // Somebody else initiated this, so the same obligation follows as when a member is created
    // (Screens.md Screen 14: "reuse that exact pattern").
    const [row] = await db.select().from(users).where(eq(users.id, id));
    expect(row.mustChangePassword).toBe(true);
    expect(row.inviteTokenHash).toBeTruthy();
  });

  it('invalidates the password it replaced immediately, not when the link is used', async () => {
    const { id, email } = await signUp('replaced', 'Password Replaced');
    adHocIds.push(id);

    await membersService.reissueMemberInvite(adminHeaders, id);

    // The reason an admin resets access is usually that something is wrong with the account, so the old
    // way in has to close now — not once the member gets round to opening their link.
    await expect(auth.api.signInEmail({ body: { email, password: PASSWORD } })).rejects.toThrow();
  });

  it('replaces the previous link, so a mis-sent one stops working', async () => {
    const { id } = await signUp('twice', 'Reset Twice');
    adHocIds.push(id);

    const first = await membersService.reissueMemberInvite(adminHeaders, id);
    const second = await membersService.reissueMemberInvite(adminHeaders, id);

    expect(first.url).not.toBe(second.url);
    // Re-issuing overwrites the stored nonce hash, which is what makes "I sent it to the wrong person"
    // recoverable rather than a reason to remove and recreate the member.
    const { describeInvite } = await import('@/services/invites');
    await expect(describeInvite(first.url.split('/invite/')[1])).rejects.toThrow();
    await expect(describeInvite(second.url.split('/invite/')[1])).resolves.toMatchObject({
      displayName: 'Reset Twice',
    });
  });
});

// ── transferMemberTree — the bug an app-wide audit found ──────────────────────────────────────────
//
// Per-member data keys (ARCHITECTURE.md §6) mean this function can no longer just flip
// `owner_user_id`: a chunk's ciphertext stays sealed under the *departing* member's key, and the
// recipient's own key can never open it. The fix stamps every moved node with
// `pending_rekey_from_user_id` and queues a background job (`src/jobs/memberTreeRekey.ts`) to catch the
// ciphertext up — this only covers that the ownership-and-marker half is correct; the actual re-key
// crypto is covered separately in `storage.test.ts`'s "rekeyMemberTree" suite, where a real sealed
// chunk and a real Drive mock are already set up.
describe('transferMemberTree — ownership moves, and the ciphertext is marked to catch up', () => {
  it('stamps every moved node so the recipient cannot read it until the background job runs', async () => {
    const fromId = (await signUp('transfer-from', 'Handing Over')).id;
    const toId = (await signUp('transfer-to', 'Receiving')).id;
    adHocIds.push(fromId, toId);
    const nodeId = await addStoredFile(fromId, [poolAccountA, poolAccountB]);

    const report = await membersService.transferMemberTree(fromId, toId);

    expect(report.files).toBe(1);
    expect(report.rekeyJobId).not.toBeNull();

    // Ownership is real and immediate...
    const [node] = await db
      .select({ ownerUserId: nodes.ownerUserId, pendingRekeyFromUserId: nodes.pendingRekeyFromUserId })
      .from(nodes)
      .where(eq(nodes.id, nodeId));
    expect(node.ownerUserId).toBe(toId);
    // ...but the marker says its bytes are not actually theirs to open yet — this is the fact the
    // original bug silently dropped.
    expect(node.pendingRekeyFromUserId).toBe(fromId);

    // The re-key job was queued, not run inline (golden rule §2 #7) — `enqueue` is mocked in this file,
    // so nothing about the ciphertext actually changes here; that path is `storage.test.ts`'s job.
    expect(enqueue).toHaveBeenCalledWith('member-tree-rekey', expect.objectContaining({ fromUserId: fromId, toUserId: toId }));

    await db.delete(nodes).where(eq(nodes.id, nodeId));
  });

  it('queues no job and reports no job id for an empty tree', async () => {
    const fromId = (await signUp('transfer-empty-from', 'Nothing To Give')).id;
    const toId = (await signUp('transfer-empty-to', 'Receiving Nothing')).id;
    adHocIds.push(fromId, toId);

    const report = await membersService.transferMemberTree(fromId, toId);

    expect(report.files).toBe(0);
    expect(report.rekeyJobId).toBeNull();
    expect(enqueue).not.toHaveBeenCalledWith('member-tree-rekey', expect.anything());
  });
});
