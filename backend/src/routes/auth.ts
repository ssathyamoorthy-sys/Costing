import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { comparePassword, hashPassword, signToken, type Role } from '../lib/auth';
import { requireAuth } from '../middleware/auth';
import { loadPerson } from '../lib/currentUser';
import { checkLoginThrottle, recordLoginFailure, recordLoginSuccess } from '../lib/loginThrottle';

export const authRouter = Router();

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

authRouter.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your username and password.' });

  const username = parsed.data.username.trim();
  const { password } = parsed.data;

  const throttle = checkLoginThrottle(username);
  if (throttle.blocked) {
    return res.status(429).json({ error: `Too many failed login attempts - try again in ${Math.ceil((throttle.retryAfterSeconds ?? 60) / 60)} minute(s).` });
  }

  const user = await prisma.user.findUnique({ where: { username } });
  if (!user || !user.active) {
    recordLoginFailure(username);
    return res.status(401).json({ error: 'Wrong username or password' });
  }

  const valid = await comparePassword(password, user.passwordHash);
  if (!valid) {
    recordLoginFailure(username);
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  recordLoginSuccess(username);

  const token = signToken({ userId: user.id, username: user.username, role: user.role as Role });
  const person = await loadPerson(user.id);
  res.json({
    token,
    user: { id: user.id, username: user.username, name: user.name, role: user.role, rights: person!.rights },
  });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ id: user.id, username: user.username, name: user.name, role: user.role, email: user.email, rights: req.user!.rights });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const { currentPassword, newPassword } = parsed.data;
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return res.status(404).json({ error: 'User not found' });

  const valid = await comparePassword(currentPassword, user.passwordHash);
  // 400, not 401: the session is fine, so the app must not treat this as being signed out.
  if (!valid) return res.status(400).json({ error: 'Current password is incorrect' });

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  res.json({ ok: true });
});
