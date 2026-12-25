import type { CostingBreakup } from '../costing/engine';
import { computeFreightAllocation } from '../costing/freightAllocation';
import { itemSizeText } from '../lib/itemSize';
import { pileYarnDescription } from '../lib/pileYarn';
import { STANDARD_TERMS } from '../lib/standardTerms';
import { CommercialDocument, figure, longDate, type Column } from './layout';

interface QuoteForPdf {
  quoteNo: string;
  customerEnquiryNo?: string | null;
  status: string;
  validityDate: Date | null;
  paymentTerms: string | null;
  freightTerms: string | null;
  incoterm: string | null;
  containerCostTotal: number | null;
  currency: string;
  createdAt: Date;
  customer: { name: string };
  lines: {
    color: string;
    articleRef?: string | null;
    qtySets: number;
    costBreakupJson: string | null;
    segments: {
      product: { code: string; name: string | null };
      yarnComponents: { slot: string; mixingPct: number; rawMaterial: { code: string; description: string | null } }[];
      items: {
        itemType: { name: string };
        lengthCm: number;
        widthCm: number;
        gsm: number;
        qtyPerSet: number;
        qtyKg: number | null;
        pieceWeightGrams: number | null;
        costBreakupJson: string | null;
      }[];
    }[];
  }[];
}

/** The price list a customer receives. Landscape, so that a product, its yarn and its colour each fit on one line. */
export function generateQuotePdf(quote: QuoteForPdf): PDFKit.PDFDocument {
  const { currency } = quote;
  const num = (n: number, decimals: number) => figure(n, decimals, currency);
  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });

  // One flat table across every item in every Set - no per-Set grouping.
  const rows = quote.lines.flatMap((line) =>
    line.segments.flatMap((seg) =>
      seg.items.map((item) => {
        const breakup: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
        const ratePc = breakup?.ratePerPiece?.[currency];
        const freightPc = freight.perPiece(item.pieceWeightGrams);
        const qty = line.qtySets * item.qtyPerSet;
        return { line, seg, item, ratePc, freightPc, qty, kg: (item.qtyKg ?? 0) * line.qtySets, value: ratePc != null ? (ratePc + freightPc) * qty : null };
      }),
    ),
  );
  type Row = (typeof rows)[number];

  const columns: (Column<Row> & { total?: string })[] = [
    { label: 'Item', value: (r) => r.item.itemType.name, wrap: true, total: 'Grand Total' },
    { label: 'Quality', value: (r) => r.seg.product.name || r.seg.product.code, wrap: true },
    { label: 'Pile Yarn', value: (r) => pileYarnDescription(r.seg), wrap: true },
    // Without the fabric consumption: that is how a bathrobe is costed, not something to show a customer.
    { label: 'Size (cm)', value: (r) => itemSizeText({ widthCm: r.item.widthCm, lengthCm: r.item.lengthCm }), align: 'center' },
    { label: 'GSM', value: (r) => String(r.item.gsm), align: 'center' },
    { label: 'Color', value: (r) => r.line.color, wrap: true },
    { label: 'Article Ref#', value: (r) => r.line.articleRef || '-', wrap: true },
    { label: 'Qty', value: (r) => num(r.qty, 0), align: 'right', total: num(sum(rows, (r) => r.qty), 0) },
    { label: `Rate/Pc (${currency})`, value: (r) => (r.ratePc != null ? num(r.ratePc, 2) : '-'), align: 'right' },
    ...(freight.applies ? [{ label: `Freight/Pc (${currency})`, value: (r: Row) => num(r.freightPc, 2), align: 'right' as const }] : []),
    { label: 'Total Qty in Kg', value: (r) => num(r.kg, 1), align: 'right', total: num(sum(rows, (r) => r.kg), 1) },
    { label: `Total Value (${currency})`, value: (r) => (r.value != null ? num(r.value, 2) : '-'), align: 'right', total: num(sum(rows, (r) => r.value ?? 0), 2) },
  ];

  const freightTerms = freight.termsLabel ?? quote.freightTerms;
  const terms: [string, string][] = [
    ...(quote.paymentTerms ? [['Payment terms', quote.paymentTerms] as [string, string]] : []),
    ...(freightTerms ? [['Freight terms', freightTerms] as [string, string]] : []),
    ...STANDARD_TERMS,
    ['Validity', quote.validityDate ? `This quotation is valid until ${longDate(quote.validityDate)}.` : 'This quotation is valid for 7 days from the date above unless stated otherwise.'],
  ];

  const sheet = new CommercialDocument(`Quotation ${quote.quoteNo}`, { landscape: true });
  sheet.letterhead('PRICE LIST / QUOTATION');
  sheet.facts(
    [
      ['Quote No', quote.quoteNo],
      ['Date', longDate(quote.createdAt)],
      ['Customer Enquiry No', quote.customerEnquiryNo],
    ],
    [
      ['Customer', quote.customer.name],
      ['Valid until', quote.validityDate && longDate(quote.validityDate)],
      ['Currency', currency],
    ],
  );
  sheet.table(columns, rows, { totals: columns.map((c) => c.total ?? null), after: sheet.sectionHeight(terms) + 12 });
  sheet.section('Terms and Conditions', terms);
  return sheet.finish();
}

function sum<R>(rows: R[], of: (row: R) => number): number {
  return rows.reduce((total, r) => total + of(r), 0);
}
