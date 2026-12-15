import { describe, expect, it } from 'vitest';
import { computeCosting, type CostingInput } from './engine';
import { applySourcing } from './sourcing';
import { figuresAtFixedPrice, greigeVariantInputs, solveBreakEven, costLines } from './greigeScenario';
import type { ResolvedCostInputs } from './computeSet';

// The real Magnus product ('pool towel' in the Magnus workbook): the engine reproduces that sheet
// to the last digit (cost 502.776479496833 / kg, price 577.9039994216472 / kg), so these tests run
// on a product whose numbers are known independently of this code.
const YOURS: CostingInput = {
  weavingWastagePct: 0.025, weavingSizingCostPerKg: 45, firstVelourCharges: 0, firstVelourLossPct: 0, secondVelourCharges: 0, secondVelourLossPct: 0,
  transportLocalPerKg: 3, rejectionPct: 0.03,
  yarnComponents: [{ slot: 'Ground', mixingPct: 18.5, pricePerKg: 260 }, { slot: 'Pile', mixingPct: 59.8, pricePerKg: 260 }, { slot: 'Weft', mixingPct: 21.7, pricePerKg: 215 }],
  processingChargeRatePerKg: 45, weightLossPct: 0.1, stitchingCostPerKg: 35, packingCostPerKg: 10,
  accessories: [{ name: 'Wash care', costPerPiece: 1.5 }, { name: 'Embroidery', costPerPiece: 25 }],
  freightExportPerKg: 13, wcInterestPct: 0.01, lcInterestPct: 0.02, marginPct: 0.13, commissionPct: 0,
  lengthCm: 235.9, widthCm: 78.74, gsm: 525, qtyPcs: 8000, exchangeRates: { INR: 1, USD: 94 },
};
const RI: ResolvedCostInputs = {
  yarnComponents: YOURS.yarnComponents.map((c) => ({ slot: c.slot, rawMaterialId: 1, mixingPct: c.mixingPct, pricePerKg: c.pricePerKg, dyeingCostPerKg: 0 })),
  weavingSizingCostPerKg: 45, firstVelourCharges: 0, firstVelourLossPct: 0, secondVelourCharges: 0, secondVelourLossPct: 0, transportLocalPerKg: 3,
  processingChargeRatePerKg: 45, washingCostPerKg: 0, weavingWastagePct: 0.025, weightLossPct: 0.1, washingLossPct: 0, yarnDyeingProcessLossPct: 0,
  rejectionPct: 0.03, secondRejectionPct: 0, freightExportPerKg: 13, accessories: YOURS.accessories, exchangeRates: YOURS.exchangeRates,
};
// the outside route exactly as the app computes it: purchased fabric through the semi-finished sourcing rules
const outside = (g: number) => computeCosting(applySourcing('TRADED_SEMI_FINISHED', { ...YOURS, yarnComponents: greigeVariantInputs(RI, g).yarnComponents }));
const inside = () => computeCosting(YOURS);

describe('greige scenario - the in-house baseline is the workbook', () => {
  it('reproduces cost and price from the Magnus sheet', () => {
    const b = inside();
    expect(b.subtotalBeforeMargin).toBeCloseTo(502.776479496833, 6);
    expect(b.finalPricePerKgInr).toBeCloseTo(577.9039994216472, 6);
  });
  it('at the quoted price the in-house margin is exactly the 13% the price was built from', () => {
    const b = inside();
    const f = figuresAtFixedPrice(b, b.finalPricePerKgInr, 0, 0);
    expect(f.marginPct).toBeCloseTo(0.13, 12);
    expect(f.margin).toBeCloseTo(b.finalPricePerKgInr - b.subtotalBeforeMargin, 9);
  });
  it('commission is a percentage of the price, so a margin of m% still comes out at m%', () => {
    const b = computeCosting({ ...YOURS, marginPct: 0.1, commissionPct: 0.03 });
    const f = figuresAtFixedPrice(b, b.finalPricePerKgInr, 0.03, 0);
    expect(f.marginPct).toBeCloseTo(0.1, 12);
    expect(f.commission).toBeCloseTo(0.03 * b.finalPricePerKgInr, 9);
  });
});

describe('greige scenario - buying the greige', () => {
  it('drops the weaving and replaces yarn with the purchase; everything after is unchanged', () => {
    const a = inside();
    const o = outside(300);
    expect(o.weavingSizingCostPerKg).toBe(0);
    expect(o.processingChargesPerKg).toBeCloseTo(a.processingChargesPerKg, 9);
    expect(o.stitchingPackingPerKg).toBeCloseTo(a.stitchingPackingPerKg, 9);
    expect(o.transportLocalPerKg).toBeCloseTo(a.transportLocalPerKg, 9);
    // greige needed per finished kg = 1/((1-10%)(1-3%)) = 1.14548 (the in-house sheet's G9)
    expect(o.yarnCostPerKg).toBeCloseTo(300 / (0.9 * 0.97), 9);
  });
  it('matches a hand calculation of the whole outside chain at a given price', () => {
    const g = 280;
    const a = inside();
    const purchase = g / (0.9 * 0.97);
    const kept = a.subtotalAfterStitching - a.yarnCostPerKg - a.weavingSizingCostPerKg; // processing + transport + stitching/packing/accessories
    const base = purchase + kept;
    const expected = ((base / (1 - 0.01)) + 13) / (1 - 0.02); // W.C. gross-up, + freight, LC gross-up
    expect(outside(g).subtotalBeforeMargin).toBeCloseTo(expected, 9);
  });
  it('break-even greige price = what it costs to make a kg of greige in-house', () => {
    const a = inside();
    const g1 = 100, g2 = 200;
    const be = solveBreakEven(g1, outside(g1).subtotalBeforeMargin, g2, outside(g2).subtotalBeforeMargin, a.subtotalBeforeMargin)!;
    const greigeKgPerFinishedKg = 1 / (0.9 * 0.97);
    expect(be).toBeCloseTo((a.yarnCostPerKg + a.weavingSizingCostPerKg) / greigeKgPerFinishedKg, 6); // (293.99 + 51.55) / 1.14548 = 301.65
    expect(be).toBeCloseTo(301.6513, 3);
    // at exactly that price the two routes cost the same
    expect(outside(be).subtotalBeforeMargin).toBeCloseTo(a.subtotalBeforeMargin, 9);
  });
  it('margin rises as the greige gets cheaper and falls as it gets dearer, one rupee at a time', () => {
    const a = inside();
    const price = a.finalPricePerKgInr;
    const m = (g: number) => figuresAtFixedPrice(outside(g), price, 0, 0).marginPct;
    expect(m(250)).toBeGreaterThan(m(280));
    expect(m(280)).toBeGreaterThan(m(301.65128205));
    expect(m(301.65128205)).toBeGreaterThan(m(340));
    expect(m(301.65128205)).toBeCloseTo(0.13, 9); // break-even => exactly the same 13% as making it
    // each extra rupee on the greige costs bom' / ((1-WC)(1-LC)) rupees per finished kg
    const slope = (outside(301).subtotalBeforeMargin - outside(300).subtotalBeforeMargin);
    expect(slope).toBeCloseTo((1 / (0.9 * 0.97)) / (0.99 * 0.98), 9);
  });
  it('a yarn-dyed product buys finished-dye woven fabric: no dyeing cost is added on top', () => {
    const ri: ResolvedCostInputs = { ...RI, yarnComponents: [{ slot: 'Pile', rawMaterialId: 1, mixingPct: 100, pricePerKg: 200, dyeingCostPerKg: 60 }] };
    const v = greigeVariantInputs(ri, 350);
    expect(v.yarnComponents).toHaveLength(1);
    expect(v.yarnComponents[0]).toMatchObject({ mixingPct: 100, pricePerKg: 350, dyeingCostPerKg: 0 });
  });
  it('cost lines add back up to the total cost', () => {
    for (const b of [inside(), outside(290)]) {
      const l = costLines(b);
      const sum = Object.values(l).reduce((s, x) => s + x, 0);
      expect(sum).toBeCloseTo(b.subtotalBeforeMargin, 9);
    }
  });
  it('solveBreakEven gives up when the cost does not depend on the price', () => {
    expect(solveBreakEven(100, 500, 200, 500, 500)).toBeNull();
  });
});
