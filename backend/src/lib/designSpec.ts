// Pure helpers for the product library: parsing/formatting the text forms of sizes and colourways
// (used by the Excel import/export), detecting an uploaded image's real type, and the list of
// details a catalogue can print. Kept free of Express/Prisma so they can be unit-tested.

// One size a design is made in. A flat item (towel, mat) is `widthCm` x `lengthCm`; a garment
// (bathrobe) has no length or width - it is a `label` ("M", "XL", "Free size"). Exactly one of the
// two forms, never both. `gsm` applies to either.
export interface SizeSpec {
  label?: string | null;
  widthCm: number | null;
  lengthCm: number | null;
  gsm: number | null;
}
export interface Colorway {
  name: string;
  hex?: string;
}

export const MAX_SIZE_LABEL_LENGTH = 24;

const num = (n: number) => String(Math.round(n * 100) / 100);
export const isGarmentSize = (s: Pick<SizeSpec, 'label'>) => !!(s.label && s.label.trim());

// Is a design sized as a garment (size label + GSM) rather than length x width? The linked Item
// Type decides: a "fabric consumption" type (Bathrobe) is a garment. Only when no Item Type is
// linked is the Category used instead, so a Designer who types "Bathrobe" before linking anything
// still gets the garment size fields. `itemTypeSizing` is null/undefined for "no Item Type linked".
export const FABRIC_CONSUMPTION = 'FABRIC_CONSUMPTION';
const ROBE_CATEGORY_RE = /\b(?:bath|beach|spa|kimono|hooded|dressing)?\s*robes?\b/i;
export function isGarmentDesign(itemTypeSizing: string | null | undefined, category: string | null | undefined): boolean {
  if (itemTypeSizing) return itemTypeSizing === FABRIC_CONSUMPTION;
  return ROBE_CATEGORY_RE.test(category ?? '');
}

// "70x140@500, 50x90" -> [{70,140,500},{50,90,null}]. Width first, then length - the same order
// as the quote form's Width/Length fields. GSM after "@" is optional. Anything unreadable is
// reported in `invalid` (never silently dropped) so an import can warn about it.
//
// With { garment: true } (a bathrobe) a piece is a size label instead - "M@400", "XL", "2XL",
// "Free size", "L/XL" - and a width x length is NOT accepted (it doesn't apply to a garment). The
// label must contain a letter, so "400" or a half-typed "70x" is reported, not stored as a size.
const SIZE_RE = /^(\d+(?:\.\d+)?)\s*[x*×]\s*(\d+(?:\.\d+)?)\s*(?:@\s*(\d+(?:\.\d+)?))?\s*(?:gsm|cm)?$/i;
const LABEL_RE = /^([A-Za-z0-9][A-Za-z0-9 /.\-]*?)\s*(?:@\s*(\d+(?:\.\d+)?))?\s*(?:gsm)?$/i;
// "70x", "70x140" - someone typing a width x length, which is never a garment size label ("2XL" is fine).
const LOOKS_LIKE_DIMENSIONS_RE = /^\d+(?:\.\d+)?\s*[x*×]\s*(?:\d|$)/i;
export function parseSizes(text: string | null | undefined, opts: { garment?: boolean } = {}): { sizes: SizeSpec[]; invalid: string[] } {
  const sizes: SizeSpec[] = [];
  const invalid: string[] = [];
  for (const piece of String(text ?? '').split(/[,;\n]/)) {
    const t = piece.trim();
    if (!t) continue;
    if (opts.garment) {
      const lm = LOOKS_LIKE_DIMENSIONS_RE.test(t) ? null : LABEL_RE.exec(t);
      const label = lm ? lm[1].trim() : '';
      if (!lm || !/[A-Za-z]/.test(label) || label.length > MAX_SIZE_LABEL_LENGTH) {
        invalid.push(t);
        continue;
      }
      sizes.push({ label, widthCm: null, lengthCm: null, gsm: lm[2] ? Number(lm[2]) : null });
      continue;
    }
    const m = SIZE_RE.exec(t);
    const w = m ? Number(m[1]) : NaN;
    const l = m ? Number(m[2]) : NaN;
    if (!m || !(w > 0) || !(l > 0)) {
      invalid.push(t);
      continue;
    }
    sizes.push({ widthCm: w, lengthCm: l, gsm: m[3] ? Number(m[3]) : null });
  }
  return { sizes, invalid };
}
export function formatSizes(sizes: SizeSpec[]): string {
  return sizes
    .map((s) => {
      const gsm = s.gsm ? `@${num(s.gsm)}` : '';
      return isGarmentSize(s) ? `${s.label!.trim()}${gsm}` : `${num(s.widthCm ?? 0)}x${num(s.lengthCm ?? 0)}${gsm}`;
    })
    .join(', ');
}

// How one size reads to a person: "70 x 140 cm" for a flat item, "M" for a garment. GSM is left
// to the caller (a catalogue prints it as its own line).
export function sizeText(s: SizeSpec): string {
  return isGarmentSize(s) ? s.label!.trim() : `${num(s.widthCm ?? 0)} x ${num(s.lengthCm ?? 0)} cm`;
}

// "Teal:#2f6f8f; Wine:#8a2d3b, Ivory" -> [{Teal,#2f6f8f},{Wine,#8a2d3b},{Ivory}]
const HEX_RE = /^#[0-9a-f]{6}$/i;
export function parseColorways(text: string | null | undefined): { colorways: Colorway[]; invalid: string[] } {
  const colorways: Colorway[] = [];
  const invalid: string[] = [];
  for (const piece of String(text ?? '').split(/[,;\n]/)) {
    const t = piece.trim();
    if (!t) continue;
    const [namePart, ...rest] = t.split(':');
    const name = namePart.trim().slice(0, 40);
    const hex = rest.join(':').trim();
    if (!name) {
      invalid.push(t);
      continue;
    }
    if (hex && !HEX_RE.test(hex)) {
      invalid.push(t);
      continue;
    }
    colorways.push(hex ? { name, hex: hex.toLowerCase() } : { name });
  }
  return { colorways, invalid };
}
export function formatColorways(colorways: Colorway[]): string {
  return colorways.map((c) => (c.hex ? `${c.name}:${c.hex}` : c.name)).join('; ');
}

// Trust the bytes, not the file name or the Content-Type the browser claimed: only a real JPEG or
// PNG (the two formats the PDF generator can embed) is stored.
export function detectImageType(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

export const MAX_PHOTOS_PER_DESIGN = 8;

// Bulk photo upload: a picture belongs to the design whose code its file name starts with -
// "ALI-BT-0412.jpg", "ALI-BT-0412-2.jpg", "ali-bt-0412_detail.png". The code must be followed by
// a separator (or the end of the name), so "ALI-BT-04" never claims "ALI-BT-0412.jpg", and when
// two codes both fit the longest wins. Returns the matching code, or null.
export function matchPhotoFileToCode(fileName: string, codes: string[]): string | null {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]+$/, '').trim().toLowerCase();
  let best: string | null = null;
  for (const code of codes) {
    const c = code.toLowerCase();
    if (!c) continue;
    const fits = base === c || (base.startsWith(c) && /[-_ .()]/.test(base[c.length]));
    if (fits && (best === null || c.length > best.length)) best = code;
  }
  return best;
}

export const DESIGN_STATUSES = ['DRAFT', 'PUBLISHED'] as const;
export const CATALOGUE_LAYOUTS = ['TWO_UP', 'FOUR_UP', 'SIX_UP'] as const;
export type CatalogueLayout = (typeof CATALOGUE_LAYOUTS)[number];

// What a catalogue can print under each design. Name and code are always printed.
export const CATALOGUE_FIELDS = [
  'photo',
  'category',
  'sizes',
  'gsm',
  'composition',
  'construction',
  'finish',
  'colorways',
  'packing',
  'moq',
  'leadTime',
  'certifications',
  'care',
] as const;
export type CatalogueField = (typeof CATALOGUE_FIELDS)[number];
export const DEFAULT_CATALOGUE_FIELDS: CatalogueField[] = ['photo', 'sizes', 'gsm', 'composition', 'colorways'];

// The densest layout (6 per page) has room for only so many detail lines under a photo that is
// still worth looking at. Rather than let the PDF quietly drop lines, saving a 6-up catalogue
// with more details than this is refused (the other layouts fit every detail).
export const MAX_DETAILS_SIX_UP = 8;
export const detailCount = (fields: readonly string[]) => fields.filter((f) => f !== 'photo').length;

// The distinct GSM values a design is made in, ascending - "400, 500".
export function distinctGsm(sizes: SizeSpec[]): number[] {
  return [...new Set(sizes.map((s) => s.gsm).filter((g): g is number => g != null && g > 0))].sort((a, b) => a - b);
}
