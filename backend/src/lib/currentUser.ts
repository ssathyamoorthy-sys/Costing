import type { Prisma } from '@prisma/client';
import type { Role } from './auth';
import { prisma } from './prisma';
import { rightsFor, type RightChanges, type Rights } from './rights';

/** Somebody signed in, or about to be notified: who they are, what they may do and whose quotes are their team's. */
export interface CurrentUser {
  userId: number;
  username: string;
  name: string;
  role: Role;
  rights: Rights;
  /** Merchandisers who report to them, active or not: a deactivated merchandiser's quotes stay visible. */
  teamIds: number[];
}

const personFields = {
  id: true,
  username: true,
  name: true,
  role: true,
  rights: { select: { name: true, value: true } },
  teamMembers: { select: { id: true } },
} satisfies Prisma.UserSelect;

export const asChanges = (rows: { name: string; value: string }[]) => Object.fromEntries(rows.map((r) => [r.name, r.value])) as RightChanges;

/** The active people matching `where`, with the rights they have at this moment. */
export async function loadPeople(where: Prisma.UserWhereInput): Promise<CurrentUser[]> {
  const [people, changes] = await Promise.all([
    prisma.user.findMany({ where: { ...where, active: true }, select: personFields, orderBy: { id: 'asc' } }),
    prisma.roleRight.findMany(),
  ]);
  return people.map((p) => ({
    userId: p.id,
    username: p.username,
    name: p.name,
    role: p.role as Role,
    rights: rightsFor(p.role as Role, asChanges(changes.filter((c) => c.role === p.role)), asChanges(p.rights)),
    teamIds: p.teamMembers.map((m) => m.id),
  }));
}

export async function loadPerson(userId: number): Promise<CurrentUser | null> {
  return (await loadPeople({ id: userId }))[0] ?? null;
}
