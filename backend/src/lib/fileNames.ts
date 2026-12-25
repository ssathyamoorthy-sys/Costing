// multer hands over an uploaded file's name as latin1, which garbles anything outside plain English
// ("Bestätigung.pdf"). Browsers send UTF-8, so read the same bytes as that - unless they aren't valid
// UTF-8, in which case the name really was latin1.
export function uploadedFileName(name: string): string {
  if (![...name].every((c) => c.charCodeAt(0) <= 0xff)) return name; // already decoded
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  return utf8.includes('\uFFFD') ? name : utf8;
}

/** Content-Disposition for a download whose name came from a user: safe with quotes, line breaks and any script. */
export function attachmentHeader(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, "'");
  const encoded = encodeURIComponent(name.replace(/[\r\n]/g, ' ')).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
