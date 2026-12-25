// An amount as it is written out on an invoice: "US Dollars Five Hundred Four Thousand Six Hundred Twenty
// Only". Rupees count in lakhs and crores, every other currency in thousands and millions.

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const INDIAN: [number, string][] = [
  [1e7, 'Crore'],
  [1e5, 'Lakh'],
  [1e3, 'Thousand'],
  [100, 'Hundred'],
];
const WESTERN: [number, string][] = [
  [1e9, 'Billion'],
  [1e6, 'Million'],
  [1e3, 'Thousand'],
  [100, 'Hundred'],
];

const CURRENCIES: Record<string, { main: string; part: string }> = {
  INR: { main: 'Rupees', part: 'Paise' },
  USD: { main: 'US Dollars', part: 'Cents' },
  GBP: { main: 'Pounds Sterling', part: 'Pence' },
  EUR: { main: 'Euros', part: 'Cents' },
};

function words(n: number, scale: [number, string][]): string {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
  const [size, name] = scale.find(([s]) => n >= s)!;
  const rest = n % size;
  return `${words(Math.floor(n / size), scale)} ${name}${rest ? ` ${words(rest, scale)}` : ''}`;
}

export function amountInWords(amount: number, currency: string): string {
  const scale = currency === 'INR' ? INDIAN : WESTERN;
  const names = CURRENCIES[currency] ?? { main: currency, part: 'Cents' };
  const total = Math.round(amount * 100);
  const whole = Math.floor(total / 100);
  const part = total % 100;
  return `${names.main} ${whole ? words(whole, scale) : 'Zero'}${part ? ` and ${names.part} ${words(part, scale)}` : ''} Only`;
}
