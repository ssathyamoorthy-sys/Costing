import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

notificationsRouter.get('/', async (req, res) => {
  const notifications = await prisma.notification.findMany({
    where: { userId: req.user!.userId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(notifications);
});

notificationsRouter.post('/read-all', async (req, res) => {
  const result = await prisma.notification.updateMany({
    where: { userId: req.user!.userId, read: false },
    data: { read: true },
  });
  res.json({ updated: result.count });
});

// Scoped to the caller's own notifications - matching by id alone let any logged-in user mark
// someone else's notification read.
notificationsRouter.post('/:id/read', async (req, res) => {
  const result = await prisma.notification.updateMany({
    where: { id: Number(req.params.id), userId: req.user!.userId },
    data: { read: true },
  });
  if (result.count === 0) return res.status(404).json({ error: 'Notification not found' });
  res.json({ updated: result.count });
});
