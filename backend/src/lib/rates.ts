import { endOfDay, startOfDay } from './dates';
import { prisma } from './prisma';

export interface ResolvedRate {
  rateId: number;
  pricePerKg: number;
  isStale: boolean;
  validFrom: Date;
  validTo: Date | null;
}

export interface ApprovedRate {
  id: number;
  pricePerKg: number;
  validFrom: Date;
  validTo: Date | null;
  approvedAt: Date | null;
}

/**
 * Picks the rate that applies on `asOf`, out of a material's APPROVED rates.
 *
 * Validity is by whole days: a rate valid until the 25th still counts all through the 25th. The one
 * that started on the latest day wins; when a rate was replaced on the day it started, the one approved
 * last does.
 *
 * If nothing is valid on that day (a renewal is overdue), falls back to the last rate that had started,
 * flagged as stale - the business rule is to warn and carry on with the previous price rather than block
 * costing.
 */
export function pickRate(rates: ApprovedRate[], asOf: Date): ResolvedRate | null {
  const newestFirst = [...rates].sort(
    (a, b) =>
      startOfDay(b.validFrom).getTime() - startOfDay(a.validFrom).getTime() ||
      (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0) ||
      b.id - a.id,
  );
  const started = newestFirst.filter((r) => r.validFrom <= endOfDay(asOf));
  const current = started.find((r) => !r.validTo || r.validTo >= startOfDay(asOf));
  const rate = current ?? started[0] ?? newestFirst[newestFirst.length - 1];
  if (!rate) return null;
  return { rateId: rate.id, pricePerKg: rate.pricePerKg, isStale: !current, validFrom: rate.validFrom, validTo: rate.validTo };
}

/** The rate for a raw material as of the given date - see pickRate. Null when it has never had one approved. */
export async function resolveCurrentRate(rawMaterialId: number, asOf: Date = new Date()): Promise<ResolvedRate | null> {
  return pickRate(await prisma.rawMaterialRate.findMany({ where: { rawMaterialId, status: 'APPROVED' } }), asOf);
}
