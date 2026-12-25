import type ExcelJS from 'exceljs';

// The look every Excel download shares: a shaded heading row, thin rules, text to the left and figures to the
// right, and one page wide when printed. Only appearance - nothing here touches a value or a formula.

const RULE = { style: 'thin', color: { argb: 'FFC3CBD9' } } as const;
const BORDER: Partial<ExcelJS.Borders> = { top: RULE, left: RULE, bottom: RULE, right: RULE };
const NAVY = 'FF1B2560';
export const FILL_HEAD: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECF5' } };

const isFigure = (value: ExcelJS.CellValue) => typeof value === 'number' || (typeof value === 'object' && value !== null && 'formula' in value);

/**
 * The last step for every sheet: one typeface throughout, and printing on A4 with all columns on one page
 * across. `repeatRow` is printed again at the top of every page.
 */
export function finishSheet(ws: ExcelJS.Worksheet, opts: { landscape?: boolean; repeatRow?: number } = {}) {
  // A font given only as { bold: true } has no name, and Excel then picks one of its own.
  ws.eachRow((row) => row.eachCell((cell) => (cell.font = { name: 'Calibri', size: 11, ...cell.font })));
  ws.pageSetup = {
    ...ws.pageSetup,
    paperSize: 9, // A4
    orientation: opts.landscape ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    ...(opts.repeatRow ? { printTitlesRow: `${opts.repeatRow}:${opts.repeatRow}` } : {}),
  };
  ws.headerFooter = { oddFooter: '&R&8Page &P of &N' };
}

/** Rules around every cell of a block, filled or not. */
export function ruled(ws: ExcelJS.Worksheet, firstRow: number, lastRow: number, lastCol: number, firstCol = 1) {
  for (let r = firstRow; r <= lastRow; r++) for (let c = firstCol; c <= lastCol; c++) ws.getCell(r, c).border = BORDER;
}

export function shaded(ws: ExcelJS.Worksheet, row: number, lastCol: number, firstCol = 1) {
  for (let c = firstCol; c <= lastCol; c++) ws.getCell(row, c).fill = FILL_HEAD;
}

/**
 * Lines up a table: heading row shaded, bold and wrapped, each heading on the same side as the figures or text
 * under it. `center` names the columns to centre (short codes such as a set number), `figures` those to treat
 * as figures even though some rows hold text.
 */
export function styleTable(
  ws: ExcelJS.Worksheet,
  t: { headerRow: number; lastRow: number; lastCol: number; totalsRow?: number; center?: number[]; figures?: number[] },
) {
  ruled(ws, t.headerRow, t.lastRow, t.lastCol);
  for (let c = 1; c <= t.lastCol; c++) {
    let figures = !!t.figures?.includes(c);
    for (let r = t.headerRow + 1; r <= t.lastRow; r++) {
      const cell = ws.getCell(r, c);
      const right = figures || isFigure(cell.value);
      if (isFigure(cell.value)) figures = true;
      const horizontal = t.center?.includes(c) ? 'center' : right ? 'right' : 'left';
      cell.alignment = { vertical: 'middle', horizontal, wrapText: !right, indent: horizontal === 'center' ? 0 : 1 };
    }
    const head = ws.getCell(t.headerRow, c);
    head.font = { bold: true, color: { argb: NAVY } };
    head.fill = FILL_HEAD;
    const side = t.center?.includes(c) ? 'center' : figures ? 'right' : 'left';
    head.alignment = { vertical: 'middle', horizontal: side, wrapText: true, indent: side === 'center' ? 0 : 1 };
  }
  if (t.totalsRow) {
    shaded(ws, t.totalsRow, t.lastCol);
    for (let c = 1; c <= t.lastCol; c++) ws.getCell(t.totalsRow, c).font = { bold: true };
  }
}

/** Keeps the rows down to and including `row` in sight while scrolling. */
export function freezeBelow(ws: ExcelJS.Worksheet, row: number) {
  ws.views = [{ state: 'frozen', ySplit: row, xSplit: 0 }];
}

/** The quote number, customer and so on above a table: small grey labels, the values bold beside them. */
export function styleFact(label: ExcelJS.Cell, value: ExcelJS.Cell) {
  label.font = { color: { argb: 'FF5B6478' } };
  value.font = { bold: true };
  for (const cell of [label, value]) cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
}

export const TITLE_FONT = { bold: true, size: 14, color: { argb: NAVY } };
