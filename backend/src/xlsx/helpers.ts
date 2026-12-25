import ExcelJS from 'exceljs';
import { freezeBelow, finishSheet, styleTable } from './style';

export interface ColumnDef {
  header: string;
  key: string;
  width?: number;
  numFmt?: string;
}

const MAX_WIDTH = 48;

/** One plain table per sheet. The heading row stays row 1: these files are filled in and imported again. */
export function buildWorkbook(sheets: { name: string; columns: ColumnDef[]; rows: Record<string, unknown>[] }[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name);
    // Wide enough for the heading and the longest entry; past MAX_WIDTH the entry wraps instead.
    const widthFor = (c: ColumnDef) => Math.max(c.width ?? 10, c.header.length + 3, ...sheet.rows.map((r) => Math.min(String(r[c.key] ?? '').length + 2, MAX_WIDTH)));
    ws.columns = sheet.columns.map((c) => ({ header: c.header, key: c.key, width: widthFor(c), style: c.numFmt ? { numFmt: c.numFmt } : undefined }));
    for (const row of sheet.rows) ws.addRow(row);
    styleTable(ws, { headerRow: 1, lastRow: sheet.rows.length + 1, lastCol: sheet.columns.length });
    freezeBelow(ws, 1);
    finishSheet(ws, { landscape: true, repeatRow: 1 });
  }
  return wb;
}

/** What a cell shows, as text: a formula's result, rich text joined up, a link's label, a date as YYYY-MM-DD. */
export function cellText(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value !== 'object') return String(value);
  const v = value as { result?: unknown; text?: unknown; richText?: { text?: string }[]; formula?: string; sharedFormula?: string; error?: string };
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text ?? '').join('');
  if ('formula' in v || 'sharedFormula' in v || 'result' in v) return cellText(v.result);
  if ('text' in v) return cellText(v.text);
  return ''; // an error value such as #REF! has nothing usable in it
}

export async function parseWorkbookSheet(buffer: Buffer, sheetName: string): Promise<Record<string, string>[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as any);
  const ws = wb.getWorksheet(sheetName);
  if (!ws) throw new Error(`Sheet "${sheetName}" not found in uploaded file`);

  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell((cell, colNumber) => {
    headers[colNumber] = cellText(cell.value).trim();
  });

  const rows: Record<string, string>[] = [];
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: Record<string, string> = {};
    let hasValue = false;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const key = headers[colNumber];
      if (!key) return;
      const str = cellText(cell.value);
      if (str !== '') hasValue = true;
      obj[key] = str;
    });
    if (hasValue) rows.push(obj);
  });
  return rows;
}

// Mechanical, assumption-free dump of a workbook's cells as a text grid (cell address -> value,
// one row per line) - for an arbitrary customer-authored spreadsheet whose structure (header
// row, which sheet, which columns) is unknown ahead of time. Unlike parseWorkbookSheet, this
// makes no assumption about a named sheet or a header row; it just hands over the raw grid and
// lets the reader (a human, or an AI prompt) infer the structure. .xlsx/.xls only - a .csv file
// is already plain text and should be read directly instead of going through ExcelJS.
export async function dumpWorkbookAsText(buffer: Buffer, maxRowsPerSheet = 200, maxSheets = 5): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as any);

  const colLetter = (n: number): string => {
    let s = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  };

  const parts: string[] = [];
  for (const ws of wb.worksheets.slice(0, maxSheets)) {
    parts.push(`--- Sheet: ${ws.name} ---`);
    const rowCount = Math.min(ws.rowCount, maxRowsPerSheet);
    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const str = cellText(row.getCell(c).value);
        if (str !== '') cells.push(`${colLetter(c)}=${str}`);
      }
      if (cells.length) parts.push(`Row ${r}: ` + cells.join(' | '));
    }
    if (ws.rowCount > maxRowsPerSheet) parts.push(`... (${ws.rowCount - maxRowsPerSheet} more rows truncated)`);
  }
  return parts.join('\n');
}
