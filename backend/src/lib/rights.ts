import type { Role } from './auth';

// What a person may do. Every permission check in the app asks for one of these rights by name - never
// for a role. A role has the rights below (BUILT_IN) until an Admin changes them under "Users and rights";
// a person has their role's rights, except where the Admin has set something different for them. Only the
// differences are stored (RoleRight, UserRight), so a right added here later starts out as written here.
//
// Two things can't be changed there: an Admin always has every right, so nobody can be locked out, and
// "Users and rights" itself is for Admins only (see requireAdmin in middleware/auth.ts).

export type Action = 'view' | 'add' | 'edit' | 'delete';

interface Module {
  key: string;
  label: string;
  group: string;
  actions: readonly Action[];
  hint?: string;
}

const FULL = ['view', 'add', 'edit', 'delete'] as const;

export const MODULES = [
  { key: 'quotes', label: 'Quotes', group: 'Quoting', actions: FULL, hint: 'Edit and Delete cover their own quotes, until they are submitted. Team means the merchandisers who report to them.' },
  { key: 'proformas', label: 'Proforma invoices', group: 'Quoting', actions: FULL, hint: 'On the quotes they can work on. Delete means cancel.' },
  { key: 'templates', label: 'Quote templates', group: 'Quoting', actions: FULL },
  { key: 'reports', label: 'Reports', group: 'Quoting', actions: ['view'], hint: "Cover everybody's quotes. The ones on margins and costs also need See costs and margins." },
  { key: 'library', label: 'Product library', group: 'Library', actions: FULL, hint: 'Without Add or Edit, only published designs are shown.' },
  { key: 'catalogues', label: 'Catalogues', group: 'Library', actions: FULL },
  { key: 'rawMaterials', label: 'Raw materials', group: 'Masters', actions: FULL, hint: 'Entering and approving rates are special rights.' },
  { key: 'products', label: 'Products', group: 'Masters', actions: FULL },
  { key: 'customers', label: 'Customers', group: 'Masters', actions: FULL, hint: 'Margin, commission and interest are shown only with See costs and margins.' },
  { key: 'itemTypes', label: 'Item types', group: 'Masters', actions: FULL },
  { key: 'processingCharges', label: 'Processing charges', group: 'Masters', actions: FULL },
  { key: 'scenarioRules', label: 'Scenario rules', group: 'Masters', actions: FULL },
  { key: 'accessoryTypes', label: 'Accessory types', group: 'Masters', actions: FULL },
  { key: 'hsnCodes', label: 'HSN codes', group: 'Masters', actions: FULL },
  { key: 'exchangeRates', label: 'Exchange rates', group: 'Masters', actions: FULL },
  { key: 'generalSettings', label: 'General settings', group: 'Masters', actions: ['view', 'edit'] },
] as const satisfies readonly Module[];

export const SPECIAL = [
  { key: 'quotes.costs', label: 'See costs and margins', hint: 'Cost build-up, margin, commission and the detailed cost sheet' },
  { key: 'quotes.pricing', label: 'Change margins, terms and material prices', hint: 'On a quote, including buying greige' },
  { key: 'quotes.others', label: "Work on other people's quotes, at any stage", hint: 'Their Edit, Delete and Proforma ticks then cover every quote they can see, even after approval or locking' },
  { key: 'quotes.approve', label: 'Approve or reject quotes', hint: 'Every quote they can see, their own included' },
  { key: 'quotes.return', label: 'Send quotes back for correction', hint: "Someone who sees only their team's quotes can send back only those" },
  { key: 'quotes.lock', label: 'Lock and finalise (CVN)' },
  { key: 'quotes.assign', label: 'Assign quotes to someone else' },
  { key: 'rawMaterials.enterRates', label: 'Enter yarn rates', hint: 'Used in quotes once approved' },
  { key: 'rawMaterials.approveRates', label: 'Approve yarn rates' },
] as const satisfies readonly { key: string; label: string; hint?: string }[];

type ModuleRight = { [K in (typeof MODULES)[number] as K['key']]: `${K['key']}.${K['actions'][number]}` }[(typeof MODULES)[number]['key']];
export type Right = ModuleRight | (typeof SPECIAL)[number]['key'];

/** "yes" or "no" - but for viewing quotes, whose: their own, their team's as well, or everybody's. */
export const LEVELS = ['no', 'yes', 'own', 'team', 'all'] as const;
export type Level = (typeof LEVELS)[number];
export type Rights = Record<Right, Level>;
export type RightChanges = Partial<Record<Right, Level>>;

export const RIGHTS = [...MODULES.flatMap((m) => m.actions.map((a) => `${m.key}.${a}`)), ...SPECIAL.map((s) => s.key)] as Right[];
export const isRight = (name: string): name is Right => (RIGHTS as string[]).includes(name);
export const levelsOf = (right: Right): readonly Level[] => (right === 'quotes.view' ? ['no', 'own', 'team', 'all'] : ['no', 'yes']);

/** Rights that are no use, or make no sense, without another. */
export const NEEDS: Partial<Record<Right, Right[]>> = {
  ...Object.fromEntries(MODULES.flatMap((m) => m.actions.filter((a) => a !== 'view').map((a) => [`${m.key}.${a}`, [`${m.key}.view`]]))),
  'proformas.view': ['quotes.view'],
  'catalogues.view': ['library.view'], // a catalogue is made of library designs
  'quotes.pricing': ['quotes.view', 'quotes.costs'],
  'quotes.others': ['quotes.view'],
  'quotes.approve': ['quotes.view'],
  'quotes.return': ['quotes.view'],
  'quotes.lock': ['quotes.view'],
  'quotes.assign': ['quotes.view'],
  'rawMaterials.enterRates': ['rawMaterials.view'],
  'rawMaterials.approveRates': ['rawMaterials.view'],
};

const yes = (...rights: Right[]): RightChanges => Object.fromEntries(rights.map((r) => [r, 'yes']));
const everyRight: RightChanges = { ...yes(...RIGHTS), 'quotes.view': 'all' };
// Came with the rights grid, when nobody could do these yet: an Admin decides who else may.
const ADMIN_ONLY_AT_FIRST: Right[] = [
  'rawMaterials.delete',
  'products.delete',
  'customers.delete',
  'itemTypes.delete',
  'processingCharges.delete',
  'accessoryTypes.edit',
  'accessoryTypes.delete',
  'hsnCodes.delete',
  'exchangeRates.edit',
  'exchangeRates.delete',
];
const merchandising = yes('quotes.add', 'quotes.edit', 'proformas.view', 'proformas.add', 'proformas.edit', 'proformas.delete', 'templates.view', 'templates.add', 'templates.edit', 'templates.delete', 'library.view', 'catalogues.view', 'catalogues.add');

const BUILT_IN: Record<Role, RightChanges> = {
  MERCHANDISER: { ...merchandising, 'quotes.view': 'own' },
  SENIOR_MERCHANDISER: { ...merchandising, 'quotes.view': 'team', 'quotes.return': 'yes' },
  DESIGNER: yes('library.view', 'library.add'),
  PURCHASE: yes('rawMaterials.view', 'rawMaterials.enterRates'),
  SUPERVISOR: { ...everyRight, ...Object.fromEntries(ADMIN_ONLY_AT_FIRST.map((r) => [r, 'no'])) },
  FINANCE_MANAGER: { ...yes('proformas.view', 'quotes.costs', 'quotes.lock'), 'quotes.view': 'all' },
  ADMIN: everyRight,
};

/** Turns off what is of no use because something it needs is off. */
function settle(rights: Rights): Rights {
  for (let changed = true; changed; ) {
    changed = false;
    for (const right of RIGHTS) {
      if (rights[right] !== 'no' && NEEDS[right]?.some((n) => rights[n] === 'no')) {
        rights[right] = 'no';
        changed = true;
      }
    }
  }
  return rights;
}

/** What somebody with this role may do, given what the Admin changed for the role and for them. */
export function rightsFor(role: Role, forRole: RightChanges = {}, forPerson: RightChanges = {}): Rights {
  const none = Object.fromEntries(RIGHTS.map((r) => [r, 'no'])) as Rights;
  if (role === 'ADMIN') return { ...none, ...BUILT_IN.ADMIN };
  return settle({ ...none, ...BUILT_IN[role], ...forRole, ...forPerson });
}

export function can(user: { rights: Rights }, right: Right): boolean {
  return user.rights[right] !== 'no';
}

/** "Products: edit", "Approve or reject quotes" - for messages and the change log. */
export function rightLabel(right: Right): string {
  const special = SPECIAL.find((s) => s.key === right);
  if (special) return special.label;
  const [module, action] = right.split('.');
  return `${MODULES.find((m) => m.key === module)!.label}: ${action}`;
}
