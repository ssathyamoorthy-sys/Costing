import type { CostingInput } from './engine';

// Where a product comes from decides which stages of the cost chain actually happen. The
// purchased material for both traded types is bought per kg and entered as the product's
// "yarn recipe" (Raw Material Master), so the engine's yarn line becomes the purchase price
// line with no change to the engine itself - this only zeroes the stages that don't happen.
//
//   MANUFACTURED          yarn -> weave -> velour -> process -> stitch/pack -> commercial tail
//   TRADED_SEMI_FINISHED  bought material ---------> velour -> process -> stitch/pack -> tail
//   TRADED_FINISHED       bought packed goods -> transport -----------------------> tail
//
// Rejection % stays on for both traded types: through the engine's BOM multiplier it grosses
// the purchase price (and transport) up by 1 / (1 - rejection%), i.e. buying enough to cover
// the pieces that get rejected. The commercial tail - WC/LC interest, export freight, margin,
// commission, FX - always applies.
export const SOURCING_TYPES = ['MANUFACTURED', 'TRADED_SEMI_FINISHED', 'TRADED_FINISHED'] as const;
export type SourcingType = (typeof SOURCING_TYPES)[number];

// Bought already woven - no weaving, and no in-house yarn dyeing ahead of it.
const SEMI_FINISHED_ZEROED = {
  weavingWastagePct: 0,
  weavingSizingCostPerKg: 0,
  yarnDyeingProcessLossPct: 0,
};

// Bought packed and resold as-is: only purchase price + transport, grossed up for rejection.
const FINISHED_ZEROED = {
  ...SEMI_FINISHED_ZEROED,
  colorMethod: 'PIECE_DYED' as const,
  firstVelourCharges: 0,
  firstVelourLossPct: 0,
  secondVelourCharges: 0,
  secondVelourLossPct: 0,
  processingChargeRatePerKg: 0,
  weightLossPct: 0,
  washingCostPerKg: 0,
  washingLossPct: 0,
  stitchingCostPerKg: 0,
  stitchingCostPerPiece: 0,
  packingCostPerKg: 0,
  secondRejectionPct: 0,
};

/** Scalar cost inputs this sourcing type forces to zero. Field names match both the engine's
 *  CostingInput and the formula workbook's ItemSheetContext, so both apply the same list. */
export function sourcingOverrides(sourcingType: string | null | undefined): Partial<typeof FINISHED_ZEROED> {
  if (sourcingType === 'TRADED_FINISHED') return FINISHED_ZEROED;
  if (sourcingType === 'TRADED_SEMI_FINISHED') return SEMI_FINISHED_ZEROED;
  return {};
}

/** Bought finished goods also carry no per-piece accessories/packaging and no per-slot
 *  dyeing cost - the two inputs shaped differently in the engine and the workbook. */
export function isBoughtFinished(sourcingType: string | null | undefined): boolean {
  return sourcingType === 'TRADED_FINISHED';
}

export function applySourcing(sourcingType: string | null | undefined, input: CostingInput): CostingInput {
  if (sourcingType !== 'TRADED_SEMI_FINISHED' && sourcingType !== 'TRADED_FINISHED') return input;
  const out: CostingInput = { ...input, ...sourcingOverrides(sourcingType) };
  if (isBoughtFinished(sourcingType)) {
    out.accessories = [];
    out.yarnComponents = input.yarnComponents.map((c) => ({ ...c, dyeingCostPerKg: 0 }));
  }
  return out;
}

/**
 * The sourcing a Set's segment is actually costed with. A MANUFACTURED product whose segment has a
 * greige purchase price set ("buy the greige instead", quotes.ts) is costed as TRADED_SEMI_FINISHED:
 * the bought fabric replaces yarn + weaving, everything after it is unchanged. A product that is
 * already bought in keeps its own sourcing - there is no weaving left to replace.
 */
export function effectiveSourcingType(productSourcing: string | null | undefined, greigePricePerKg: number | null | undefined): string {
  const base = productSourcing ?? 'MANUFACTURED';
  return base === 'MANUFACTURED' && greigePricePerKg != null ? 'TRADED_SEMI_FINISHED' : base;
}
