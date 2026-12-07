import type { NextFunction, Request, Response } from 'express';
import { verifyToken, type JwtPayload, type Role } from '../lib/auth';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing authorization header' });
  }
  try {
    req.user = verifyToken(header.slice('Bearer '.length));
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// A Designer works only in the product library: photos and specifications, never a cost, a
// quote or a customer. Rather than trusting every other route to remember to exclude them (many
// reads are open to any signed-in user because merchandisers need them), this denies the whole
// API to a Designer except the few areas they use. Runs before every router, so a route added
// later is closed to them by default.
const DESIGNER_ALLOWED_PREFIXES = ['/designs', '/auth', '/notifications', '/health'];
export function designerLockout(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(); // not signed in - each router answers 401 itself
  let role: string | undefined;
  try {
    role = verifyToken(header.slice('Bearer '.length)).role;
  } catch {
    return next();
  }
  if (role !== 'DESIGNER') return next();
  const allowed = DESIGNER_ALLOWED_PREFIXES.some((p) => req.path === p || req.path.startsWith(p + '/'));
  if (!allowed) return res.status(403).json({ error: 'Your role only has access to the Product Library' });
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Requires role: ${roles.join(' or ')}` });
    }
    next();
  };
}
