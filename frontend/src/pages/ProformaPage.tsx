import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage, openBinary } from '../api';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { Modal } from '../components/Modal';
import { NumberInput } from '../components/NumberInput';
import { useAction } from '../hooks/useAction';
import { count, date, dayInput, money, num } from '../lib/format';
import { amountOf, piecesOf, quotedFor, rowFromQuote, setShare, splitRow, toRow, type Row } from '../lib/proforma';
import type { ProformaForm, ProformaTerms } from '../types';

type TermKey = keyof ProformaTerms;
interface Form extends Record<TermKey, string> {
  piDate: string;
  validUntil: string;
}
const TERM_KEYS: TermKey[] = ['buyerName', 'buyerAddress', 'consignee', 'buyerOrderNo', 'paymentTerms', 'deliveryTerms', 'shipment', 'portOfLoading', 'portOfDischarge', 'otherTerms', 'bankDetails'];

function toForm(p: ProformaForm['proforma']): Form {
  return {
    ...(Object.fromEntries(TERM_KEYS.map((k) => [k, p[k] ?? ''])) as Record<TermKey, string>),
    piDate: dayInput(p.piDate ? new Date(p.piDate) : new Date()),
    validUntil: p.validUntil ? dayInput(new Date(p.validUntil)) : '',
  };
}

const payloadOf = (form: Form, rows: Row[]) => ({
  ...form,
  validUntil: form.validUntil || null,
  items: rows.map(({ fromRowId, quoteLineId, itemIndex, color, articleRef, delivery, qty }) => ({ fromRowId, quoteLineId, itemIndex, color, articleRef, delivery, qty })),
});

export function ProformaPage() {
  const { quoteId, id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [data, setData] = useState<ProformaForm | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [savedAs, setSavedAs] = useState('');
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [share, setShareText] = useState('');
  const [splitting, setSplitting] = useState<Row | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { busy, error, setError, run } = useAction();

  function show(next: ProformaForm) {
    const nextForm = toForm(next.proforma);
    const nextRows = next.proforma.items.map(toRow);
    setData(next);
    setForm(nextForm);
    setRows(nextRows);
    setSavedAs(JSON.stringify(payloadOf(nextForm, nextRows)));
  }
  useEffect(() => {
    api
      .get<ProformaForm>(id ? `/proformas/${id}` : `/proformas/draft?quoteId=${quoteId}`)
      .then(show)
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, quoteId]);

  const back = (
    <Link to={`/quotes/${quoteId}`} className="back-link">
      Back to {data ? data.quote.quoteNo : 'the quote'}
    </Link>
  );
  if (!data || !form) {
    return (
      <div>
        {back}
        {error ? <Alert type="error">{error}</Alert> : <p className="muted">Loading...</p>}
      </div>
    );
  }

  const { proforma, quote, quotedItems, mayChange, mayCancel } = data;
  const { currency } = proforma;
  const payload = payloadOf(form, rows);
  const dirty = !id || JSON.stringify(payload) !== savedAs;
  const total = rows.reduce((sum, r) => sum + amountOf(r), 0);
  const over = quotedItems.filter((q) => piecesOf(q, rows) > 0 && piecesOf(q, rows) + q.onOthers > q.quotedQty);
  const addable = quotedItems.filter((q) => q.unitPrice != null && piecesOf(q, rows) === 0);
  // Rows saved at a price the quote no longer has. The proforma keeps its own until someone asks for the new one.
  const repriced = rows.filter((r) => {
    const now = quotedFor(r, quotedItems)?.unitPrice;
    return now != null && now !== r.unitPrice;
  });

  const set = (key: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const change = (row: Row, part: Partial<Row>) => setRows(rows.map((r) => (r.key === row.key ? { ...r, ...part } : r)));
  const describe = (r: { itemName: string; size: string }) => (r.size === '-' ? r.itemName : `${r.itemName} ${r.size}`);

  function save() {
    setNotice(null);
    if (rows.some((r) => !Number.isInteger(r.qty) || r.qty <= 0)) return setError('Every row needs a quantity in whole pieces. Remove the rows you do not want on this proforma.');
    run(async () => {
      if (!id) {
        const made = await api.post<ProformaForm>('/proformas', { ...payload, quoteId: Number(quoteId) });
        navigate(`/quotes/${quoteId}/proforma/${made.proforma.id}`, { replace: true, state: { notice: `${made.proforma.number} created.` } });
        return;
      }
      const saved = await api.put<ProformaForm>(`/proformas/${id}`, { ...payload, updatedAt: proforma.updatedAt });
      show(saved);
      setNotice(saved.proforma.revision !== proforma.revision ? `Saved as ${saved.proforma.number}.` : 'Saved.');
    });
  }
  function openPdf() {
    setNotice(null);
    run(async () => {
      await openBinary(`/proformas/${id}/pdf`, `${proforma.number}.pdf`);
      if (!proforma.issuedAt) setData({ ...data!, proforma: { ...proforma, issuedAt: new Date().toISOString() } });
    });
  }
  async function cancel() {
    const done = await run(async () => show(await api.post<ProformaForm>(`/proformas/${id}/cancel`)));
    if (done) setCancelling(false);
  }

  return (
    <div>
      {back}
      <div className="toolbar">
        <h2>
          {id ? proforma.number : 'New proforma invoice'} <span className="for">{quote.customerName}</span>{' '}
          {proforma.status === 'CANCELLED' && <span className="badge rejected">Cancelled</span>}
        </h2>
        <div className="action-group">
          {id && mayCancel && (
            <button className="btn danger-ghost" disabled={busy} onClick={() => setCancelling(true)}>
              Cancel proforma
            </button>
          )}
          {id && (
            <button className="btn" disabled={busy || (dirty && mayChange)} title={dirty && mayChange ? 'Save your changes first' : undefined} onClick={openPdf}>
              Download PDF
            </button>
          )}
          {mayChange && (
            <button className="btn primary" disabled={busy || !dirty || !rows.length} onClick={save}>
              {busy ? 'Saving...' : id ? 'Save changes' : 'Create proforma invoice'}
            </button>
          )}
        </div>
      </div>
      {error && !cancelling && <Alert type="error">{error}</Alert>}
      {notice && <Alert type="success">{notice}</Alert>}
      {id && mayChange && proforma.issuedAt && (
        <p className="hint" style={{ marginTop: 0 }}>
          The PDF of this version was downloaded on {date(proforma.issuedAt)}. The next change is saved as Rev {(proforma.revision ?? 0) + 1}.
        </p>
      )}

      <fieldset className="plain" disabled={!mayChange}>
        <div className="panel">
          <h3>Buyer</h3>
          <div className="form-grid wide">
            <Field>
              <label>Buyer *</label>
              <input value={form.buyerName} onChange={set('buyerName')} />
            </Field>
            <Field>
              <label>Buyer&apos;s address</label>
              <textarea rows={3} value={form.buyerAddress} onChange={set('buyerAddress')} />
            </Field>
            <Field>
              <label>Consignee, if different</label>
              <textarea rows={3} value={form.consignee} onChange={set('consignee')} />
            </Field>
          </div>
          <div className="form-grid" style={{ marginTop: 14 }}>
            <Field>
              <label>Proforma date *</label>
              <input type="date" value={form.piDate} onChange={set('piDate')} />
            </Field>
            <Field>
              <label>Valid until</label>
              <input type="date" value={form.validUntil} onChange={set('validUntil')} />
            </Field>
            <Field>
              <label>Buyer&apos;s order no.</label>
              <input value={form.buyerOrderNo} onChange={set('buyerOrderNo')} />
            </Field>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h3>Items and quantities</h3>
            {mayChange && rows.length > 0 && (
              <form
                className="tag-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (Number(share) > 0) setRows(setShare(rows, quotedItems, Number(share)));
                }}
              >
                <label className="hint" htmlFor="share">
                  Set every quantity to
                </label>
                <input id="share" type="number" min={1} step="any" value={share} onChange={(e) => setShareText(e.target.value)} style={{ width: 70, textAlign: 'right' }} />
                <span className="hint">% of the quoted quantity</span>
                <button className="btn small" disabled={!(Number(share) > 0)}>
                  Apply
                </button>
              </form>
            )}
          </div>
          {mayChange && repriced.length > 0 && (
            <Alert type="warning">
              <div className="tag-row">
                <span>The quote&apos;s price has changed for {count(repriced.length, 'row')} since this proforma was saved. The proforma keeps its own price.</span>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRows(rows.map((r) => (repriced.includes(r) ? { ...r, fromRowId: null, unitPrice: quotedFor(r, quotedItems)!.unitPrice! } : r)))}
                >
                  Use the quote&apos;s prices
                </button>
              </div>
            </Alert>
          )}
          {over.length > 0 && (
            <Alert type="warning">
              More than was quoted:{' '}
              {over.map((q) => `${describe(q)}, ${q.color} (${num(piecesOf(q, rows) + q.onOthers - q.quotedQty)} over)`).join('; ')}. You can still save it.
            </Alert>
          )}
          {!rows.length ? (
            <p className="muted">{addable.length < quotedItems.length || quotedItems.some((q) => q.onOthers) ? 'Every quoted piece is already on a proforma invoice. Add an item below if you need more.' : 'No items. Add at least one below.'}</p>
          ) : (
            <div className="table-scroll">
              <table className="proforma-items">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Colour</th>
                    <th>Article ref.</th>
                    <th>Delivery</th>
                    <th className="right">Pieces</th>
                    <th className="right">Per piece</th>
                    <th className="right">Amount</th>
                    {mayChange && <th />}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const q = quotedFor(r, quotedItems);
                    const name = `${describe(r)}, ${r.color}`;
                    return (
                      <tr key={r.key}>
                        <td>
                          {describe(r)}
                          <div className="hint">{[r.quality, r.pileYarn, `${r.gsm} GSM`].filter(Boolean).join(', ')}</div>
                        </td>
                        <td>
                          <input aria-label={`Colour of ${name}`} value={r.color} onChange={(e) => change(r, { color: e.target.value })} />
                        </td>
                        <td>
                          <input aria-label={`Article ref. of ${name}`} value={r.articleRef ?? ''} onChange={(e) => change(r, { articleRef: e.target.value })} />
                        </td>
                        <td>
                          <input aria-label={`Delivery of ${name}`} placeholder={mayChange ? 'e.g. March 2027' : undefined} value={r.delivery ?? ''} onChange={(e) => change(r, { delivery: e.target.value })} />
                        </td>
                        <td className="right">
                          <NumberInput aria-label={`Pieces of ${name}`} min={1} step={1} value={r.qty} onChange={(qty) => change(r, { qty })} />
                          {q ? (
                            <div className="hint">
                              of {num(q.quotedQty)} quoted
                              {q.onOthers > 0 && `, ${num(q.onOthers)} on others`}
                            </div>
                          ) : (
                            <div className="hint">no longer in the quote</div>
                          )}
                        </td>
                        <td className="right">{money(r.unitPrice, currency)}</td>
                        <td className="right">{money(amountOf(r), currency)}</td>
                        {mayChange && (
                          <td className="right">
                            <div className="row-actions">
                              <button type="button" className="btn small" aria-label={`Split ${name}`} disabled={r.qty < 2} onClick={() => setSplitting(r)}>
                                Split
                              </button>
                              <button type="button" className="btn small danger-ghost" aria-label={`Remove ${name}`} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
                                Remove
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={4}>Total</th>
                    <th className="right">{num(rows.reduce((s, r) => s + r.qty, 0))}</th>
                    <th />
                    <th className="right">{money(total, currency)}</th>
                    {mayChange && <th />}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {mayChange && addable.length > 0 && (
            <div className="add-item">
              <select
                aria-label="Add an item from the quote"
                value=""
                onChange={(e) => {
                  const q = addable[Number(e.target.value)];
                  setRows([...rows, rowFromQuote(q, Math.max(q.quotedQty - q.onOthers, 0) || q.quotedQty)]);
                }}
              >
                <option value="" disabled>
                  Add an item from the quote
                </option>
                {addable.map((q, i) => (
                  <option key={`${q.quoteLineId}:${q.itemIndex}`} value={i}>
                    Set {q.setNo}: {describe(q)}, {q.color}
                    {q.articleRef ? `, ${q.articleRef}` : ''} ({num(Math.max(q.quotedQty - q.onOthers, 0))} left)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="panel">
          <h3>Terms</h3>
          <p className="hint" style={{ marginTop: 0 }}>
            Filled in from the quote. A change here applies to this proforma only. Empty terms are not printed.
          </p>
          <div className="form-grid wide">
            <Field>
              <label>Payment terms</label>
              <input value={form.paymentTerms} onChange={set('paymentTerms')} />
            </Field>
            <Field>
              <label>Delivery terms</label>
              <input value={form.deliveryTerms} onChange={set('deliveryTerms')} />
            </Field>
            <Field>
              <label>Shipment</label>
              <input value={form.shipment} onChange={set('shipment')} placeholder={mayChange ? 'e.g. Within 60 days of the advance' : undefined} />
            </Field>
            <Field>
              <label>Port of loading</label>
              <input value={form.portOfLoading} onChange={set('portOfLoading')} />
            </Field>
            <Field>
              <label>Port of discharge</label>
              <input value={form.portOfDischarge} onChange={set('portOfDischarge')} />
            </Field>
          </div>
          <div className="form-grid wide" style={{ marginTop: 14 }}>
            <Field>
              <label>
                Other terms <span className="muted">one per line</span>
              </label>
              <textarea rows={5} value={form.otherTerms} onChange={set('otherTerms')} />
            </Field>
            <Field>
              <label>
                Bank details <span className="muted">one per line</span>
              </label>
              <textarea rows={5} value={form.bankDetails} onChange={set('bankDetails')} placeholder={mayChange ? 'Can be filled in once for all, under General settings' : undefined} />
            </Field>
          </div>
        </div>
      </fieldset>

      {splitting && (
        <SplitModal
          row={splitting}
          name={`${describe(splitting)}, ${splitting.color}`}
          onClose={() => setSplitting(null)}
          onSplit={(qty, delivery) => {
            setRows(splitRow(rows, splitting.key, qty, delivery));
            setSplitting(null);
          }}
        />
      )}
      {cancelling && (
        <Modal title={`Cancel ${proforma.number}?`} onClose={() => setCancelling(false)} error={error}>
          <p style={{ marginTop: 0 }}>Its quantities become free for another proforma invoice. It stays in the list, marked as cancelled, and its number is not used again. This can&apos;t be undone.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setCancelling(false)}>
              Keep it
            </button>
            <button className="btn danger" onClick={cancel} disabled={busy}>
              Cancel proforma
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function SplitModal({ row, name, onClose, onSplit }: { row: Row; name: string; onClose: () => void; onSplit: (qty: number, delivery: string) => void }) {
  const [qty, setQty] = useState(Math.floor(row.qty / 2));
  const [delivery, setDelivery] = useState('');
  const valid = Number.isInteger(qty) && qty > 0 && qty < row.qty;
  return (
    <Modal title={`Split ${name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSplit(qty, delivery.trim());
        }}
      >
        <div className="form-grid">
          <Field>
            <label>Pieces for the new row</label>
            <NumberInput min={1} max={row.qty - 1} step={1} value={qty} onChange={setQty} />
          </Field>
          <Field>
            <label>Its delivery (optional)</label>
            <input value={delivery} onChange={(e) => setDelivery(e.target.value)} placeholder="e.g. March 2027" />
          </Field>
        </div>
        <p className={valid ? 'hint' : 'field-error'}>{valid ? `${num(row.qty - qty)} of the ${num(row.qty)} stay on the first row.` : `Enter whole pieces, from 1 to ${num(row.qty - 1)}.`}</p>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" disabled={!valid}>
            Split row
          </button>
        </div>
      </form>
    </Modal>
  );
}
