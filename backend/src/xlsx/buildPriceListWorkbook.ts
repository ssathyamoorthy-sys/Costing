import ExcelJS from 'exceljs';
import type { CostingBreakup } from '../costing/engine';
import { computeFreightAllocation, type FreightAllocationInput } from '../costing/freightAllocation';
import { pileYarnDescription } from '../lib/pileYarn';
import { COMPANY_NAME, longDate } from '../pdf/layout';
import { freezeBelow, finishSheet, shaded, styleFact, styleTable, TITLE_FONT } from './style';

interface PriceListQuote extends Omit<FreightAllocationInput, 'lines'> {
  quoteNo: string;
  customerEnquiryNo: string | null;
  currency: string;
  createdAt: Date;
  customer: { name: string };
  lines: {
    color: string;
    articleRef: string | null;
    qtySets: number;
    costBreakupJson: string | null;
    segments: {
      product: { code: string; name: string | null };
      yarnComponents: Parameters<typeof pileYarnDescription>[0]['yarnComponents'];
      items: {
        itemType: { name: string };
        lengthCm: number;
        widthCm: number;
        fabricConsumptionSqm: number | null;
        gsm: number;
        qtyPerSet: number;
        qtyKg: number | null;
        pieceWeightGrams: number | null;
        costBreakupJson: string | null;
      }[];
    }[];
  }[];
}

const HEADER_ROW = 7;
const RATE = '#,##0.0000';

/** The price list as a spreadsheet: what is quoted and at which rate, without anything about its cost. */
export function buildPriceListWorkbook(quote: PriceListQuote): ExcelJS.Workbook {
  const { currency } = quote;
  const freight = computeFreightAllocation(quote);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Price List');

  const columns = [
    { header: 'Set #', width: 7 },
    { header: 'Item', width: 17 },
    { header: 'Quality', width: 28 },
    { header: 'Pile Yarn', width: 30 },
    { header: 'Width (cm)', width: 9 },
    { header: 'Length (cm)', width: 9 },
    { header: 'GSM', width: 8 },
    { header: 'Color', width: 34 },
    { header: 'Article Ref#', width: 22 },
    { header: 'Quantity', width: 15 },
    { header: `Rate/Pc (${currency})`, width: 13 },
    ...(freight.applies ? [{ header: `Freight/Pc (${currency})`, width: 13 }] : []),
  ];
  const [QTY, RATE_PC, FREIGHT_PC] = [10, 11, 12];
  const lastCol = columns.length;
  columns.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width;
    ws.getCell(HEADER_ROW, i + 1).value = c.header;
  });

  ws.mergeCells(1, 1, 1, lastCol);
  ws.getCell(1, 1).value = COMPANY_NAME;
  ws.getCell(1, 1).font = TITLE_FONT;
  ws.mergeCells(2, 1, 2, lastCol);
  ws.getCell(2, 1).value = 'Price list / quotation';
  ws.getCell(2, 1).font = { bold: true, size: 12 };
  const facts: [number, number, string, string | null][] = [
    [3, 1, 'Quote No', quote.quoteNo],
    [4, 1, 'Date', longDate(quote.createdAt)],
    [5, 1, 'Enquiry No', quote.customerEnquiryNo],
    [3, 5, 'Customer', quote.customer.name],
    [4, 5, 'Currency', currency],
    [5, 5, 'Freight terms', freight.termsLabel ?? quote.freightTerms],
  ];
  for (const [row, col, label, value] of facts) {
    if (!value) continue;
    ws.mergeCells(row, col, row, col + 1);
    ws.mergeCells(row, col + 2, row, col === 1 ? 4 : 9);
    ws.getCell(row, col).value = label;
    ws.getCell(row, col + 2).value = value;
    styleFact(ws.getCell(row, col), ws.getCell(row, col + 2));
  }

  let r = HEADER_ROW + 1;
  const setTotals: number[] = [];
  quote.lines.forEach((line, li) => {
    // "Single" means truly one simple piece per set (1 segment, 1 item, 1 pc/set) - a single item type
    // with qtyPerSet > 1 (e.g. a 4-pack sold as one set) is still a bundle, with a rate per set.
    const isSingle = line.segments.length === 1 && line.segments[0].items.length === 1 && line.segments[0].items[0].qtyPerSet === 1;
    for (const seg of line.segments) {
      for (const item of seg.items) {
        const breakup: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
        const garment = !!item.fabricConsumptionSqm; // a bathrobe has no width or length to print
        const cells: ExcelJS.CellValue[] = [
          li + 1,
          item.itemType.name,
          seg.product.name || seg.product.code,
          pileYarnDescription(seg),
          garment ? '-' : item.widthCm,
          garment ? '-' : item.lengthCm,
          item.gsm,
          line.color,
          line.articleRef || '-',
          isSingle ? line.qtySets : item.qtyPerSet,
          breakup?.ratePerPiece?.[currency] ?? '-',
          ...(freight.applies ? [freight.perPiece(item.pieceWeightGrams)] : []),
        ];
        cells.forEach((v, i) => (ws.getCell(r, i + 1).value = v));
        ws.getCell(r, QTY).numFmt = isSingle ? '#,##0" pcs"' : '#,##0" per set"';
        ws.getCell(r, RATE_PC).numFmt = RATE;
        if (freight.applies) ws.getCell(r, FREIGHT_PC).numFmt = RATE;
        r++;
      }
    }
    // A single-item set's own row above already is the "combined" rate - no need to repeat it.
    if (!isSingle) {
      const rollup: { ratePerSet: Record<string, number> } | null = line.costBreakupJson ? JSON.parse(line.costBreakupJson) : null;
      ws.getCell(r, 1).value = li + 1;
      ws.getCell(r, 2).value = 'Rate for the complete set';
      ws.getCell(r, QTY).value = line.qtySets;
      ws.getCell(r, QTY).numFmt = '#,##0" sets"';
      ws.getCell(r, RATE_PC).value = rollup?.ratePerSet?.[currency] ?? '-';
      ws.getCell(r, RATE_PC).numFmt = RATE;
      setTotals.push(r);
      r++;
    }
  });

  styleTable(ws, { headerRow: HEADER_ROW, lastRow: r - 1, lastCol, center: [1, 5, 6, 7], figures: [QTY, RATE_PC, FREIGHT_PC] });
  for (const row of setTotals) {
    ws.mergeCells(row, 2, row, QTY - 1);
    shaded(ws, row, lastCol);
    for (let c = 1; c <= lastCol; c++) ws.getCell(row, c).font = { bold: true };
  }
  freezeBelow(ws, HEADER_ROW);
  finishSheet(ws, { landscape: true, repeatRow: HEADER_ROW });
  return wb;
}
