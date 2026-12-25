import PDFDocument from 'pdfkit';
import path from 'path';
import type { CostingBreakup } from '../costing/engine';
import { computeFreightAllocation } from '../costing/freightAllocation';
import { itemSizeText } from '../lib/itemSize';

const LOGO_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'logo', 'adwaith-lakshmi-logo.jpg');

// Written out ("25 Dec 2026") because 12/03/2026 is December to one customer and March to another.
const longDate = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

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

// The Pile slot carries the towel's loop/terry yarn - the one yarn spec a customer actually
// cares about on a price list, so it's shown by its master description (e.g. "16s Ring Spun
// Combed") rather than the internal code, falling back to the code if no description is set.
function pileYarnDescription(seg: { yarnComponents: { slot: string; mixingPct: number; rawMaterial: { code: string; description: string | null } }[] }) {
  const pileRows = seg.yarnComponents.filter((c) => c.slot.trim().toLowerCase() === 'pile');
  if (pileRows.length === 0) return '';
  const pile = pileRows.reduce((a, b) => (b.mixingPct > a.mixingPct ? b : a));
  return pile.rawMaterial.description || pile.rawMaterial.code;
}

type TableCell = { text: string; width: number; align?: 'left' | 'right' };
const CELL_GAP = 5; // clear space at the end of a left-aligned cell / start of a right-aligned one

function rowHeight(doc: PDFKit.PDFDocument, cells: TableCell[], bold: boolean): number {
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
  return Math.max(...cells.map((c) => (c.text ? doc.heightOfString(c.text, { width: c.width - CELL_GAP }) : 0)));
}

// Draws one row and returns its height: a long product or colour name wraps inside its own column, so
// the caller has to move down by however tall the row really was.
function drawTableRow(doc: PDFKit.PDFDocument, y: number, cells: TableCell[], opts: { bold?: boolean; alignBottom?: boolean } = {}): number {
  const height = rowHeight(doc, cells, !!opts.bold);
  let x = doc.page.margins.left;
  for (const c of cells) {
    const width = c.width - CELL_GAP;
    const top = opts.alignBottom && c.text ? y + height - doc.heightOfString(c.text, { width }) : y;
    if (c.text) doc.text(c.text, c.align === 'right' ? x + CELL_GAP : x, top, { width, align: c.align || 'left' });
    x += c.width;
  }
  return height;
}

export function generateQuotePdf(quote: QuoteForPdf): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const currency = quote.currency;
  const grouping = currency === 'INR' ? 'en-IN' : 'en-GB';
  const num = (n: number, decimals: number) => n.toLocaleString(grouping, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });

  // --- Letterhead ---
  try {
    doc.image(LOGO_PATH, 40, 30, { height: 36 });
  } catch {
    // logo missing - continue without it rather than failing the whole document
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(13)
    .text('Adwaith Lakshmi Industries Pvt. Ltd.', 200, 32, { align: 'right' });
  doc
    .font('Helvetica')
    .fontSize(9)
    .text('Coimbatore - 641 028, India', 200, 50, { align: 'right' });

  doc.moveTo(40, 78).lineTo(555, 78).strokeColor('#1b2560').stroke();

  doc.font('Helvetica-Bold').fontSize(14).fillColor('#1b2560').text('PRICE LIST / QUOTATION', 40, 90);
  doc.fillColor('black');

  doc.font('Helvetica').fontSize(9);
  // Two fixed columns (left: 40-280, right: 300-555, with a gap between) - each field is drawn
  // with an explicit width so a long value (e.g. a customer's RFQ/enquiry number) wraps onto a
  // second line within its own column instead of overrunning into the column next to it. Row
  // height is measured from the actual wrapped text (doc.heightOfString) rather than assumed to
  // be one line, so a wrapped left field pushes the following row (and the table below) down
  // instead of being overlapped by it.
  const LEFT_COL_X = 40;
  const LEFT_COL_WIDTH = 240;
  const RIGHT_COL_X = 300;
  const RIGHT_COL_WIDTH = 255;
  let headerY = 112;
  function headerRow(left: string | null, right: string | null) {
    let rowHeight = 12;
    if (left) {
      doc.text(left, LEFT_COL_X, headerY, { width: LEFT_COL_WIDTH });
      rowHeight = Math.max(rowHeight, doc.heightOfString(left, { width: LEFT_COL_WIDTH }));
    }
    if (right) {
      doc.text(right, RIGHT_COL_X, headerY, { width: RIGHT_COL_WIDTH });
      rowHeight = Math.max(rowHeight, doc.heightOfString(right, { width: RIGHT_COL_WIDTH }));
    }
    headerY += rowHeight + 2;
  }
  headerRow(`Quote No: ${quote.quoteNo}`, `Customer: ${quote.customer.name}`);
  headerRow(`Date: ${longDate(quote.createdAt)}`, quote.validityDate ? `Valid until: ${longDate(quote.validityDate)}` : null);
  headerRow(quote.customerEnquiryNo ? `Customer Enquiry No: ${quote.customerEnquiryNo}` : null, `Currency: ${currency}`);

  // One flat table across every item in every Set - no per-Set grouping - with a
  // grand-total footer row.
  // Widths add up to 515, the space between the margins.
  const f = freight.applies;
  const cols = [
    { key: 'item', label: 'Item', width: f ? 48 : 54 },
    { key: 'quality', label: 'Quality', width: f ? 52 : 62 },
    { key: 'pileYarn', label: 'Pile Yarn', width: f ? 44 : 54 },
    { key: 'size', label: 'Size (cm)', width: f ? 42 : 44 },
    { key: 'gsm', label: 'GSM', width: f ? 25 : 26 },
    { key: 'color', label: 'Color', width: f ? 38 : 42 },
    { key: 'articleRef', label: 'Article Ref#', width: f ? 42 : 47 },
    { key: 'qty', label: 'Qty', width: 38, align: 'right' as const },
    { key: 'ratePc', label: `Rate/Pc (${currency})`, width: 41, align: 'right' as const },
    ...(f ? [{ key: 'freightPc', label: `Freight/Pc (${currency})`, width: 43, align: 'right' as const }] : []),
    { key: 'totalKg', label: 'Total Qty in Kg', width: f ? 41 : 44, align: 'right' as const },
    { key: 'totalValue', label: `Total Value (${currency})`, width: f ? 61 : 63, align: 'right' as const },
  ];
  const tableWidth = cols.reduce((s, c) => s + c.width, 0);
  const colW = (key: string) => cols.find((c) => c.key === key)!.width;

  let y = headerY + 14;
  const pageBottom = 760;
  function ensureRoom(needed: number) {
    if (y + needed > pageBottom) {
      doc.addPage();
      y = 50;
    }
  }

  function tableHead() {
    y += drawTableRow(doc, y, cols.map((c) => ({ text: c.label, width: c.width, align: c.align })), { bold: true, alignBottom: true }) + 4;
    doc.moveTo(40, y).lineTo(40 + tableWidth, y).strokeColor('#1b2560').lineWidth(0.75).stroke();
    y += 5;
  }
  ensureRoom(40);
  tableHead();

  let grandQty = 0;
  let grandKg = 0;
  let grandValue = 0;

  for (const line of quote.lines) {
    for (const seg of line.segments) {
      for (const item of seg.items) {
        const breakup: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
        const ratePc = breakup?.ratePerPiece?.[currency];
        const freightPc = freight.perPiece(item.pieceWeightGrams);
        const qty = line.qtySets * item.qtyPerSet;
        const totalKg = (item.qtyKg ?? 0) * line.qtySets;
        const totalValue = ratePc != null ? (ratePc + freightPc) * qty : null;

        grandQty += qty;
        grandKg += totalKg;
        if (totalValue != null) grandValue += totalValue;

        const cells: TableCell[] = [
          { text: item.itemType.name, width: colW('item') },
          { text: seg.product.name || seg.product.code, width: colW('quality') },
          { text: pileYarnDescription(seg), width: colW('pileYarn') },
          { text: itemSizeText({ widthCm: item.widthCm, lengthCm: item.lengthCm }), width: colW('size') },
          { text: String(item.gsm), width: colW('gsm') },
          { text: line.color, width: colW('color') },
          { text: line.articleRef || '-', width: colW('articleRef') },
          { text: num(qty, 0), width: colW('qty'), align: 'right' },
          { text: ratePc != null ? num(ratePc, 2) : '-', width: colW('ratePc'), align: 'right' },
          ...(freight.applies ? [{ text: num(freightPc, 2), width: colW('freightPc'), align: 'right' as const }] : []),
          { text: num(totalKg, 1), width: colW('totalKg'), align: 'right' },
          { text: totalValue != null ? num(totalValue, 2) : '-', width: colW('totalValue'), align: 'right' },
        ];
        const height = rowHeight(doc, cells, false);
        if (y + height + 9 > pageBottom) {
          doc.addPage();
          y = 50;
          tableHead(); // the columns are named again on every page
        }
        drawTableRow(doc, y, cells);
        y += height + 4;
        doc.moveTo(40, y).lineTo(40 + tableWidth, y).strokeColor('#dde3ec').lineWidth(0.5).stroke();
        y += 5;
      }
    }
  }

  ensureRoom(26);
  y += 2;
  y += drawTableRow(
    doc,
    y,
    [
      { text: 'Grand Total', width: colW('item') + colW('quality') + colW('pileYarn') + colW('size') + colW('gsm') + colW('color') + colW('articleRef') },
      { text: num(grandQty, 0), width: colW('qty'), align: 'right' },
      { text: '', width: colW('ratePc'), align: 'right' },
      ...(freight.applies ? [{ text: '', width: colW('freightPc'), align: 'right' as const }] : []),
      { text: num(grandKg, 1), width: colW('totalKg'), align: 'right' },
      { text: num(grandValue, 2), width: colW('totalValue'), align: 'right' },
    ],
    { bold: true },
  );
  y += 14;

  // --- Terms & conditions ---
  ensureRoom(120);
  y += 6;
  doc.font('Helvetica-Bold').fontSize(10).text('Terms and Conditions', 40, y);
  y += 16;
  doc.font('Helvetica').fontSize(8.5);
  const terms = [
    quote.paymentTerms ? `Payment Terms: ${quote.paymentTerms}` : null,
    freight.termsLabel ? `Freight Terms: ${freight.termsLabel}` : quote.freightTerms ? `Freight Terms: ${quote.freightTerms}` : null,
    'Quantity Tolerance: +/- 5%',
    'Dimensional Tolerance - Length/Width: +/- 5%, Weight: +/- 3%',
    'Standard packing: one woven care label plus polybag and carton packing',
    quote.validityDate ? `This quotation is valid until ${longDate(quote.validityDate)}.` : 'This quotation is valid for 7 days from the date above unless stated otherwise.',
  ].filter(Boolean) as string[];

  for (const t of terms) {
    const height = doc.heightOfString(`- ${t}`, { width: 515 });
    ensureRoom(height + 4);
    doc.text(`- ${t}`, 40, y, { width: 515 });
    y += height + 4;
  }

  return doc;
}
