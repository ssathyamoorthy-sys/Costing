import type { Prisma } from '@prisma/client';
import type { CurrentUser } from './currentUser';
import { ownedBy, ownerIdOf, type Owned } from './quoteOwner';
import { can } from './rights';

// Whose quotes somebody sees (the "Quotes: view" right), and which of those they may work on.

export const NOT_VISIBLE = "Your rights don't include this quote.";

/** May this person see this quote - on the page, as a PDF or Excel file, or its proforma invoices? */
export function sees(quote: Owned, user: CurrentUser): boolean {
  const ownerId = ownerIdOf(quote);
  switch (user.rights['quotes.view']) {
    case 'all':
      return true;
    case 'team':
      return ownerId === user.userId || user.teamIds.includes(ownerId);
    case 'own':
      return ownerId === user.userId;
    default:
      return false;
  }
}

/** The same rule as a filter for a list of quotes. */
export function visibleQuotes(user: CurrentUser): Prisma.QuoteWhereInput {
  const whose = user.rights['quotes.view'];
  if (whose === 'all') return {};
  return ownedBy(whose === 'team' ? [user.userId, ...user.teamIds] : whose === 'own' ? [user.userId] : []);
}

/** May this person act on the quote as its owner does (send it, make its proformas)? The owner, or whoever works on other people's quotes. */
export function mayHandle(quote: Owned, user: CurrentUser): boolean {
  return sees(quote, user) && (ownerIdOf(quote) === user.userId || can(user, 'quotes.others'));
}
