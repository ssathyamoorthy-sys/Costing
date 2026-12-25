import { Router } from 'express';
import { z } from 'zod';
import { recordAuditLog } from '../lib/auditLog';
import type { Role } from '../lib/auth';
import { asChanges } from '../lib/currentUser';
import { prisma } from '../lib/prisma';
import { isRight, levelsOf, MODULES, NEEDS, rightLabel, RIGHTS, rightsFor, SPECIAL, type RightChanges, type Rights } from '../lib/rights';
import { requireAdmin, requireAuth } from '../middleware/auth';

// The grid under "Users and rights": what each role may do, and where somebody differs from their role.
export const rightsRouter = Router();
rightsRouter.use(requireAuth);
rightsRouter.use(requireAdmin);

// In the order they are listed. An Admin's rights can't be changed, so that role isn't among them.
const ROLES = {
  MERCHANDISER: 'Merchandiser',
  SENIOR_MERCHANDISER: 'Senior merchandiser',
  SUPERVISOR: 'Supervisor',
  FINANCE_MANAGER: 'Finance manager',
  PURCHASE: 'Purchase',
  DESIGNER: 'Designer',
} as const satisfies Partial<Record<Role, string>>;
type GridRole = keyof typeof ROLES;

async function loadGrid() {
  const [roleRows, people] = await Promise.all([
    prisma.roleRight.findMany(),
    prisma.user.findMany({ where: { active: true, role: { in: Object.keys(ROLES) } }, select: { id: true, name: true, role: true, rights: true }, orderBy: { name: 'asc' } }),
  ]);
  const forRole = (role: string) => asChanges(roleRows.filter((r) => r.role === role));
  return {
    modules: MODULES,
    special: SPECIAL,
    needs: NEEDS,
    roles: (Object.keys(ROLES) as GridRole[]).map((role) => ({ role, builtIn: rightsFor(role), rights: rightsFor(role, forRole(role)) })),
    people: people.map((p) => ({ id: p.id, name: p.name, role: p.role as GridRole, rights: rightsFor(p.role as GridRole, forRole(p.role), asChanges(p.rights)) })),
  };
}

rightsRouter.get('/', async (_req, res) => {
  res.json(await loadGrid());
});

const cells = z
  .record(z.string(), z.string())
  .refine((changes) => Object.entries(changes).every(([name, level]) => isRight(name) && (levelsOf(name) as readonly string[]).includes(level)), 'One of these rights is not known. Refresh the page and try again.')
  .transform((changes) => changes as RightChanges);
const saveSchema = z.object({ roles: z.partialRecord(z.enum(Object.keys(ROLES) as [GridRole, ...GridRole[]]), cells).default({}), people: z.record(z.string().regex(/^\d+$/), cells).default({}) });

const differences = (from: Rights, to: Rights) => RIGHTS.filter((name) => from[name] !== to[name]).map((name) => ({ name, value: to[name] }));

/**
 * Takes the cells that were changed; the others stay as they are. What is kept is only where a role differs from the
 * app's own rights, and a person from their role as it is now: a right that the whole role has since been given
 * is no exception any more, so it goes away again together with the role's.
 */
rightsRouter.put('/', async (req, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { roles: roleCells, people: personCells } = parsed.data;
  const before = await loadGrid();
  if (Object.keys(personCells).some((id) => !before.people.some((p) => p.id === Number(id)))) return res.status(409).json({ error: 'Somebody on this page has since been deactivated or made an Admin. Refresh the page and try again.' });

  const roles = before.roles.filter((r) => roleCells[r.role]).map((r) => ({ ...r, now: rightsFor(r.role, { ...r.rights, ...roleCells[r.role] }) }));
  const people = before.people
    .filter((p) => roleCells[p.role] || personCells[p.id])
    .map((p) => {
      const was = before.roles.find((r) => r.role === p.role)!.rights;
      const fromRole = roles.find((r) => r.role === p.role)?.now ?? was;
      const own = asChanges(differences(was, p.rights));
      return { ...p, fromRole, now: rightsFor(p.role, fromRole, { ...own, ...personCells[p.id] }) };
    });
  await prisma.$transaction(async (tx) => {
    for (const { role, builtIn, now } of roles) {
      await tx.roleRight.deleteMany({ where: { role } });
      await tx.roleRight.createMany({ data: differences(builtIn, now).map((d) => ({ role, ...d })) });
    }
    for (const { id: userId, fromRole, now } of people) {
      await tx.userRight.deleteMany({ where: { userId } });
      await tx.userRight.createMany({ data: differences(fromRole, now).map((d) => ({ userId, ...d })) });
    }
  });

  const log = async (entityId: number, whose: string, was: Rights, now: Rights) => {
    const changed = differences(was, now).map((d) => d.name);
    if (!changed.length) return;
    const shown = (rights: Rights) => Object.fromEntries(changed.map((r) => [rightLabel(r), rights[r]]));
    await recordAuditLog({ entityType: 'Rights', entityId, entityLabel: whose, action: 'UPDATE', before: shown(was), after: shown(now), changedById: req.user!.userId });
  };
  for (const r of roles) await log(0, `${ROLES[r.role]} (role)`, r.rights, r.now);
  // Somebody whose rights only followed those of their role is covered by the entry for the role.
  for (const p of people.filter((p) => personCells[p.id])) await log(p.id, p.name, p.rights, p.now);
  res.json(await loadGrid());
});
