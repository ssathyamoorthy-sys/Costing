import { Router } from 'express';
import { z } from 'zod';
import { ALERT_KEYS, ALERTS, splitAddresses, type AlertKey } from '../lib/alerts';
import { recordAuditLog } from '../lib/auditLog';
import { forgetMailProblem, loadMailbox, mailStatus, sendTestMail, type MailboxSettings } from '../lib/mailer';
import { prisma } from '../lib/prisma';
import { encrypt } from '../lib/secret';
import { requireAdmin, requireAuth } from '../middleware/auth';

// "Email alerts" under Administration: the mailbox alerts are sent from, and which of them go out by email.
// People's own email IDs are part of their user (routes/users.ts).
export const emailAlertsRouter = Router();
emailAlertsRouter.use(requireAuth);
emailAlertsRouter.use(requireAdmin);

emailAlertsRouter.get('/', async (_req, res) => {
  const [{ source, active, settings }, rows] = await Promise.all([loadMailbox(), prisma.alertSetting.findMany()]);
  // The password stays on the server; the page only learns whether there is one.
  const { password, host, port, email, username, senderName } = settings ?? { password: '', host: '', port: 587, email: '', username: '', senderName: '' };
  res.json({
    mailbox: { host, port, email, username, senderName, active, hasPassword: !!password },
    source,
    status: mailStatus,
    alerts: ALERT_KEYS.map((key) => {
      const row = rows.find((r) => r.key === key);
      return { key, ...ALERTS[key], email: row?.email ?? true, alsoTo: row?.alsoTo ?? '' };
    }),
  });
});

const address = z.string().trim().pipe(z.email('Enter a complete email ID, such as alerts@company.com.'));
const mailboxSchema = z.object({
  active: z.boolean().default(true),
  host: z.string().trim().regex(/^[\w.-]+$/, 'Enter the name of the mail server, such as smtp.gmail.com.').max(255),
  port: z.number().int().min(1).max(65535),
  email: address,
  username: z.string().trim().max(255).default(''),
  senderName: z.string().trim().max(100).default(''),
  /** Empty: the one on file. */
  password: z.string().max(500).default(''),
});

/** The settings as they were typed in, with the password on file filled in where it may be used. */
async function readMailbox(body: unknown): Promise<{ active: boolean; settings: MailboxSettings } | { error: string }> {
  const parsed = mailboxSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: issue.path[0] === 'port' ? 'The port must be a whole number, usually 587 or 465.' : issue.message };
  }
  const { active, ...typed } = parsed.data;
  const settings = { ...typed, username: typed.username || typed.email };
  // Google shows an app password in four groups; the gaps are not part of it.
  if (settings.host === 'smtp.gmail.com') settings.password = settings.password.replace(/\s/g, '');
  if (!settings.password) {
    const { settings: onFile } = await loadMailbox();
    if (!onFile?.password) return { error: 'Enter the password of the mailbox.' };
    // Never hand the password on file to another server or account than the one it was entered for.
    if (onFile.host !== settings.host || onFile.username !== settings.username) return { error: 'Enter the password again, because the mail server or the email ID has changed.' };
    settings.password = onFile.password;
  }
  return { active, settings };
}

emailAlertsRouter.put('/mailbox', async (req, res) => {
  const read = await readMailbox(req.body);
  if ('error' in read) return res.status(400).json({ error: read.error });
  const { active, settings } = read;
  const before = await loadMailbox();
  const data = { ...settings, active, password: encrypt(settings.password) };
  await prisma.mailbox.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  forgetMailProblem();

  const shown = (s: MailboxSettings, on: boolean) => ({ 'Alerts by email': on ? 'on' : 'off', 'Mail server': s.host, Port: s.port, 'Email ID': s.email, 'Sign-in name': s.username, 'Sender name': s.senderName });
  await recordAuditLog({
    entityType: 'EmailAlerts',
    entityId: 0,
    entityLabel: 'Mailbox',
    action: 'UPDATE',
    before: before.settings ? { ...shown(before.settings, before.active), 'Mailbox password': 'as before' } : {},
    after: { ...shown(settings, active), 'Mailbox password': before.settings?.password === settings.password ? 'as before' : 'changed' },
    changedById: req.user!.userId,
  });
  res.status(204).send();
});

emailAlertsRouter.post('/test', async (req, res) => {
  const to = address.safeParse(req.body?.to);
  if (!to.success) return res.status(400).json({ error: 'Enter the email ID the test should go to.' });
  const read = await readMailbox(req.body);
  if ('error' in read) return res.status(400).json({ error: read.error });
  try {
    await sendTestMail(read.settings, to.data);
  } catch (err) {
    return res.status(422).json({ error: (err as Error).message });
  }
  res.status(204).send();
});

const alertsSchema = z.object({ alerts: z.partialRecord(z.enum(ALERT_KEYS as [AlertKey, ...AlertKey[]]), z.object({ email: z.boolean(), alsoTo: z.string().max(2000) })) });

emailAlertsRouter.put('/alerts', async (req, res) => {
  const parsed = alertsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'These settings could not be read. Refresh the page and try again.' });
  const changes = Object.entries(parsed.data.alerts).map(([key, { email, alsoTo }]) => ({ key: key as AlertKey, email, addresses: [...new Set(alsoTo.split(/[\s,;]+/).filter(Boolean).map((a) => a.toLowerCase()))] }));
  for (const { key, addresses } of changes) {
    const wrong = addresses.find((a) => !z.email().safeParse(a).success);
    if (wrong) return res.status(400).json({ error: `${ALERTS[key].label}: "${wrong}" is not a complete email ID.` });
    if (addresses.length > 10) return res.status(400).json({ error: `${ALERTS[key].label}: 10 more email IDs at most.` });
  }

  const rows = await prisma.alertSetting.findMany();
  const shown = (email: boolean, addresses: string[]) => ({ Email: email ? 'yes' : 'no', 'Also sent to': addresses.join(', ') });
  await prisma.$transaction(changes.map(({ key, email, addresses }) => prisma.alertSetting.upsert({ where: { key }, create: { key, email, alsoTo: addresses.join(', ') }, update: { email, alsoTo: addresses.join(', ') } })));
  for (const [i, { key, email, addresses }] of changes.entries()) {
    const was = rows.find((r) => r.key === key);
    await recordAuditLog({
      entityType: 'EmailAlerts',
      entityId: i + 1,
      entityLabel: ALERTS[key].label,
      action: 'UPDATE',
      before: shown(was?.email ?? true, splitAddresses(was?.alsoTo ?? '')),
      after: shown(email, addresses),
      changedById: req.user!.userId,
    });
  }
  res.status(204).send();
});
