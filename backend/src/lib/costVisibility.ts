import type { CurrentUser } from './currentUser';
import { can } from './rights';

/** Who may see what a price is made of. Everyone else sees final prices only. */
export function canSeeCosts(user: CurrentUser): boolean {
  return can(user, 'quotes.costs');
}

/** A customer without the margin, commission and interest they are priced at, for anyone who can't see costs. */
export function customerFor<C extends { marginPct: number; commissionPct: number; wcInterestPct: number; lcInterestPct: number }>(customer: C, user: CurrentUser) {
  if (canSeeCosts(user)) return customer;
  const { marginPct, commissionPct, wcInterestPct, lcInterestPct, ...rest } = customer;
  return rest;
}
