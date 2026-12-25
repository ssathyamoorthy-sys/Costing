import { Fragment, useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Customer, QuoteTemplate, QuoteTemplateGroup, QuoteTemplateGroupSummary, QuoteTemplateSummary } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { date } from '../lib/format';
import { itemSize } from '../lib/itemSize';
import { Field } from '../components/Field';
import { offered } from '../lib/offered';


export function TemplatesPage() {
  const can = useCan();
  const canEdit = can('templates.edit');
  const canDelete = can('templates.delete');
  const hasActions = canEdit || canDelete;

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState<number | ''>('');
  const [templates, setTemplates] = useState<QuoteTemplateSummary[]>([]);
  const [groups, setGroups] = useState<QuoteTemplateGroupSummary[]>([]);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const saving = useAction();
  const [error, setError] = useState<string | null>(null);

  const [renaming, setRenaming] = useState<{ kind: 'template' | 'group'; id: number } | null>(null);
  const [renameInput, setRenameInput] = useState('');

  const [expanded, setExpanded] = useState<{ kind: 'template' | 'group'; id: number } | null>(null);
  const [expandedTemplate, setExpandedTemplate] = useState<QuoteTemplate | null>(null);
  const [expandedGroup, setExpandedGroup] = useState<QuoteTemplateGroup | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ message: string; onConfirm: () => void } | null>(null);

  useEffect(() => {
    api
      .get<Customer[]>('/customers')
      .then(setCustomers)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  function load() {
    if (!customerId) return;
    let current = true; // a slow answer for a customer no longer chosen must not replace the new one's list
    Promise.all([
      api.get<QuoteTemplateSummary[]>(`/quote-templates?customerId=${customerId}&standaloneOnly=true`),
      api.get<QuoteTemplateGroupSummary[]>(`/quote-template-groups?customerId=${customerId}`),
    ])
      .then(([t, g]) => {
        if (!current) return;
        setTemplates(t);
        setGroups(g);
        setLoadedFor(customerId);
      })
      .catch((e) => current && setError(errorMessage(e)));
    return () => {
      current = false;
    };
  }
  useEffect(() => {
    setError(null);
    setExpanded(null);
    setRenaming(null);
    return load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  const sortableTemplates = useSortableTable(templates, {
    name: (t) => t.name,
    color: (t) => t.color,
    articleRef: (t) => t.articleRef ?? '',
    qtySets: (t) => t.qtySets,
    createdBy: (t) => t.createdBy?.name ?? '',
    createdAt: (t) => t.createdAt,
  });
  const sortableGroups = useSortableTable(groups, {
    name: (g) => g.name,
    setCount: (g) => g.setCount,
    createdBy: (g) => g.createdBy?.name ?? '',
    createdAt: (g) => g.createdAt,
  });

  function startRename(kind: 'template' | 'group', id: number, currentName: string) {
    setRenaming({ kind, id });
    setRenameInput(currentName);
  }

  async function saveRename() {
    if (!renaming || !renameInput.trim()) return;
    setError(null);
    try {
      const path = renaming.kind === 'template' ? `/quote-templates/${renaming.id}` : `/quote-template-groups/${renaming.id}`;
      await api.put(path, { name: renameInput.trim() });
      setRenaming(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function deleteTemplate(id: number, name: string) {
    setConfirmDelete({ message: `Delete template "${name}"? This cannot be undone.`, onConfirm: () => doDeleteTemplate(id) });
  }
  async function doDeleteTemplate(id: number) {
    try {
      await api.del(`/quote-templates/${id}`);
      if (expanded?.kind === 'template' && expanded.id === id) setExpanded(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function deleteGroup(id: number, name: string) {
    setConfirmDelete({ message: `Delete recipe "${name}" and all its sets? This cannot be undone.`, onConfirm: () => doDeleteGroup(id) });
  }
  async function doDeleteGroup(id: number) {
    try {
      await api.del(`/quote-template-groups/${id}`);
      if (expanded?.kind === 'group' && expanded.id === id) setExpanded(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function toggleExpandTemplate(id: number) {
    if (expanded?.kind === 'template' && expanded.id === id) {
      setExpanded(null);
      return;
    }
    saving.run(async () => {
      setExpandedTemplate(await api.get<QuoteTemplate>(`/quote-templates/${id}`));
      setExpanded({ kind: 'template', id });
    });
  }

  function toggleExpandGroup(id: number) {
    if (expanded?.kind === 'group' && expanded.id === id) {
      setExpanded(null);
      return;
    }
    saving.run(async () => {
      setExpandedGroup(await api.get<QuoteTemplateGroup>(`/quote-template-groups/${id}`));
      setExpanded({ kind: 'group', id });
    });
  }

  function templateContents(t: QuoteTemplate) {
    return (
      <div className="template-contents">
        {t.segments.map((seg, i) => (
          <div key={i} style={{ marginBottom: 10 }}>
            <strong style={{ fontSize: 13 }}>
              {seg.product?.code}
              {seg.product?.name ? `, ${seg.product.name}` : ''}
            </strong>
            <div className="muted" style={{ fontSize: 12, margin: '4px 0' }}>
              Yarn: {seg.yarnComponents.map((y) => `${y.slot} ${y.mixingPct}%`).join(', ')}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Size</th>
                  <th className="right">GSM</th>
                  <th className="right">Pieces per set</th>
                </tr>
              </thead>
              <tbody>
                {seg.items.map((item, ii) => (
                  <tr key={ii}>
                    <td>{item.itemType?.name}</td>
                    <td>{itemSize(item)}</td>
                    <td className="right mono">{item.gsm}</td>
                    <td className="right mono">{item.qtyPerSet}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Quote templates</h2>
      </div>
      {(error ?? saving.error) && <Alert type="error">{error ?? saving.error}</Alert>}
      <p className="muted" style={{ marginTop: 0 }}>
        Sets saved from earlier quotes, kept for each customer. Rename or delete them here. To change what is in one, set it up on a quote and use "Save
        as template" with the same name.
      </p>

      <div className="filters">
        <Field style={{ width: 320 }}>
          <label>Customer</label>
          <SearchableSelect<number> value={customerId} onChange={setCustomerId} options={offered(customers, customerId).map((c) => ({ value: c.id, label: c.name }))} placeholder="Choose a customer" />
        </Field>
      </div>

      {customerId && loadedFor !== customerId && !error && <p className="muted">Loading...</p>}
      {customerId && loadedFor === customerId && (
        <>
          <div className="panel">
            <h3>One set</h3>
            <table>
              <thead>
                <tr>
                  <SortableTh label="Name" sortKey="name" activeKey={sortableTemplates.sortKey} dir={sortableTemplates.sortDir} onSort={sortableTemplates.toggleSort} />
                  <SortableTh label="Colour" sortKey="color" activeKey={sortableTemplates.sortKey} dir={sortableTemplates.sortDir} onSort={sortableTemplates.toggleSort} />
                  <SortableTh
                    label="Article ref."
                    sortKey="articleRef"
                    activeKey={sortableTemplates.sortKey}
                    dir={sortableTemplates.sortDir}
                    onSort={sortableTemplates.toggleSort}
                  />
                  <SortableTh
                    label="Sets"
                    sortKey="qtySets"
                    activeKey={sortableTemplates.sortKey}
                    dir={sortableTemplates.sortDir}
                    onSort={sortableTemplates.toggleSort}
                    className="right"
                  />
                  <SortableTh
                    label="Created by"
                    sortKey="createdBy"
                    activeKey={sortableTemplates.sortKey}
                    dir={sortableTemplates.sortDir}
                    onSort={sortableTemplates.toggleSort}
                  />
                  <SortableTh
                    label="Created"
                    sortKey="createdAt"
                    activeKey={sortableTemplates.sortKey}
                    dir={sortableTemplates.sortDir}
                    onSort={sortableTemplates.toggleSort}
                  />
                  {hasActions && <th />}
                </tr>
              </thead>
              <tbody>
                {sortableTemplates.sorted.map((t) => (
                  <Fragment key={t.id}>
                    <tr>
                      <td>
                        {renaming?.kind === 'template' && renaming.id === t.id ? (
                          <div className="tag-row">
                            <input value={renameInput} onChange={(e) => setRenameInput(e.target.value)} style={{ width: 200 }} />
                            <button className="btn small primary" onClick={saveRename}>
                              Save
                            </button>
                            <button className="btn small" onClick={() => setRenaming(null)}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button className="btn small" onClick={() => toggleExpandTemplate(t.id)}>
                            {expanded?.kind === 'template' && expanded.id === t.id ? 'Hide' : 'View'}
                          </button>
                        )}{' '}
                        {!(renaming?.kind === 'template' && renaming.id === t.id) && t.name}
                      </td>
                      <td className="muted">{t.color}</td>
                      <td className="muted">{t.articleRef}</td>
                      <td className="right mono">{t.qtySets}</td>
                      <td className="muted">{t.createdBy?.name}</td>
                      <td className="muted">{date(t.createdAt)}</td>
                      {hasActions && (
                        <td className="right">
                          <div className="row-actions">
                            {canEdit && (
                              <button className="btn small" onClick={() => startRename('template', t.id, t.name)}>
                                Rename
                              </button>
                            )}
                            {canDelete && (
                              <button className="btn small danger-ghost" onClick={() => deleteTemplate(t.id, t.name)}>
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    {expanded?.kind === 'template' && expanded.id === t.id && expandedTemplate && (
                      <tr>
                        <td colSpan={hasActions ? 7 : 6}>{templateContents(expandedTemplate)}</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {templates.length === 0 && (
                  <tr>
                    <td colSpan={hasActions ? 7 : 6} className="empty">
                      None saved for this customer yet. Use "Save as template" on a set in a quote.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="panel">
            <h3>Whole quotes</h3>
            <table>
              <thead>
                <tr>
                  <SortableTh label="Name" sortKey="name" activeKey={sortableGroups.sortKey} dir={sortableGroups.sortDir} onSort={sortableGroups.toggleSort} />
                  <SortableTh
                    label="Sets"
                    sortKey="setCount"
                    activeKey={sortableGroups.sortKey}
                    dir={sortableGroups.sortDir}
                    onSort={sortableGroups.toggleSort}
                    className="right"
                  />
                  <SortableTh
                    label="Created by"
                    sortKey="createdBy"
                    activeKey={sortableGroups.sortKey}
                    dir={sortableGroups.sortDir}
                    onSort={sortableGroups.toggleSort}
                  />
                  <SortableTh
                    label="Created"
                    sortKey="createdAt"
                    activeKey={sortableGroups.sortKey}
                    dir={sortableGroups.sortDir}
                    onSort={sortableGroups.toggleSort}
                  />
                  {hasActions && <th />}
                </tr>
              </thead>
              <tbody>
                {sortableGroups.sorted.map((g) => (
                  <Fragment key={g.id}>
                    <tr>
                      <td>
                        {renaming?.kind === 'group' && renaming.id === g.id ? (
                          <div className="tag-row">
                            <input value={renameInput} onChange={(e) => setRenameInput(e.target.value)} style={{ width: 200 }} />
                            <button className="btn small primary" onClick={saveRename}>
                              Save
                            </button>
                            <button className="btn small" onClick={() => setRenaming(null)}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button className="btn small" onClick={() => toggleExpandGroup(g.id)}>
                            {expanded?.kind === 'group' && expanded.id === g.id ? 'Hide' : 'View'}
                          </button>
                        )}{' '}
                        {!(renaming?.kind === 'group' && renaming.id === g.id) && g.name}
                      </td>
                      <td className="right mono">{g.setCount}</td>
                      <td className="muted">{g.createdBy?.name}</td>
                      <td className="muted">{date(g.createdAt)}</td>
                      {hasActions && (
                        <td className="right">
                          <div className="row-actions">
                            {canEdit && (
                              <button className="btn small" onClick={() => startRename('group', g.id, g.name)}>
                                Rename
                              </button>
                            )}
                            {canDelete && (
                              <button className="btn small danger-ghost" onClick={() => deleteGroup(g.id, g.name)}>
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    {expanded?.kind === 'group' && expanded.id === g.id && expandedGroup && (
                      <tr>
                        <td colSpan={hasActions ? 5 : 4}>
                          {expandedGroup.templates.map((t, i) => (
                            <div key={t.id}>
                              <strong style={{ fontSize: 13 }}>Set {i + 1}</strong>
                              {templateContents(t)}
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {groups.length === 0 && (
                  <tr>
                    <td colSpan={hasActions ? 5 : 4} className="empty">
                      None saved for this customer yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {confirmDelete && (
        <Modal title="Please confirm" onClose={() => setConfirmDelete(null)}>
          <p style={{ marginTop: 0 }}>{confirmDelete.message}</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                const onConfirm = confirmDelete.onConfirm;
                setConfirmDelete(null);
                onConfirm();
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
