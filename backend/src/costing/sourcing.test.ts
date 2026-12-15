import { describe, expect, it } from 'vitest';
import { computeCosting, type CostingInput } from './engine';
import { applySourcing, effectiveSourcingType } from './sourcing';

// Every manufacturing stage deliberately non-zero, so a test passing proves the sourcing type
// switched the stage off rather than the fixture just happening to leave it at zero.
const base: CostingInput = {
  weavingWastagePct: 0.025,
  weavingSizingCostPerKg: 45,
  firstVelourCharges: 7,
  firstVelourLossPct: 0.02,
  secondVelourCharges: 6,
  secondVelourLossPct: 0.015,
  weightLossPct: 0.08,
  transportLocalPerKg: 3,
  rejectionPct: 0.03,
  secondRejectionPct: 0.02,
  yarnComponents: [{ slot: 'Purchased', mixingPct: 100, pricePerKg: 500, dyeingCostPerKg: 40 }],
  processingChargeRatePerKg: 50,
  yarnDyeingProcessLossPct: 0.05,
  washingCostPerKg: 12,
  washingLossPct: 0.04,
  stitchingCostPerKg: 15,
  stitchingCostPerPiece: 20,
  packingCostPerKg: 10,
  accessories: [{ name: 'Wash Care', costPerPiece: 1 }],
  freightExportPerKg: 13,
  wcInterestPct: 0.01,
  lcInterestPct: 0.01,
  marginPct: 0.1,
  commissionPct: 0.03,
  lengthCm: 70,
  widthCm: 140,
  gsm: 550,
  qtyPcs: 1,
  exchangeRates: { INR: 1, GBP: 110 },
};

describe('applySourcing', () => {
  it('leaves a manufactured product exactly as before', () => {
    expect(applySourcing('MANUFACTURED', base)).toBe(base);
    expect(applySourcing(undefined, base)).toBe(base);
    expect(computeCosting(applySourcing('MANUFACTURED', base))).toEqual(computeCosting(base));
  });

  describe('TRADED_FINISHED', () => {
    const result = computeCosting(applySourcing('TRADED_FINISHED', base));
    const { transportLocalPerKg: T, rejectionPct: r, freightExportPerKg: F, wcInterestPct: wc, lcInterestPct: lc, marginPct: m, commissionPct: c } = base;
    const P = 500;

    it('prices as (purchase + transport) grossed up for rejection, then the commercial tail', () => {
      const expected = ((P + T) / (1 - r) / (1 - wc) + F) / (1 - lc) / (1 - (m + c));
      expect(result.finalPricePerKgInr).toBeCloseTo(expected, 9);
      expect(result.ratePerKg.GBP).toBeCloseTo(expected / 110, 9);
    });

    it('grosses the purchase price up by 1 / (1 - rejection) and nothing else', () => {
      expect(result.bomMultiplier).toBeCloseTo(1 / (1 - r), 12);
      expect(result.yarnCostPerKg).toBeCloseTo(P / (1 - r), 9);
    });

    it('drops weaving, velour, dyeing, processing, stitching, packing and accessories', () => {
      expect(result.dyeingCostPerKg).toBe(0);
      expect(result.weavingSizingCostPerKg).toBe(0);
      expect(result.firstVelourChargesPerKg).toBe(0);
      expect(result.processingChargesPerKg).toBe(0);
      expect(result.secondVelourChargesPerKg).toBe(0);
      expect(result.accessoriesPerKg).toBe(0);
      expect(result.stitchingPackingPerKg).toBe(0);
    });

    it('treats a yarn-dyed input the same way - no dyeing, no washing, no dyeing loss', () => {
      const yarnDyed = computeCosting(applySourcing('TRADED_FINISHED', { ...base, colorMethod: 'YARN_DYED' }));
      expect(yarnDyed.finalPricePerKgInr).toBeCloseTo(result.finalPricePerKgInr, 9);
    });

    it('keeps the piece price tied to the piece weight', () => {
      expect(result.ratePerPiece.INR).toBeCloseTo((result.ratePerKg.INR * result.pieceWeightGrams) / 1000, 9);
    });
  });

  describe('TRADED_SEMI_FINISHED', () => {
    const result = computeCosting(applySourcing('TRADED_SEMI_FINISHED', base));

    it('drops only weaving (and in-house yarn dyeing loss)', () => {
      const handZeroed = computeCosting({ ...base, weavingWastagePct: 0, weavingSizingCostPerKg: 0, yarnDyeingProcessLossPct: 0 });
      expect(result).toEqual(handZeroed);
      expect(result.weavingSizingCostPerKg).toBe(0);
    });

    it('still runs velour, processing, stitching, packing and accessories', () => {
      expect(result.firstVelourChargesPerKg).toBeGreaterThan(0);
      expect(result.processingChargesPerKg).toBeGreaterThan(0);
      expect(result.secondVelourChargesPerKg).toBeGreaterThan(0);
      expect(result.stitchingPackingPerKg).toBeGreaterThan(0);
      expect(result.accessoriesPerKg).toBeGreaterThan(0);
    });

    it('buys enough material to cover every remaining loss stage, but not weaving wastage', () => {
      const expectedBom = 1 / ((1 - 0.02) * (1 - 0.08) * (1 - 0.015) * (1 - 0.03));
      expect(result.bomMultiplier).toBeCloseTo(expectedBom, 12);
    });
  });
});

describe('effectiveSourcingType', () => {
  it('costs an in-house product as bought semi-finished fabric once a greige price is set', () => {
    expect(effectiveSourcingType('MANUFACTURED', 359)).toBe('TRADED_SEMI_FINISHED');
    expect(effectiveSourcingType(undefined, 359)).toBe('TRADED_SEMI_FINISHED');
  });
  it('leaves an in-house product alone when no greige price is set', () => {
    expect(effectiveSourcingType('MANUFACTURED', null)).toBe('MANUFACTURED');
    expect(effectiveSourcingType('MANUFACTURED', undefined)).toBe('MANUFACTURED');
  });
  it('never changes a product that is already bought in', () => {
    expect(effectiveSourcingType('TRADED_SEMI_FINISHED', 359)).toBe('TRADED_SEMI_FINISHED');
    expect(effectiveSourcingType('TRADED_FINISHED', 359)).toBe('TRADED_FINISHED');
  });
});
