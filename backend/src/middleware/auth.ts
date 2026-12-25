import type { NextFunction, Request, Response } from 'express';
import { verifyToken } from '../lib/auth';
import { loadPerson, type CurrentUser } from '../lib/currentUser';
import { can, rightLabel, type Right } from '../lib/rights';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: CurrentUser;
    }
  }
}

// Who is making this request and what they may do, going by the records as they are now rather than by
// what the token said at sign-in: a token lasts 12 hours, and someone deactivated, moved to another role
// or given other rights must lose their old access straight away.
async function identify(req: Request): Promise<CurrentUser | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  let userId: number;
  try {
    userId = verifyToken(header.slice('Bearer '.length)).userId;
  } catch {
    return null;
  }
  return loadPerson(userId);
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await identify(req);
  if (!user) return res.status(401).json({ error: 'Your session has ended. Sign in again.' });
  req.user = user;
  next();
}

const refuse = (res: Response, ...missing: Right[]) =>
  res.status(403).json({ error: `Your rights don't include this (${missing.map(rightLabel).join(', or ')}). Ask an Admin if you need it.` });

/** Lets through whoever has this right. */
export const requireRight = (right: Right) => requireAny(right);

/** Lets through whoever has at least one of these rights. */
export function requireAny(...rights: Right[]) {
  return (req: Request, res: Response, next: NextFunction) => (rights.some((r) => can(req.user!, r)) ? next() : refuse(res, ...rights));
}

/** Lets through whoever has every one of these rights. */
export function requireAll(...rights: Right[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const missing = rights.find((r) => !can(req.user!, r));
    return missing ? refuse(res, missing) : next();
  };
}

/** Users and what they may do: always an Admin, whatever the rights grid says. */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Only an Admin can manage users and rights.' });
  next();
}
