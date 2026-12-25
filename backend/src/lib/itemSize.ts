// How an item's size reads in lists and price sheets. A garment (bathrobe) has no length or width -
// it is stored as 0 x 0 with a fabric consumption instead - so "0x0" must never be shown.
export function itemSizeText(item: { widthCm: number; lengthCm: number; fabricConsumptionSqm?: number | null }, suffix = ''): string {
  if (item.fabricConsumptionSqm) return `${item.fabricConsumptionSqm} sq.m fabric`;
  if (!item.widthCm && !item.lengthCm) return '-';
  return `${item.widthCm}x${item.lengthCm}${suffix}`;
}
