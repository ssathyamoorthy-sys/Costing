import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, errorMessage } from '../api';
import { SOURCING_LABELS, type AccessoryType, type Product, type RawMaterial, type SourcingType } from '../types';
import { Alert } from '../components/Alert';
import { SearchableSelect } from '../components/SearchableSelect';
import { useAction } from '../hooks/useAction';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRecentItems } from '../hooks/useRecentItems';
import { toPercentInput } from '../lib/format';
import { Field } from '../components/Field';
import { NumberInput } from '../components/NumberInput';
import { offered } from '../lib/offered';

interface YarnRow {
  slot: string;
  rawMaterialId: number;
  mixingPct: number;
  dyeingCostPerKg: number;
  dyeVariant: string;
}
interface AccessoryRow {
  accessoryTypeId: number;
  costPerPiece: number;
}

export function ProductEditPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();

  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
  const [accessoryTypes, setAccessoryTypes] = useState<AccessoryType[]>([]);
  const [loading, setLoading] = useState(!isNew);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [fields, setFields] = useState({
    weavingWastagePct: 2.5,
    weavingSizingCostPerKg: 45,
    firstVelourCharges: 0,
    firstVelourLossPct: 0,
    secondVelourCharges: 0,
    secondVelourLossPct: 0,
    weightLossPct: 8,
    transportLocalPerKg: 3,
    rejectionPct: 3,
    secondRejectionPct: 0,
    yarnDyeingProcessLossPct: 0,
    washingCostPerKg: 0,
    washingLossPct: 0,
  });
  const [colorMethod, setColorMethod] = useState<'PIECE_DYED' | 'YARN_DYED'>('PIECE_DYED');
  const [sourcingType, setSourcingType] = useState<SourcingType>('MANUFACTURED');
  const [yarnRows, setYarnRows] = useState<YarnRow[]>([
    { slot: 'Ground', rawMaterialId: 0, mixingPct: 20, dyeingCostPerKg: 0, dyeVariant: '' },
    { slot: 'Pile', rawMaterialId: 0, mixingPct: 60, dyeingCostPerKg: 0, dyeVariant: '' },
    { slot: 'Weft', rawMaterialId: 0, mixingPct: 17, dyeingCostPerKg: 0, dyeVariant: '' },
    { slot: 'Scoured', rawMaterialId: 0, mixingPct: 3, dyeingCostPerKg: 0, dyeVariant: '' },
  ]);
  const [accessoryRows, setAccessoryRows] = useState<AccessoryRow[]>([]);

  const { busy, error, setError, run } = useAction();
  // Set once a new product is on file: if its accessories then fail to save, the next try must update that
  // product, not create it a second time and stop at "code already exists".
  const [savedId, setSavedId] = useState<number | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.get<RawMaterial[]>('/raw-materials').then(setRawMaterials), api.get<AccessoryType[]>('/accessory-types').then(setAccessoryTypes)]).catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useDocumentTitle(isNew ? 'New product' : code || null);

  useEffect(() => {
    if (isNew) return;
    api.get<Product>(`/products/${id}`).then((p) => {
      setCode(p.code);
      setName(p.name || '');
      setFields({
        weavingWastagePct: toPercentInput(p.weavingWastagePct),
        weavingSizingCostPerKg: p.weavingSizingCostPerKg,
        firstVelourCharges: p.firstVelourCharges,
        firstVelourLossPct: toPercentInput(p.firstVelourLossPct),
        secondVelourCharges: p.secondVelourCharges,
        secondVelourLossPct: toPercentInput(p.secondVelourLossPct),
        weightLossPct: toPercentInput(p.weightLossPct),
        transportLocalPerKg: p.transportLocalPerKg,
        rejectionPct: toPercentInput(p.rejectionPct),
        secondRejectionPct: toPercentInput(p.secondRejectionPct ?? 0),
        yarnDyeingProcessLossPct: toPercentInput(p.yarnDyeingProcessLossPct ?? 0),
        washingCostPerKg: p.washingCostPerKg ?? 0,
        washingLossPct: toPercentInput(p.washingLossPct ?? 0),
      });
      setColorMethod(p.colorMethod ?? 'PIECE_DYED');
      setSourcingType(p.sourcingType ?? 'MANUFACTURED');
      setYarnRows(
        p.yarnComponents.map((c) => ({
          slot: c.slot,
          rawMaterialId: c.rawMaterialId,
          mixingPct: c.mixingPct,
          dyeingCostPerKg: c.dyeingCostPerKg ?? 0,
          dyeVariant: c.dyeVariant ?? '',
        })),
      );
      setAccessoryRows(p.accessories.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })));
      setLoading(false);
    }).catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isNew]);

  const mixingTotal = yarnRows.reduce((s, r) => s + (Number(r.mixingPct) || 0), 0);

  // Which fields apply follows backend/src/costing/sourcing.ts - anything a sourcing type
  // skips in pricing is hidden here rather than left editable but silently ignored.
  const isTraded = sourcingType !== 'MANUFACTURED';
  const isFinished = sourcingType === 'TRADED_FINISHED';
  // Finished goods are bought already dyed - always priced as piece-dyed, whatever was stored.
  const shownColorMethod = isFinished ? 'PIECE_DYED' : colorMethod;

  function changeSourcing(next: SourcingType) {
    setSourcingType(next);
    // A traded product's "recipe" is just the one purchased material - swap out the four
    // manufactured slots, but only while none of them has a material picked yet.
    if (next !== 'MANUFACTURED' && yarnRows.every((r) => !r.rawMaterialId)) {
      setYarnRows([{ slot: 'Purchased', rawMaterialId: 0, mixingPct: 100, dyeingCostPerKg: 0, dyeVariant: '' }]);
    }
  }

  // A slot (e.g. "Pile") can be split across several rows with different dye variants/shades -
  // sums each slot's mixing % across all its rows, so the running subtotal can be shown once
  // per group (on its last row) instead of repeating a total that's only meaningful combined.
  function yarnSlotTotal(slot: string): number {
    const key = slot.trim().toLowerCase();
    return yarnRows.reduce((s, r) => (r.slot.trim().toLowerCase() === key ? s + (Number(r.mixingPct) || 0) : s), 0);
  }
  function isLastRowOfSlot(rowIdx: number): boolean {
    const key = yarnRows[rowIdx].slot.trim().toLowerCase();
    return !yarnRows.some((r, i) => i > rowIdx && r.slot.trim().toLowerCase() === key);
  }
  function yarnSlotRowCount(slot: string): number {
    const key = slot.trim().toLowerCase();
    return yarnRows.filter((r) => r.slot.trim().toLowerCase() === key).length;
  }

  const [recentRawMaterials, pushRecentRawMaterial] = useRecentItems('rawMaterial');
  function updateYarnRow(i: number, patch: Partial<YarnRow>) {
    if (patch.rawMaterialId) pushRecentRawMaterial(patch.rawMaterialId);
    setYarnRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }
  function addYarnRow() {
    setYarnRows((rows) => [...rows, { slot: '', rawMaterialId: 0, mixingPct: 0, dyeingCostPerKg: 0, dyeVariant: '' }]);
  }
  // Quick way to split a slot into another dye variant/shade without retyping the slot name.
  function addYarnVariant(afterRowIdx: number) {
    setYarnRows((rows) => {
      const slot = rows[afterRowIdx]?.slot ?? '';
      const next = [...rows];
      next.splice(afterRowIdx + 1, 0, { slot, rawMaterialId: 0, mixingPct: 0, dyeingCostPerKg: 0, dyeVariant: '' });
      return next;
    });
  }
  function removeYarnRow(i: number) {
    setYarnRows((rows) => rows.filter((_, idx) => idx !== i));
  }

  function addAccessoryRow() {
    setAccessoryRows((rows) => [...rows, { accessoryTypeId: accessoryTypes.find((a) => a.active)?.id ?? 0, costPerPiece: 0 }]);
  }
  function updateAccessoryRow(i: number, patch: Partial<AccessoryRow>) {
    setAccessoryRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }
  function removeAccessoryRow(i: number) {
    setAccessoryRows((rows) => rows.filter((_, idx) => idx !== i));
  }

  function save(force = false) {
    setWarning(null);
    const payload = {
      code,
      name: name || undefined,
      weavingWastagePct: fields.weavingWastagePct / 100,
      weavingSizingCostPerKg: fields.weavingSizingCostPerKg,
      firstVelourCharges: fields.firstVelourCharges,
      firstVelourLossPct: fields.firstVelourLossPct / 100,
      secondVelourCharges: fields.secondVelourCharges,
      secondVelourLossPct: fields.secondVelourLossPct / 100,
      weightLossPct: fields.weightLossPct / 100,
      transportLocalPerKg: fields.transportLocalPerKg,
      rejectionPct: fields.rejectionPct / 100,
      secondRejectionPct: fields.secondRejectionPct / 100,
      colorMethod: shownColorMethod,
      sourcingType,
      yarnDyeingProcessLossPct: fields.yarnDyeingProcessLossPct / 100,
      washingCostPerKg: fields.washingCostPerKg,
      washingLossPct: fields.washingLossPct / 100,
      yarnComponents: yarnRows.map((r) => ({
        ...r,
        mixingPct: Number(r.mixingPct),
        dyeingCostPerKg: Number(r.dyeingCostPerKg) || 0,
        dyeVariant: r.dyeVariant.trim() || undefined,
      })),
      force,
    };

    run(async () => {
      try {
        let productId = id ? Number(id) : savedId;
        if (productId === null) {
          productId = (await api.post<Product>('/products', payload)).id;
          setSavedId(productId);
        } else {
          await api.put(`/products/${productId}`, payload);
        }
        await api.put(`/products/${productId}/accessories`, accessoryRows);
      } catch (e) {
        const question = e instanceof ApiError && e.status === 422 ? (e.body as { warning?: string } | undefined)?.warning : undefined;
        if (!question) throw e;
        setWarning(`${question} Choose "Save anyway" if that is right.`);
        return;
      }
      navigate('/products');
    });
  }

  if (loading) {
    return (
      <div>
        <div className="toolbar">
          <h2>Edit product</h2>
        </div>
        {error ? <Alert type="error">{error}</Alert> : <p className="muted">Loading...</p>}
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <h2>{isNew ? 'New product' : code}</h2>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Basics</h3>
        <div className="form-grid">
          <Field>
            <label>Code</label>
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. PDD" />
          </Field>
          <Field>
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Plain Dyed Dobby" />
          </Field>
          <Field>
            <label>Sourcing</label>
            <select value={sourcingType} onChange={(e) => changeSourcing(e.target.value as SourcingType)}>
              {(Object.keys(SOURCING_LABELS) as SourcingType[]).map((s) => (
                <option key={s} value={s}>
                  {SOURCING_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
          {sourcingType === 'MANUFACTURED' &&
            'Woven and processed in-house from yarn. This quality can be used for any Item Type on a quote (Bath Towel, Hand Towel, Bath Sheet and so on).'}
          {sourcingType === 'TRADED_SEMI_FINISHED' &&
            'Semi-finished material bought per kg, then processed, stitched and packed in-house. Priced from the purchase rate instead of yarn and weaving.'}
          {sourcingType === 'TRADED_FINISHED' &&
            'Packed goods bought per kg and resold as-is. Priced as purchase rate + transport, allowing for rejection, then the usual interest, freight, margin and commission.'}
        </p>
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{isFinished ? 'Purchase costs' : 'Process parameters'}</h3>
        <div className="form-grid">
          {!isFinished && (
            <Field>
              <label>Dyeing</label>
              <select value={colorMethod} onChange={(e) => setColorMethod(e.target.value as 'PIECE_DYED' | 'YARN_DYED')}>
                <option value="PIECE_DYED">Piece dyed (dyed as fabric after weaving)</option>
                <option value="YARN_DYED">Yarn dyed (yarn dyed per-slot before weaving)</option>
              </select>
            </Field>
          )}
          {shownColorMethod === 'YARN_DYED' && !isTraded && (
            <Field>
              <label>Yarn dyeing process loss %</label>
              <NumberInput
                step="0.01"
                value={fields.yarnDyeingProcessLossPct}
                onChange={(n) => setFields({ ...fields, yarnDyeingProcessLossPct: n })}
              />
            </Field>
          )}
          {!isTraded && (
            <>
              <Field>
                <label>Weaving wastage %</label>
                <NumberInput step="0.01" value={fields.weavingWastagePct} onChange={(n) => setFields({ ...fields, weavingWastagePct: n })} />
              </Field>
              <Field>
                <label>Weaving + sizing cost/kg (₹)</label>
                <NumberInput value={fields.weavingSizingCostPerKg} onChange={(n) => setFields({ ...fields, weavingSizingCostPerKg: n })} />
              </Field>
            </>
          )}
          {!isFinished && (
            <>
          <Field>
            <label>First velour charges (₹/kg)</label>
            <NumberInput value={fields.firstVelourCharges} onChange={(n) => setFields({ ...fields, firstVelourCharges: n })} />
          </Field>
          <Field>
            <label>First velour loss %</label>
            <NumberInput step="0.01" value={fields.firstVelourLossPct} onChange={(n) => setFields({ ...fields, firstVelourLossPct: n })} />
          </Field>
          {shownColorMethod === 'YARN_DYED' ? (
            <>
              <Field>
                <label>Washing cost/kg (₹)</label>
                <NumberInput value={fields.washingCostPerKg} onChange={(n) => setFields({ ...fields, washingCostPerKg: n })} />
              </Field>
              <Field>
                <label>Washing loss %</label>
                <NumberInput step="0.01" value={fields.washingLossPct} onChange={(n) => setFields({ ...fields, washingLossPct: n })} />
              </Field>
            </>
          ) : (
            <Field>
              <label>Weight loss %</label>
              <NumberInput step="0.01" value={fields.weightLossPct} onChange={(n) => setFields({ ...fields, weightLossPct: n })} />
            </Field>
          )}
          <Field>
            <label>Second velour charges (₹/kg)</label>
            <NumberInput value={fields.secondVelourCharges} onChange={(n) => setFields({ ...fields, secondVelourCharges: n })} />
          </Field>
          <Field>
            <label>Second velour loss %</label>
            <NumberInput step="0.01" value={fields.secondVelourLossPct} onChange={(n) => setFields({ ...fields, secondVelourLossPct: n })} />
          </Field>
            </>
          )}
          <Field>
            <label>{isFinished ? 'Transport (₹/kg)' : 'Local transport (₹/kg)'}</label>
            <NumberInput value={fields.transportLocalPerKg} onChange={(n) => setFields({ ...fields, transportLocalPerKg: n })} />
          </Field>
          <Field>
            <label>Rejection %</label>
            <NumberInput step="0.01" value={fields.rejectionPct} onChange={(n) => setFields({ ...fields, rejectionPct: n })} />
          </Field>
          {!isFinished && (
            <Field>
              <label>Second rejection % (garment items only)</label>
              <NumberInput step="0.01" value={fields.secondRejectionPct} onChange={(n) => setFields({ ...fields, secondRejectionPct: n })} />
            </Field>
          )}
        </div>
        {shownColorMethod === 'YARN_DYED' && (
          <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
            A yarn-dyed product has no processing charge by colour. Each yarn below has its own dyeing cost per kg, and washing
            replaces piece dyeing after weaving.
          </p>
        )}
      </div>

      <div className="panel">
        <div className="toolbar">
          <h3 style={{ margin: 0 }}>
            {isTraded ? 'Purchased material' : 'Yarn recipe'}{' '}
            <span className={Math.abs(mixingTotal - 100) > 0.5 ? 'badge rejected' : 'badge approved'} style={{ marginLeft: 8 }}>
              total {mixingTotal.toFixed(1)}%
            </span>
          </h3>
          <button className="btn small" onClick={addYarnRow}>
            + Add slot
          </button>
        </div>
        {isTraded && (
          <p className="muted" style={{ marginTop: 0 }}>
            Add the bought item to Raw materials first (its rate per kg, approved like any yarn rate), then pick it
            here at 100%. Rate changes then show up on open quotes the same way yarn rate changes do.
          </p>
        )}
        <table>
          <thead>
            <tr>
              <th>Slot</th>
              <th>{isTraded ? 'Purchased item' : 'Raw material'}</th>
              <th className="right">{isTraded ? 'Share %' : 'Mixing %'}</th>
              {shownColorMethod === 'YARN_DYED' && (
                <>
                  <th className="right">Dyeing cost/kg (₹)</th>
                  <th>Dye variant / shade</th>
                </>
              )}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {yarnRows.map((row, i) => {
              const groupSize = yarnSlotRowCount(row.slot);
              return (
                <tr key={i}>
                  <td>
                    <input value={row.slot} onChange={(e) => updateYarnRow(i, { slot: e.target.value })} style={{ width: 110 }} />
                  </td>
                  <td>
                    <SearchableSelect
                      value={row.rawMaterialId || ''}
                      onChange={(v) => updateYarnRow(i, { rawMaterialId: v === '' ? 0 : Number(v) })}
                      options={offered(rawMaterials, row.rawMaterialId).map((m) => ({ value: m.id, label: m.code, sublabel: m.description ?? undefined }))}
                      recentValues={recentRawMaterials}
                      style={{ minWidth: 140 }}
                    />
                  </td>
                  <td className="right">
                    <NumberInput step="0.1" value={row.mixingPct} onChange={(n) => updateYarnRow(i, { mixingPct: n })} style={{ width: 80, textAlign: 'right' }} />
                    {groupSize > 1 && isLastRowOfSlot(i) && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        "{row.slot}" total: {yarnSlotTotal(row.slot).toFixed(1)}%
                      </div>
                    )}
                  </td>
                  {shownColorMethod === 'YARN_DYED' && (
                    <>
                      <td className="right">
                        <NumberInput
                          step="0.1"
                          value={row.dyeingCostPerKg}
                          onChange={(n) => updateYarnRow(i, { dyeingCostPerKg: n })}
                          style={{ width: 90, textAlign: 'right' }}
                        />
                      </td>
                      <td>
                        <input
                          value={row.dyeVariant}
                          onChange={(e) => updateYarnRow(i, { dyeVariant: e.target.value })}
                          placeholder={row.dyeingCostPerKg ? 'e.g. VAT Dark' : 'White / Undyed'}
                          style={{ width: 120 }}
                        />
                      </td>
                    </>
                  )}
                  <td>
                    <div className="tag-row">
                      {shownColorMethod === 'YARN_DYED' && (
                        <button className="btn small" title="Split this slot into another dye variant" onClick={() => addYarnVariant(i)}>
                          + Variant
                        </button>
                      )}
                      <button className="btn small danger-ghost" onClick={() => removeYarnRow(i)}>
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!isFinished && (
      <div className="panel">
        <div className="toolbar">
          <h3 style={{ margin: 0 }}>Accessories</h3>
          <button className="btn small" onClick={addAccessoryRow}>
            + Add accessory
          </button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Accessory</th>
              <th className="right">Cost per piece (₹)</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {accessoryRows.map((row, i) => (
              <tr key={i}>
                <td>
                  <SearchableSelect<number>
                    value={row.accessoryTypeId}
                    onChange={(v) => v !== '' && updateAccessoryRow(i, { accessoryTypeId: v })}
                    options={offered(accessoryTypes, row.accessoryTypeId).map((a) => ({ value: a.id, label: a.name }))}
                  />
                </td>
                <td className="right">
                  <NumberInput step="0.1" value={row.costPerPiece} onChange={(n) => updateAccessoryRow(i, { costPerPiece: n })} style={{ width: 80, textAlign: 'right' }} />
                </td>
                <td>
                  <button className="btn small danger-ghost" onClick={() => removeAccessoryRow(i)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            {accessoryRows.length === 0 && (
              <tr>
                <td className="empty" colSpan={3}>
                  None. Add a brand label, wash care tag or barcode if every piece of this product carries one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      )}

      {error && <Alert type="error">{error}</Alert>}
      {warning && <Alert type="warning">{warning}</Alert>}
      <div className="tag-row">
        <button className="btn primary" onClick={() => save(false)} disabled={busy}>
          {busy ? 'Saving...' : 'Save product'}
        </button>
        {warning && (
          <button className="btn danger-ghost" onClick={() => save(true)} disabled={busy}>
            Save anyway
          </button>
        )}
        <button className="btn" onClick={() => navigate('/products')}>
          Cancel
        </button>
      </div>
    </div>
  );
}
