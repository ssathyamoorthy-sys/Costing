// Who may see what a price is made of. Everyone else sees final prices only.
export function canSeeCosts(role: string): boolean {
  return role === 'SUPERVISOR' || role === 'ADMIN' || role === 'FINANCE_MANAGER';
}

/** A customer without the margin, commission and interest they are priced at, for roles that can't see costs. */
export function customerForRole<C extends { marginPct: number; commissionPct: number; wcInterestPct: number; lcInterestPct: number }>(customer: C, role: string) {
  if (canSeeCosts(role)) return customer;
  const { marginPct, commissionPct, wcInterestPct, lcInterestPct, ...rest } = customer;
  return rest;
}
