import type { Router } from 'express';
import type { AuditEntityType } from './auditLog';
import { recordAuditLog } from './auditLog';
import { requireRight } from '../middleware/auth';
import type { Right } from './rights';

type MasterRow = Record<string, unknown> & { active: boolean };

interface Removable {
  /** The right to delete from this master; restoring needs it as well. */
  right: Right;
  entityType: AuditEntityType;
  label: (row: never) => string;
  find: (id: number) => Promise<MasterRow | null>;
  /** Is anything else made with it? Then it is only hidden, so that quotes, products and designs stay as they are. */
  inUse: (id: number, row: never) => Promise<boolean>;
  remove: (id: number) => Promise<unknown>;
  setActive: (id: number, active: boolean) => Promise<unknown>;
}

/** Does a `_count` of linked records find any? */
export const anyLinked = (row: { _count: Record<string, number> } | null) => Object.values(row?._count ?? {}).some((n) => n > 0);

/**
 * Adds DELETE /:id and POST /:id/restore to a master's router. Deleting removes a record nothing uses;
 * anything in use is hidden instead (active = false): lists stop offering it, and what was made with it
 * keeps working. A hidden one can be restored.
 */
export function addRemoval(router: Router, master: Removable) {
  router.delete('/:id', requireRight(master.right), async (req, res) => {
    const id = Number(req.params.id);
    const row = await master.find(id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const label = master.label(row as never);
    const changedById = req.user!.userId;

    if (await master.inUse(id, row as never)) {
      if (row.active) {
        await master.setActive(id, false);
        await recordAuditLog({ entityType: master.entityType, entityId: id, entityLabel: label, action: 'UPDATE', before: { active: true }, after: { active: false }, changedById });
      }
      return res.json({ hidden: true, message: `"${label}" is in use, so it was hidden instead of deleted. Whatever uses it stays as it is.` });
    }
    await master.remove(id);
    await recordAuditLog({ entityType: master.entityType, entityId: id, entityLabel: label, action: 'DELETE', before: row, after: null, changedById });
    res.json({ hidden: false, message: `"${label}" was deleted.` });
  });

  router.post('/:id/restore', requireRight(master.right), async (req, res) => {
    const id = Number(req.params.id);
    const row = await master.find(id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const label = master.label(row as never);
    if (!row.active) {
      await master.setActive(id, true);
      await recordAuditLog({ entityType: master.entityType, entityId: id, entityLabel: label, action: 'UPDATE', before: { active: false }, after: { active: true }, changedById: req.user!.userId });
    }
    res.json({ message: `"${label}" is back in the list.` });
  });
}
