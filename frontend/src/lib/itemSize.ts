/** How an item's size reads: "70 x 140 cm", or for a garment (which has no length or width, and is stored
 * as 0 x 0 with a fabric consumption) "2.4 sq.m fabric". */
export function itemSize(item: { widthCm: number; lengthCm: number; fabricConsumptionSqm?: number | null }): string {
  if (item.fabricConsumptionSqm) return `${item.fabricConsumptionSqm} sq.m fabric`;
  if (!item.widthCm && !item.lengthCm) return '-';
  return `${item.widthCm} x ${item.lengthCm} cm`;
}
