import type { Role } from './auth';
import { ownerIdOf, type Owned } from './quoteOwner';
import { isOnTeamOf, MERCHANDISING_ROLES } from './team';

type Viewer = { role: Role; userId: number };

// Shared by everything read from a single quote (detail, PDF, xlsx, its proforma invoices) - same rule as
// the quotes list: a Merchandiser can only read their own quote, a Senior Merchandiser their own plus their
// team's, Purchase can't read quotes at all, Supervisor/Admin/Finance can read any. Returns the error to
// send, or null if the read is allowed.
export async function visibilityError(quote: Owned, user: Viewer): Promise<{ status: number; error: string } | null> {
  if (user.role === 'PURCHASE' || user.role === 'DESIGNER') return { status: 403, error: 'Quotes are not visible to this role' };
  const ownerId = ownerIdOf(quote);
  if (user.role === 'MERCHANDISER' && ownerId !== user.userId) return { status: 403, error: 'Not your quote' };
  if (user.role === 'SENIOR_MERCHANDISER' && ownerId !== user.userId && !(await isOnTeamOf(user.userId, ownerId))) {
    return { status: 403, error: "Not your quote or your team's" };
  }
  return null;
}

/** May this person act on the quote for the customer (mark it sent, make its proforma invoices)? Its owner, a Supervisor or an Admin. */
export function mayHandle(quote: Owned, user: Viewer): boolean {
  if (user.role === 'SUPERVISOR' || user.role === 'ADMIN') return true;
  return (MERCHANDISING_ROLES as readonly Role[]).includes(user.role) && ownerIdOf(quote) === user.userId;
}
