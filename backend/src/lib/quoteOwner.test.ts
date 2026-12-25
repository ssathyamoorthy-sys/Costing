import { describe, expect, it } from 'vitest';
import { ownedBy, ownerIdOf, ownerOf } from './quoteOwner';

describe('quote owner', () => {
  it('is the creator until the quote is assigned', () => {
    expect(ownerIdOf({ createdById: 2, assignedToId: null })).toBe(2);
    expect(ownerOf({ createdBy: { name: 'Supervisor' }, assignedTo: null })).toEqual({ name: 'Supervisor' });
  });

  it('is the person assigned, not the creator, afterwards', () => {
    expect(ownerIdOf({ createdById: 2, assignedToId: 4 })).toBe(4);
    expect(ownerOf({ createdBy: { name: 'Supervisor' }, assignedTo: { name: 'Arun' } })).toEqual({ name: 'Arun' });
  });

  it('filters on the assignee first, and on the creator only when nobody is assigned', () => {
    expect(ownedBy([4, 8])).toEqual({ OR: [{ assignedToId: { in: [4, 8] } }, { assignedToId: null, createdById: { in: [4, 8] } }] });
  });
});
