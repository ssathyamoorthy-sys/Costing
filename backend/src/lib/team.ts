import type { Role } from './auth';

// Org structure for merchandising: a SENIOR_MERCHANDISER (a manager) has a small team of
// MERCHANDISERs (User.managerId points at the manager). Someone whose rights cover their team's
// quotes sees those as well as their own - read-only: the work stays with its owner (quoteOwner.ts).
// These two are also the roles a quote can be assigned to.
export const MERCHANDISING_ROLES = ['MERCHANDISER', 'SENIOR_MERCHANDISER'] as const satisfies readonly Role[];

// One manager handles at most this many merchandisers (the business rule is "1-3").
export const MAX_TEAM_SIZE = 3;
