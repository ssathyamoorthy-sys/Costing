import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'crypto';

// For a password the app has to be able to use again, such as the mailbox's. The key comes from
// JWT_SECRET in backend\.env, which is not in the database: a copy or backup of the database alone
// doesn't give the password away.
const key = scryptSync(process.env.JWT_SECRET || 'dev-secret-change-me', 'stored-secrets', 32);

export function encrypt(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

/** null when it can't be read, which means that JWT_SECRET has been changed since. */
export function decrypt(stored: string): string | null {
  try {
    const [iv, tag, data] = stored.split('.').map((part) => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
