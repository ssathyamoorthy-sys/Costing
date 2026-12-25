import { prisma } from './prisma';
import { sendMail } from './mailer';
import { loadPeople, type CurrentUser } from './currentUser';
import { can } from './rights';

export async function notifyUser(userId: number, type: string, message: string) {
  const notification = await prisma.notification.create({
    data: { userId, type, message },
  });

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (user?.email) {
    const sent = await sendMail(user.email, `[Business Development - HTD] ${type}`, message);
    if (sent) {
      await prisma.notification.update({ where: { id: notification.id }, data: { emailSent: true } });
    }
  }
  return notification;
}

/**
 * Tells everyone it concerns, going by their rights. An Admin has every right, so they are told only when
 * nobody else is left to do it and `orAdmin` is set. Returns who was told.
 */
export async function notifyWhoever(concerns: (user: CurrentUser) => boolean, type: string, message: string, { orAdmin = false } = {}): Promise<number[]> {
  const people = await loadPeople({});
  let told = people.filter((p) => p.role !== 'ADMIN' && concerns(p));
  if (!told.length && orAdmin) told = people.filter((p) => p.role === 'ADMIN');
  await Promise.all(told.map((p) => notifyUser(p.userId, type, message)));
  return told.map((p) => p.userId);
}

/** Whoever buys the yarn: they enter its rates, and leave approving them to someone else. */
export const buysYarn = (user: CurrentUser) => can(user, 'rawMaterials.enterRates') && !can(user, 'rawMaterials.approveRates');
