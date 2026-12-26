import nodemailer from 'nodemailer';
import { prisma } from './prisma';
import { decrypt } from './secret';

export interface MailboxSettings {
  host: string;
  port: number;
  /** The address alerts come from. */
  email: string;
  /** What to sign in to the mail server with: nearly always the address itself. */
  username: string;
  senderName: string;
  password: string;
  /** Only from backend\.env, where a mail server inside the office may do without a secure connection. */
  mayBePlain?: boolean;
}

/** What an Admin set under "Email alerts"; without that, the SMTP_ lines of backend\.env. */
export async function loadMailbox(): Promise<{ source: 'page' | 'file' | null; active: boolean; settings: MailboxSettings | null }> {
  const row = await prisma.mailbox.findFirst();
  if (row) {
    const { host, port, email, username, senderName, active } = row;
    return { source: 'page', active, settings: { host, port, email, username, senderName, password: decrypt(row.password) ?? '' } };
  }
  const env = process.env;
  if (!env.SMTP_HOST || !env.SMTP_USER) return { source: null, active: false, settings: null };
  // SMTP_FROM may be written with a name: Costing <alerts@company.com>
  const [, senderName, email] = env.SMTP_FROM?.match(/^"?(.*?)"?\s*<(.+)>$/) ?? ['', '', env.SMTP_FROM || env.SMTP_USER];
  return {
    source: 'file',
    active: true,
    settings: { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), email, username: env.SMTP_USER, senderName, password: env.SMTP_PASS ?? '', mayBePlain: true },
  };
}

async function send(settings: MailboxSettings, to: string, subject: string, text: string) {
  const { host, port, email, username, senderName, password, mayBePlain } = settings;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465 && !mayBePlain, // otherwise the password could cross the network unencrypted
    auth: { user: username, pass: password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  try {
    await transport.sendMail({ from: senderName ? { name: senderName, address: email } : email, to, subject, text });
  } finally {
    transport.close();
  }
}

/** What went wrong, for the Admin who can do something about it. */
export function mailProblem(err: any, { host, port }: { host: string; port: number }): string {
  const said = typeof err?.response === 'string' ? ` It said: "${err.response.trim().slice(0, 300)}"` : '';
  if (err?.code === 'EAUTH') return `The mail server refused the email ID or password.${said}`;
  if (err?.code === 'EENVELOPE') return `${err.command === 'MAIL FROM' ? 'The mail server does not let this mailbox send from its email ID.' : 'The mail server refused the address.'}${said}`;
  if (err?.code === 'EDNS' || err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN') return `There is no mail server called ${host}. Check the server name.`;
  if (err?.code === 'ETLS' || /certificate|altname|self.signed|SSL|TLS|wrong version/i.test(String(err?.message))) {
    return `No secure connection to ${host} on port ${port} was possible, so the password was not sent. Check the server name and the port with your mail provider. (${String(err?.message).slice(0, 200)})`;
  }
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'ECONNRESET'].includes(err?.code)) return `${host} did not answer on port ${port}. Check the server name and port, and that the firewall of this server lets it out.`;
  return `The email could not be sent: ${String(err?.message ?? err).slice(0, 300)}`;
}

// How sending went since the app was started, for the "Email alerts" page.
export const mailStatus: { sentAt: Date | null; problem: { message: string; at: Date } | null } = { sentAt: null, problem: null };
// Problems the Admins have been told about. Each one once, until an email gets through again.
const reported = new Set<string>();

/** Forgets the last problem: the settings it came from have been changed. */
export function forgetMailProblem() {
  mailStatus.problem = null;
  reported.clear();
}

// One after the other: mail services refuse a mailbox that signs in several times at once.
let last: Promise<unknown> = Promise.resolve();

/** Sends one email if a mailbox is set up. Never throws: whatever the email is about has already happened. */
export function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  const sent = last.then(() => deliver(to, subject, text));
  last = sent;
  return sent;
}

async function deliver(to: string, subject: string, text: string): Promise<boolean> {
  try {
    const { active, settings } = await loadMailbox();
    if (!active || !settings) return false;
    try {
      await send(settings, to, subject, text);
      mailStatus.sentAt = new Date();
      mailStatus.problem = null;
      reported.delete('mailbox');
      reported.delete(to);
      return true;
    } catch (err: any) {
      const onlyThisAddress = err?.code === 'EENVELOPE' && err.command !== 'MAIL FROM';
      const message = onlyThisAddress ? `An email to ${to} was refused. ${mailProblem(err, settings)}` : mailProblem(err, settings);
      console.error(`[mailer] ${to}: ${message}`);
      mailStatus.problem = { message, at: new Date() };
      const what = onlyThisAddress ? to : 'mailbox';
      if (!reported.has(what)) {
        reported.add(what);
        const admins = await prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: { id: true } });
        await prisma.notification.createMany({ data: admins.map((a) => ({ userId: a.id, type: 'Email alerts are not getting through', message: `${message} People still see their alerts in the app. See "Email alerts" under Administration.` })) });
      }
    }
  } catch (err) {
    console.error('[mailer]', err);
  }
  return false;
}

/** One email with settings that need not be saved yet. Throws a problem an Admin can read. */
export async function sendTestMail(settings: MailboxSettings, to: string) {
  try {
    await send(settings, to, '[Business Development - HTD] Test email', 'This is a test from Business Development - HTD. Alerts will arrive like this one.');
  } catch (err) {
    throw new Error(mailProblem(err, settings));
  }
}
