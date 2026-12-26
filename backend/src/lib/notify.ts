import { splitAddresses, type AlertKey } from './alerts';
import { loadPeople, type CurrentUser } from './currentUser';
import { sendMail } from './mailer';
import { prisma } from './prisma';
import { can } from './rights';

/** Tells one person in the app, and by email unless that is switched off for this kind of alert. */
export async function notifyUser(userId: number, alert: AlertKey, title: string, message: string) {
  const [notification, user, setting] = await Promise.all([
    prisma.notification.create({ data: { userId, type: title, message } }),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.alertSetting.findUnique({ where: { key: alert } }),
  ]);
  if (user?.email && setting?.email !== false) void email(user.email, title, message, notification.id);
  return notification;
}

// Nobody waits for the mail server: the page answers as soon as the work itself is done.
async function email(to: string, title: string, message: string, notificationId?: number) {
  const sent = await sendMail(to, `[Business Development - HTD] ${title}`, message);
  if (sent && notificationId) await prisma.notification.updateMany({ where: { id: notificationId }, data: { emailSent: true } }).catch((err) => console.error('[mailer]', err));
}

/** Emails an alert to the other addresses an Admin has entered for it. Once for each thing that happens, not for each person told. */
export async function emailOthers(alert: AlertKey, title: string, message: string) {
  const setting = await prisma.alertSetting.findUnique({ where: { key: alert } });
  if (setting?.email) splitAddresses(setting.alsoTo).forEach((to) => void email(to, title, message));
}

/**
 * Tells everyone it concerns, going by their rights. An Admin has every right, so they are told only when
 * nobody else is left to do it and `orAdmin` is set. Returns who was told.
 */
export async function notifyWhoever(concerns: (user: CurrentUser) => boolean, alert: AlertKey, title: string, message: string, { orAdmin = false } = {}): Promise<number[]> {
  const people = await loadPeople({});
  let told = people.filter((p) => p.role !== 'ADMIN' && concerns(p));
  if (!told.length && orAdmin) told = people.filter((p) => p.role === 'ADMIN');
  await Promise.all(told.map((p) => notifyUser(p.userId, alert, title, message)));
  return told.map((p) => p.userId);
}

/** Whoever buys the yarn: they enter its rates, and leave approving them to someone else. */
export const buysYarn = (user: CurrentUser) => can(user, 'rawMaterials.enterRates') && !can(user, 'rawMaterials.approveRates');
