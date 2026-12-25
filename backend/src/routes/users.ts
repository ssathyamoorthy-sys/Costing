import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { hashPassword } from '../lib/auth';
import { MAX_TEAM_SIZE } from '../lib/team';

export const usersRouter = Router();
usersRouter.use(requireAuth);
usersRouter.use(requireAdmin);

const ROLES = ['PURCHASE', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER', 'ADMIN', 'FINANCE_MANAGER'] as const;

// Org-structure rules for "who reports to whom". Returns a message to show the admin, or null
// when the (role, manager) combination is allowed. `userId` is the user being edited (so they
// aren't counted against their own manager's team size).
async function managerProblem(role: string, managerId: number | null, userId?: number): Promise<string | null> {
  if (managerId == null) return null;
  if (role !== 'MERCHANDISER') return 'Only a Merchandiser can be assigned to a manager.';
  const manager = await prisma.user.findUnique({ where: { id: managerId } });
  if (!manager || manager.role !== 'SENIOR_MERCHANDISER' || !manager.active) {
    return 'The manager must be an active Senior Merchandiser.';
  }
  const teamSize = await prisma.user.count({ where: { managerId, active: true, ...(userId ? { id: { not: userId } } : {}) } });
  if (teamSize >= MAX_TEAM_SIZE) {
    return `${manager.name} already manages ${teamSize} merchandisers (the limit is ${MAX_TEAM_SIZE}). Pick another manager or free up a place first.`;
  }
  return null;
}

function sanitize<T extends { passwordHash: string }>(user: T) {
  const { passwordHash, ...rest } = user;
  return rest;
}

usersRouter.get('/', async (_req, res) => {
  const users = await prisma.user.findMany({ orderBy: { username: 'asc' }, include: { manager: { select: { name: true } } } });
  res.json(users.map(sanitize));
});

const createSchema = z.object({
  username: z.string().trim().min(1),
  name: z.string().trim().min(1),
  email: z.string().email().optional().or(z.literal('')),
  role: z.enum(ROLES),
  managerId: z.number().int().nullable().optional(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

usersRouter.post('/', async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const problem = await managerProblem(parsed.data.role, parsed.data.managerId ?? null);
  if (problem) return res.status(400).json({ error: problem });

  const passwordHash = await hashPassword(parsed.data.password);
  const user = await prisma.user.create({
    data: {
      username: parsed.data.username,
      name: parsed.data.name,
      email: parsed.data.email || undefined,
      role: parsed.data.role,
      managerId: parsed.data.managerId ?? null,
      passwordHash,
    },
  });
  res.status(201).json(sanitize(user));
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional().or(z.literal('')),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
  // null = no manager. Omitted = unchanged.
  managerId: z.number().int().nullable().optional(),
});

usersRouter.put('/:id', async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const userId = Number(req.params.id);
  if (userId === req.user!.userId && (parsed.data.active === false || (parsed.data.role && parsed.data.role !== 'ADMIN'))) {
    return res.status(400).json({ error: "You can't deactivate or demote your own account." });
  }

  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing) return res.status(404).json({ error: 'User not found' });

  const role = parsed.data.role ?? existing.role;
  const active = parsed.data.active ?? existing.active;
  // A merchandiser keeps their manager unless told otherwise; anyone who isn't a merchandiser
  // (any more) has none.
  let managerId = parsed.data.managerId !== undefined ? parsed.data.managerId : existing.managerId;
  if (role !== 'MERCHANDISER' && parsed.data.managerId == null) managerId = null;
  // Only validate when the assignment is new or the person is being (re)activated - an existing
  // valid link must not block unrelated edits such as renaming.
  if (managerId != null && (managerId !== existing.managerId || role !== existing.role || (active && !existing.active))) {
    const problem = await managerProblem(role, managerId, userId);
    if (problem) return res.status(400).json({ error: problem });
  }
  // A manager with a team can't be demoted/deactivated out from under them.
  if (existing.role === 'SENIOR_MERCHANDISER' && (role !== 'SENIOR_MERCHANDISER' || !active)) {
    const team = await prisma.user.count({ where: { managerId: userId, active: true } });
    if (team > 0) {
      return res.status(400).json({ error: `${existing.name} manages ${team} merchandiser${team === 1 ? '' : 's'}. Reassign them to another manager first.` });
    }
  }

  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      name: parsed.data.name,
      email: parsed.data.email === '' ? null : parsed.data.email,
      role: parsed.data.role,
      active: parsed.data.active,
      managerId,
    },
  });
  // Rights set for them as a person were exceptions to their old role, so they don't move to the new one.
  const { count } = role === existing.role ? { count: 0 } : await prisma.userRight.deleteMany({ where: { userId } });
  res.json({ ...sanitize(user), ownRightsRemoved: count > 0 });
});

const resetPasswordSchema = z.object({ newPassword: z.string().min(8, 'Password must be at least 8 characters') });

usersRouter.post('/:id/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await prisma.user.update({ where: { id: Number(req.params.id) }, data: { passwordHash } });
  res.json({ ok: true });
});
