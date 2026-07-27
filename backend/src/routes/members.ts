// /api/members/* — admin: create/manage members, set quotas (ARCHITECTURE.md §8, DESIGN.md
// §4.4). Admin-only (golden rule §2 #11 covers account linking specifically; member management
// here is likewise gated by requireAdmin).
import { Router } from 'express';
import { z } from 'zod';
import { fromNodeHeaders } from 'better-auth/node';
import { requireAdmin, requireSession } from '@/auth/middleware';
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
    const { member, tempPassword } = await membersService.createMember(fromNodeHeaders(req.headers), body);
    res.status(201).json({
      member: { id: member.id, role: member.role, quotaBytes: member.quotaBytes },
      tempPassword,
    });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.string().min(1) });
const quotaSchema = z.object({ quotaBytes: z.number().int().nonnegative() });

membersRouter.patch('/:id/quota', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = quotaSchema.parse(req.body);
    const updated = await membersService.updateQuota(id, body.quotaBytes);
    res.json({ member: { id: updated.id, role: updated.role, quotaBytes: updated.quotaBytes } });
  } catch (err) {
    next(err);
  }
});

membersRouter.post('/:id/reset-password', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const tempPassword = await membersService.resetMemberPassword(fromNodeHeaders(req.headers), id);
    res.json({ tempPassword });
  } catch (err) {
    next(err);
  }
});

membersRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    await membersService.removeMember(fromNodeHeaders(req.headers), id);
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
