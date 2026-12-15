import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api';
import type { GreigeRouteFigures, GreigeScenario, GreigeScenarioItem, GreigeScenarioSegment, QuoteLine } from '../types';
import { Alert } from './Alert';

type AvailableItem = Extract<GreigeScenarioItem, { available: true }>;

const inr = (v: number, dp = 2) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const inrWhole = (v: number) => `₹${Math.round(v).toLocaleString('en-IN')}`;
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
const signed = (v: number, f: (x: number) => string) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${f(Math.abs(v))}`;

// "Buy the greige instead of making it?" - what the quoted price earns if the fabric is bought at
// the price you type. The quote is never changed; this only recosts it. Supervisor/Admin/Finance.
export function GreigeScenarioPanel({ quoteId, line, onClose }: { quoteId: number; line: QuoteLine; onClose: () => void }) {
  const [data, setData] = useState<GreigeScenario | null>(null);
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unit, setUnit] = useState<'kg' | 'piece'>('kg');
  const [itemKey, setItemKey] = useState<string>('');

  async function run(currentPrices: Record<number, string>) {
    setBusy(true);
    setError(null);
    try {
      const list = Object.entries(currentPrices)
        .map(([segmentId, v]) => ({ segmentId: Number(segmentId), greigePricePerKg: Number(v) }))
        .filter((p) => Number.isFinite(p.greigePricePerKg) && p.greigePricePerKg > 0 && currentPrices[p.segmentId] !== '');
      for (const [segmentId, v] of Object.entries(currentPrices)) {
        if (v !== '' && !(Number(v) > 0)) throw new Error(`Enter a price above 0 for segment ${segmentId}.`);
      }
      setData(await api.post<GreigeScenario>(`/quotes/${quoteId}/lines/${line.id}/greige-scenario`, { prices: list }));
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    run({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.id]);

  const usable = useMemo(() => (data?.segments ?? []).filter((s) => s.applicable), [data]);
  const items = useMemo(() => usable.flatMap((s) => s.items.filter((i): i is AvailableItem => i.available).map((i) => ({ seg: s, item: i }))), [usable]);
  const picked = items.find((x) => `${x.seg.segmentId}:${x.item.itemId}` === itemKey) ?? items[0];
  const anyOutside = !!data?.anyOutsidePrice;
  const t = data?.totals;

  if (!data) return <div className="panel" style={{ marginTop: 12 }}>{error ? <Alert type="error">{error}</Alert> : <p className="muted" style={{ margin: 0 }}>Loading...</p>}</div>;

  const k = (v: number, item: AvailableItem) => (unit === 'piece' ? (v * item.pieceWeightGrams) / 1000 : v);
  const fmt = (v: number) => inr(v);

  const rows = (item: AvailableItem, fabricLabel: string): { label: string; a: number; b: number | null; kind?: 'total' | 'pct' | 'sub' }[] => {
    const i = item.internal;
    const o = item.outside;
    const line = (label: string, pick: (f: GreigeRouteFigures) => number, kind?: 'total' | 'pct' | 'sub') => ({ label, a: pick(i), b: o ? pick(o) : null, kind });
    const base = [
      line(`Yarn (in-house)  /  ${fabricLabel} purchase`, (f) => f.lines.fabric),
      line('Weaving + sizing', (f) => f.lines.weaving),
      line('Velour / processing charges', (f) => f.lines.otherProcessing),
      line('Transport - local', (f) => f.lines.transport),
      line('Stitching + packing + accessories', (f) => f.lines.stitchingPackingAccessories),
      line('W.C. interest', (f) => f.lines.wcInterest),
      line('Freight - export', (f) => f.lines.freight),
      line('LC interest', (f) => f.lines.lcInterest),
      line('Total cost', (f) => f.cost, 'total'),
      line('Quoted selling price (unchanged)', (f) => f.price),
    ];
    if (i.commission > 0) base.push(line('Commission', (f) => f.commission));
    base.push(line('Margin', (f) => f.margin, 'total'), line('Margin % of selling price', (f) => f.marginPct, 'pct'));
    if (i.incentive > 0) {
      base.push(line('DBK + ROSCTL (on selling price)', (f) => f.incentive, 'sub'), line('Margin incl. DBK + ROSCTL', (f) => f.marginInclIncentive, 'total'), line('...as % of selling price', (f) => f.marginInclIncentivePct, 'pct'));
    }
    return base;
  };

  const verdictSeg = usable.find((s) => s.greigePricePerKg != null);
  const better = t ? t.outside.margin >= t.internal.margin : false;

  return (
    <div className="panel" style={{ marginTop: 12, borderColor: '#bfe0f5', background: '#fbfdff' }}>
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <div>
          <h4 style={{ margin: 0 }}>What if we buy the greige instead of making it?</h4>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
            The quoted price stays exactly as it is. Enter the supplier's price for the fabric and see what margin this quote would then earn. Nothing is saved.
          </div>
        </div>
        <button className="btn small" onClick={onClose}>
          Close
        </button>
      </div>
      {error && <Alert type="error">{error}</Alert>}

      {data.segments.map((seg) => (
        <SegmentInput key={seg.segmentId} seg={seg} value={prices[seg.segmentId] ?? ''} busy={busy} onChange={(v) => setPrices({ ...prices, [seg.segmentId]: v })} onRun={() => run(prices)} />
      ))}
      {usable.length === 0 && <Alert type="warning">This set has nothing made in-house to compare: every product in it is already bought in.</Alert>}

      {t && anyOutside && (
        <>
          <div className={`alert ${better ? 'success' : 'warning'}`} style={{ marginTop: 12, marginBottom: 10 }}>
            <strong>
              {better ? 'Buying is better' : 'Making it yourself is better'}
              {verdictSeg?.breakEvenGreigePricePerKg != null && verdictSeg.greigePricePerKg != null
                ? ` - at ${inr(verdictSeg.greigePricePerKg)}/kg vs ${inr(verdictSeg.breakEvenGreigePricePerKg)}/kg to make it in-house.`
                : '.'}
            </strong>{' '}
            Margin on the quoted price goes from {pct(t.internal.marginPct)} to {pct(t.outside.marginPct)} ({signed(t.outside.marginPct - t.internal.marginPct, (x) => `${(x * 100).toFixed(2)} pts`)}); over this order ({Math.round(t.orderKg).toLocaleString('en-IN')} kg) that is {inrWhole(t.internal.margin)} → {inrWhole(t.outside.margin)} ({signed(t.outside.margin - t.internal.margin, inrWhole)}).
          </div>

          <div className="highlight-stats" style={{ marginBottom: 12 }}>
            <div className="stat-tile">
              <div className="stat-label">Margin - make in-house</div>
              <div className="stat-value">{pct(t.internal.marginPct)}</div>
              <div className="muted" style={{ fontSize: 11 }}>{inrWhole(t.internal.margin)} on the order</div>
            </div>
            <div className="stat-tile" style={{ background: better ? 'var(--success-bg)' : 'var(--warning-bg)' }}>
              <div className="stat-label">Margin - buy greige</div>
              <div className="stat-value">{pct(t.outside.marginPct)}</div>
              <div className="muted" style={{ fontSize: 11 }}>{inrWhole(t.outside.margin)} on the order</div>
            </div>
            {t.internal.incentive > 0 && (
              <>
                <div className="stat-tile">
                  <div className="stat-label">Incl. DBK + ROSCTL - in-house</div>
                  <div className="stat-value">{pct(t.internal.marginInclIncentivePct)}</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-label">Incl. DBK + ROSCTL - buy</div>
                  <div className="stat-value">{pct(t.outside.marginInclIncentivePct)}</div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {picked && (
        <div style={{ marginTop: 8 }}>
          <div className="toolbar" style={{ marginBottom: 6 }}>
            <div className="tag-row" style={{ alignItems: 'center' }}>
              <strong style={{ fontSize: 13 }}>Cost and margin, side by side</strong>
              {items.length > 1 && (
                <select value={`${picked.seg.segmentId}:${picked.item.itemId}`} onChange={(e) => setItemKey(e.target.value)} aria-label="Which size">
                  {items.map((x) => (
                    <option key={`${x.seg.segmentId}:${x.item.itemId}`} value={`${x.seg.segmentId}:${x.item.itemId}`}>
                      {x.seg.productCode} - {x.item.itemTypeName} {x.item.widthCm}x{x.item.lengthCm}cm
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="tag-row">
              <button className={`btn small ${unit === 'kg' ? 'primary' : ''}`} onClick={() => setUnit('kg')}>
                Per kg
              </button>
              <button className={`btn small ${unit === 'piece' ? 'primary' : ''}`} onClick={() => setUnit('piece')}>
                Per piece ({Math.round(picked.item.pieceWeightGrams)} g)
              </button>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>INR {unit === 'kg' ? 'per kg of finished product' : 'per piece'}</th>
                <th className="right">Make in-house</th>
                <th className="right">Buy {picked.seg.fabricLabel.toLowerCase()}</th>
                <th className="right">Difference</th>
              </tr>
            </thead>
            <tbody>
              {rows(picked.item, picked.seg.fabricLabel).map((r) => {
                const isPct = r.kind === 'pct';
                const f = (v: number) => (isPct ? pct(v) : fmt(k(v, picked.item)));
                const diff = r.b == null ? null : r.b - r.a;
                const strong = r.kind === 'total';
                const costRow = r.label.includes('cost') || r.label.startsWith('Yarn') || r.label.startsWith('Weaving') || r.label.startsWith('Velour') || r.label.startsWith('Transport') || r.label.startsWith('Stitching') || r.label.includes('interest') || r.label.startsWith('Freight');
                const good = diff == null ? undefined : costRow ? diff < -1e-9 : diff > 1e-9;
                const bad = diff == null ? undefined : costRow ? diff > 1e-9 : diff < -1e-9;
                return (
                  <tr key={r.label}>
                    <td style={{ fontWeight: strong ? 700 : 400, paddingLeft: r.kind === 'sub' ? 22 : undefined }}>{r.label}</td>
                    <td className="right mono" style={{ fontWeight: strong ? 700 : 400 }}>{f(r.a)}</td>
                    <td className="right mono" style={{ fontWeight: strong ? 700 : 400 }}>{r.b == null ? <span className="muted">-</span> : f(r.b)}</td>
                    <td className="right mono" style={{ color: good ? 'var(--success)' : bad ? 'var(--danger)' : 'var(--text-muted)', fontWeight: strong ? 700 : 400 }}>
                      {diff == null || Math.abs(diff) < 1e-9 ? '-' : isPct ? signed(diff, (x) => `${(x * 100).toFixed(2)} pts`) : signed(diff, (x) => fmt(k(x, picked.item)))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {picked.item.outside && picked.item.sameMarginPricePerKg != null && (
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
              To keep the original {pct(picked.item.internal.marginPct)} margin you could quote {inr(unit === 'piece' ? k(picked.item.sameMarginPricePerKg, picked.item) : picked.item.sameMarginPricePerKg)} per {unit === 'piece' ? 'piece' : 'kg'}
              {picked.item.sameMarginRatePerPiece != null ? ` (${data.currency} ${picked.item.sameMarginRatePerPiece.toFixed(4)} per piece, against ${picked.item.quotedRatePerPiece != null ? picked.item.quotedRatePerPiece.toFixed(4) : '-'} quoted)` : ''} instead of {inr(unit === 'piece' ? k(picked.item.internal.price, picked.item) : picked.item.internal.price)}.
            </p>
          )}
          {picked.item.termsChangedSincePriced && (
            <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>Note: margin or interest terms have changed since this price was set. The quoted price is still the one used here; costs use today's terms.</p>
          )}
        </div>
      )}
      <p className="muted" style={{ fontSize: 11, margin: '12px 0 0' }}>
        Not in these numbers: the supplier's minimum order and lead time, payment terms (advance vs credit), quality and rejection risk on bought fabric, and any inward freight not already in the price you enter. Everything after weaving is costed exactly as for the in-house route.
      </p>
    </div>
  );
}

function SegmentInput({ seg, value, busy, onChange, onRun }: { seg: GreigeScenarioSegment; value: string; busy: boolean; onChange: (v: string) => void; onRun: () => void }) {
  if (!seg.applicable) {
    return (
      <p className="muted" style={{ fontSize: 13 }}>
        <strong>{seg.productCode}</strong>: {seg.reason}
      </p>
    );
  }
  const unavailable = seg.items.filter((i) => !i.available) as Extract<GreigeScenarioItem, { available: false }>[];
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 10 }}>
      <div className="field" style={{ minWidth: 260 }}>
        <label>
          {seg.productCode}: {seg.fabricLabel.toLowerCase()} purchase price (₹ per kg of fabric)
        </label>
        <input
          type="number"
          min={0}
          step="0.01"
          value={value}
          placeholder="e.g. 280"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onRun()}
        />
      </div>
      <button className="btn primary" disabled={busy} onClick={onRun}>
        {busy ? 'Working...' : 'Compare'}
      </button>
      {seg.breakEvenGreigePricePerKg != null && (
        <div style={{ fontSize: 13 }}>
          <div className="muted" style={{ fontSize: 12 }}>Making it in-house costs</div>
          <strong>{inr(seg.breakEvenGreigePricePerKg)}</strong> <span className="muted">per kg of {seg.fabricLabel.toLowerCase()} (break-even)</span>
        </div>
      )}
      {unavailable.map((u) => (
        <div key={u.itemId} className="muted" style={{ fontSize: 12, flexBasis: '100%' }}>
          {u.itemTypeName}: {u.reason}
        </div>
      ))}
    </div>
  );
}
