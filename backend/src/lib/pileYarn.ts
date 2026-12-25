interface YarnRow {
  slot: string;
  mixingPct: number;
  rawMaterial: { code: string; description: string | null };
}

/**
 * The Pile slot carries the towel's loop/terry yarn - the one yarn spec a customer cares about on a price
 * list. Shown by its Raw Material description ("16s Ring Spun Combed"), or its code when it has none. A
 * yarn-dyed product can split Pile over several shades; the one with the largest share stands for them all.
 */
export function pileYarnDescription(seg: { yarnComponents: YarnRow[] }): string {
  const pileRows = seg.yarnComponents.filter((c) => c.slot.trim().toLowerCase() === 'pile');
  if (pileRows.length === 0) return '';
  const pile = pileRows.reduce((a, b) => (b.mixingPct > a.mixingPct ? b : a));
  return pile.rawMaterial.description || pile.rawMaterial.code;
}
