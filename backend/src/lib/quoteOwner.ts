import type { Prisma } from '@prisma/client';

// Whose quote is it? Whoever created it, until a Supervisor assigns it to someone else (assignedToId).
// The owner is the one who edits, submits and follows the quote, gets its notifications, and whose
// manager can see it. The creator is kept as a record only: once a quote has been handed over, having
// created it gives no rights to it. Every ownership check goes through here.

export interface Owned {
  createdById: number;
  assignedToId: number | null;
}

export function ownerIdOf(quote: Owned): number {
  return quote.assignedToId ?? quote.createdById;
}

/** The owner's own record, from a quote loaded with both people. */
export function ownerOf<U>(quote: { createdBy: U; assignedTo: U | null }): U {
  return quote.assignedTo ?? quote.createdBy;
}

/** Filter for the quotes belonging to any of these people. */
export function ownedBy(userIds: number[]): Prisma.QuoteWhereInput {
  return { OR: [{ assignedToId: { in: userIds } }, { assignedToId: null, createdById: { in: userIds } }] };
}
