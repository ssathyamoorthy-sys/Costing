import { describe, expect, it } from 'vitest';
import { attachmentHeader, uploadedFileName } from './fileNames';

describe('file names', () => {
  it('restores a name multer read as latin1', () => {
    for (const name of ['Bestätigung.pdf', 'கொள்முதல் ஆணை.pdf', 'PO 6385.pdf']) {
      expect(uploadedFileName(Buffer.from(name, 'utf8').toString('latin1'))).toBe(name);
    }
    expect(uploadedFileName('caf\xe9.pdf')).toBe('café.pdf'); // genuinely latin1
  });
  it('builds a header that quotes and line breaks cannot break', () => {
    const h = attachmentHeader('PO "final"\r\nX: 1 ä.pdf');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h.startsWith(`attachment; filename="PO 'final'__X: 1 _.pdf"; filename*=UTF-8''`)).toBe(true);
    expect(decodeURIComponent(h.split("UTF-8''")[1])).toBe('PO "final"  X: 1 ä.pdf');
  });
});
