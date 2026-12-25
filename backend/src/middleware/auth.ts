import type { NextFunction, Request, Response } from 'express';
import { verifyToken, type JwtPayload, type Role } from '../lib/auth';
import { prisma } from '../lib/prisma';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

// Who is making this request, going by the user record as it is now rather than by what the token
// said at sign-in: a token lasts 12 hours, and someone deactivated or moved to another role must lose
// their old access straight away. Null when there is no valid token or the account is gone/inactive.
// Looked up once per request, however many middlewares ask.
const identified = new WeakMap<Request, Promise<JwtPayload | null>>();
function identify(req: Request): Promise<JwtPayload | null> {
  let found = identified.get(req);
  if (!found) {
    found = (async () => {
      const header = req.headers.authorization;
      if (!header?.startsWith('Bearer ')) return null;
      let userId: number;
      try {
        userId = verifyToken(header.slice('Bearer '.length)).userId;
      } catch {
        return null;
      }
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, role: true, active: true } });
      return user?.active ? { userId, username: user.username, role: user.role as Role } : null;
    })();
    identified.set(req, found);
  }
  return found;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await identify(req);
  if (!user) return res.status(401).json({ error: 'Your session has ended. Sign in again.' });
  req.user = user;
  next();
}

// A Designer works only in the product library: photos and specifications, never a cost, a
// quote or a customer. Rather than trusting every other route to remember to exclude them (many
// reads are open to any signed-in user because merchandisers need them), this denies the whole
// API to a Designer except the few areas they use. Runs before every router, so a route added
// later is closed to them by default.
const DESIGNER_ALLOWED_PREFIXES = ['/designs', '/auth', '/notifications', '/health'];
export async function designerLockout(req: Request, res: Response, next: NextFunction) {
  const user = await identify(req);
  if (user?.role !== 'DESIGNER') return next(); // not signed in - each router answers 401 itself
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
