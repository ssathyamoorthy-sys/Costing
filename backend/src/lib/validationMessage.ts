import type { ZodError } from 'zod';

// Turns a failed schema check into one sentence a person can act on ("Yarn components, row 2,
// mixing %: must be more than 0") instead of the raw structure zod produces.

const LABELS: Record<string, string> = {
  gsm: 'GSM',
  hsCode: 'HS code',
  uom: 'UOM',
  hsnCodeId: 'HSN code',
  qtySets: 'quantity',
  qtyPerSet: 'quantity per set',
  lengthCm: 'length (cm)',
  widthCm: 'width (cm)',
  fabricConsumptionSqm: 'fabric consumption (sq.m)',
  pricePerKg: 'price per kg',
  overridePricePerKg: 'override price per kg',
  ratePerInr: 'exchange rate',
  wcInterestPct: 'W.C. interest %',
  lcInterestPct: 'LC interest %',
  wcInterestPctOverride: 'W.C. interest %',
  lcInterestPctOverride: 'LC interest %',
  marginPctOverride: 'margin %',
  commissionPctOverride: 'commission %',
  dbkPct: 'DBK %',
  piDate: 'date',
  qty: 'quantity',
  buyerOrderNo: "buyer's order no.",
  rosctlRodepPct: 'ROSCTL/RODEP %',
};

function label(key: string): string {
  if (LABELS[key]) return LABELS[key];
  return key
    .replace(/Id$/, '')
    .replace(/Pct$/, ' %')
    .replace(/([a-z])([A-Z])/g, (_m, a: string, b: string) => `${a} ${b.toLowerCase()}`)
    .replace(/ per kg$/i, ' per kg');
}

/** Percentages are stored as fractions (0.03 = 3%), except mixing %, which is a real percentage. */
function limitText(key: string | undefined, limit: unknown): string {
  const n = Number(limit);
  return key && /Pct(Override)?$/.test(key) && key !== 'mixingPct' ? `${n * 100}%` : String(limit);
}

type Issue = ZodError['issues'][number];

function describe(issue: Issue): string {
  const i = issue as unknown as { code: string; message: string; minimum?: number; maximum?: number; inclusive?: boolean; origin?: string; expected?: string; input?: unknown };
  const key = [...issue.path].reverse().find((p): p is string => typeof p === 'string');
  // A message written for this field in its schema is already plain language.
  if (!/^(Invalid|Too small|Too big|Unrecognized|Required|Expected)/.test(i.message)) return i.message;
  switch (i.code) {
    case 'too_small':
      if (i.origin === 'string') return 'is required';
      if (i.origin === 'array') return Number(i.minimum) <= 1 ? 'add at least one' : `add at least ${i.minimum}`;
      return i.inclusive === false ? `must be more than ${limitText(key, i.minimum)}` : `must be ${limitText(key, i.minimum)} or more`;
    case 'too_big':
      if (i.origin === 'string') return `is too long (${i.maximum} characters at most)`;
      if (i.origin === 'array') return `has too many entries (${i.maximum} at most)`;
      return i.inclusive === false ? `must be less than ${limitText(key, i.maximum)}` : `must be ${limitText(key, i.maximum)} or less`;
    case 'invalid_type':
      if (/received (undefined|null)/.test(i.message)) return 'is required';
      if (i.expected === 'int') return 'must be a whole number';
      return i.expected === 'number' ? 'must be a number' : 'is not filled in correctly';
    case 'invalid_value':
      return 'pick one of the options';
    default:
      return 'is not filled in correctly';
  }
}

function where(path: PropertyKey[]): string {
  const parts: string[] = [];
  for (const p of path) {
    if (typeof p === 'number') parts.push(`row ${p + 1}`);
    else parts.push(label(String(p)));
  }
  const text = parts.join(', ');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

export function validationMessage(error: ZodError): string {
  const lines = error.issues.map((issue) => {
    const at = where(issue.path);
    const what = describe(issue);
    if (!at) return what;
    return /^(is|must|has) /.test(what) ? `${at} ${what}` : `${at}: ${what}`;
  });
  const unique = [...new Set(lines)];
  const shown = unique.slice(0, 4).join('. ');
  return `${shown}${unique.length > 4 ? `. And ${unique.length - 4} more` : ''}.`.replace(/\.\.$/, '.');
}
