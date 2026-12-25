import ExcelJS from 'exceljs';
import { longDate } from '../pdf/layout';
import { freezeBelow, finishSheet, styleTable, TITLE_FONT } from './style';
import { prisma } from '../lib/prisma';
import { resolveCurrentRate } from '../lib/rates';
import { getCurrentExchangeRates } from '../lib/exchangeRates';
import { writeItemSheet, sanitizeSheetName, type ItemSheetContext } from './detailedExport';
import { computeFreightAllocation } from '../costing/freightAllocation';
import { effectiveSourcingType, isBoughtFinished, sourcingOverrides } from '../costing/sourcing';
import { GREIGE_MATERIAL_LABEL, GREIGE_SLOT } from '../costing/greigeScenario';

const lineFull = {
  segments: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      product: { include: { accessories: { include: { accessoryType: true } } } },
      yarnComponents: { include: { rawMaterial: true } },
      materialOverrides: true,
      items: {
        include: {
          itemType: true,
          hsnCode: true,
          accessoryOverrides: { include: { accessoryType: true } },
          packagingCharges: true,
        },
      },
    },
  },
} as const;

/**
 * Everything a workbook export needs from the quote that is not specific to one item: the quote
 * with its Sets, export freight, the currency's exchange rate and the CFR/CIF freight allocation.
 * Shared by the detailed export below and the greige comparison workbook.
 */
export async function loadWorkbookInputs(quoteId: number) {
  const quote = await prisma.quote.findUnique({
    where: { id: quoteId },
    include: { customer: true, lines: { include: lineFull } },
  });
  if (!quote) return null;

  const freightSetting = await prisma.generalSetting.findUnique({ where: { key: 'freightExportPerKg' } });
  const masterFreightExportPerKg = freightSetting ? Number(freightSetting.value) : 0;
  const freightExportPerKg = quote.freightExportPerKgOverride ?? masterFreightExportPerKg;

  const allRates = await getCurrentExchangeRates();
  const exchangeRateToInr = quote.currency === 'INR' ? 1 : allRates[quote.currency] ?? 1;

  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });
  return { quote, freight, freightExportPerKg, exchangeRateToInr };
}
export type WorkbookInputs = NonNullable<Awaited<ReturnType<typeof loadWorkbookInputs>>>;
type WorkbookLine = WorkbookInputs['quote']['lines'][number];
type WorkbookSegment = WorkbookLine['segments'][number];
type WorkbookItem = WorkbookSegment['items'][number];

/** The yarn recipe rows for one segment as the sheet shows them: current (or overridden) rates. When
 *  `greigePricePerKg` is given the whole recipe is replaced by the one bought-greige line. */
export async function buildYarnRows(seg: WorkbookSegment, greigePricePerKg: number | null = null): Promise<ItemSheetContext['yarnRows']> {
  if (greigePricePerKg != null) {
    return [{ slot: GREIGE_SLOT, materialCode: GREIGE_MATERIAL_LABEL, mixingPct: 100, pricePerKg: greigePricePerKg, dyeingCostPerKg: 0, dyeVariant: null }];
  }
  const materialOverrideByRawMaterialId = new Map(seg.materialOverrides.map((o) => [o.rawMaterialId, o]));
  const yarnRows: ItemSheetContext['yarnRows'] = [];
  for (const y of seg.yarnComponents) {
    const override = materialOverrideByRawMaterialId.get(y.rawMaterialId);
    if (override) {
      yarnRows.push({
        slot: y.slot,
        materialCode: y.rawMaterial.code,
        mixingPct: y.mixingPct,
        pricePerKg: override.overridePricePerKg,
        overrideNote: override.reason || 'override',
        dyeingCostPerKg: y.dyeingCostPerKg,
        dyeVariant: y.dyeVariant,
      });
    } else {
      const resolved = await resolveCurrentRate(y.rawMaterialId);
      yarnRows.push({
        slot: y.slot,
        materialCode: y.rawMaterial.code,
        mixingPct: y.mixingPct,
        pricePerKg: resolved?.pricePerKg ?? 0,
        overrideNote: resolved?.isStale ? 'stale rate' : null,
        dyeingCostPerKg: y.dyeingCostPerKg,
        dyeVariant: y.dyeVariant,
      });
    }
  }
  return yarnRows;
}

/** One item's sheet context. `sourcingType` is what the segment is costed as (see
 *  costing/sourcing.ts) - the stages it skips are zeroed last so the sheet's live formulas equal
 *  the price actually quoted. */
export function buildItemSheetContext(
  shared: WorkbookInputs,
  line: WorkbookLine,
  lineIdx: number,
  seg: WorkbookSegment,
  item: WorkbookItem,
  yarnRows: ItemSheetContext['yarnRows'],
  processingChargeRatePerKg: number,
  sourcingType: string,
): ItemSheetContext {
  const { quote, freight, freightExportPerKg, exchangeRateToInr } = shared;
  const overrideByAccessoryTypeId = new Map(item.accessoryOverrides.map((o) => [o.accessoryTypeId, o.costPerPiece]));
  const accessoryRows = seg.product.accessories.map((a) => ({
    name: a.accessoryType.name,
    costPerPiece: overrideByAccessoryTypeId.get(a.accessoryTypeId) ?? a.costPerPiece,
  }));
  for (const o of item.accessoryOverrides) {
    if (!seg.product.accessories.some((a) => a.accessoryTypeId === o.accessoryTypeId)) {
      accessoryRows.push({ name: o.accessoryType.name, costPerPiece: o.costPerPiece });
    }
  }
  for (const p of item.packagingCharges) {
    accessoryRows.push({ name: p.description, costPerPiece: p.ratePerPiece });
  }

  const isGarment = item.itemType.sizingMethod === 'FABRIC_CONSUMPTION';

  return {
    quoteNo: quote.quoteNo,
    customerEnquiryNo: quote.customerEnquiryNo,
    customerName: quote.customer.name,
    setNo: lineIdx + 1,
    segmentLabel: `${seg.product.code}${seg.product.name ? ` - ${seg.product.name}` : ''}`,
    itemTypeName: item.itemType.name,
    color: line.color,
    qtySets: line.qtySets,
    currency: quote.currency,
    exchangeRateToInr,
    colorMethod: seg.product.colorMethod as 'PIECE_DYED' | 'YARN_DYED',
    itemClass: isGarment ? 'GARMENT' : 'FLAT',
    lengthCm: item.lengthCm,
    widthCm: item.widthCm,
    fabricConsumptionSqm: item.fabricConsumptionSqm ?? 0,
    gsm: item.gsm,
    qtyPerSet: item.qtyPerSet,
    weavingWastagePct: seg.product.weavingWastagePct,
    firstVelourLossPct: seg.product.firstVelourLossPct,
    weightLossPct: seg.product.weightLossPct,
    washingLossPct: seg.product.washingLossPct,
    secondVelourLossPct: seg.product.secondVelourLossPct,
    rejectionPct: seg.product.rejectionPct,
    secondRejectionPct: seg.product.secondRejectionPct,
    yarnDyeingProcessLossPct: seg.product.yarnDyeingProcessLossPct,
    yarnRows,
    weavingSizingCostPerKg: seg.weavingSizingCostPerKgOverride ?? seg.product.weavingSizingCostPerKg,
    firstVelourCharges: seg.firstVelourChargesOverride ?? seg.product.firstVelourCharges,
    processingChargeRatePerKg,
    washingCostPerKg: seg.washingCostPerKgOverride ?? seg.product.washingCostPerKg,
    secondVelourCharges: seg.secondVelourChargesOverride ?? seg.product.secondVelourCharges,
    transportLocalPerKg: seg.transportLocalPerKgOverride ?? seg.product.transportLocalPerKg,
    stitchingCostPerKg: item.stitchingCostPerKgOverride ?? item.itemType.stitchingCostPerKg,
    stitchingCostPerPiece: item.stitchingCostPerPieceOverride ?? item.itemType.stitchingCostPerPiece,
    packingCostPerKg: item.packingCostPerKgOverride ?? item.itemType.packingCostPerKg,
    accessoryRows,
    freightExportPerKg,
    wcInterestPct: quote.wcInterestPctOverride ?? quote.customer.wcInterestPct,
    lcInterestPct: quote.lcInterestPctOverride ?? quote.customer.lcInterestPct,
    marginPct: line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct,
    commissionPct: quote.commissionPctOverride ?? quote.customer.commissionPct,
    hsnCode: item.hsnCode?.hsCode ?? null,
    dbkPct: item.hsnCode?.dbkPct ?? 0,
    rosctlRodepPct: item.hsnCode?.rosctlRodepPct ?? 0,
    containerFreightPerPiece: freight.perPiece(item.pieceWeightGrams),
    // Last, so they win over the master-derived values above - the same stages the
    // engine skips for this product's sourcing (see costing/sourcing.ts), keeping the
    // sheet's live formulas equal to the price actually quoted.
    ...sourcingOverrides(sourcingType),
    ...(isBoughtFinished(sourcingType) ? { accessoryRows: [], yarnRows: yarnRows.map((r) => ({ ...r, dyeingCostPerKg: 0 })) } : {}),
  };
}

/** Processing charge for a Set's colour (Set-level override first), 0 when none is configured. */
export async function processingChargeFor(line: { color: string; processingChargeRatePerKgOverride: number | null }): Promise<number> {
  const processingCharge = await prisma.processingCharge.findFirst({ where: { color: { equals: line.color } } });
  return line.processingChargeRatePerKgOverride ?? processingCharge?.ratePerKg ?? 0;
}

/**
 * Builds a full "Price Working"-style workbook for a quote: a summary sheet plus one
 * sheet per item, every cell a live formula (see detailedExport.ts). Supervisor/Admin
 * only - this is the only export that shows the underlying cost build-up.
 */
export async function buildDetailedQuoteWorkbook(quoteId: number): Promise<ExcelJS.Workbook | null> {
  const shared = await loadWorkbookInputs(quoteId);
  if (!shared) return null;
  const { quote, freight } = shared;

  const wb = new ExcelJS.Workbook();
  // Created first so it lands as the first tab; filled in after the item sheets below
  // (once we know each item sheet's name to cross-reference).
  const summaryWs = wb.addWorksheet('Summary');

  const usedSheetNames = new Set<string>(['Summary']);
  function uniqueSheetName(base: string): string {
    let name = sanitizeSheetName(base);
    let i = 2;
    while (usedSheetNames.has(name)) {
      name = sanitizeSheetName(`${base} (${i})`);
      i++;
    }
    usedSheetNames.add(name);
    return name;
  }

  interface SummaryRow {
    setNo: number;
    segment: string;
    articleRef: string;
    item: string;
    size: string;
    gsmFormula: string;
    qty: number;
    qtyPerSetFormula: string;
    qtySets: number;
    qtyKgPerSetFormula: string;
    rateKgFormula: string;
    ratePcFormula: string;
    marginPctFormula: string;
    freightPcFormula?: string;
  }
  const summaryRows: SummaryRow[] = [];

  for (let lineIdx = 0; lineIdx < quote.lines.length; lineIdx++) {
    const line = quote.lines[lineIdx];
    const processingChargeRatePerKg = await processingChargeFor(line);

    for (const seg of line.segments) {
      // A segment switched to "buy the greige" is exported as bought fabric: one purchased line at
      // the price, no weaving - so the sheet's live formulas equal the price actually quoted.
      const sourcingType = effectiveSourcingType(seg.product.sourcingType, seg.greigePricePerKg);
      const yarnRows = await buildYarnRows(seg, sourcingType !== seg.product.sourcingType ? seg.greigePricePerKg : null);
      const isYarnDyed = seg.product.colorMethod === 'YARN_DYED';

      for (const item of seg.items) {
        const isGarment = item.itemType.sizingMethod === 'FABRIC_CONSUMPTION';
        const ctx = buildItemSheetContext(shared, line, lineIdx, seg, item, yarnRows, processingChargeRatePerKg, sourcingType);

        const sheetName = uniqueSheetName(`S${lineIdx + 1}-${item.itemType.name}`);
        const ws = wb.addWorksheet(sheetName);
        const { rateKgCell, ratePieceCell, gsmCell, qtyPerSetCell, qtyKgPerSetCell, marginPctCell, freightPieceCell } = writeItemSheet(
          ws,
          ctx,
        );

        summaryRows.push({
          setNo: lineIdx + 1,
          segment: ctx.segmentLabel,
          articleRef: line.articleRef || '-',
          item: item.itemType.name,
          size: isGarment ? `${item.fabricConsumptionSqm} sqm fabric` : `${item.widthCm}x${item.lengthCm}`,
          gsmFormula: gsmCell,
          qty: item.qtyPerSet,
          qtyPerSetFormula: qtyPerSetCell,
          qtySets: line.qtySets,
          qtyKgPerSetFormula: qtyKgPerSetCell,
          rateKgFormula: rateKgCell,
          ratePcFormula: ratePieceCell,
          marginPctFormula: marginPctCell,
          freightPcFormula: freightPieceCell,
        });
      }
    }
  }

  // Article Ref# is appended as the LAST column (after Freight/Pc when it applies) rather
  // than inserted among the existing ones, so none of the hardcoded column indices/cell
  // letters used by the formulas and totals row below need to shift.
  const articleRefCol = freight.applies ? 14 : 13;
  const lastCol = articleRefCol;
  summaryWs.mergeCells(1, 1, 1, lastCol);
  summaryWs.mergeCells(2, 1, 2, lastCol);
  summaryWs.getCell(1, 1).value = `Quote ${quote.quoteNo} - ${quote.customer.name}`;
  summaryWs.getCell(1, 1).font = TITLE_FONT;
  const details = [`Date: ${longDate(quote.createdAt)}`];
  if (quote.customerEnquiryNo) details.push(`Enquiry No: ${quote.customerEnquiryNo}`);
  details.push(`Currency: ${quote.currency}`);
  if (freight.termsLabel) details.push(`Freight terms: ${freight.termsLabel}`);
  summaryWs.getCell(2, 1).value = details.join(',  ');

  const headers = [
    'Set #',
    'Segment (Quality)',
    'Item',
    'Size (cm)',
    'GSM',
    'Qty/Set',
    'Qty in Pcs',
    'Qty in Kg',
    `Rate/Kg (${quote.currency})`,
    `Rate/Pc (${quote.currency})`,
    'Margin %',
    'Total Margin',
    ...(freight.applies ? [`Freight/Pc (${quote.currency})`] : []),
    'Article Ref#',
  ];
  headers.forEach((h, i) => {
    const cell = summaryWs.getCell(3, i + 1);
    cell.value = h;
  });
  summaryWs.columns = [
    { width: 8 },
    { width: 34 },
    { width: 16 },
    { width: 14 },
    { width: 8 },
    { width: 10 },
    { width: 12 },
    { width: 12 },
    { width: 16 },
    { width: 16 },
    { width: 10 },
    { width: 16 },
    ...(freight.applies ? [{ width: 16 }] : []),
    { width: 24 },
  ];

  let row = 4;
  const firstDataRow = row;
  for (const s of summaryRows) {
    summaryWs.getCell(row, 1).value = s.setNo;
    summaryWs.getCell(row, 2).value = s.segment;
    summaryWs.getCell(row, 3).value = s.item;
    summaryWs.getCell(row, 4).value = s.size;
    summaryWs.getCell(row, 5).value = { formula: s.gsmFormula } as any;
    summaryWs.getCell(row, 6).value = { formula: s.qtyPerSetFormula } as any;
    // Qty in Pcs / Qty in Kg are for the WHOLE order (qtySets sets), not just one set - the
    // number of sets ordered isn't itself a cell anywhere in this workbook (it lives on the
    // quote line, outside any one item's sheet), so it's baked in as a literal multiplier.
    summaryWs.getCell(row, 7).value = { formula: `F${row}*${s.qtySets}` } as any;
    summaryWs.getCell(row, 7).numFmt = '#,##0';
    summaryWs.getCell(row, 8).value = { formula: `${s.qtyKgPerSetFormula}*${s.qtySets}` } as any;
    summaryWs.getCell(row, 8).numFmt = '#,##0.000';
    summaryWs.getCell(row, 9).value = { formula: s.rateKgFormula } as any;
    summaryWs.getCell(row, 9).numFmt = '#,##0.0000';
    summaryWs.getCell(row, 10).value = { formula: s.ratePcFormula } as any;
    summaryWs.getCell(row, 10).numFmt = '#,##0.0000';
    summaryWs.getCell(row, 11).value = { formula: s.marginPctFormula } as any;
    summaryWs.getCell(row, 11).numFmt = '0.00%';
    // Total Margin = Rate/Pc x Qty in Pcs x Margin % - the margin earned on this row's full
    // ordered quantity, in the quote's currency.
    summaryWs.getCell(row, 12).value = { formula: `J${row}*G${row}*K${row}` } as any;
    summaryWs.getCell(row, 12).numFmt = '#,##0.00';
    if (freight.applies && s.freightPcFormula) {
      summaryWs.getCell(row, 13).value = { formula: s.freightPcFormula } as any;
      summaryWs.getCell(row, 13).numFmt = '#,##0.0000';
    }
    summaryWs.getCell(row, articleRefCol).value = s.articleRef;
    row++;
  }
  const lastDataRow = row - 1;

  if (summaryRows.length > 0) {
    const totalsRow = row;
    summaryWs.getCell(totalsRow, 2).value = 'TOTAL / CONSOLIDATED';
    summaryWs.getCell(totalsRow, 7).value = { formula: `SUM(G${firstDataRow}:G${lastDataRow})` } as any;
    summaryWs.getCell(totalsRow, 7).numFmt = '#,##0';
    summaryWs.getCell(totalsRow, 8).value = { formula: `SUM(H${firstDataRow}:H${lastDataRow})` } as any;
    summaryWs.getCell(totalsRow, 8).numFmt = '#,##0.000';
    summaryWs.getCell(totalsRow, 12).value = { formula: `SUM(L${firstDataRow}:L${lastDataRow})` } as any;
    summaryWs.getCell(totalsRow, 12).numFmt = '#,##0.00';
    // Consolidated (revenue-weighted) margin % for the whole enquiry: total margin divided
    // by total revenue (Rate/Pc x Qty in Pcs, summed across every row).
    summaryWs.getCell(totalsRow, 11).value = {
      formula: `L${totalsRow}/SUMPRODUCT(J${firstDataRow}:J${lastDataRow},G${firstDataRow}:G${lastDataRow})`,
    } as any;
    summaryWs.getCell(totalsRow, 11).numFmt = '0.00%';
  }
  const hasRows = summaryRows.length > 0;
  styleTable(summaryWs, { headerRow: 3, lastRow: hasRows ? row : 3, lastCol, totalsRow: hasRows ? row : undefined, center: [1, 4, 5, 6] });
  freezeBelow(summaryWs, 3);
  finishSheet(summaryWs, { landscape: true, repeatRow: 3 });

  return wb;
}
