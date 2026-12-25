import ExcelJS from 'exceljs';
import { FILL_HEAD, finishSheet, ruled, shaded, styleTable, TITLE_FONT } from './style';
import { writeItemSheet, sanitizeSheetName, type ItemSheetContext, type ItemSheetRefs } from './detailedExport';
import { buildItemSheetContext, buildYarnRows, loadWorkbookInputs, processingChargeFor } from './buildDetailedQuoteWorkbook';

// "Make it here, or buy the greige?" as a workbook a costing person can audit and play with.
//
// For one Set (quote line) it writes, per item, the ordinary in-house cost chain (exactly the sheet
// the detailed export gives, every cell a live formula) and, next to it, a comparison sheet whose
// formulas reference that chain. The only inputs of the comparison are the greige purchase price per
// segment (yellow cells on the first sheet) and the held selling price; change the price and
// every figure moves. The figures are the ones the app's "Buy greige?" panel shows - the same
// arithmetic as the cost engine, spelled out line by line.
//
// Buying the greige only changes the front of the chain: the yarn and the weaving drop out and a
// purchase line replaces them. Everything done to the fabric afterwards (velour, processing,
// transport, stitching, packing, accessories) is unchanged, and so is the loss chain after weaving
// - which is why the kg of greige to buy per finished kg is the in-house sheet's own G9. W.C. and LC
// interest are grossed up on the new subtotal; the freight and the selling price are as before.

const FONT_BOLD = { bold: true };
const FILL_INPUT: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
const FILL_KEY: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } };
const INPUT_FONT = { color: { argb: 'FF0000FF' } }; // blue = a value you can change
const MONEY = '#,##0.00';
const MONEY4 = '#,##0.0000';
const PCT = '0.00%';
const KG = '#,##0.000';

export interface GreigeComparisonItem {
  itemTypeName: string;
  ctx: ItemSheetContext;
  quotedPricePerKgInr: number | null; // stored price; null when the item has never been priced
  segmentIdx: number; // index into segments below
}
export interface GreigeComparisonSegment {
  segmentId: number;
  label: string;
  fabricLabel: string; // 'Greige fabric' | 'Woven fabric'
  greigePricePerKg: number | null;
}

/** Writes the per-item comparison sheet; returns the cell addresses the first sheet summarises. */
function writeComparisonSheet(
  ws: ExcelJS.Worksheet,
  args: {
    ctx: ItemSheetContext;
    refs: ItemSheetRefs;
    priceCell: string; // the segment's greige price input, on the first sheet
    quotedPricePerKgInr: number | null;
    fabricLabel: string;
  },
) {
  const { ctx, refs, priceCell, fabricLabel } = args;
  const ref = refs;
  ws.getColumn(1).width = 62;
  ws.getColumn(2).width = 18;
  ws.getColumn(3).width = 18;
  ws.getColumn(4).width = 20;
  ws.getColumn(5).width = 66;

  const put = (addr: string, value: ExcelJS.CellValue, fmt?: string) => {
    const c = ws.getCell(addr);
    c.value = value;
    if (fmt) c.numFmt = fmt;
    return c;
  };
  const f = (formula: string) => ({ formula }) as ExcelJS.CellFormulaValue;
  const head = (row: number, labels: string[]) => {
    labels.forEach((l, i) => {
      const c = ws.getCell(row, i + 1);
      c.value = l;
      c.font = FONT_BOLD;
      c.fill = FILL_HEAD;
      if (i >= 1 && i <= 3) c.alignment = { horizontal: 'right' };
    });
  };
  const section = (row: number, text: string) => {
    const c = ws.getCell(row, 1);
    c.value = text;
    c.font = { bold: true, italic: true };
  };
  // A comparison row: label | make | buy | buy - make | note
  const row3 = (r: number, label: string, make: string | null, buy: string | null, fmt: string, note = '', bold = false) => {
    put(`A${r}`, label);
    if (make != null) put(`B${r}`, f(make), fmt);
    if (buy != null) put(`C${r}`, f(buy), fmt);
    if (make != null && buy != null) put(`D${r}`, f(`C${r}-B${r}`), fmt);
    if (note) put(`E${r}`, note);
    if (bold) for (const col of ['A', 'B', 'C', 'D']) ws.getCell(`${col}${r}`).font = FONT_BOLD;
  };

  ws.mergeCells('A1:E1');
  put('A1', `Greige decision - Set #${ctx.setNo} - ${ctx.segmentLabel} - ${ctx.itemTypeName}`).font = TITLE_FONT;
  put('A2', `Quote ${ctx.quoteNo}${ctx.customerEnquiryNo ? ` | Enquiry ${ctx.customerEnquiryNo}` : ''} | ${ctx.customerName} | ${ctx.color} | ${ctx.currency}`);
  put('A3', 'The selling price is held at the quoted figure - only the cost changes. Amounts are INR per kg of FINISHED product unless stated.');

  // ---- inputs ------------------------------------------------------------------------------
  section(5, 'INPUTS');
  put('A6', `${fabricLabel} purchase price (Rs / kg of fabric, delivered)`);
  put('B6', f(priceCell), MONEY4);
  put('E6', 'Set on the first sheet (yellow cell) - one price per segment.');
  put('A7', 'Quoted selling price (Rs / kg) - held fixed');
  const quoted = args.quotedPricePerKgInr;
  if (quoted != null) {
    put('B7', quoted, MONEY4);
    ws.getCell('B7').fill = FILL_INPUT;
    ws.getCell('B7').font = INPUT_FONT;
    put('E7', 'The price actually quoted (as stored). Overwrite to test another price.');
  } else {
    put('B7', f(ref.finalPriceInr), MONEY4);
    put('E7', 'Never priced yet - this is the price the in-house sheet computes.');
  }
  put('A8', "What the in-house sheet computes today at the Set's margin %");
  put('B8', f(ref.finalPriceInr), MONEY4);
  put('D8', f('B8-B7'), MONEY4);
  put('E8', 'Difference to the quoted price (D8) is 0 unless rates/terms changed since it was quoted.');
  put('A9', `${fabricLabel} to buy per kg finished (G9)`);
  put('B9', f(ref.g9), '0.000000');
  put('E9', "Losses after weaving (velour, weight loss, rejection) still happen here, so more than 1 kg is bought per kg finished.");
  put('A10', 'Sets ordered');
  put('B10', ctx.qtySets, '#,##0');
  ws.getCell('B10').fill = FILL_INPUT;
  ws.getCell('B10').font = INPUT_FONT;
  put('A11', 'Finished kg per set');
  put('B11', f(ref.qtyKgPerSet), KG);
  put('A12', 'Finished kg in the order');
  put('B12', f('B10*B11'), KG);
  ws.getCell('B6').fill = FILL_KEY;

  // ---- cost comparison ---------------------------------------------------------------------
  head(14, ['COST per kg finished (Rs)', 'Make in-house', 'Buy greige', 'Buy - Make', 'How it is worked out']);
  const dye = ref.dyeingCost ? `+${ref.dyeingCost}` : '';
  row3(15, `Fabric: yarn${ref.dyeingCost ? ' + dyeing' : ''} (make)  |  ${fabricLabel.toLowerCase()} purchase (buy)`, `${ref.yarnCost}${dye}`, 'B6*B9', MONEY, 'Make: yarn price x BOM multiplier.  Buy: purchase price x kg bought per kg finished.');
  row3(16, 'Weaving + sizing', ref.weavingCost, '0', MONEY, 'Done by the supplier when buying greige - drops out.');
  row3(17, 'Velour charges', `${ref.firstVelour}+${ref.secondVelour}`, 'B17', MONEY, 'Same either way.');
  row3(18, ctx.colorMethod === 'YARN_DYED' ? 'Washing' : 'Processing (colour)', ref.processing, 'B18', MONEY, 'Same either way.');
  row3(19, 'Local transport', ref.transport, 'B19', MONEY, 'Same either way.');
  row3(20, 'Stitching + packing + accessories', ref.stitchPackAcc, 'B20', MONEY, 'Same either way.');
  row3(21, 'Subtotal before interest', 'SUM(B15:B20)', 'SUM(C15:C20)', MONEY, '', true);
  row3(22, 'W.C. interest (grossed up)', ref.wcInterest, `C21/(1-${ref.wcPct})-C21`, MONEY, 'Interest on a different subtotal, so it changes with the purchase.');
  row3(23, 'Export freight', ref.freight, 'B23', MONEY, 'Same either way.');
  row3(24, 'LC interest (grossed up)', ref.lcInterest, `(C21+C22+C23)/(1-${ref.lcPct})-(C21+C22+C23)`, MONEY);
  row3(25, 'TOTAL COST', 'B21+B22+B23+B24', 'C21+C22+C23+C24', MONEY, '', true);
  for (const a of ['A25', 'B25', 'C25', 'D25']) ws.getCell(a).fill = FILL_KEY;
  put('A26', 'Check: make-in-house total ties to the cost sheet (should be 0.0000)');
  put('B26', f(`B25-${ref.totalCost}`), MONEY4);

  // ---- margin at the held price ------------------------------------------------------------
  head(28, ['MARGIN at the held selling price', 'Make in-house', 'Buy greige', 'Buy - Make', '']);
  row3(29, 'Selling price (Rs / kg)', 'B7', 'B7', MONEY);
  row3(30, 'Commission (% of selling price)', `${ref.commissionPct}*B29`, `${ref.commissionPct}*C29`, MONEY);
  row3(31, 'Margin (Rs / kg) = price - cost - commission', 'B29-B25-B30', 'C29-C25-C30', MONEY, '', true);
  row3(32, 'Margin % of selling price', 'IF(B29>0,B31/B29,0)', 'IF(C29>0,C31/C29,0)', PCT, '', true);
  for (const a of ['A31', 'B31', 'C31', 'D31', 'A32', 'B32', 'C32', 'D32']) ws.getCell(a).fill = FILL_KEY;
  row3(33, 'DBK + ROSCTL (Rs / kg, on selling price)', `(${ref.dbkPct}+${ref.rosctlPct})*B29`, `(${ref.dbkPct}+${ref.rosctlPct})*C29`, MONEY, 'Same rupees either way - it follows the selling price.');
  row3(34, 'Margin incl. DBK + ROSCTL (Rs / kg)', 'B31+B33', 'C31+C33', MONEY);
  row3(35, 'Margin incl. DBK + ROSCTL (% of selling price)', 'IF(B29>0,B34/B29,0)', 'IF(C29>0,C34/C29,0)', PCT);

  // ---- break-even --------------------------------------------------------------------------
  section(37, 'BREAK-EVEN');
  put('A38', 'Break-even price (Rs / kg of fabric): buying = making');
  put('B38', f('(B15+B16)/B9'), MONEY4);
  ws.getCell('B38').font = FONT_BOLD;
  ws.getCell('B38').fill = FILL_KEY;
  put('E38', 'What the yarn and the weaving cost here, per kg of fabric. The interest gross-ups are the same either way, so they cancel.');
  put('A39', 'Your purchase price vs break-even (Rs / kg)');
  put('B39', f('B6-B38'), MONEY4);
  put('C39', f('IF(B38>0,B6/B38-1,0)'), PCT);
  put('A40', 'Verdict');
  put(
    'B40',
    f(
      'IF(ABS(D25)<0.005,"Buying and making cost the same",IF(D25>0,"Buying is DEARER by Rs "&TEXT(D25,"#,##0.00")&" per kg finished: margin falls from "&TEXT(B32,"0.0%")&" to "&TEXT(C32,"0.0%"),"Buying is CHEAPER by Rs "&TEXT(-D25,"#,##0.00")&" per kg finished: margin rises from "&TEXT(B32,"0.0%")&" to "&TEXT(C32,"0.0%")))',
    ),
  );
  ws.getCell('B40').font = FONT_BOLD;

  // ---- keep-the-margin price ---------------------------------------------------------------
  section(42, 'IF YOU WANTED TO KEEP THE SAME MARGIN % (re-price instead of holding the price)');
  put('A43', 'Selling price needed (Rs / kg) = cost / (1 - (margin % + commission %))');
  put('B43', f(`C25/(1-(${ref.marginPct}+${ref.commissionPct}))`), MONEY4);
  put('A44', `Selling price needed per piece (${ctx.currency})`);
  put('B44', f(`B43/${ref.fx}*${ref.pieceWeightG}/1000`), MONEY4);
  put('A45', `Quoted price per piece (${ctx.currency})`);
  put('B45', f(`B7/${ref.fx}*${ref.pieceWeightG}/1000`), MONEY4);
  put('A46', `Change per piece (${ctx.currency})`);
  put('B46', f('B44-B45'), MONEY4);
  put('C46', f('IF(B45>0,B44/B45-1,0)'), PCT);
  put('E43', "This is the price the app moves the Set to if you press Apply (the Set's margin % is left alone).");

  // ---- order totals ------------------------------------------------------------------------
  head(48, ['WHOLE ORDER (Rs)', 'Make in-house', 'Buy greige', 'Buy - Make', '']);
  row3(49, 'Revenue', 'B29*$B$12', 'C29*$B$12', '#,##0');
  row3(50, 'Total cost', 'B25*$B$12', 'C25*$B$12', '#,##0');
  row3(51, 'Commission', 'B30*$B$12', 'C30*$B$12', '#,##0');
  row3(52, 'Margin', 'B31*$B$12', 'C31*$B$12', '#,##0', '', true);
  row3(53, 'Margin incl. DBK + ROSCTL', 'B34*$B$12', 'C34*$B$12', '#,##0');
  put('A54', `${fabricLabel} to buy for the order (kg)`);
  put('B54', 0, '#,##0');
  put('C54', f('B9*$B$12'), '#,##0');
  put('D54', f('C54-B54'), '#,##0');

  // Notes in column E sit next to right-aligned numbers: give them a little air. The verdict is a sentence,
  // so it runs across the columns beside it.
  ws.mergeCells('B40:E40');
  for (let r = 5; r <= 54; r++) {
    const label = ws.getCell(r, 1);
    if (!label.value) continue;
    label.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    if (label.font?.italic) {
      shaded(ws, r, 5);
      continue;
    }
    ruled(ws, r, r, 5);
    for (let c = 2; c <= 4; c++) ws.getCell(r, c).alignment = { vertical: 'middle', horizontal: r === 40 ? 'left' : 'right', indent: 1 };
    if (r !== 40) ws.getCell(r, 5).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
  }

  finishSheet(ws, { landscape: true });

  return {
    breakEven: 'B38',
    marginMake: 'B32',
    marginBuy: 'C32',
    marginInclMake: 'B35',
    marginInclBuy: 'C35',
    costMake: 'B25',
    costBuy: 'C25',
    price: 'B7',
    orderKg: 'B12',
    orderMarginMake: 'B52',
    orderMarginBuy: 'C52',
    orderRevenue: 'B49',
    priceNeededPerPiece: 'B44',
    quotedPerPiece: 'B45',
  };
}

/**
 * The greige comparison workbook for one Set. `priceBySegment` gives the purchase price to test per
 * segment (a segment with none is left blank for the user to fill in). Returns null when the quote or
 * Set does not exist, or an error string when nothing in the Set can be compared.
 */
export async function buildGreigeComparisonWorkbook(
  quoteId: number,
  lineId: number,
  priceBySegment: Map<number, number>,
): Promise<{ wb: ExcelJS.Workbook } | { error: string } | null> {
  const shared = await loadWorkbookInputs(quoteId);
  if (!shared) return null;
  const { quote } = shared;
  const lineIdx = quote.lines.findIndex((l) => l.id === lineId);
  if (lineIdx < 0) return null;
  const line = quote.lines[lineIdx];
  const processingChargeRatePerKg = await processingChargeFor(line);

  const wb = new ExcelJS.Workbook();
  wb.calcProperties.fullCalcOnLoad = true;
  const first = wb.addWorksheet('Greige decision');

  const used = new Set<string>(['Greige decision']);
  const uniqueName = (base: string) => {
    let name = sanitizeSheetName(base);
    let i = 2;
    while (used.has(name)) name = sanitizeSheetName(`${base} (${i++})`);
    used.add(name);
    return name;
  };

  // Segment price inputs live on the first sheet, rows 7.. (header on row 6).
  const SEG_ROW0 = 7;
  const segments: { segmentId: number; label: string; fabricLabel: string; row: number }[] = [];
  const itemRows: Array<{ setNo: number; itemName: string; sheet: string; cmp: ReturnType<typeof writeComparisonSheet>; segmentLabel: string; pieceSize: string }> = [];

  for (const seg of line.segments) {
    if (seg.product.sourcingType !== 'MANUFACTURED') continue; // already bought in - nothing to compare
    const isYarnDyed = seg.product.colorMethod === 'YARN_DYED';
    const fabricLabel = isYarnDyed ? 'Woven fabric' : 'Greige fabric';
    const segLabel = `${seg.product.code}${seg.product.name ? ` - ${seg.product.name}` : ''}`;
    const segRow = SEG_ROW0 + segments.length;
    segments.push({ segmentId: seg.id, label: segLabel, fabricLabel, row: segRow });
    // In-house chain, whatever the Set is currently costed as: the baseline of the comparison.
    const yarnRows = await buildYarnRows(seg, null);
    const priceCell = `'${first.name}'!$D$${segRow}`;

    for (const item of seg.items) {
      const ctx = buildItemSheetContext(shared, line, lineIdx, seg, item, yarnRows, processingChargeRatePerKg, 'MANUFACTURED');
      const sheetName = uniqueName(`S${lineIdx + 1}-${item.itemType.name}`);
      const ws = wb.addWorksheet(sheetName);
      const result = writeItemSheet(ws, ctx);

      let quoted: number | null = null;
      if (item.costBreakupJson) {
        const b = JSON.parse(item.costBreakupJson);
        if (typeof b.finalPricePerKgInr === 'number') quoted = b.finalPricePerKgInr;
      }
      const cmpName = uniqueName(`Greige S${lineIdx + 1}-${item.itemType.name}`);
      const cws = wb.addWorksheet(cmpName);
      const cmp = writeComparisonSheet(cws, { ctx, refs: result.refs, priceCell, quotedPricePerKgInr: quoted, fabricLabel });
      itemRows.push({
        setNo: lineIdx + 1,
        itemName: item.itemType.name,
        sheet: cmpName,
        cmp,
        segmentLabel: segLabel,
        pieceSize: ctx.itemClass === 'GARMENT' ? `${ctx.fabricConsumptionSqm} sqm` : `${ctx.widthCm}x${ctx.lengthCm} cm, ${ctx.gsm} GSM`,
      });
    }
  }

  if (segments.length === 0) {
    return { error: 'Nothing in this Set is made in-house, so there is no greige purchase to compare.' };
  }

  // ---- first sheet -------------------------------------------------------------------------
  const ws = first;
  ws.getColumn(1).width = 12;
  ws.getColumn(2).width = 40;
  ws.getColumn(3).width = 24;
  ws.getColumn(4).width = 20;
  ws.getColumn(5).width = 20;
  for (let c = 6; c <= 13; c++) ws.getColumn(c).width = 17;

  ws.mergeCells('A1:H1');
  ws.getCell('A1').value = `Make or buy the greige? - Quote ${quote.quoteNo} - Set #${lineIdx + 1} (${line.color})${line.articleRef ? ` - ${line.articleRef}` : ''}`;
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A2').value = `${quote.customer.name}${quote.customerEnquiryNo ? ` | Enquiry ${quote.customerEnquiryNo}` : ''} | ${quote.currency} | ${line.qtySets.toLocaleString('en-IN')} sets`;
  ws.getCell('A3').value =
    'Compares weaving the fabric here with buying it. The selling price is held at the quoted figure, so the answer is the margin you would earn. Change a yellow cell and everything recalculates.';

  ws.getCell('A5').value = '1. PURCHASE PRICE TO TEST';
  ws.getCell('A5').font = { bold: true, italic: true };
  ['', 'Segment', 'Fabric bought', 'Price (Rs / kg)', 'Break-even (Rs / kg)'].forEach((h, i) => {
    const c = ws.getCell(6, i + 1);
    c.value = h;
    c.font = FONT_BOLD;
    c.fill = FILL_HEAD;
  });
  for (const s of segments) {
    ws.getCell(s.row, 2).value = s.label;
    ws.getCell(s.row, 3).value = s.fabricLabel;
    const price = priceBySegment.get(s.segmentId);
    const pc = ws.getCell(s.row, 4);
    pc.value = price ?? null;
    pc.numFmt = MONEY4;
    pc.fill = FILL_INPUT;
    pc.font = INPUT_FONT;
    // Break-even of the segment's first item (it is the same for every item of a segment).
    const firstItem = itemRows.find((r) => r.segmentLabel === s.label);
    if (firstItem) {
      const be = ws.getCell(s.row, 5);
      be.value = { formula: `'${firstItem.sheet}'!${firstItem.cmp.breakEven}` } as ExcelJS.CellFormulaValue;
      be.numFmt = MONEY4;
    }
  }

  styleTable(ws, { headerRow: 6, lastRow: SEG_ROW0 + segments.length - 1, lastCol: 5 });

  let r = SEG_ROW0 + segments.length + 1;
  ws.getCell(r, 1).value = '2. RESULT BY ITEM  (selling price held; margin = price - cost - commission)';
  ws.getCell(r, 1).font = { bold: true, italic: true };
  r++;
  const headers = ['Set', 'Item', 'Size', 'Order kg', 'Quoted Rs/kg', 'Cost make', 'Cost buy', 'Margin % make', 'Margin % buy', 'incl. DBK+ROSCTL make', 'incl. DBK+ROSCTL buy', 'Order margin make (Rs)', 'Order margin buy (Rs)'];
  headers.forEach((h, i) => {
    const c = ws.getCell(r, i + 1);
    c.value = h;
  });
  r++;
  const firstDataRow = r;
  const link = (sheet: string, addr: string) => ({ formula: `'${sheet}'!${addr}` }) as ExcelJS.CellFormulaValue;
  for (const it of itemRows) {
    ws.getCell(r, 1).value = it.setNo;
    ws.getCell(r, 2).value = `${it.itemName} (${it.segmentLabel})`;
    ws.getCell(r, 3).value = it.pieceSize;
    const cells: Array<[number, string, string]> = [
      [4, it.cmp.orderKg, KG],
      [5, it.cmp.price, MONEY],
      [6, it.cmp.costMake, MONEY],
      [7, it.cmp.costBuy, MONEY],
      [8, it.cmp.marginMake, PCT],
      [9, it.cmp.marginBuy, PCT],
      [10, it.cmp.marginInclMake, PCT],
      [11, it.cmp.marginInclBuy, PCT],
      [12, it.cmp.orderMarginMake, '#,##0'],
      [13, it.cmp.orderMarginBuy, '#,##0'],
    ];
    for (const [col, addr, fmt] of cells) {
      const c = ws.getCell(r, col);
      c.value = link(it.sheet, addr);
      c.numFmt = fmt;
    }
    r++;
  }
  const lastDataRow = r - 1;
  ws.getCell(r, 2).value = 'TOTAL / WEIGHTED';
  ws.getCell(r, 2).font = FONT_BOLD;
  const sum = (col: string) => ({ formula: `SUM(${col}${firstDataRow}:${col}${lastDataRow})` }) as ExcelJS.CellFormulaValue;
  ws.getCell(r, 4).value = sum('D');
  ws.getCell(r, 4).numFmt = KG;
  ws.getCell(r, 12).value = sum('L');
  ws.getCell(r, 12).numFmt = '#,##0';
  ws.getCell(r, 13).value = sum('M');
  ws.getCell(r, 13).numFmt = '#,##0';
  // Revenue-weighted margin % across the items (revenue = quoted Rs/kg x order kg).
  const revenue = `SUMPRODUCT(D${firstDataRow}:D${lastDataRow},E${firstDataRow}:E${lastDataRow})`;
  ws.getCell(r, 8).value = { formula: `IF(${revenue}>0,L${r}/${revenue},0)` } as ExcelJS.CellFormulaValue;
  ws.getCell(r, 9).value = { formula: `IF(${revenue}>0,M${r}/${revenue},0)` } as ExcelJS.CellFormulaValue;
  ws.getCell(r, 8).numFmt = PCT;
  ws.getCell(r, 9).numFmt = PCT;
  const totalRow = r;
  styleTable(ws, { headerRow: firstDataRow - 1, lastRow: totalRow, lastCol: 13, totalsRow: totalRow, center: [1] });
  r += 2;
  ws.getCell(r, 1).value = 'Change in order margin if you buy (Rs):';
  ws.getCell(r, 1).font = FONT_BOLD;
  ws.getCell(r, 5).value = { formula: `M${totalRow}-L${totalRow}` } as ExcelJS.CellFormulaValue;
  ws.getCell(r, 5).numFmt = '#,##0';
  ws.getCell(r, 5).font = FONT_BOLD;
  r += 2;

  ws.getCell(r, 1).value = '3. HOW IT IS WORKED OUT';
  ws.getCell(r, 1).font = { bold: true, italic: true };
  const notes = [
    'Make in-house: yarn x BOM multiplier + weaving & sizing + the later stages (velour, processing, transport, stitching, packing, accessories), then W.C. interest, freight and LC interest. This is the sheet "S..." beside each comparison - nothing changed.',
    'Buy the greige: the yarn and the weaving drop out. In their place you pay the purchase price for every kg of greige that has to exist per kg of finished product (G9 on the cost sheet). Losses after weaving - velour, weight loss, rejection - still happen here, so you buy more than 1 kg per kg finished.',
    'Everything done to the fabric afterwards is the same, so the later stages cost the same. W.C. and LC interest are recomputed on the new subtotal; freight and the selling price are as before.',
    'Break-even price = (yarn cost + weaving cost) / G9: the most you can pay per kg of greige before buying costs more than making.',
    'Not in these numbers: any difference in lead time, MOQ, quality risk, payment terms or advance, and what happens to the idle loom capacity.',
    'Selling price is held, so margin = price - cost - commission (commission is a % of selling price). DBK + ROSCTL are a % of the selling price too, so they are the same rupees either way.',
  ];
  notes.forEach((n, i) => {
    const c = ws.getCell(r + 1 + i, 1);
    c.value = `${i + 1}. ${n}`;
    ws.mergeCells(r + 1 + i, 1, r + 1 + i, 13);
    c.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
    ws.getRow(r + 1 + i).height = n.length > 210 ? 30 : 15; // a merged cell never grows by itself
  });

  finishSheet(ws, { landscape: true });

  return { wb };
}
