import type { CostingBreakup } from './engine';
import type { ResolvedCostInputs } from './computeSet';

// "What if we bought the greige fabric instead of making it?" - a read-only what-if on a quote
// line that is made in-house (a MANUFACTURED product). The quoted price stays exactly as it is;
// only the cost changes, so the question answered is "what does my margin become?".
//
// The outside route is costed by the same engine as a "Traded - semi-finished" product
// (sourcing.ts): the purchased fabric replaces the yarn and the weaving (weaving wastage and
// weaving/sizing cost drop out, and so does the yarn-dyeing loss), while everything done to the
// fabric afterwards - velour, processing/washing, stitching, packing, accessories, transport,
// W.C./LC interest, freight - is exactly as for the in-house route.

export const GREIGE_SLOT = 'Greige fabric';
// What the "Material" column of a cost sheet shows for the bought line (there is no raw material).
export const GREIGE_MATERIAL_LABEL = 'Bought greige';

// The in-house inputs with the yarn recipe swapped for one purchased line. `greigePricePerKg` is the
// delivered price per kg of fabric; it already includes whatever the supplier did to it (for a
// yarn-dyed product that means the yarn was dyed before weaving), so no dyeing cost is added.
export function greigeVariantInputs(ri: ResolvedCostInputs, greigePricePerKg: number): ResolvedCostInputs {
  return {
    ...ri,
    yarnComponents: [{ slot: GREIGE_SLOT, rawMaterialId: 0, mixingPct: 100, pricePerKg: greigePricePerKg, dyeingCostPerKg: 0 }],
  };
}

// Where each rupee of cost sits, per kg of finished product, in the groups a merchant thinks in.
export interface CostLines {
  fabric: number; // in-house: yarn (+ yarn dyeing); outside: the greige purchase
  weaving: number; // weaving + sizing - zero when the greige is bought
  otherProcessing: number; // first/second velour + processing (or washing)
  transport: number;
  stitchingPackingAccessories: number;
  wcInterest: number;
  freight: number;
  lcInterest: number;
}
export function costLines(b: CostingBreakup): CostLines {
  return {
    fabric: b.yarnCostPerKg + b.dyeingCostPerKg,
    weaving: b.weavingSizingCostPerKg,
    otherProcessing: b.firstVelourChargesPerKg + b.processingChargesPerKg + b.secondVelourChargesPerKg,
    transport: b.transportLocalPerKg,
    stitchingPackingAccessories: b.stitchingPackingPerKg,
    wcInterest: b.wcInterestPerKg,
    freight: b.freightExportPerKg,
    lcInterest: b.lcInterestPerKg,
  };
}

// Everything per kg of finished product, INR, at a FIXED selling price.
export interface RouteFigures {
  lines: CostLines;
  cost: number; // subtotalBeforeMargin - all costs including interest and freight
  price: number; // the quoted price (identical on both routes)
  commission: number;
  margin: number; // price - cost - commission
  marginPct: number; // margin / price
  incentive: number; // DBK + ROSCTL on the selling price (same rupees on both routes)
  marginInclIncentive: number;
  marginInclIncentivePct: number;
}

// The engine prices as cost / (1 - (margin% + commission%)): margin AND commission are both
// percentages of the selling price. At a fixed price the margin is therefore what is left after cost
// and commission, whatever route made the cost.
export function figuresAtFixedPrice(breakup: CostingBreakup, quotedPricePerKg: number, commissionPct: number, incentivePct: number): RouteFigures {
  const cost = breakup.subtotalBeforeMargin;
  const commission = commissionPct * quotedPricePerKg;
  const margin = quotedPricePerKg - cost - commission;
  const incentive = incentivePct * quotedPricePerKg;
  return {
    lines: costLines(breakup),
    cost,
    price: quotedPricePerKg,
    commission,
    margin,
    marginPct: quotedPricePerKg > 0 ? margin / quotedPricePerKg : 0,
    incentive,
    marginInclIncentive: margin + incentive,
    marginInclIncentivePct: quotedPricePerKg > 0 ? (margin + incentive) / quotedPricePerKg : 0,
  };
}

// The greige price at which buying costs exactly what making costs. The total cost is a straight
// line in the greige price (everything downstream just scales it), so two evaluations of the
// engine pin it down: cost(g) = s1 + (g - g1) * (s2 - s1) / (g2 - g1). Returns null if the cost
// doesn't depend on the price (nothing to solve).
export function solveBreakEven(g1: number, s1: number, g2: number, s2: number, internalCost: number): number | null {
  const slope = (s2 - s1) / (g2 - g1);
  if (!Number.isFinite(slope) || Math.abs(slope) < 1e-12) return null;
  return g1 + (internalCost - s1) / slope;
}
