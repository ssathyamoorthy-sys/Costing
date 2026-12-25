import type { ProformaInvoice, ProformaInvoiceItem } from '@prisma/client';
import { amountInWords } from '../lib/amountInWords';
import { amountOf, termLines, totalOf } from '../lib/proforma';
import { CommercialDocument, figure, longDate, type Column } from './layout';

type Proforma = ProformaInvoice & { items: ProformaInvoiceItem[]; quote: { quoteNo: string; customerEnquiryNo: string | null } };

export function proformaNumber(p: { piNo: string; revision: number }): string {
  return p.revision ? `${p.piNo} Rev ${p.revision}` : p.piNo;
}

/** `companyDetails`: address, GSTIN, IEC and so on for the letterhead, one per line (General settings). */
export function generateProformaPdf(p: Proforma, companyDetails: string | null): PDFKit.PDFDocument {
  const { currency, items } = p;
  const num = (n: number, decimals: number) => figure(n, decimals, currency);
  const kg = items.reduce((sum, i) => sum + ((i.pieceWeightGrams ?? 0) * i.qty) / 1000, 0);
  const total = totalOf(items);

  // A column nobody filled in is left out.
  const columns: (Column<ProformaInvoiceItem> & { total?: string; show?: boolean })[] = [
    { label: 'No.', value: (i) => String(items.indexOf(i) + 1), align: 'center', total: 'Total' },
    { label: 'Description of goods', value: (i) => [i.itemName, i.quality, i.pileYarn].filter(Boolean).join(', '), wrap: true },
    { label: 'HSN', value: (i) => i.hsnCode ?? '-', show: items.some((i) => i.hsnCode) },
    { label: 'Size (cm)', value: (i) => i.size, align: 'center' },
    { label: 'GSM', value: (i) => String(i.gsm), align: 'center' },
    { label: 'Color', value: (i) => i.color, wrap: true },
    { label: 'Article Ref#', value: (i) => i.articleRef || '-', wrap: true, show: items.some((i) => i.articleRef) },
    { label: 'Delivery', value: (i) => i.delivery || '-', wrap: true, show: items.some((i) => i.delivery) },
    { label: 'Qty (pcs)', value: (i) => num(i.qty, 0), align: 'right', total: num(items.reduce((s, i) => s + i.qty, 0), 0) },
    { label: `Rate/Pc (${currency})`, value: (i) => num(i.unitPrice, 2), align: 'right' },
    { label: `Amount (${currency})`, value: (i) => num(amountOf(i), 2), align: 'right', total: num(total, 2) },
  ];
  const shown = columns.filter((c) => c.show !== false);

  const summary: [string, string][] = [
    ['Amount in words', amountInWords(total, currency)],
    ...(kg > 0 ? [['Approx. net weight', `${num(kg, 1)} kg`] as [string, string]] : []),
  ];
  const fixedTerms: [string, string | null][] = [
    ['Payment terms', p.paymentTerms],
    ['Delivery terms', p.deliveryTerms],
    ['Shipment', p.shipment],
    ['Port of loading', p.portOfLoading],
    ['Port of discharge', p.portOfDischarge],
  ];
  const terms = [...fixedTerms.filter((t): t is [string, string] => !!t[1]), ...termLines(p.otherTerms)];
  const bank = termLines(p.bankDetails);

  const sheet = new CommercialDocument(`Proforma invoice ${proformaNumber(p)}`);
  sheet.letterhead(p.status === 'CANCELLED' ? 'PROFORMA INVOICE - CANCELLED' : 'PROFORMA INVOICE', (companyDetails ?? '').split('\n').map((l) => l.trim()).filter(Boolean));
  sheet.facts(
    [
      ['Buyer', [p.buyerName, p.buyerAddress].filter(Boolean).join('\n')],
      ['Consignee', p.consignee],
    ],
    [
      ['Proforma No', proformaNumber(p)],
      ['Date', longDate(p.piDate)],
      ['Valid until', p.validUntil && longDate(p.validUntil)],
      ["Buyer's Order No", p.buyerOrderNo],
      ['Our Quotation', p.quote.quoteNo],
      ['Customer Enquiry No', p.quote.customerEnquiryNo],
      ['Currency', currency],
    ],
  );
  const after = [summary, terms, bank].reduce((sum, lines) => sum + sheet.sectionHeight(lines), 0) + CommercialDocument.SIGNATURES + 24;
  sheet.table(shown, items, { totals: shown.map((c) => c.total ?? null), after });
  sheet.section('Summary', summary);
  sheet.section('Terms and Conditions', terms);
  sheet.section('Bank Details', bank);
  sheet.signatures('Accepted by the buyer', 'Authorised signatory');
  return sheet.finish();
}
