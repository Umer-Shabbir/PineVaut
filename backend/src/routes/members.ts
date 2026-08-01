// /api/members/* — admin: create/manage members, set quotas (ARCHITECTURE.md §8, DESIGN.md
// §4.4). Admin-only (golden rule §2 #11 covers account linking specifically; member management
// here is likewise gated by requireAdmin).
import { Router } from 'express';
import { z } from 'zod';
import { fromNodeHeaders } from 'better-auth/node';
import { requireAdmin, requireSession } from '@/auth/middleware';
import { recordAdminAction } from '@/services/audit';
import * as membersService from '@/services/members';

export const membersRouter = Router();
membersRouter.use(requireSession, requireAdmin);

membersRouter.get('/', async (_req, res, next) => {
  try {
    const rows = await membersService.listMembers();
    res.json({
      members: rows.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        email: m.email,
        role: m.role,
        quotaBytes: m.quotaBytes,
        usedBytes: m.usedBytes,
        lastActiveAt: m.lastActiveAt,
        // The access facts an admin sets per member (DESIGN.md §4.12). Timestamps, so the roster can say
        // *since when* rather than only *whether* — the second is what settles a question about an account
        // that stopped working three weeks ago.
        suspendedAt: m.suspendedAt?.toISOString() ?? null,
        readOnlyAt: m.readOnlyAt?.toISOString() ?? null,
        maxUploadBytes: m.maxUploadBytes,
        softQuotaBytes: m.softQuotaBytes,
        mustChangePassword: m.mustChangePassword,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const createMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(255),
  email: z.email(),
  role: z.enum(['admin', 'member']),
  quotaBytes: z.number().int().nonnegative(),
});

membersRouter.post('/', async (req, res, next) => {
  try {
    const body = createMemberSchema.parse(req.body);
    const { member, invite } = await membersService.createMember(fromNodeHeaders(req.headers), body);
    // The invite *link* is deliberately not in the audit detail. It is a working credential for the next
    // seven days (ARCHITECTURE.md §5), and golden rule §2 #5 puts it in the same class as a token: the log
    // records that an invite was issued, never what it was.
    await recordAdminAction(req.authUser!, {
      action: 'member.created',
      subject: body.displayName,
      detail: `Added as ${body.role} with an allowance of ${body.quotaBytes} bytes. An invite link was issued.`,
    });
    // The invite link, not a password — the whole handover is now one thing to copy and hand over by
    // whatever channel the household trusts (ARCHITECTURE.md §5 "Invite links").
    res.status(201).json({
      member: { id: member.id, role: member.role, quotaBytes: member.quotaBytes },
      invite,
    });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.string().min(1) });
const quotaSchema = z.object({ quotaBytes: z.number().int().nonnegative() });

/** The member's display name, for an audit `subject` — a label the admin already has on screen. */
async function subjectName(userId: string): Promise<string> {
  const roster = await membersService.listMembers();
  return roster.find((m) => m.id === userId)?.displayName ?? 'a member';
}

membersRouter.patch('/:id/quota', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = quotaSchema.parse(req.body);
    const updated = await membersService.updateQuota(id, body.quotaBytes);
    await recordAdminAction(req.authUser!, {
      action: 'member.allowance-changed',
      subject: await subjectName(id),
      detail: `Allowance set to ${body.quotaBytes} bytes.`,
    });
    res.json({ member: { id: updated.id, role: updated.role, quotaBytes: updated.quotaBytes } });
  } catch (err) {
    next(err);
  }
});

/**
 * The four per-member access controls (DESIGN.md §4.12). Each is its own route rather than fields on one
 * `PATCH`, and that is deliberate: they are four separate decisions with four different consequences, three
 * of them can be refused for reasons that do not apply to the others, and each earns its own line in the
 * audit log. One endpoint taking a partial object would have to report which parts it refused.
 */
const suspendSchema = z.object({ suspended: z.boolean() });

membersRouter.post('/:id/suspend', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { suspended } = suspendSchema.parse(req.body);
    const name = await subjectName(id);
    const result = await membersService.setMemberSuspended(
      fromNodeHeaders(req.headers),
      req.authUser!.id,
      id,
      suspended,
    );
    await recordAdminAction(req.authUser!, {
      action: suspended ? 'member.suspended' : 'member.reinstated',
      subject: name,
      detail: suspended
        ? 'They cannot sign in. Every file they have is kept, and reinstating them restores access.'
        : 'They can sign in again.',
    });
    res.json({ member: { id, suspendedAt: result.suspendedAt?.toISOString() ?? null } });
  } catch (err) {
    next(err);
  }
});

const readOnlySchema = z.object({ readOnly: z.boolean() });

membersRouter.post('/:id/read-only', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { readOnly } = readOnlySchema.parse(req.body);
    const result = await membersService.setMemberReadOnly(id, readOnly);
    await recordAdminAction(req.authUser!, {
      action: readOnly ? 'member.read-only-on' : 'member.read-only-off',
      subject: await subjectName(id),
      detail: readOnly
        ? 'They can browse and download. Uploading, copying and deleting are refused.'
        : 'They can upload and delete again.',
    });
    res.json({ member: { id, readOnlyAt: result.readOnlyAt?.toISOString() ?? null } });
  } catch (err) {
    next(err);
  }
});

/**
 * Makes a member choose a new password next time, without generating one (`users.must_change_password`).
 *
 * Distinct from `reset-password` below, which is the heavy version: that replaces the stored password with
 * randomness nobody sees, ends every session they had, and produces a link to hand over. This leaves their
 * current password working, so Screen 3 can ask for it and they can choose a replacement unaided.
 */
membersRouter.post('/:id/require-password-change', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    await membersService.requirePasswordChange(id);
    await recordAdminAction(req.authUser!, {
      action: 'member.password-change-required',
      subject: await subjectName(id),
      detail: 'Their current password still works; they will be asked to choose a new one next time they sign in.',
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/**
 * The two limits that are not the allowance (DESIGN.md §4.12). `null` is a real value in both fields and
 * means "no limit" / "no warning threshold", so the schema admits it rather than reading it as an omission.
 */
const limitsSchema = z.object({
  maxUploadBytes: z.number().int().positive().nullable(),
  softQuotaBytes: z.number().int().nonnegative().nullable(),
});

membersRouter.patch('/:id/limits', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = limitsSchema.parse(req.body);
    const limits = await membersService.setMemberLimits(id, body);
    await recordAdminAction(req.authUser!, {
      action: 'member.limits-changed',
      subject: await subjectName(id),
      detail:
        `Largest single upload: ${limits.maxUploadBytes === null ? 'no limit' : `${limits.maxUploadBytes} bytes`}. ` +
        `Warn from: ${limits.softQuotaBytes === null ? 'not set' : `${limits.softQuotaBytes} bytes`}.`,
    });
    res.json({ member: { id, ...limits } });
  } catch (err) {
    next(err);
  }
});

/**
 * Hands this member's whole tree to another member (DESIGN.md §4.12, `transferMemberTree`).
 *
 * `200` rather than `204`, because the report is the point: how many spaces and files moved, which spaces had
 * to be renamed, how many sub-allowances were dropped, and whether the recipient is now over their allowance.
 * An admin doing this is usually about to remove somebody, and "it worked" is not enough to act on.
 */
const transferSchema = z.object({ toUserId: z.string().min(1) });

membersRouter.post('/:id/transfer', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { toUserId } = transferSchema.parse(req.body);
    const [fromName, toName] = await Promise.all([subjectName(id), subjectName(toUserId)]);
    const report = await membersService.transferMemberTree(id, toUserId);
    await recordAdminAction(req.authUser!, {
      action: 'member.tree-transferred',
      subject: fromName,
      // Counts and bytes, never a file or a folder name — Screens.md Screen 14's rule about what the admin's
      // interface may reveal applies to the audit log as much as to the member page.
      detail:
        `${report.spaces} spaces and ${report.files} files (${report.bytes} bytes) now belong to ${toName}.` +
        (report.overBytes > 0 ? ` This puts ${toName} ${report.overBytes} bytes over their allowance.` : ''),
    });
    res.json({ transfer: report });
  } catch (err) {
    next(err);
  }
});

const rekeyStatusSchema = z.object({ jobId: z.uuid(), toUserId: z.string().min(1) });

/**
 * Progress on a tree transfer's background re-key (`membersService.getRekeyProgress`).
 *
 * `:id` is the member the tree came *from* — the same path segment the transfer itself used — so the
 * dialog that started a transfer can poll this without holding onto anything the transfer response
 * didn't already give it (the job id and the recipient's id, both already in `TreeTransfer`).
 */
membersRouter.get('/:id/transfer-status', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { jobId, toUserId } = rekeyStatusSchema.parse(req.query);
    const progress = await membersService.getRekeyProgress(jobId, id, toUserId);
    res.json({ progress });
  } catch (err) {
    next(err);
  }
});

// Keeps its name deliberately: from the admin's side this is still "reset this person's password", and it
// still is one — the stored password is replaced with randomness nobody sees, so the old one stops working
// at once, and a fresh single-use link is what comes back (ARCHITECTURE.md §5, §8).
membersRouter.post('/:id/reset-password', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const name = await subjectName(id);
    const invite = await membersService.reissueMemberInvite(fromNodeHeaders(req.headers), id);
    // Again, never the link itself (see the create route above).
    await recordAdminAction(req.authUser!, {
      action: 'member.password-reset',
      subject: name,
      detail: 'Their previous password stopped working immediately and a fresh invite link was issued.',
    });
    res.json({ invite });
  } catch (err) {
    next(err);
  }
});

membersRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const name = await subjectName(id);
    await membersService.removeMember(fromNodeHeaders(req.headers), id);
    await recordAdminAction(req.authUser!, {
      action: 'member.removed',
      subject: name,
      detail: 'Their login, their spaces, their whole file tree and every copy of it on the pooled Drives.',
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

membersRouter.get('/:id/activity', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const entries = await membersService.getMemberActivity(id);
    res.json({
      activity: entries.map((e) => ({
        id: e.id,
        action: e.action,
        status: e.status,
        occurredAt: e.occurredAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});
