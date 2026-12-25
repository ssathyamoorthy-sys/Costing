import { prisma } from './prisma';
import type { Role } from './auth';

// Org structure for merchandising: a SENIOR_MERCHANDISER (a manager) has a small team of
// MERCHANDISERs (User.managerId points at the manager). The manager can see - read-only - every
// quote belonging to their team, and send a team member's pending quote back for correction; they
// can't edit it, submit it or approve it, so the work stays with its owner (see quoteOwner.ts).
//
// Both roles can quote (create, edit and submit their own quotes), so every gate that used to
// say 'MERCHANDISER' admits both. Anything NOT listed here - cost breakups, rates, margins - is
// an allow-list of other roles, so a senior merchandiser sees prices exactly as a merchandiser
// does, never the cost build-up.
export const MERCHANDISING_ROLES = ['MERCHANDISER', 'SENIOR_MERCHANDISER'] as const satisfies readonly Role[];

// One manager handles at most this many merchandisers (the business rule is "1-3").
export const MAX_TEAM_SIZE = 3;

export function isMerchandisingRole(role: string): boolean {
  return (MERCHANDISING_ROLES as readonly string[]).includes(role);
}

// Ids of the merchandisers who report to this manager (active or not - a deactivated
// merchandiser's old quotes stay visible to their manager).
export async function teamMemberIds(managerId: number): Promise<number[]> {
  const members = await prisma.user.findMany({ where: { managerId }, select: { id: true } });
  return members.map((m) => m.id);
}

// Is `ownerId` on `managerId`'s team?
export async function isOnTeamOf(managerId: number, ownerId: number): Promise<boolean> {
  const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { managerId: true } });
  return owner?.managerId === managerId;
}
