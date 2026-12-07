import PDFDocument from 'pdfkit';
import path from 'path';
import { distinctGsm, type CatalogueField, type CatalogueLayout, type Colorway, type SizeSpec } from '../lib/designSpec';

const LOGO_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'logo', 'adwaith-lakshmi-logo.jpg');

export interface CatalogueDesign {
  code: string;
  name: string;
  category: string | null;
  construction: string | null;
  composition: string | null;
  finish: string | null;
  packing: string | null;
  care: string | null;
  certifications: string | null;
  moqPcs: number | null;
  leadTimeDays: number | null;
  sizes: SizeSpec[];
  colorways: Colorway[];
  // The picture to print (already chosen by the caller - full size or thumbnail), if any.
  photo: Buffer | null;
}

const NAVY = '#1b2560';
const GREY = '#6b7385';
const LINE = '#dde3ec';

// A4 portrait, 40pt margins: 515pt wide, with the header above and the footer below.
const PAGE_LEFT = 40;
const CONTENT_WIDTH = 515;
const CONTENT_TOP = 88;
const CONTENT_BOTTOM = 792;
const GAP = 14;

const LAYOUTS: Record<CatalogueLayout, { cols: number; rows: number; imageHeight: number }> = {
  TWO_UP: { cols: 1, rows: 2, imageHeight: 225 },
  FOUR_UP: { cols: 2, rows: 2, imageHeight: 200 },
  SIX_UP: { cols: 2, rows: 3, imageHeight: 118 },
};

const sizeText = (s: SizeSpec) => `${Math.round(s.widthCm * 100) / 100} x ${Math.round(s.lengthCm * 100) / 100} cm`;

// "Label: value" lines for the chosen details, skipping anything the design has no value for -
// a catalogue never prints an empty "Finish:" line.
function detailLines(d: CatalogueDesign, fields: Set<CatalogueField>): string[] {
  const lines: string[] = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value && value.trim()) lines.push(`${label}: ${value.trim()}`);
  };
  if (fields.has('category')) add('Category', d.category);
  if (fields.has('sizes') && d.sizes.length) add('Sizes', d.sizes.map(sizeText).join(', '));
  if (fields.has('gsm')) {
    const gsm = distinctGsm(d.sizes);
    if (gsm.length) add('GSM', gsm.join(', '));
  }
  if (fields.has('composition')) add('Composition', d.composition);
  if (fields.has('construction')) add('Construction', d.construction);
  if (fields.has('finish')) add('Finish', d.finish);
  if (fields.has('packing')) add('Packing', d.packing);
  if (fields.has('moq') && d.moqPcs != null) add('MOQ', `${d.moqPcs.toLocaleString('en-IN')} pcs`);
  if (fields.has('leadTime') && d.leadTimeDays != null) add('Lead time', `${d.leadTimeDays} days`);
  if (fields.has('certifications')) add('Certifications', d.certifications);
  if (fields.has('care')) add('Care', d.care);
  if (fields.has('colorways') && d.colorways.length) add('Colours', d.colorways.map((c) => c.name).join(', '));
  return lines;
}

export function generateCataloguePdf(input: {
  title: string;
  customerName?: string | null;
  layout: CatalogueLayout;
  fields: CatalogueField[];
  designs: CatalogueDesign[];
}): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: input.title, Author: 'Adwaith Lakshmi Industries Pvt. Ltd.' } });
  const { cols, rows, imageHeight } = LAYOUTS[input.layout];
  const perPage = cols * rows;
  const fields = new Set(input.fields);
  const cellWidth = (CONTENT_WIDTH - GAP * (cols - 1)) / cols;
  const cellHeight = (CONTENT_BOTTOM - CONTENT_TOP - GAP * (rows - 1)) / rows;
  const PAD = 8;

  function drawHeader() {
    try {
      doc.image(LOGO_PATH, PAGE_LEFT, 28, { height: 30 });
    } catch {
      // logo missing - carry on without it rather than failing the whole catalogue
    }
    doc.font('Helvetica-Bold').fontSize(13).fillColor(NAVY).text(input.title, 215, 30, { width: 340, align: 'right', lineBreak: false, ellipsis: true });
    if (input.customerName) {
      doc.font('Helvetica').fontSize(9).fillColor(GREY).text(`Prepared for ${input.customerName}`, 215, 48, { width: 340, align: 'right', lineBreak: false, ellipsis: true });
    }
    doc.moveTo(PAGE_LEFT, 68).lineTo(PAGE_LEFT + CONTENT_WIDTH, 68).lineWidth(1).strokeColor(NAVY).stroke();
  }

  const detailFontSize = input.layout === 'SIX_UP' ? 8 : 8.5;
  const titleFontSize = input.layout === 'SIX_UP' ? 10 : 11;
  const MIN_IMAGE_HEIGHT = input.layout === 'SIX_UP' ? 56 : 80;

  function drawCell(d: CatalogueDesign, x: number, y: number) {
    doc.roundedRect(x, y, cellWidth, cellHeight, 6).lineWidth(0.7).strokeColor(LINE).stroke();
    const textWidth = cellWidth - PAD * 2;
    const hasDots = fields.has('colorways') && d.colorways.some((c) => c.hex);
    const dotsHeight = hasDots ? 14 : 0;

    // Measure the text first, so the photo can give up height to make room for every detail the
    // user ticked - a catalogue should never silently drop a line it was asked to print.
    doc.font('Helvetica-Bold').fontSize(titleFontSize);
    const titleHeight = Math.min(doc.heightOfString(d.name, { width: textWidth }), 28);
    doc.font('Helvetica').fontSize(detailFontSize);
    const lines = detailLines(d, fields).map((text) => ({ text, height: doc.heightOfString(text, { width: textWidth }) + 1.5 }));
    const textNeeded = titleHeight + 1 + 12 + lines.reduce((sum, l) => sum + l.height, 0) + dotsHeight;

    const innerHeight = cellHeight - PAD * 2;
    const photoGap = fields.has('photo') ? 8 : 0;
    const photoHeight = fields.has('photo') ? Math.max(MIN_IMAGE_HEIGHT, Math.min(imageHeight, innerHeight - photoGap - textNeeded - 3)) : 0; // 3pt slack so a line that fits exactly is never lost to rounding
    let cursor = y + PAD;

    if (fields.has('photo')) {
      const boxW = cellWidth - PAD * 2;
      let drawn = false;
      if (d.photo) {
        try {
          doc.image(d.photo, x + PAD, cursor, { fit: [boxW, photoHeight], align: 'center', valign: 'center' });
          drawn = true;
        } catch {
          // an unreadable picture falls back to the placeholder below
        }
      }
      if (!drawn) {
        doc.rect(x + PAD, cursor, boxW, photoHeight).fillColor('#f1f3f7').fill();
        doc.font('Helvetica').fontSize(9).fillColor(GREY).text('No photo', x + PAD, cursor + photoHeight / 2 - 5, { width: boxW, align: 'center', lineBreak: false });
      }
      cursor += photoHeight + photoGap;
    }

    const bottom = y + cellHeight - PAD;
    doc.font('Helvetica-Bold').fontSize(titleFontSize).fillColor(NAVY);
    doc.text(d.name, x + PAD, cursor, { width: textWidth, height: 28, ellipsis: true });
    cursor += titleHeight + 1;
    doc.font('Courier').fontSize(8).fillColor(GREY).text(d.code, x + PAD, cursor, { width: textWidth, lineBreak: false });
    cursor += 12;

    doc.font('Helvetica').fontSize(detailFontSize).fillColor('#1c2333');
    for (const line of lines) {
      // Only if even the smallest photo leaves no room (a very long list on the densest layout)
      // does the tail get dropped - and it never overflows the card.
      if (cursor + line.height > bottom - dotsHeight + 0.5) break;
      doc.text(line.text, x + PAD, cursor, { width: textWidth });
      cursor += line.height;
    }

    // Colour dots (only for colourways that have a colour code)
    if (hasDots) {
      let dx = x + PAD + 4;
      const dy = bottom - 5;
      for (const c of d.colorways.slice(0, 14)) {
        if (!c.hex) continue;
        doc.circle(dx, dy, 4.5).fillColor(c.hex).fill();
        doc.circle(dx, dy, 4.5).lineWidth(0.5).strokeColor('#bbbbbb').stroke();
        dx += 12;
      }
    }
  }

  drawHeader();
  input.designs.forEach((d, i) => {
    if (i > 0 && i % perPage === 0) {
      doc.addPage();
      drawHeader();
    }
    const slot = i % perPage;
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    drawCell(d, PAGE_LEFT + col * (cellWidth + GAP), CONTENT_TOP + row * (cellHeight + GAP));
  });

  // Footer on every page. The footer sits below the bottom margin, so that margin is lifted while
  // writing it - otherwise PDFKit starts a new (blank) page for the text.
  const range = doc.bufferedPageRange();
  for (let p = 0; p < range.count; p++) {
    doc.switchToPage(range.start + p);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(GREY);
    doc.text('Adwaith Lakshmi Industries Pvt. Ltd. - Coimbatore, India', PAGE_LEFT, 812, { width: 330, lineBreak: false });
    doc.text(`Page ${p + 1} of ${range.count}`, PAGE_LEFT + CONTENT_WIDTH - 120, 812, { width: 120, align: 'right', lineBreak: false });
    doc.page.margins.bottom = saved;
  }
  return doc;
}
