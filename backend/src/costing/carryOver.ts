// Editing a Set replaces its segments and items with new rows. Anything a Supervisor had set on the
// old rows - a yarn price override, a process cost read back from an edited cost sheet - is not part of
// the edit form, so it has to be moved across deliberately or it would vanish on the next save.
// Pure matching logic, kept away from the database so it can be tested on its own.

/** The segment on file that a new segment at `index` continues: same position and product first
 * (so two segments of one product keep their own values), otherwise the first with that product. */
export function matchSegment<T extends { productId: number }>(existing: T[], index: number, productId: number): T | undefined {
  const samePlace = existing[index];
  return samePlace?.productId === productId ? samePlace : existing.find((s) => s.productId === productId);
}

export interface ItemOnFile {
  itemTypeId: number;
  stitchingCostPerKgOverride: number | null;
  stitchingCostPerPieceOverride: number | null;
  packingCostPerKgOverride: number | null;
  accessoryOverrides: { accessoryTypeId: number; costPerPiece: number }[];
}

/** Copies the overrides of each matching item on file onto the new items. An item matches by position and
 * item type, otherwise the first item of that type that no other new item has taken. Values the edit
 * itself sent (accessoryOverrides) win. */
export function carryItemOverrides<I extends { itemTypeId: number; accessoryOverrides?: { accessoryTypeId: number; costPerPiece: number }[] }>(items: I[], onFile: ItemOnFile[]) {
  const taken = new Set<number>();
  const match: (number | undefined)[] = items.map((item, i) => {
    if (onFile[i]?.itemTypeId !== item.itemTypeId) return undefined;
    taken.add(i);
    return i;
  });
  items.forEach((item, i) => {
    if (match[i] !== undefined) return;
    const found = onFile.findIndex((o, oi) => !taken.has(oi) && o.itemTypeId === item.itemTypeId);
    if (found < 0) return;
    taken.add(found);
    match[i] = found;
  });
  return items.map((item, i) => {
    const old = match[i] === undefined ? undefined : onFile[match[i]!];
    return {
      ...item,
      stitchingCostPerKgOverride: old?.stitchingCostPerKgOverride ?? null,
      stitchingCostPerPieceOverride: old?.stitchingCostPerPieceOverride ?? null,
      packingCostPerKgOverride: old?.packingCostPerKgOverride ?? null,
      accessoryOverrides: item.accessoryOverrides ?? old?.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })) ?? [],
    };
  });
}
