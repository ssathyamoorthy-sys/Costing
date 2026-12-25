import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type {
  Product,
  ScenarioRule,
  ScenarioRuleActionField,
  ScenarioRuleConditionField,
  ScenarioRuleConditionOperator,
  ScenarioRuleScopeType,
} from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { money, num, pct, toPercentInput } from '../lib/format';
import { Field } from '../components/Field';
import { offered } from '../lib/offered';

const SCOPE_LABELS: Record<ScenarioRuleScopeType, string> = {
  ALL: 'All products',
  COLOR_METHOD_YARN_DYED: 'Yarn dyed products',
  PRODUCT: 'Specific product',
};
const FIELD_LABELS: Record<ScenarioRuleConditionField, string> = { ORDER_QTY_KG: 'Order quantity (kg)', GSM: 'GSM' };
const OPERATOR_WORDS: Record<ScenarioRuleConditionOperator, string> = { '<': 'is below', '<=': 'is at most', '>': 'is above', '>=': 'is at least', '==': 'is exactly' };

// The action value is entered/edited in the unit that matches the chosen action field -
// percentage points for Rejection %, a flat Rs./kg amount for Weaving cost/Kg - rather than
// always storing the raw fraction computeSet.ts uses, so a merchandiser-readable "3" means
// "3%" instead of an opaque "0.03".
interface RuleForm {
  name: string;
  active: boolean;
  scopeType: ScenarioRuleScopeType;
  scopeProductId: number | '';
  conditionField: ScenarioRuleConditionField;
  conditionOperator: ScenarioRuleConditionOperator;
  conditionValue: string;
  actionField: ScenarioRuleActionField;
  actionValueInput: string;
}

function emptyForm(): RuleForm {
  return {
    name: '',
    active: true,
    scopeType: 'ALL',
    scopeProductId: '',
    conditionField: 'ORDER_QTY_KG',
    conditionOperator: '<',
    conditionValue: '1000',
    actionField: 'REJECTION_PCT',
    actionValueInput: '5',
  };
}

type RuleText = Pick<ScenarioRule, 'scopeType' | 'scopeProductId' | 'conditionField' | 'conditionOperator' | 'conditionValue' | 'actionField' | 'actionValue'> & { scopeProduct?: { code: string } | null };
function describeRule(r: RuleText): string {
  const scope = r.scopeType === 'PRODUCT' ? `Product ${r.scopeProduct?.code ?? `#${r.scopeProductId}`}` : SCOPE_LABELS[r.scopeType];
  const action = r.actionField === 'REJECTION_PCT' ? `rejection goes up by ${pct(r.actionValue, 1)}` : `weaving goes up by ${money(r.actionValue, 'INR')}/kg`;
  return `${scope}: when ${FIELD_LABELS[r.conditionField]} ${OPERATOR_WORDS[r.conditionOperator]} ${num(r.conditionValue)}, ${action}.`;
}

export function ScenarioRulesPage() {
  const can = useCan();
  const canEdit = can('scenarioRules.edit');
  const canDelete = can('scenarioRules.delete');
  const [rules, setRules] = useState<ScenarioRule[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScenarioRule | null>(null);
  const [form, setForm] = useState<RuleForm>(emptyForm());
  const [showForm, setShowForm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ScenarioRule | null>(null);
  const saving = useAction();

  function load() {
    api.get<ScenarioRule[]>('/scenario-rules').then(setRules).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(rules, {
    name: (r) => r.name,
    active: (r) => (r.active ? 1 : 0),
  });
  useEffect(() => {
    api.get<Product[]>('/products').then(setProducts).catch((e) => setError(errorMessage(e)));
  }, []);

  function openNew() {
    saving.setError(null);
    setEditing(null);
    setForm(emptyForm());
    setShowForm(true);
  }
  function openEdit(r: ScenarioRule) {
    saving.setError(null);
    setEditing(r);
    setForm({
      name: r.name,
      active: r.active,
      scopeType: r.scopeType,
      scopeProductId: r.scopeProductId ?? '',
      conditionField: r.conditionField,
      conditionOperator: r.conditionOperator,
      conditionValue: String(r.conditionValue),
      actionField: r.actionField,
      actionValueInput: String(r.actionField === 'REJECTION_PCT' ? toPercentInput(r.actionValue) : r.actionValue),
    });
    setShowForm(true);
  }

  function save() {
    const payload = {
      name: form.name.trim(),
      active: form.active,
      scopeType: form.scopeType,
      scopeProductId: form.scopeType === 'PRODUCT' ? Number(form.scopeProductId) || null : null,
      conditionField: form.conditionField,
      conditionOperator: form.conditionOperator,
      conditionValue: Number(form.conditionValue),
      actionField: form.actionField,
      actionValue: form.actionField === 'REJECTION_PCT' ? Number(form.actionValueInput) / 100 : Number(form.actionValueInput),
    };
    saving.run(async () => {
      if (editing) await api.put(`/scenario-rules/${editing.id}`, payload);
      else await api.post('/scenario-rules', payload);
      setShowForm(false);
      load();
    });
  }

  // A blank box would otherwise be read as 0 and saved as a real rule.
  const complete = form.name.trim() !== '' && form.conditionValue.trim() !== '' && form.actionValueInput.trim() !== '' && (form.scopeType !== 'PRODUCT' || form.scopeProductId !== '');

  function remove(r: ScenarioRule) {
    setConfirmDelete(r);
  }
  async function doRemove(r: ScenarioRule) {
    try {
      await api.del(`/scenario-rules/${r.id}`);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Scenario rules</h2>
        {can('scenarioRules.add') && (
          <button className="btn primary" onClick={openNew}>
            + Add rule
          </button>
        )}
      </div>
      <p className="muted">
        Costs that go up by themselves in certain cases, such as more rejection on a small order. The quote says so whenever a rule applies.
      </p>
      {error && <Alert type="error">{error}</Alert>}
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Name" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th>Rule</th>
              <SortableTh label="Status" sortKey="active" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              {(canEdit || canDelete) && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td className="muted">{describeRule(r)}</td>
                <td>
                  <span className={`badge ${r.active ? 'approved' : 'draft'}`}>{r.active ? 'On' : 'Off'}</span>
                </td>
                {(canEdit || canDelete) && (
                  <td className="right">
                    <div className="row-actions">
                      {canEdit && (
                        <button className="btn small" onClick={() => openEdit(r)}>
                          Edit
                        </button>
                      )}
                      {canDelete && (
                        <button className="btn small danger-ghost" onClick={() => remove(r)}>
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
            {rules.length === 0 && (
              <tr>
                <td colSpan={4} className="empty">
                  No rules yet. Quotes use the figures in the product master as they are.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <Modal title={editing ? 'Edit scenario rule' : 'New scenario rule'} onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Name</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Yarn-dyed MOQ shortfall" />
            </Field>
            <Field>
              <label>Applies to</label>
              <select
                value={form.scopeType}
                onChange={(e) => setForm({ ...form, scopeType: e.target.value as ScenarioRuleScopeType, scopeProductId: '' })}
              >
                <option value="ALL">All products</option>
                <option value="COLOR_METHOD_YARN_DYED">Yarn dyed products</option>
                <option value="PRODUCT">Specific product</option>
              </select>
            </Field>
            {form.scopeType === 'PRODUCT' && (
              <Field>
                <label>Product</label>
                <SearchableSelect<number>
                  value={form.scopeProductId}
                  onChange={(v) => setForm({ ...form, scopeProductId: v })}
                  options={offered(products, form.scopeProductId).map((p) => ({ value: p.id, label: p.code, sublabel: p.name ?? undefined }))}
                />
              </Field>
            )}
            <Field>
              <label>When</label>
              <select value={form.conditionField} onChange={(e) => setForm({ ...form, conditionField: e.target.value as ScenarioRuleConditionField })}>
                <option value="ORDER_QTY_KG">Order quantity (kg)</option>
                <option value="GSM">GSM</option>
              </select>
            </Field>
            <Field>
              <label>Is</label>
              <select
                value={form.conditionOperator}
                onChange={(e) => setForm({ ...form, conditionOperator: e.target.value as ScenarioRuleConditionOperator })}
              >
                <option value="<">Below</option>
                <option value="<=">At most</option>
                <option value=">">Above</option>
                <option value=">=">At least</option>
                <option value="==">Exactly</option>
              </select>
            </Field>
            <Field>
              <label>Value</label>
              <input type="number" value={form.conditionValue} onChange={(e) => setForm({ ...form, conditionValue: e.target.value })} />
            </Field>
            <Field>
              <label>Increase</label>
              <select value={form.actionField} onChange={(e) => setForm({ ...form, actionField: e.target.value as ScenarioRuleActionField })}>
                <option value="REJECTION_PCT">Rejection %</option>
                <option value="WEAVING_SIZING_COST_PER_KG">Weaving cost per kg</option>
              </select>
            </Field>
            <Field>
              <label>By ({form.actionField === 'REJECTION_PCT' ? '%' : '₹ per kg'})</label>
              <input type="number" value={form.actionValueInput} onChange={(e) => setForm({ ...form, actionValueInput: e.target.value })} />
            </Field>
            <Field>
              <label>
                <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} style={{ marginRight: 6 }} />
                Rule is on
              </label>
            </Field>
          </div>
          {complete && (
            <p className="muted" style={{ marginBottom: 0 }}>
              {describeRule({
                scopeType: form.scopeType,
                scopeProductId: form.scopeProductId || null,
                scopeProduct: products.find((p) => p.id === form.scopeProductId),
                conditionField: form.conditionField,
                conditionOperator: form.conditionOperator,
                conditionValue: Number(form.conditionValue),
                actionField: form.actionField,
                actionValue: form.actionField === 'REJECTION_PCT' ? Number(form.actionValueInput) / 100 : Number(form.actionValueInput),
              })}
            </p>
          )}
          <div className="modal-actions">
            <button className="btn" onClick={() => setShowForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={save} disabled={saving.busy || !complete}>
              {saving.busy ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <Modal title="Delete scenario rule" onClose={() => setConfirmDelete(null)}>
          <p style={{ marginTop: 0 }}>Delete the rule "{confirmDelete.name}"? This can't be undone.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                const r = confirmDelete;
                setConfirmDelete(null);
                doRemove(r);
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
