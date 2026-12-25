import { describe, expect, it } from 'vitest';
import type { Role } from './auth';
import { can, levelsOf, NEEDS, rightLabel, RIGHTS, rightsFor, type Right } from './rights';

const ROLES: Role[] = ['MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER', 'PURCHASE', 'SUPERVISOR', 'FINANCE_MANAGER', 'ADMIN'];
const held = (role: Role) => RIGHTS.filter((r) => rightsFor(role)[r] !== 'no');

describe('rightsFor', () => {
  it('gives an Admin everything, and a Supervisor everything but deleting masters', () => {
    expect(held('ADMIN')).toEqual(RIGHTS);
    const missing = RIGHTS.filter((r) => !held('SUPERVISOR').includes(r));
    expect(missing).toEqual(['rawMaterials.delete', 'products.delete', 'customers.delete', 'itemTypes.delete', 'processingCharges.delete', 'accessoryTypes.edit', 'accessoryTypes.delete', 'hsnCodes.delete', 'exchangeRates.edit', 'exchangeRates.delete']);
    for (const role of ['SUPERVISOR', 'ADMIN'] as const) expect(rightsFor(role)['quotes.view']).toBe('all');
  });

  it('keeps the smaller roles to their own work', () => {
    expect(held('DESIGNER')).toEqual(['library.view', 'library.add']);
    expect(held('PURCHASE')).toEqual(['rawMaterials.view', 'rawMaterials.enterRates']);
    expect(held('FINANCE_MANAGER')).toEqual(['quotes.view', 'proformas.view', 'quotes.costs', 'quotes.lock']);
    expect(rightsFor('MERCHANDISER')['quotes.view']).toBe('own');
    expect(rightsFor('SENIOR_MERCHANDISER')['quotes.view']).toBe('team');
    expect(held('SENIOR_MERCHANDISER').filter((r) => !held('MERCHANDISER').includes(r))).toEqual(['quotes.return']);
  });

  it('starts every role with rights that hold together', () => {
    for (const role of ROLES) for (const r of held(role)) for (const n of NEEDS[r] ?? []) expect(held(role)).toContain(n);
    for (const role of ROLES) for (const r of RIGHTS) expect(levelsOf(r)).toContain(rightsFor(role)[r]);
  });

  it("puts the role's changes over the built-in rights, and the person's over the role's", () => {
    const role = { 'customers.view': 'yes', 'quotes.view': 'team' } as const;
    expect(rightsFor('MERCHANDISER', role)['customers.view']).toBe('yes');
    expect(rightsFor('MERCHANDISER', role, { 'customers.view': 'no', 'quotes.view': 'all' })).toMatchObject({ 'customers.view': 'no', 'quotes.view': 'all' });
  });

  it('turns off what needs a right that is off, however many steps away', () => {
    const r = rightsFor('SUPERVISOR', { 'quotes.view': 'no' });
    for (const right of ['quotes.edit', 'quotes.approve', 'quotes.pricing', 'proformas.view', 'proformas.add'] as Right[]) expect(can({ rights: r }, right)).toBe(false);
    expect(can({ rights: r }, 'products.edit')).toBe(true);
    expect(rightsFor('MERCHANDISER', {}, { 'quotes.pricing': 'yes' })['quotes.pricing']).toBe('no'); // costs not visible
    expect(rightsFor('MERCHANDISER', { 'library.view': 'no' })['catalogues.add']).toBe('no');
  });

  it('never takes anything from an Admin', () => {
    expect(rightsFor('ADMIN', { 'quotes.view': 'no' }, { 'products.edit': 'no' })).toEqual(rightsFor('ADMIN'));
  });

  it('names every right for people', () => {
    expect(rightLabel('products.edit')).toBe('Products: edit');
    expect(rightLabel('quotes.approve')).toBe('Approve or reject quotes');
    for (const r of RIGHTS) expect(rightLabel(r)).toMatch(/^[A-Z]/);
  });
});
