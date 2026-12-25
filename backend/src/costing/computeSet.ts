import { prisma } from '../lib/prisma';
import { resolveCurrentRate } from '../lib/rates';
import { getCurrentExchangeRates } from '../lib/exchangeRates';
import { computeCosting, type CostingBreakup, type AccessoryInput } from './engine';
import { applySourcing, effectiveSourcingType } from './sourcing';
import { GREIGE_SLOT } from './greigeScenario';
import { matchSegment } from './carryOver';

export interface ItemAccessoryOverrideInput {
  accessoryTypeId: number;
  costPerPiece: number;
}
export interface ItemPackagingChargeInput {
  description: string;
  ratePerPiece: number;
}
export interface ItemInput {
  itemTypeId: number;
  lengthCm: number;
  widthCm: number;
  // Garment items only (Item Type sizingMethod = FABRIC_CONSUMPTION, e.g. bathrobes) -
  // fabric required per piece in sq.m, used instead of lengthCm x widthCm.
  fabricConsumptionSqm?: number | null;
  gsm: number;
  qtyPerSet: number;
  hsnCodeId?: number | null;
  accessoryOverrides?: ItemAccessoryOverrideInput[];
  packagingCharges?: ItemPackagingChargeInput[];
  // Per-item overrides of the Item Type master's stitching/packing cost - see schema.prisma.
  stitchingCostPerKgOverride?: number | null;
  stitchingCostPerPieceOverride?: number | null;
  packingCostPerKgOverride?: number | null;
}
export interface SegmentYarnInput {
  slot: string;
  rawMaterialId: number;
  mixingPct: number;
  // Yarn-dyed only: cost/kg to dye this slot - see schema.prisma.
  dyeingCostPerKg?: number;
  // Yarn-dyed only: dye batch/shade label when this slot has multiple rows - cosmetic only,
  // never read by the pricing math below (see schema.prisma).
  dyeVariant?: string | null;
}
export interface SegmentInput {
  productId: number;
  yarnComponents: SegmentYarnInput[];
  items: ItemInput[];
}
export interface SetInput {
  quoteId: number;
  color: string;
  segments: SegmentInput[];
  // Total sets ordered - needed to turn one set's worth of Kg (qtyKg below) into the whole
  // order's weight, for the yarn-dyed MOQ check (see below).
  qtySets: number;
  // when recomputing an existing set (edits, material overrides), pass the existing line id
  // so per-segment material overrides already on file are picked up
  quoteLineId?: number;
  // Cost every segment as made in-house even where a "buy the greige" price is on file - the
  // baseline the greige what-if compares against once a Set has been switched over.
  ignoreGreige?: boolean;
}

// Snapshot of the resolved, master-data-sourced inputs an item's breakup was last built
// from - everything computeCosting() takes EXCEPT: colorMethod/itemClass (structural),
// stitching/packing costs (Item Type-sourced but intentionally not drift-tracked by this
// feature), wcInterestPct/lcInterestPct/marginPct/commissionPct (negotiated Quote/Customer
// commercial terms, never master rates), and geometry/qtyPcs (item-entered, never "drifts").
// Lets the cost-revision-drift feature (quotes.ts GET/POST .../cost-check,
// .../apply-revised-costs) diff "what this item was last priced against" vs a fresh
// resolution, and selectively re-price just the accepted components.
export interface ResolvedYarnComponent {
  slot: string;
  rawMaterialId: number;
  mixingPct: number;
  pricePerKg: number;
  dyeingCostPerKg: number;
}
export interface ResolvedCostInputs {
  yarnComponents: ResolvedYarnComponent[];
  weavingSizingCostPerKg: number;
  firstVelourCharges: number;
  firstVelourLossPct: number;
  secondVelourCharges: number;
  secondVelourLossPct: number;
  transportLocalPerKg: number;
  processingChargeRatePerKg: number;
  washingCostPerKg: number;
  weavingWastagePct: number;
  weightLossPct: number;
  washingLossPct: number;
  yarnDyeingProcessLossPct: number;
  rejectionPct: number;
  secondRejectionPct: number;
  freightExportPerKg: number;
  accessories: AccessoryInput[];
  exchangeRates: Record<string, number>;
}

export interface ComputedItem extends ItemInput {
  pieceWeightGrams: number;
  qtyKg: number;
  breakup: CostingBreakup;
  resolvedInputs: ResolvedCostInputs;
}
export interface ComputedSegment {
  productId: number;
  yarnComponents: SegmentYarnInput[];
  // Carried so an edit that rebuilds the segment keeps a "buy the greige" decision (see schema.prisma).
  greigePricePerKg: number | null;
  // The Supervisor's per-segment overrides this was priced with, carried for the same reason: an edit
  // replaces the segment's rows, and without these the price would silently change on the next recompute.
  kept: SegmentOverridesOnFile | null;
  items: ComputedItem[];
}
export interface SegmentOverridesOnFile {
  weavingSizingCostPerKgOverride: number | null;
  firstVelourChargesOverride: number | null;
  secondVelourChargesOverride: number | null;
  transportLocalPerKgOverride: number | null;
  washingCostPerKgOverride: number | null;
  materialOverrides: { rawMaterialId: number; overridePricePerKg: number; reason: string | null; setById: number; notifiedPurchaseAt: Date | null; createdAt: Date }[];
}
export interface SetComputationResult {
  segments: ComputedSegment[];
  ratePerSet: Record<string, number>; // combined set price = sum of (item unit ratePerPiece * qtyPerSet)
  warnings: string[];
}

// The vocabulary a ScenarioRule row can use - see schema.prisma's comment on the model.
// Adding a new condition/action field later is a small addition here plus one new case in
// evaluateScenarioRulesForItem()/applyScenarioRuleDeltas() below, not a redesign.
export const SCOPE_TYPES = ['ALL', 'COLOR_METHOD_YARN_DYED', 'PRODUCT'] as const;
export const CONDITION_FIELDS = ['ORDER_QTY_KG', 'GSM'] as const;
export const CONDITION_OPERATORS = ['<', '<=', '>', '>=', '=='] as const;
export const ACTION_FIELDS = ['REJECTION_PCT', 'WEAVING_SIZING_COST_PER_KG'] as const;

export interface ScenarioRuleInput {
  id: number;
  name: string;
  scopeType: string;
  scopeProductId: number | null;
  conditionField: string;
  conditionOperator: string;
  conditionValue: number;
  actionField: string;
  actionValue: number;
}

export interface ScenarioRuleMatch {
  rule: ScenarioRuleInput;
  factValue: number;
}

export interface ScenarioRuleEvaluation {
  // At most one match per actionField - when several rules target the same field, the
  // most specific scope wins (PRODUCT > COLOR_METHOD_YARN_DYED > ALL), so a product-specific
  // rule cleanly overrides a more general one without any extra "override" column.
  matched: ScenarioRuleMatch[];
  rejectionPctDelta: number;
  weavingSizingCostPerKgDelta: number;
}

function scopeSpecificity(scopeType: string): number {
  return scopeType === 'PRODUCT' ? 2 : scopeType === 'COLOR_METHOD_YARN_DYED' ? 1 : 0;
}

function compareCondition(factValue: number, operator: string, threshold: number): boolean {
  switch (operator) {
    case '<':
      return factValue < threshold;
    case '<=':
      return factValue <= threshold;
    case '>':
      return factValue > threshold;
    case '>=':
      return factValue >= threshold;
    case '==':
      return factValue === threshold;
    default:
      return false;
  }
}

/**
 * Pure rule-matching/merge logic for one item - isolated from the DB-aware costing loop
 * below so it's unit-testable on its own (see computeSet.test.ts). Called once per item,
 * with that item's own GSM and its segment's shared total order weight; a segment-level
 * condition (ORDER_QTY_KG) naturally applies identically to every item in the segment since
 * `segmentTotalKg` doesn't vary per item, while a GSM condition varies item to item.
 */
export function evaluateScenarioRulesForItem(params: {
  product: { id: number; colorMethod: string };
  segmentTotalKg: number;
  itemGsm: number;
  rules: ScenarioRuleInput[];
}): ScenarioRuleEvaluation {
  const { product, segmentTotalKg, itemGsm, rules } = params;

  const candidates: ScenarioRuleMatch[] = [];
  for (const rule of rules) {
    if (!(ACTION_FIELDS as readonly string[]).includes(rule.actionField)) continue;
    const scopeMatches =
      rule.scopeType === 'ALL' ||
      (rule.scopeType === 'COLOR_METHOD_YARN_DYED' && product.colorMethod === 'YARN_DYED') ||
      (rule.scopeType === 'PRODUCT' && product.id === rule.scopeProductId);
    if (!scopeMatches) continue;

    const factValue = rule.conditionField === 'ORDER_QTY_KG' ? segmentTotalKg : rule.conditionField === 'GSM' ? itemGsm : null;
    if (factValue == null) continue;
    if (!compareCondition(factValue, rule.conditionOperator, rule.conditionValue)) continue;

    candidates.push({ rule, factValue });
  }

  // Most-specific-scope-wins per actionField, tie-broken by higher id (most recently created).
  const byActionField = new Map<string, ScenarioRuleMatch>();
  for (const candidate of candidates) {
    const existing = byActionField.get(candidate.rule.actionField);
    if (
      !existing ||
      scopeSpecificity(candidate.rule.scopeType) > scopeSpecificity(existing.rule.scopeType) ||
      (scopeSpecificity(candidate.rule.scopeType) === scopeSpecificity(existing.rule.scopeType) && candidate.rule.id > existing.rule.id)
    ) {
      byActionField.set(candidate.rule.actionField, candidate);
    }
  }

  const matched = [...byActionField.values()];
  let rejectionPctDelta = 0;
  let weavingSizingCostPerKgDelta = 0;
  for (const { rule } of matched) {
    if (rule.actionField === 'REJECTION_PCT') rejectionPctDelta += rule.actionValue;
    else if (rule.actionField === 'WEAVING_SIZING_COST_PER_KG') weavingSizingCostPerKgDelta += rule.actionValue;
  }

  return { matched, rejectionPctDelta, weavingSizingCostPerKgDelta };
}

function describeScenarioRuleMatch(match: ScenarioRuleMatch, productCode: string): string {
  const { rule, factValue } = match;
  const fieldLabel = rule.conditionField === 'ORDER_QTY_KG' ? `order weight ${factValue.toFixed(0)}kg` : `GSM ${factValue}`;
  const actionLabel =
    rule.actionField === 'REJECTION_PCT'
      ? `Rejection % increased by ${(rule.actionValue * 100).toFixed(1)} points`
      : `Weaving cost increased by Rs.${rule.actionValue.toFixed(2)}/kg`;
  return `Rule '${rule.name}' matched segment '${productCode}' (${fieldLabel} ${rule.conditionOperator} ${rule.conditionValue}): ${actionLabel}.`;
}

/**
 * Costs every item in every segment of a "Set" (a quote line). Each segment shares one
 * yarn recipe (with segment-level raw-material overrides) and one Product's process
 * parameters (weaving wastage, velour, transport, rejection); each item within it is
 * costed independently off its own size, using that shared recipe.
 */
export async function computeSet(input: SetInput): Promise<SetComputationResult> {
  const warnings: string[] = [];

  const quote = await prisma.quote.findUnique({ where: { id: input.quoteId }, include: { customer: true } });
  if (!quote) throw new Error(`Quote ${input.quoteId} not found`);
  const customer = quote.customer;

  // Per-Set margin override (from "Match target price") wins over the quote-wide override,
  // which wins over the customer default.
  const line = input.quoteLineId ? await prisma.quoteLine.findUnique({ where: { id: input.quoteLineId } }) : null;
  const marginPct = line?.marginPctOverride ?? quote.marginPctOverride ?? customer.marginPct;

  const freightSetting = await prisma.generalSetting.findUnique({ where: { key: 'freightExportPerKg' } });
  const masterFreightExportPerKg = freightSetting ? Number(freightSetting.value) : 0;
  if (!freightSetting) {
    warnings.push('No "freightExportPerKg" general setting configured yet - export freight costed as 0/kg.');
  }
  const freightExportPerKg = quote.freightExportPerKgOverride ?? masterFreightExportPerKg;

  // Scenario rules (General Mapping > Scenario Rules): admin-configurable "IF scope AND
  // field operator value THEN increase action by amount" costing adjustments - see the
  // per-item evaluation below. An empty/no table simply means no rules apply yet.
  const scenarioRules: ScenarioRuleInput[] = await prisma.scenarioRule.findMany({ where: { active: true } });

  const allRates = await getCurrentExchangeRates();
  const exchangeRates: Record<string, number> = { INR: 1 };
  if (quote.currency !== 'INR') {
    if (!(quote.currency in allRates)) {
      warnings.push(`No exchange rate on file for ${quote.currency}; that currency will be skipped.`);
    } else {
      exchangeRates[quote.currency] = allRates[quote.currency];
    }
  }

  // Segment-level material overrides already on file, keyed by segment id (only relevant
  // when recomputing an existing set, e.g. after a supervisor override or a line edit).
  const existingSegments = input.quoteLineId
    ? await prisma.quoteLineSegment.findMany({
        where: { quoteLineId: input.quoteLineId },
        orderBy: { sortOrder: 'asc' },
        include: { materialOverrides: true, product: true },
      })
    : [];

  const computedSegments: ComputedSegment[] = [];

  for (let segIdx = 0; segIdx < input.segments.length; segIdx++) {
    const segInput = input.segments[segIdx];
    const product = await prisma.product.findUnique({
      where: { id: segInput.productId },
      include: { accessories: { include: { accessoryType: true } } },
    });
    if (!product) throw new Error(`Product ${segInput.productId} not found`);

    // Match this segment to any existing one on file (same product, in order) so a
    // recompute after editing picks up the right material overrides.
    // (Same position first, so two segments of one product keep their own overrides.)
    const matchedExisting = matchSegment(existingSegments, segIdx, segInput.productId);
    const overrideByMaterialId = new Map(
      (matchedExisting?.materialOverrides ?? []).map((o) => [o.rawMaterialId, o.overridePricePerKg]),
    );
    // Per-segment overrides win over the Product master (see schema.prisma).
    const weavingSizingCostPerKg = matchedExisting?.weavingSizingCostPerKgOverride ?? product.weavingSizingCostPerKg;
    const firstVelourCharges = matchedExisting?.firstVelourChargesOverride ?? product.firstVelourCharges;
    const secondVelourCharges = matchedExisting?.secondVelourChargesOverride ?? product.secondVelourCharges;
    const transportLocalPerKg = matchedExisting?.transportLocalPerKgOverride ?? product.transportLocalPerKg;
    const washingCostPerKg = matchedExisting?.washingCostPerKgOverride ?? product.washingCostPerKg;

    // "Buy the greige instead" for this Set's segment: costed as bought semi-finished fabric (see
    // schema.prisma / sourcing.ts). Only meaningful for an in-house product.
    const greigePricePerKg = input.ignoreGreige ? null : (matchedExisting?.greigePricePerKg ?? null);
    const sourcingType = effectiveSourcingType(product.sourcingType, greigePricePerKg);
    const boughtGreige = sourcingType !== product.sourcingType;

    const isYarnDyed = product.colorMethod === 'YARN_DYED';
    // Piece-dyed only: the flat Processing Charge master (by color) - yarn-dyed products
    // dye the yarn itself instead (dyeingCostPerKg per slot, resolved by the caller into
    // segInput.yarnComponents), so this lookup - and its "configure it first" requirement -
    // simply doesn't apply to them.
    // Traded-finished goods are bought already processed, so the color's charge never
    // applies to them (applySourcing below zeroes it) - don't make it a prerequisite either.
    let processingChargeRatePerKg = 0;
    if (!isYarnDyed && sourcingType !== 'TRADED_FINISHED') {
      const processingCharge = await prisma.processingCharge.findFirst({ where: { color: { equals: input.color } } });
      if (!processingCharge) {
        throw new Error(`No processing charge configured for color "${input.color}". Add it in General Mapping first.`);
      }
      // Per-Set override wins over the Processing Charge master (see schema.prisma).
      processingChargeRatePerKg = line?.processingChargeRatePerKgOverride ?? processingCharge.ratePerKg;
    }

    const mixingTotal = segInput.yarnComponents.reduce((s, c) => s + c.mixingPct, 0);
    if (!boughtGreige && Math.abs(mixingTotal - 100) > 0.5) {
      throw new Error(`${product.code}: yarn mixing % totals ${mixingTotal.toFixed(1)}%, must total 100% (within 0.5%) before this set can be priced.`);
    }

    const resolvedYarn: ResolvedYarnComponent[] = [];
    // Bought greige: one purchased line at the quoted price replaces the whole yarn recipe. The
    // price already includes whatever the mill did to the yarn (dyeing for a yarn-dyed product), so
    // no dyeing cost rides on top - same as greigeVariantInputs() in the what-if.
    if (boughtGreige) {
      resolvedYarn.push({ slot: GREIGE_SLOT, rawMaterialId: 0, mixingPct: 100, pricePerKg: greigePricePerKg!, dyeingCostPerKg: 0 });
    }
    for (const c of boughtGreige ? [] : segInput.yarnComponents) {
      const dyeingCostPerKg = c.dyeingCostPerKg ?? 0;
      const override = overrideByMaterialId.get(c.rawMaterialId);
      if (override != null) {
        resolvedYarn.push({ slot: c.slot, rawMaterialId: c.rawMaterialId, mixingPct: c.mixingPct, pricePerKg: override, dyeingCostPerKg });
        continue;
      }
      const resolved = await resolveCurrentRate(c.rawMaterialId);
      if (!resolved) {
        const material = await prisma.rawMaterial.findUnique({ where: { id: c.rawMaterialId } });
        throw new Error(`No approved rate exists yet for raw material "${material?.code ?? c.rawMaterialId}"`);
      }
      if (resolved.isStale) {
        const material = await prisma.rawMaterial.findUnique({ where: { id: c.rawMaterialId } });
        warnings.push(
          `Rate for "${material?.code}" expired on ${resolved.validTo?.toDateString()} - using last known price ${resolved.pricePerKg}/kg.`,
        );
      }
      resolvedYarn.push({ slot: c.slot, rawMaterialId: c.rawMaterialId, mixingPct: c.mixingPct, pricePerKg: resolved.pricePerKg, dyeingCostPerKg });
    }

    // Builds one item's ComputedItem, optionally with scenario-rule-adjusted inputs -
    // pulled out of the plain per-item loop so the rule evaluation below can call it twice
    // for the same item: once with no overrides (to learn the segment's real finished-weight
    // total, needed to evaluate any ORDER_QTY_KG rule), and - only for items some rule
    // actually matched - again with the matched deltas applied, replacing the first pass's
    // result for just that item.
    const buildComputedItem = async (
      itemInput: ItemInput,
      overrides: { rejectionPct?: number; weavingSizingCostPerKg?: number } = {},
    ): Promise<ComputedItem> => {
      const itemType = await prisma.itemType.findUnique({ where: { id: itemInput.itemTypeId } });
      if (!itemType) throw new Error(`Item type ${itemInput.itemTypeId} not found`);

      const overrideByAccessoryTypeId = new Map((itemInput.accessoryOverrides ?? []).map((o) => [o.accessoryTypeId, o.costPerPiece]));
      const finalAccessories: AccessoryInput[] = product.accessories.map((a) => ({
        name: a.accessoryType.name,
        costPerPiece: overrideByAccessoryTypeId.get(a.accessoryTypeId) ?? a.costPerPiece,
      }));
      for (const o of itemInput.accessoryOverrides ?? []) {
        if (!product.accessories.some((a) => a.accessoryTypeId === o.accessoryTypeId)) {
          const at = await prisma.accessoryType.findUnique({ where: { id: o.accessoryTypeId } });
          finalAccessories.push({ name: at?.name ?? `Accessory ${o.accessoryTypeId}`, costPerPiece: o.costPerPiece });
        }
      }
      for (const p of itemInput.packagingCharges ?? []) {
        finalAccessories.push({ name: p.description, costPerPiece: p.ratePerPiece });
      }

      let hsnCode: string | null = null;
      let totalIncentivePct = 0;
      if (itemInput.hsnCodeId) {
        const hsn = await prisma.hsnCode.findUnique({ where: { id: itemInput.hsnCodeId } });
        if (hsn) {
          hsnCode = hsn.hsCode;
          totalIncentivePct = hsn.dbkPct + hsn.rosctlRodepPct;
        }
      }

      const isGarment = itemType.sizingMethod === 'FABRIC_CONSUMPTION';

      // The values actually fed into computeCosting below for the drift-trackable inputs -
      // captured once here so the same expressions aren't duplicated between the call and the
      // resolvedInputs snapshot (which records exactly what this item was priced against).
      const effectiveWeavingSizingCostPerKg = overrides.weavingSizingCostPerKg ?? weavingSizingCostPerKg;
      const effectiveRejectionPct = overrides.rejectionPct ?? product.rejectionPct;

      const costingInput = applySourcing(sourcingType, {
        colorMethod: isYarnDyed ? 'YARN_DYED' : 'PIECE_DYED',
        itemClass: isGarment ? 'GARMENT' : 'FLAT',
        weavingWastagePct: product.weavingWastagePct,
        weavingSizingCostPerKg: effectiveWeavingSizingCostPerKg,
        firstVelourCharges,
        firstVelourLossPct: product.firstVelourLossPct,
        secondVelourCharges,
        secondVelourLossPct: product.secondVelourLossPct,
        transportLocalPerKg,
        rejectionPct: effectiveRejectionPct,
        secondRejectionPct: product.secondRejectionPct,
        yarnComponents: resolvedYarn,
        processingChargeRatePerKg,
        weightLossPct: product.weightLossPct,
        yarnDyeingProcessLossPct: product.yarnDyeingProcessLossPct,
        washingCostPerKg,
        washingLossPct: product.washingLossPct,
        stitchingCostPerKg: itemInput.stitchingCostPerKgOverride ?? itemType.stitchingCostPerKg,
        stitchingCostPerPiece: itemInput.stitchingCostPerPieceOverride ?? itemType.stitchingCostPerPiece,
        packingCostPerKg: itemInput.packingCostPerKgOverride ?? itemType.packingCostPerKg,
        accessories: finalAccessories,
        freightExportPerKg,
        wcInterestPct: quote.wcInterestPctOverride ?? customer.wcInterestPct,
        lcInterestPct: quote.lcInterestPctOverride ?? customer.lcInterestPct,
        marginPct,
        commissionPct: quote.commissionPctOverride ?? customer.commissionPct,
        lengthCm: itemInput.lengthCm,
        widthCm: itemInput.widthCm,
        fabricConsumptionSqm: itemInput.fabricConsumptionSqm ?? 0,
        gsm: itemInput.gsm,
        qtyPcs: itemInput.qtyPerSet,
        exchangeRates,
      });
      const breakup = computeCosting(costingInput);

      // Snapshot what was actually priced - i.e. after applySourcing, so a stage this
      // product's sourcing skips (e.g. processing on traded-finished goods) records 0 and a
      // later change to its master rate can't surface as a phantom cost-drift prompt. Yarn
      // components stay as resolved (they carry rawMaterialId, and the purchase price is the
      // one input that genuinely drifts for traded goods).
      const resolvedInputs: ResolvedCostInputs = {
        yarnComponents: resolvedYarn,
        weavingSizingCostPerKg: costingInput.weavingSizingCostPerKg,
        firstVelourCharges: costingInput.firstVelourCharges,
        firstVelourLossPct: costingInput.firstVelourLossPct,
        secondVelourCharges: costingInput.secondVelourCharges,
        secondVelourLossPct: costingInput.secondVelourLossPct,
        transportLocalPerKg: costingInput.transportLocalPerKg,
        processingChargeRatePerKg: costingInput.processingChargeRatePerKg ?? 0,
        washingCostPerKg: costingInput.washingCostPerKg ?? 0,
        weavingWastagePct: costingInput.weavingWastagePct,
        weightLossPct: costingInput.weightLossPct ?? 0,
        washingLossPct: costingInput.washingLossPct ?? 0,
        yarnDyeingProcessLossPct: costingInput.yarnDyeingProcessLossPct ?? 0,
        rejectionPct: costingInput.rejectionPct,
        secondRejectionPct: costingInput.secondRejectionPct ?? 0,
        freightExportPerKg,
        accessories: costingInput.accessories,
        exchangeRates,
      };

      // Duty Drawback / RoDTEP - an internal profit metric only, never added to the price
      // quoted to the customer (ratePerKg/ratePerPiece above are untouched).
      const profitPerKgInr = breakup.finalPricePerKgInr - breakup.subtotalBeforeMargin;
      const dbkProfitPerKgInr = totalIncentivePct * breakup.finalPricePerKgInr;
      const profitInclDbkPerKgInr = profitPerKgInr + dbkProfitPerKgInr;
      const profitInclDbk: Record<string, number> = {};
      for (const [currency, rateToInr] of Object.entries(exchangeRates)) {
        const perKg = currency === 'INR' ? profitInclDbkPerKgInr : profitInclDbkPerKgInr / rateToInr;
        profitInclDbk[currency] = (perKg * breakup.pieceWeightGrams) / 1000;
      }

      return {
        ...itemInput,
        pieceWeightGrams: breakup.pieceWeightGrams,
        qtyKg: breakup.qtyKg,
        breakup: {
          ...breakup,
          hsnCode,
          totalIncentivePct,
          profitPerKgInr,
          dbkProfitPerKgInr,
          profitInclDbkPerKgInr,
          profitInclDbk,
          marginPct,
          effectiveMarginPctInclDbk: marginPct + totalIncentivePct,
        },
        resolvedInputs,
      };
    };

    let computedItems: ComputedItem[] = [];
    for (const itemInput of segInput.items) {
      computedItems.push(await buildComputedItem(itemInput));
    }

    // Scenario rules: re-cost only the items a rule actually matched, using the real qtyKg
    // from the pass above (purely geometric - L x W x GSM - so there's no circularity in
    // computing it before deciding whether a rule's weight-based condition applies).
    if (scenarioRules.length > 0) {
      const segmentTotalKg = computedItems.reduce((s, it) => s + it.qtyKg * input.qtySets, 0);
      const evaluations = segInput.items.map((itemInput) =>
        evaluateScenarioRulesForItem({ product, segmentTotalKg, itemGsm: itemInput.gsm, rules: scenarioRules }),
      );

      if (evaluations.some((ev) => ev.matched.length > 0)) {
        const recomputed = [...computedItems];
        for (let i = 0; i < segInput.items.length; i++) {
          const evaluation = evaluations[i];
          if (evaluation.matched.length === 0) continue;
          recomputed[i] = await buildComputedItem(segInput.items[i], {
            rejectionPct: product.rejectionPct + evaluation.rejectionPctDelta,
            weavingSizingCostPerKg: weavingSizingCostPerKg + evaluation.weavingSizingCostPerKgDelta,
          });
        }
        computedItems = recomputed;

        const warnedRuleIds = new Set<number>();
        for (const evaluation of evaluations) {
          for (const match of evaluation.matched) {
            if (warnedRuleIds.has(match.rule.id)) continue;
            warnedRuleIds.add(match.rule.id);
            warnings.push(describeScenarioRuleMatch(match, product.code));
          }
        }
      }
    }

    computedSegments.push({
      productId: segInput.productId,
      yarnComponents: segInput.yarnComponents,
      greigePricePerKg,
      kept: matchedExisting
        ? {
            weavingSizingCostPerKgOverride: matchedExisting.weavingSizingCostPerKgOverride,
            firstVelourChargesOverride: matchedExisting.firstVelourChargesOverride,
            secondVelourChargesOverride: matchedExisting.secondVelourChargesOverride,
            transportLocalPerKgOverride: matchedExisting.transportLocalPerKgOverride,
            washingCostPerKgOverride: matchedExisting.washingCostPerKgOverride,
            // A price set for a yarn that is no longer in the recipe has nothing left to apply to.
            materialOverrides: matchedExisting.materialOverrides
              .filter((o) => segInput.yarnComponents.some((c) => c.rawMaterialId === o.rawMaterialId))
              .map((o) => ({ rawMaterialId: o.rawMaterialId, overridePricePerKg: o.overridePricePerKg, reason: o.reason, setById: o.setById, notifiedPurchaseAt: o.notifiedPurchaseAt, createdAt: o.createdAt })),
          }
        : null,
      items: computedItems,
    });
  }

  const ratePerSet: Record<string, number> = {};
  for (const currency of Object.keys(exchangeRates)) {
    let total = 0;
    for (const seg of computedSegments) {
      for (const item of seg.items) {
        total += (item.breakup.ratePerPiece[currency] ?? 0) * item.qtyPerSet;
      }
    }
    ratePerSet[currency] = total;
  }

  return { segments: computedSegments, ratePerSet, warnings };
}

/**
 * Rebuilds one item's ComputedItem from a given ResolvedCostInputs snapshot (typically a mix
 * of old-stored and freshly re-resolved component values, assembled by the caller) instead of
 * re-resolving master data from the DB - used by the cost-revision-drift "apply selected
 * components" flow (quotes.ts POST .../apply-revised-costs), where the caller has already
 * decided exactly which values (old vs new) to use for each drift-trackable component.
 *
 * Still looks up the Item Type and HSN Code by id - these are structural per-item references
 * (sizing method, stitching/packing cost, DBK %), not drift-tracked master rates, so they're
 * always resolved fresh, the same way marginPct/commissionPct/wcInterestPct/lcInterestPct are
 * always passed in fresh by the caller rather than being part of ResolvedCostInputs.
 */
export async function buildComputedItemFromResolvedInputs(params: {
  itemInput: ItemInput;
  isYarnDyed: boolean;
  // Required, not defaulted: stitching/packing below come fresh from the Item Type master,
  // so a caller that forgot this would silently re-add them to a traded-finished item.
  sourcingType: string;
  resolvedInputs: ResolvedCostInputs;
  marginPct: number;
  commissionPct: number;
  wcInterestPct: number;
  lcInterestPct: number;
}): Promise<ComputedItem> {
  const { itemInput, isYarnDyed, sourcingType, resolvedInputs, marginPct, commissionPct, wcInterestPct, lcInterestPct } = params;

  const itemType = await prisma.itemType.findUnique({ where: { id: itemInput.itemTypeId } });
  if (!itemType) throw new Error(`Item type ${itemInput.itemTypeId} not found`);

  let hsnCode: string | null = null;
  let totalIncentivePct = 0;
  if (itemInput.hsnCodeId) {
    const hsn = await prisma.hsnCode.findUnique({ where: { id: itemInput.hsnCodeId } });
    if (hsn) {
      hsnCode = hsn.hsCode;
      totalIncentivePct = hsn.dbkPct + hsn.rosctlRodepPct;
    }
  }

  const isGarment = itemType.sizingMethod === 'FABRIC_CONSUMPTION';

  const breakup = computeCosting(applySourcing(sourcingType, {
    colorMethod: isYarnDyed ? 'YARN_DYED' : 'PIECE_DYED',
    itemClass: isGarment ? 'GARMENT' : 'FLAT',
    weavingWastagePct: resolvedInputs.weavingWastagePct,
    weavingSizingCostPerKg: resolvedInputs.weavingSizingCostPerKg,
    firstVelourCharges: resolvedInputs.firstVelourCharges,
    firstVelourLossPct: resolvedInputs.firstVelourLossPct,
    secondVelourCharges: resolvedInputs.secondVelourCharges,
    secondVelourLossPct: resolvedInputs.secondVelourLossPct,
    transportLocalPerKg: resolvedInputs.transportLocalPerKg,
    rejectionPct: resolvedInputs.rejectionPct,
    secondRejectionPct: resolvedInputs.secondRejectionPct,
    yarnComponents: resolvedInputs.yarnComponents,
    processingChargeRatePerKg: resolvedInputs.processingChargeRatePerKg,
    weightLossPct: resolvedInputs.weightLossPct,
    yarnDyeingProcessLossPct: resolvedInputs.yarnDyeingProcessLossPct,
    washingCostPerKg: resolvedInputs.washingCostPerKg,
    washingLossPct: resolvedInputs.washingLossPct,
    stitchingCostPerKg: itemInput.stitchingCostPerKgOverride ?? itemType.stitchingCostPerKg,
    stitchingCostPerPiece: itemInput.stitchingCostPerPieceOverride ?? itemType.stitchingCostPerPiece,
    packingCostPerKg: itemInput.packingCostPerKgOverride ?? itemType.packingCostPerKg,
    accessories: resolvedInputs.accessories,
    freightExportPerKg: resolvedInputs.freightExportPerKg,
    wcInterestPct,
    lcInterestPct,
    marginPct,
    commissionPct,
    lengthCm: itemInput.lengthCm,
    widthCm: itemInput.widthCm,
    fabricConsumptionSqm: itemInput.fabricConsumptionSqm ?? 0,
    gsm: itemInput.gsm,
    qtyPcs: itemInput.qtyPerSet,
    exchangeRates: resolvedInputs.exchangeRates,
  }));

  const profitPerKgInr = breakup.finalPricePerKgInr - breakup.subtotalBeforeMargin;
  const dbkProfitPerKgInr = totalIncentivePct * breakup.finalPricePerKgInr;
  const profitInclDbkPerKgInr = profitPerKgInr + dbkProfitPerKgInr;
  const profitInclDbk: Record<string, number> = {};
  for (const [currency, rateToInr] of Object.entries(resolvedInputs.exchangeRates)) {
    const perKg = currency === 'INR' ? profitInclDbkPerKgInr : profitInclDbkPerKgInr / rateToInr;
    profitInclDbk[currency] = (perKg * breakup.pieceWeightGrams) / 1000;
  }

  return {
    ...itemInput,
    pieceWeightGrams: breakup.pieceWeightGrams,
    qtyKg: breakup.qtyKg,
    breakup: {
      ...breakup,
      hsnCode,
      totalIncentivePct,
      profitPerKgInr,
      dbkProfitPerKgInr,
      profitInclDbkPerKgInr,
      profitInclDbk,
      marginPct,
      effectiveMarginPctInclDbk: marginPct + totalIncentivePct,
    },
    resolvedInputs,
  };
}

// --- Cost-revision drift: bundles ResolvedCostInputs' fields into ~8-10 labeled,
// independently accept/reject-able rows instead of 17 separate checkboxes - loss/wastage %'s
// interact multiplicatively into a single bomMultiplier, so they're grouped as one "yield &
// rejection assumptions" unit; yarn components and accessories are each shown as one
// blended/aggregated figure per the same reasoning. Pure (no DB/IO), so it's unit-testable
// directly - see computeSet.test.ts. Used by quotes.ts's GET/POST .../cost-check and
// .../apply-revised-costs routes.
export const COST_COMPONENT_KEYS = [
  'yarn',
  'weaving',
  'firstVelour',
  'secondVelour',
  'transport',
  'processing',
  'freight',
  'accessories',
  'exchangeRates',
  'yieldRejection',
] as const;
export type CostComponentKey = (typeof COST_COMPONENT_KEYS)[number];

export const COMPONENT_LABELS: Record<CostComponentKey, string> = {
  yarn: 'Yarn cost',
  weaving: 'Weaving / sizing cost',
  firstVelour: 'First velour charges',
  secondVelour: 'Second velour charges',
  transport: 'Transport (local)',
  processing: 'Processing charge / washing cost',
  freight: 'Freight (export)',
  accessories: 'Accessories',
  exchangeRates: 'Exchange rate',
  yieldRejection: 'Yield & rejection assumptions',
};
export const COMPONENT_UNITS: Record<CostComponentKey, string> = {
  yarn: 'Rs./kg',
  weaving: 'Rs./kg',
  firstVelour: 'Rs./kg',
  secondVelour: 'Rs./kg',
  transport: 'Rs./kg',
  processing: 'Rs./kg',
  freight: 'Rs./kg',
  accessories: 'Rs./pc',
  exchangeRates: 'INR',
  yieldRejection: '%',
};

function blendedYarnRate(components: { pricePerKg: number; dyeingCostPerKg: number; mixingPct: number }[]): number {
  return components.reduce((sum, c) => sum + (c.pricePerKg + c.dyeingCostPerKg) * (c.mixingPct / 100), 0);
}
function accessoriesTotal(accessories: { costPerPiece: number }[]): number {
  return accessories.reduce((sum, a) => sum + a.costPerPiece, 0);
}
export function componentValue(key: CostComponentKey, ri: ResolvedCostInputs, currency: string): number {
  switch (key) {
    case 'yarn':
      return blendedYarnRate(ri.yarnComponents);
    case 'weaving':
      return ri.weavingSizingCostPerKg;
    case 'firstVelour':
      return ri.firstVelourCharges;
    case 'secondVelour':
      return ri.secondVelourCharges;
    case 'transport':
      return ri.transportLocalPerKg;
    case 'processing':
      return ri.processingChargeRatePerKg || ri.washingCostPerKg;
    case 'freight':
      return ri.freightExportPerKg;
    case 'accessories':
      return accessoriesTotal(ri.accessories);
    case 'exchangeRates':
      return ri.exchangeRates[currency] ?? 1;
    case 'yieldRejection':
      return ri.rejectionPct;
  }
}
export function componentChanged(key: CostComponentKey, oldRi: ResolvedCostInputs, newRi: ResolvedCostInputs): boolean {
  switch (key) {
    case 'yarn':
      return JSON.stringify(oldRi.yarnComponents.map((c) => [c.rawMaterialId, c.pricePerKg, c.dyeingCostPerKg])) !==
        JSON.stringify(newRi.yarnComponents.map((c) => [c.rawMaterialId, c.pricePerKg, c.dyeingCostPerKg]));
    case 'weaving':
      return oldRi.weavingSizingCostPerKg !== newRi.weavingSizingCostPerKg;
    case 'firstVelour':
      return oldRi.firstVelourCharges !== newRi.firstVelourCharges;
    case 'secondVelour':
      return oldRi.secondVelourCharges !== newRi.secondVelourCharges;
    case 'transport':
      return oldRi.transportLocalPerKg !== newRi.transportLocalPerKg;
    case 'processing':
      return oldRi.processingChargeRatePerKg !== newRi.processingChargeRatePerKg || oldRi.washingCostPerKg !== newRi.washingCostPerKg;
    case 'freight':
      return oldRi.freightExportPerKg !== newRi.freightExportPerKg;
    case 'accessories':
      return JSON.stringify(oldRi.accessories) !== JSON.stringify(newRi.accessories);
    case 'exchangeRates':
      return JSON.stringify(oldRi.exchangeRates) !== JSON.stringify(newRi.exchangeRates);
    case 'yieldRejection':
      return (
        oldRi.weavingWastagePct !== newRi.weavingWastagePct ||
        oldRi.firstVelourLossPct !== newRi.firstVelourLossPct ||
        oldRi.secondVelourLossPct !== newRi.secondVelourLossPct ||
        oldRi.weightLossPct !== newRi.weightLossPct ||
        oldRi.washingLossPct !== newRi.washingLossPct ||
        oldRi.yarnDyeingProcessLossPct !== newRi.yarnDyeingProcessLossPct ||
        oldRi.rejectionPct !== newRi.rejectionPct ||
        oldRi.secondRejectionPct !== newRi.secondRejectionPct
      );
  }
}
// Merges a set of accepted component keys into a new ResolvedCostInputs: accepted keys take
// the fresh value, everything else stays at the old (stored) value - this is "apply just
// these components," the core of the apply-revised-costs route.
export function mergeResolvedInputs(oldRi: ResolvedCostInputs, newRi: ResolvedCostInputs, acceptedKeys: Set<string>): ResolvedCostInputs {
  const merged: ResolvedCostInputs = { ...oldRi };
  if (acceptedKeys.has('yarn')) merged.yarnComponents = newRi.yarnComponents;
  if (acceptedKeys.has('weaving')) merged.weavingSizingCostPerKg = newRi.weavingSizingCostPerKg;
  if (acceptedKeys.has('firstVelour')) merged.firstVelourCharges = newRi.firstVelourCharges;
  if (acceptedKeys.has('secondVelour')) merged.secondVelourCharges = newRi.secondVelourCharges;
  if (acceptedKeys.has('transport')) merged.transportLocalPerKg = newRi.transportLocalPerKg;
  if (acceptedKeys.has('processing')) {
    merged.processingChargeRatePerKg = newRi.processingChargeRatePerKg;
    merged.washingCostPerKg = newRi.washingCostPerKg;
  }
  if (acceptedKeys.has('freight')) merged.freightExportPerKg = newRi.freightExportPerKg;
  if (acceptedKeys.has('accessories')) merged.accessories = newRi.accessories;
  if (acceptedKeys.has('exchangeRates')) merged.exchangeRates = newRi.exchangeRates;
  if (acceptedKeys.has('yieldRejection')) {
    merged.weavingWastagePct = newRi.weavingWastagePct;
    merged.firstVelourLossPct = newRi.firstVelourLossPct;
    merged.secondVelourLossPct = newRi.secondVelourLossPct;
    merged.weightLossPct = newRi.weightLossPct;
    merged.washingLossPct = newRi.washingLossPct;
    merged.yarnDyeingProcessLossPct = newRi.yarnDyeingProcessLossPct;
    merged.rejectionPct = newRi.rejectionPct;
    merged.secondRejectionPct = newRi.secondRejectionPct;
  }
  return merged;
}
