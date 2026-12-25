import PDFDocument from 'pdfkit';
import path from 'path';

// The one layout every commercial document (quotation, proforma invoice) is drawn with: letterhead, a block
// of facts, a ruled table whose columns fit what is in them, and numbered pages.

const LOGO_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'logo', 'adwaith-lakshmi-logo.jpg');
// The logo file has white space around the mark; this is where the mark itself sits in it.
const LOGO = { width: 2000, mark: { left: 354, top: 303, right: 1651, bottom: 676 } };

export const COMPANY_NAME = 'Adwaith Lakshmi Industries Pvt. Ltd.';
const COMPANY_PLACE = 'Coimbatore - 641 028, India';

const NAVY = '#1b2560';
const TEXT = '#1c2333';
const GREY = '#5b6478';
const RULE = '#c3cbd9';
const HEAD_FILL = '#e8ecf5';
const MARGIN = 36;
const FOOTER = 24; // kept clear above the bottom margin for the page number
const PAD_X = 5;
const PAD_Y = 4;

/** Written out ("25 Dec 2026") because 12/03/2026 is December to one customer and March to another. */
export const longDate = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Rupees group in lakhs (25,61,988.02); every other currency in thousands (43,472.68). */
export function figure(n: number, decimals: number, currency: string): string {
  return n.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export interface Column<R> {
  label: string;
  value: (row: R) => string;
  align?: 'left' | 'right' | 'center';
  // Text that may run to a second line. Figures, sizes and dates never do.
  wrap?: boolean;
}

/**
 * How wide each column is. Every column gets what its longest entry needs; when that is more than the page
 * has, only the columns that may wrap give way, each in proportion to how much it can. Spare width goes to
 * those same columns. Null when even the narrowest version doesn't fit (the caller then uses smaller type).
 */
export function fitColumns(natural: number[], minimum: number[], available: number): number[] | null {
  const total = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const flexible = natural.map((n, i) => n - minimum[i]);
  if (total(minimum) > available + 0.01) return null;
  if (total(natural) > available) {
    const share = (available - total(minimum)) / total(flexible);
    return minimum.map((m, i) => m + flexible[i] * share);
  }
  const spare = available - total(natural);
  const growing = total(flexible) > 0 ? natural.map((n, i) => (flexible[i] > 0 ? n : 0)) : natural;
  return natural.map((n, i) => n + (spare * growing[i]) / total(growing));
}

export class CommercialDocument {
  readonly doc: PDFKit.PDFDocument;
  readonly left = MARGIN;
  readonly width: number;
  private readonly bottom: number;
  private y = MARGIN;

  constructor(private readonly name: string, opts: { landscape?: boolean } = {}) {
    this.doc = new PDFDocument({ size: 'A4', layout: opts.landscape ? 'landscape' : 'portrait', margin: MARGIN, bufferPages: true, info: { Title: name, Author: COMPANY_NAME } });
    this.width = this.doc.page.width - MARGIN * 2;
    this.bottom = this.doc.page.height - MARGIN - FOOTER;
  }

  private font(size: number, bold = false, color = TEXT) {
    return this.doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
  }

  private newPage() {
    this.doc.addPage();
    this.y = MARGIN;
  }

  /** Starts a new page unless this much still fits on the current one. */
  private ensureRoom(height: number) {
    if (this.y + height > this.bottom) this.newPage();
  }

  letterhead(title: string, companyLines: string[] = []) {
    const { doc } = this;
    const markHeight = 34;
    const scale = markHeight / (LOGO.mark.bottom - LOGO.mark.top);
    doc.save();
    try {
      // Only the mark: the white around it in the file is not quite the white of the page.
      doc.rect(this.left, this.y, (LOGO.mark.right - LOGO.mark.left) * scale, markHeight).clip();
      doc.image(LOGO_PATH, this.left - LOGO.mark.left * scale, this.y - LOGO.mark.top * scale, { width: LOGO.width * scale });
    } catch {
      // logo missing - continue without it rather than failing the whole document
    }
    doc.restore();
    const x = this.left + 150;
    const width = this.width - 150;
    let y = this.y;
    this.font(13, true, NAVY).text(COMPANY_NAME, x, y, { width, align: 'right' });
    y += 17;
    for (const line of [COMPANY_PLACE, ...companyLines]) {
      this.font(8.5, false, GREY).text(line, x, y, { width, align: 'right' });
      y += doc.heightOfString(line, { width }) + 1;
    }
    this.y = Math.max(y, this.y + markHeight) + 6;
    doc.moveTo(this.left, this.y).lineTo(this.left + this.width, this.y).lineWidth(1).strokeColor(NAVY).stroke();
    this.y += 10;
    this.font(14, true, NAVY).text(title, this.left, this.y);
    this.y += 23;
  }

  /** Two columns of "label  value" lines, the values lined up under each other. Empty values are left out. */
  facts(leftSide: [string, string | null | undefined][], rightSide: [string, string | null | undefined][]) {
    const gap = 24;
    const colWidth = (this.width - gap) / 2;
    const heights = [leftSide, rightSide].map((side, i) => {
      const lines = side.filter((l): l is [string, string] => !!l[1]);
      this.font(9);
      const labelWidth = Math.max(0, ...lines.map(([label]) => this.doc.widthOfString(label))) + 12;
      const x = this.left + i * (colWidth + gap);
      let y = this.y;
      for (const [label, value] of lines) {
        const width = colWidth - labelWidth;
        this.font(9, false, GREY).text(label, x, y, { width: labelWidth, lineBreak: false });
        this.font(9, true);
        const height = this.doc.heightOfString(value, { width });
        this.doc.text(value, x + labelWidth, y, { width });
        y += height + 3;
      }
      return y;
    });
    this.y = Math.max(...heights) + 8;
  }

  // The largest type at which every row stays on one line. When there is no such size, the largest at which
  // the table fits with its text columns wrapped.
  private columnWidths<R>(columns: Column<R>[], body: string[][], totals: (string | null)[] | undefined): { size: number; widths: number[] } {
    const { doc } = this;
    const longestWord = (text: string) => Math.max(0, ...text.split(/\s+/).map((word) => doc.widthOfString(`${word} `)));
    const measure = (size: number) => {
      const natural: number[] = [];
      const minimum: number[] = [];
      columns.forEach((c, i) => {
        this.font(size, true);
        // A long heading may always wrap; the total in a column may not, except the word in the first one.
        const fixed = Math.max(longestWord(c.label), totals?.[i] && i > 0 ? doc.widthOfString(totals[i]!) : 0);
        this.font(size);
        const full = Math.max(fixed, ...body.map((r) => doc.widthOfString(r[i])));
        const least = c.wrap ? Math.max(fixed, ...body.map((r) => Math.min(longestWord(r[i]), 90))) : full;
        // +0.5: text measured at exactly the column's width can still wrap by rounding.
        natural.push(full + PAD_X * 2 + 0.5);
        minimum.push(Math.min(least, full) + PAD_X * 2 + 0.5);
      });
      return { natural, minimum };
    };
    const total = (list: number[]) => list.reduce((a, b) => a + b, 0);
    for (const size of [8.5, 8, 7.5]) {
      const { natural, minimum } = measure(size);
      if (total(natural) <= this.width) return { size, widths: fitColumns(natural, minimum, this.width)! };
    }
    for (const size of [8.5, 8, 7.5, 7, 6.5, 6]) {
      const { natural, minimum } = measure(size);
      const widths = fitColumns(natural, minimum, this.width);
      if (widths) return { size, widths };
    }
    return { size: 6, widths: columns.map(() => this.width / columns.length) };
  }

  /**
   * The ruled table. The heading row is repeated on every page, a row is never split over two pages, and the
   * last rows move along with the totals and whatever follows (`after` = its height), so that terms and
   * signatures never end up on a page of their own.
   */
  table<R>(columns: Column<R>[], rows: R[], opts: { totals?: (string | null)[]; after?: number } = {}) {
    const { doc } = this;
    const bodyText = rows.map((r) => columns.map((c) => c.value(r)));

    const { size, widths: w } = this.columnWidths(columns, bodyText, opts.totals);
    const x = w.map((_, i) => this.left + w.slice(0, i).reduce((a, b) => a + b, 0));

    const heightOf = (cells: string[], bold: boolean) => {
      this.font(size, bold);
      return Math.max(...cells.map((t, i) => (t ? doc.heightOfString(t, { width: w[i] - PAD_X * 2 }) : 0)), doc.currentLineHeight()) + PAD_Y * 2;
    };
    const rules = (top: number, height: number, from = 0) => {
      doc.lineWidth(0.5).strokeColor(RULE).rect(this.left, top, this.width, height).stroke();
      for (let i = Math.max(1, from); i < columns.length; i++) doc.moveTo(x[i], top).lineTo(x[i], top + height).stroke();
    };
    const draw = (cells: string[], bold: boolean, color = TEXT) => {
      const height = heightOf(cells, bold);
      cells.forEach((text, i) => {
        if (!text) return;
        const width = w[i] - PAD_X * 2;
        this.font(size, bold, color);
        const top = this.y + (height - doc.heightOfString(text, { width })) / 2 + 0.7;
        doc.text(text, x[i] + PAD_X, top, { width, align: columns[i].align ?? 'left' });
      });
      return height;
    };
    const heading = () => {
      const labels = columns.map((c) => c.label);
      const height = heightOf(labels, true);
      doc.rect(this.left, this.y, this.width, height).fillColor(HEAD_FILL).fill();
      draw(labels, true, NAVY);
      rules(this.y, height);
      this.y += height;
    };

    const totalsHeight = opts.totals ? 13 + PAD_Y * 2 : 0;
    const rowHeights = bodyText.map((cells) => heightOf(cells, false));
    const keep = Math.max(0, rows.length - 2); // the last two rows stay with what follows the table
    const ending = rowHeights.slice(keep).reduce((a, b) => a + b, 0) + totalsHeight + (opts.after ?? 0);
    const fullPage = this.bottom - MARGIN - 30;

    this.ensureRoom(heightOf(columns.map((c) => c.label), true) + (rowHeights[0] ?? 0));
    heading();
    bodyText.forEach((cells, i) => {
      const needed = i === keep && ending <= fullPage ? ending : rowHeights[i];
      if (this.y + needed > this.bottom) {
        this.newPage();
        heading();
      }
      draw(cells, false);
      rules(this.y, rowHeights[i]);
      this.y += rowHeights[i];
    });

    if (opts.totals) {
      this.ensureRoom(totalsHeight);
      doc.rect(this.left, this.y, this.width, totalsHeight).fillColor(HEAD_FILL).fill();
      // The first cell (the word "Total") runs across the empty ones after it.
      const next = opts.totals.findIndex((t, i) => i > 0 && t != null);
      opts.totals.forEach((text, i) => {
        if (!text) return;
        const width = (i === 0 ? x[next < 0 ? columns.length - 1 : next] - this.left : w[i]) - PAD_X * 2;
        this.font(size, true);
        doc.text(text, x[i] + PAD_X, this.y + (totalsHeight - doc.currentLineHeight()) / 2 + 0.7, { width, align: i === 0 ? 'left' : (columns[i].align ?? 'left') });
      });
      rules(this.y, totalsHeight, next < 0 ? columns.length : next);
      this.y += totalsHeight;
    }
    this.y += 12;
  }

  private static readonly HEADING = 15;
  private static readonly LINE_GAP = 2.5;

  /** Height of a section() with this content - to keep it on the table's last page. */
  sectionHeight(lines: (string | [string, string])[]): number {
    if (!lines.length) return 0;
    return CommercialDocument.HEADING + this.linesHeight(lines) + 8;
  }

  private labelWidth(lines: (string | [string, string])[]): number {
    this.font(8.5);
    return Math.max(0, ...lines.map((l) => (Array.isArray(l) ? this.doc.widthOfString(l[0]) : 0))) + 14;
  }

  private linesHeight(lines: (string | [string, string])[]): number {
    const label = this.labelWidth(lines);
    this.font(8.5);
    return lines.reduce((sum, l) => sum + this.doc.heightOfString(Array.isArray(l) ? l[1] : l, { width: Array.isArray(l) ? this.width - label : this.width }) + CommercialDocument.LINE_GAP, 0);
  }

  /** A heading with lines under it: plain text, or [label, value] pairs with the values lined up. */
  section(title: string, lines: (string | [string, string])[]) {
    if (!lines.length) return;
    const label = this.labelWidth(lines);
    this.ensureRoom(Math.min(this.sectionHeight(lines), this.bottom - MARGIN));
    this.font(9.5, true, NAVY).text(title, this.left, this.y);
    this.y += CommercialDocument.HEADING;
    for (const line of lines) {
      const [name, value] = Array.isArray(line) ? line : [null, line];
      const x = name == null ? this.left : this.left + label;
      const width = this.left + this.width - x;
      this.font(8.5);
      const height = this.doc.heightOfString(value, { width });
      this.ensureRoom(height);
      if (name != null) this.font(8.5, false, GREY).text(name, this.left, this.y, { width: label, lineBreak: false });
      this.font(8.5).text(value, x, this.y, { width });
      this.y += height + CommercialDocument.LINE_GAP;
    }
    this.y += 8;
  }

  static readonly SIGNATURES = 74;

  /** Places to sign, side by side: the buyer's on the left, ours on the right. */
  signatures(leftLabel: string, rightLabel: string) {
    this.ensureRoom(CommercialDocument.SIGNATURES);
    const width = 190;
    const line = this.y + 48;
    for (const [x, label, above] of [
      [this.left, leftLabel, null],
      [this.left + this.width - width, rightLabel, `For ${COMPANY_NAME}`],
    ] as const) {
      if (above) this.font(8.5, true).text(above, x, this.y, { width, align: 'center' });
      this.doc.moveTo(x, line).lineTo(x + width, line).lineWidth(0.5).strokeColor(GREY).stroke();
      this.font(8.5, false, GREY).text(label, x, line + 5, { width, align: 'center' });
    }
    this.y += CommercialDocument.SIGNATURES;
  }

  /** Writes the footer on every page and hands the document over for sending. */
  finish(): PDFKit.PDFDocument {
    const { doc } = this;
    const { start, count } = doc.bufferedPageRange();
    for (let p = 0; p < count; p++) {
      doc.switchToPage(start + p);
      // The footer sits below the bottom margin, which is lifted while writing it - otherwise PDFKit
      // starts a new (blank) page for the text.
      const saved = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const y = doc.page.height - MARGIN - 4;
      this.font(8, false, GREY).text(`${COMPANY_NAME}, ${this.name}`, this.left, y, { width: this.width - 120, lineBreak: false });
      doc.text(`Page ${p + 1} of ${count}`, this.left + this.width - 120, y, { width: 120, align: 'right', lineBreak: false });
      doc.page.margins.bottom = saved;
    }
    return doc;
  }
}
