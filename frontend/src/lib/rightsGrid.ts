import type { Action, Level, Right, Rights, Role } from '../types';

// What the "Rights" tab edits. A role starts from the rights built into the app, a person from those of
// their role; either way only what differs is kept (the server does the same, see backend/src/routes/rights.ts).

export interface GridModule {
  key: string;
  label: string;
  group: string;
  actions: Action[];
  hint?: string;
}
export interface RightsGridData {
  modules: GridModule[];
  special: { key: Right; label: string; hint?: string }[];
  /** Rights that are no use without others: { 'products.edit': ['products.view'] }. */
  needs: Partial<Record<Right, Right[]>>;
  roles: { role: Role; builtIn: Rights; rights: Rights }[];
  people: { id: number; name: string; role: Role; rights: Rights }[];
}
export type Changes = Partial<Record<Right, Level>>;

export const rightNames = (rights: Rights) => Object.keys(rights) as Right[];

/** What differs from where somebody starts. */
export function difference(from: Rights, to: Rights): Changes {
  return Object.fromEntries(rightNames(from).filter((r) => from[r] !== to[r]).map((r) => [r, to[r]]));
}

/** The rights that result, with those turned off that are no use because something they need is off. */
export function withChanges(from: Rights, changes: Changes, needs: RightsGridData['needs']): Rights {
  const rights = { ...from, ...changes };
  for (let again = true; again; ) {
    again = false;
    for (const right of rightNames(rights)) {
      if (rights[right] !== 'no' && needs[right]?.some((n) => rights[n] === 'no')) {
        rights[right] = 'no';
        again = true;
      }
    }
  }
  return rights;
}

/** Sets one right. Turning something on turns on what it needs; turning it off turns off what needs it. */
export function setRight(from: Rights, changes: Changes, needs: RightsGridData['needs'], right: Right, level: Level): Changes {
  const now = withChanges(from, changes, needs);
  const next = { ...now, [right]: level };
  const follow = (r: Right) => {
    for (const other of rightNames(from)) {
      if (next[r] === 'no' && next[other] !== 'no' && needs[other]?.includes(r)) next[other] = 'no';
      else if (next[r] !== 'no' && next[other] === 'no' && needs[r]?.includes(other)) next[other] = from[other] !== 'no' ? from[other] : other === 'quotes.view' ? 'own' : 'yes';
      else continue;
      follow(other);
    }
  };
  follow(right);
  return difference(from, next);
}
