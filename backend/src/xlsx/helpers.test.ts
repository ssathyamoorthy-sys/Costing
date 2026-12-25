import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { cellText, dumpWorkbookAsText, parseWorkbookSheet } from './helpers';

async function buildFixtureBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Inquiry');
  ws.getCell('A1').value = 'Customer';
  ws.getCell('B1').value = 'Greenline';
  ws.getCell('A2').value = 'Color';
  ws.getCell('B2').value = 'White';
  ws.getCell('C2').value = 25; // AC column territory not needed here, just a 3rd populated column
  return (await wb.xlsx.writeBuffer()) as unknown as Buffer;
}

describe('dumpWorkbookAsText', () => {
  it('labels cells by column letter and row number, skipping empty cells', async () => {
    const buffer = await buildFixtureBuffer();
    const text = await dumpWorkbookAsText(buffer);
    expect(text).toContain('--- Sheet: Inquiry ---');
    expect(text).toContain('Row 1: A=Customer | B=Greenline');
    expect(text).toContain('Row 2: A=Color | B=White | C=25');
  });

  it('truncates past maxRowsPerSheet', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Big');
    for (let r = 1; r <= 10; r++) ws.getCell(`A${r}`).value = `row${r}`;
    const buffer = (await wb.xlsx.writeBuffer()) as unknown as Buffer;

    const text = await dumpWorkbookAsText(buffer, 3);
    expect(text).toContain('Row 3: A=row3');
    expect(text).not.toContain('Row 4:');
    expect(text).toContain('7 more rows truncated');
  });

  it('labels columns past Z with two-letter addresses', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Wide');
    ws.getCell(1, 27).value = 'first-after-z'; // column 27 = AA
    const buffer = (await wb.xlsx.writeBuffer()) as unknown as Buffer;

    const text = await dumpWorkbookAsText(buffer);
    expect(text).toContain('AA=first-after-z');
  });
});

describe('cellText', () => {
  it('reads what the cell shows, whatever kind of cell it is', () => {
    expect(cellText({ formula: 'A1*2', result: 42 })).toBe('42');
    expect(cellText({ sharedFormula: 'A1', result: 0 })).toBe('0');
    expect(cellText({ richText: [{ text: 'Green' }, { text: 'line' }] })).toBe('Greenline');
    expect(cellText({ text: 'a@b.in', hyperlink: 'mailto:a@b.in' })).toBe('a@b.in');
    expect(cellText({ text: { richText: [{ text: 'link' }] }, hyperlink: 'x' })).toBe('link');
    expect(cellText(new Date(Date.UTC(2026, 11, 25)))).toBe('2026-12-25');
    expect(cellText({ error: '#REF!' })).toBe('');
    expect(cellText({ formula: 'A1/0', result: { error: '#DIV/0!' } })).toBe('');
    expect(cellText(null)).toBe('');
  });
});

describe('parseWorkbookSheet', () => {
  it('uses the result of a formula cell, not "[object Object]"', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('S');
    ws.addRow(['code', 'price']);
    ws.getCell('A2').value = { richText: [{ text: '2/20s' }, { text: ' OE' }] };
    ws.getCell('B2').value = { formula: '200+65', result: 265 };
    const buffer = (await wb.xlsx.writeBuffer()) as unknown as Buffer;
    expect(await parseWorkbookSheet(buffer, 'S')).toEqual([{ code: '2/20s OE', price: '265' }]);
  });
});
