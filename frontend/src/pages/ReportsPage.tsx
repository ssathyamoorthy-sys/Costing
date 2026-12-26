import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../api';
import { useAuth, useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { ReportTable } from '../components/ReportTable';
import { SearchableSelect } from '../components/SearchableSelect';
import { StatusBadge } from '../components/StatusBadge';
import { pct } from '../lib/format';
import { shortQuoteNo, statusLabel } from '../lib/quoteStatus';
import type { Customer, Product, RawMaterial } from '../types';

/** Fetches whatever `path` points at. A slow answer to a filter that has since changed is thrown away, and
 * a failure is reported rather than leaving "Loading..." up for good. Null means nothing to fetch yet. */
function useFetched<T>(path: string | null, initial: T) {
  const [state, setState] = useState<{ data: T; loading: boolean; error: string | null }>({ data: initial, loading: path !== null, error: null });
  useEffect(() => {
    if (path === null) {
      setState({ data: initial, loading: false, error: null });
      return;
    }
    let current = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    api
      .get<T>(path)
      .then((data) => current && setState({ data, loading: false, error: null }))
      .catch((e) => current && setState({ data: initial, loading: false, error: errorMessage(e) }));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return state;
}

function useDateRange() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const fields = (
    <>
      <Field>
        <label>From</label>
        <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
      </Field>
      <Field>
        <label>To</label>
        <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
      </Field>
    </>
  );
  return { qs, fields };
}

interface StatusRow {
  status: string;
  currency: string;
  count: number;
  totalValue: number;
}

function PipelineSummaryReport() {
  const range = useDateRange();
  const { data, loading, error } = useFetched<StatusRow[]>(`/reports/pipeline-summary?${range.qs}`, []);
  return (
    <ReportTable
      file="quote-pipeline"
      filters={range.fields}
      {...{ rows: data, loading, error }}
      empty="No quotes were created in these dates."
      columns={[
        { key: 'status', label: 'Status', value: (r) => statusLabel(r.status), show: (r) => <StatusBadge status={r.status} /> },
        { key: 'currency', label: 'Currency', value: (r) => r.currency },
        { key: 'count', label: 'Quotes', kind: 'count', value: (r) => r.count },
        { key: 'totalValue', label: 'Total value', kind: 'money', value: (r) => r.totalValue },
      ]}
    />
  );
}

function WinLossReport() {
  const range = useDateRange();
  const { data, loading, error } = useFetched<{ rows: StatusRow[]; totalQuotes: number }>(`/reports/win-loss?${range.qs}`, { rows: [], totalQuotes: 0 });
  return (
    <ReportTable
      file="win-loss"
      filters={range.fields}
      note="Dates go by when each quote was last changed, which is normally when its outcome was recorded."
      {...{ rows: data.rows, loading, error }}
      empty="No quotes were won or lost in these dates."
      columns={[
        { key: 'status', label: 'Outcome', value: (r) => statusLabel(r.status), show: (r) => <StatusBadge status={r.status} /> },
        { key: 'currency', label: 'Currency', value: (r) => r.currency },
        { key: 'count', label: 'Quotes', kind: 'count', value: (r) => r.count },
        { key: 'share', label: 'Share of all', kind: 'percent', value: (r) => (data.totalQuotes ? r.count / data.totalQuotes : null) },
        { key: 'totalValue', label: 'Total value', kind: 'money', value: (r) => r.totalValue },
      ]}
    />
  );
}

interface SalesByCustomerRow {
  customerId: number;
  customerName: string;
  region: string;
  currency: string;
  quoteCount: number;
  quotedValue: number;
  convertedCount: number;
  convertedValue: number;
  winRate: number;
}
function SalesByCustomerReport() {
  const range = useDateRange();
  const { data, loading, error } = useFetched<SalesByCustomerRow[]>(`/reports/sales-by-customer?${range.qs}`, []);
  return (
    <ReportTable
      file="sales-by-customer"
      filters={range.fields}
      {...{ rows: data, loading, error }}
      empty="No quotes were created in these dates."
      columns={[
        { key: 'customerName', label: 'Customer', value: (r) => r.customerName },
        { key: 'region', label: 'Region', value: (r) => r.region },
        { key: 'quoteCount', label: 'Quotes', kind: 'count', value: (r) => r.quoteCount },
        { key: 'quotedValue', label: 'Quoted value', kind: 'money', value: (r) => r.quotedValue },
        { key: 'convertedCount', label: 'Orders', kind: 'count', value: (r) => r.convertedCount },
        { key: 'convertedValue', label: 'Order value', kind: 'money', value: (r) => r.convertedValue },
        { key: 'winRate', label: 'Win rate', kind: 'percent', value: (r) => r.winRate },
      ]}
    />
  );
}

interface SalesByRegionRow {
  region: string;
  currency: string;
  count: number;
  quotedValue: number;
  convertedValue: number;
}
function SalesByRegionReport() {
  const range = useDateRange();
  const { data, loading, error } = useFetched<SalesByRegionRow[]>(`/reports/sales-by-region?${range.qs}`, []);
  return (
    <ReportTable
      file="sales-by-region"
      filters={range.fields}
      {...{ rows: data, loading, error }}
      empty="No quotes were created in these dates."
      columns={[
        { key: 'region', label: 'Region', value: (r) => r.region },
        { key: 'currency', label: 'Currency', value: (r) => r.currency },
        { key: 'count', label: 'Quotes', kind: 'count', value: (r) => r.count },
        { key: 'quotedValue', label: 'Quoted value', kind: 'money', value: (r) => r.quotedValue },
        { key: 'convertedValue', label: 'Order value', kind: 'money', value: (r) => r.convertedValue },
      ]}
    />
  );
}

interface MarginRow {
  label: string;
  currency: string;
  itemCount: number;
  avgMarginPct: number;
  avgEffectiveMarginPctInclDbk: number;
  totalProfit: number;
}
function MarginProfitabilityReport() {
  const [groupBy, setGroupBy] = useState<'customer' | 'product'>('customer');
  const { data, loading, error } = useFetched<MarginRow[]>(`/reports/margin-profitability?groupBy=${groupBy}`, []);
  return (
    <ReportTable
      file={`margin-by-${groupBy}`}
      filters={
        <Field>
          <label>Group by</label>
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as 'customer' | 'product')}>
            <option value="customer">Customer</option>
            <option value="product">Product</option>
          </select>
        </Field>
      }
      {...{ rows: data, loading, error }}
      empty="Nothing has been priced yet."
      columns={[
        { key: 'label', label: groupBy === 'customer' ? 'Customer' : 'Product', value: (r) => r.label },
        { key: 'itemCount', label: 'Items', kind: 'count', value: (r) => r.itemCount },
        { key: 'avgMarginPct', label: 'Average margin', kind: 'percent', value: (r) => r.avgMarginPct },
        { key: 'inclDbk', label: 'Average margin with DBK', kind: 'percent', value: (r) => r.avgEffectiveMarginPctInclDbk },
        { key: 'totalProfit', label: 'Total profit (after commission, with DBK)', kind: 'money', value: (r) => r.totalProfit },
      ]}
    />
  );
}

interface ErosionRow {
  quoteId: number;
  quoteNo: string;
  customerName: string;
  currency: string;
  status: string;
  locked: boolean;
  firstQuotedValue: number;
  currentValue: number;
  dropPct: number;
}
const quoteLink = (r: { quoteId: number; quoteNo: string }) => (
  <Link to={`/quotes/${r.quoteId}`} title={r.quoteNo}>
    {shortQuoteNo(r.quoteNo)}
  </Link>
);
function PriceErosionReport() {
  const { data, loading, error } = useFetched<ErosionRow[]>('/reports/price-erosion', []);
  return (
    <ReportTable
      file="price-negotiation"
      note="Only quotes whose price changed after they were first quoted appear here."
      {...{ rows: data, loading, error }}
      empty="No quote has been renegotiated yet."
      columns={[
        { key: 'quoteNo', label: 'Quote', value: (r) => r.quoteNo, show: quoteLink },
        { key: 'customerName', label: 'Customer', value: (r) => r.customerName },
        { key: 'status', label: 'Status', value: (r) => statusLabel(r.status) + (r.locked ? ', locked' : ''), show: (r) => <StatusBadge status={r.status} /> },
        { key: 'firstQuotedValue', label: 'First quoted', kind: 'money', value: (r) => r.firstQuotedValue },
        { key: 'currentValue', label: 'Now', kind: 'money', value: (r) => r.currentValue },
        { key: 'dropPct', label: 'Drop', kind: 'percent', value: (r) => r.dropPct },
      ]}
    />
  );
}

interface DbkRow {
  hsCode: string;
  description: string;
  currency: string;
  itemCount: number;
  totalIncentiveValue: number;
}
function DbkSummaryReport() {
  const { data, loading, error } = useFetched<DbkRow[]>('/reports/dbk-summary', []);
  return (
    <ReportTable
      file="duty-drawback"
      {...{ rows: data, loading, error }}
      empty="No quoted item has an HSN code yet. Choose one on the item to see its incentive here."
      columns={[
        { key: 'hsCode', label: 'HS code', value: (r) => r.hsCode },
        { key: 'description', label: 'Description', value: (r) => r.description },
        { key: 'itemCount', label: 'Items', kind: 'count', value: (r) => r.itemCount },
        { key: 'totalIncentiveValue', label: 'Total incentive', kind: 'money', value: (r) => r.totalIncentiveValue },
      ]}
    />
  );
}

interface LockedRow {
  quoteId: number;
  finalReferenceNo: string;
  quoteNo: string;
  customerName: string;
  lockedBy: string;
  lockedAt: string;
  status: string;
  currency: string;
  finalValue: number;
}
function LockedRegisterReport() {
  const { data, loading, error } = useFetched<LockedRow[]>('/reports/locked-register', []);
  return (
    <ReportTable
      file="locked-quotes"
      {...{ rows: data, loading, error }}
      empty="No quote has been locked yet."
      columns={[
        { key: 'finalReferenceNo', label: 'CVN', value: (r) => r.finalReferenceNo },
        { key: 'quoteNo', label: 'Quote', value: (r) => r.quoteNo, show: quoteLink },
        { key: 'customerName', label: 'Customer', value: (r) => r.customerName },
        { key: 'lockedBy', label: 'Locked by', value: (r) => r.lockedBy },
        { key: 'lockedAt', label: 'Locked', kind: 'dateTime', value: (r) => r.lockedAt },
        { key: 'status', label: 'Status', value: (r) => statusLabel(r.status), show: (r) => <StatusBadge status={r.status} /> },
        { key: 'finalValue', label: 'Final value', kind: 'money', value: (r) => r.finalValue },
      ]}
    />
  );
}

interface TurnaroundRow {
  merchandiserName: string;
  count: number;
  avgTurnaroundHours: number;
}
function ApprovalTurnaroundReport() {
  const { data, loading, error } = useFetched<TurnaroundRow[]>('/reports/approval-turnaround', []);
  return (
    <ReportTable<TurnaroundRow & { currency?: string }>
      file="approval-turnaround"
      note="From submitting a quote to its approval."
      {...{ rows: data, loading, error }}
      empty="No quote has been submitted and approved yet."
      columns={[
        { key: 'merchandiserName', label: 'Merchandiser', value: (r) => r.merchandiserName },
        { key: 'count', label: 'Quotes', kind: 'count', value: (r) => r.count },
        { key: 'hours', label: 'Average hours', kind: 'number', value: (r) => r.avgTurnaroundHours },
      ]}
    />
  );
}

interface RateHistoryRow {
  materialCode: string;
  pricePerKg: number;
  validFrom: string;
  validTo: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  enteredBy: string;
  approvedBy: string;
  currency?: string;
}
const RATE_STATUS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' };
function RawMaterialHistoryReport() {
  const [materialId, setMaterialId] = useState<number | ''>('');
  const materials = useFetched<RawMaterial[]>('/raw-materials', []);
  const { data, loading, error } = useFetched<RateHistoryRow[]>(`/reports/raw-material-history${materialId ? `?rawMaterialId=${materialId}` : ''}`, []);
  return (
    <ReportTable
      file="raw-material-rates"
      filters={
        <Field style={{ width: 260 }}>
          <label>Material</label>
          <SearchableSelect<number> value={materialId} onChange={setMaterialId} options={materials.data.map((m) => ({ value: m.id, label: m.code }))} placeholder="All materials" />
        </Field>
      }
      {...{ rows: data, loading, error: error ?? materials.error }}
      empty="No rates on file."
      columns={[
        { key: 'materialCode', label: 'Material', value: (r) => r.materialCode },
        { key: 'pricePerKg', label: 'Rate per kg', kind: 'money', value: (r) => r.pricePerKg },
        { key: 'validFrom', label: 'Valid from', kind: 'date', value: (r) => r.validFrom },
        { key: 'validTo', label: 'Valid to', kind: 'date', value: (r) => r.validTo },
        { key: 'status', label: 'Status', value: (r) => RATE_STATUS[r.status], show: (r) => <span className={`badge ${r.status.toLowerCase()}`}>{RATE_STATUS[r.status]}</span> },
        { key: 'enteredBy', label: 'Entered by', value: (r) => r.enteredBy },
        { key: 'approvedBy', label: 'Decided by', value: (r) => r.approvedBy },
      ]}
    />
  );
}

const MASTERS = {
  customers: { label: 'Customers', columns: { name: 'Name', region: 'Region', countries: 'Countries', currency: 'Currency', paymentTerms: 'Payment terms' } },
  products: { label: 'Products', columns: { code: 'Code', name: 'Name', weavingWastagePct: 'Weaving wastage', rejectionPct: 'Rejection', active: 'Active' } },
  'raw-materials': { label: 'Raw materials', columns: { code: 'Code', description: 'Description' } },
};
type MasterRow = Record<string, unknown> & { currency?: string };
function MasterDataReport() {
  const [which, setWhich] = useState<keyof typeof MASTERS>('customers');
  const { data, loading, error } = useFetched<MasterRow[]>(`/${which}`, []);
  return (
    <ReportTable
      key={which}
      file={which}
      filters={
        <Field>
          <label>Master</label>
          <select value={which} onChange={(e) => setWhich(e.target.value as keyof typeof MASTERS)}>
            {Object.entries(MASTERS).map(([key, m]) => (
              <option key={key} value={key}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
      }
      {...{ rows: data, loading, error }}
      empty="Nothing on file."
      columns={Object.entries(MASTERS[which].columns).map(([key, label]) => ({
        key,
        label,
        kind: key.endsWith('Pct') ? ('percent' as const) : ('text' as const),
        value: (r: MasterRow) => (key === 'countries' ? String(r[key] ?? '').split(',').join(', ') : typeof r[key] === 'boolean' ? (r[key] ? 'Yes' : 'No') : (r[key] as string | number | null)),
      }))}
    />
  );
}

interface PricingHistoryRow {
  date: string;
  quoteNo: string;
  customerName: string;
  itemType: string;
  size: string;
  color: string;
  currency: string;
  ratePerPiece: number | null;
  ratePerKg: number | null;
  fxRate: number | null;
}
function PricingHistoryReport() {
  const [productId, setProductId] = useState<number | ''>('');
  const products = useFetched<Product[]>('/products', []);
  const { data, loading, error } = useFetched<PricingHistoryRow[]>(productId ? `/reports/pricing-history?productId=${productId}` : null, []);
  return (
    <ReportTable
      file="pricing-history"
      filters={
        <Field style={{ width: 300 }}>
          <label>Product</label>
          <SearchableSelect<number>
            value={productId}
            onChange={setProductId}
            options={products.data.map((p) => ({ value: p.id, label: p.code, sublabel: p.name ?? undefined }))}
            placeholder="Choose a product"
          />
        </Field>
      }
      {...{ rows: data, loading, error: error ?? products.error }}
      empty={productId ? 'This product has not been quoted yet.' : 'Choose a product to see every price it has been quoted at.'}
      columns={[
        { key: 'date', label: 'Date', kind: 'date', value: (r) => r.date },
        { key: 'quoteNo', label: 'Quote', value: (r) => r.quoteNo, show: (r) => <span title={r.quoteNo}>{shortQuoteNo(r.quoteNo)}</span> },
        { key: 'customerName', label: 'Customer', value: (r) => r.customerName },
        { key: 'itemType', label: 'Item', value: (r) => r.itemType },
        { key: 'size', label: 'Size (cm)', value: (r) => r.size },
        { key: 'color', label: 'Colour', value: (r) => r.color },
        { key: 'ratePerPiece', label: 'Per piece', kind: 'rate', value: (r) => r.ratePerPiece },
        { key: 'ratePerKg', label: 'Per kg', kind: 'rate', value: (r) => r.ratePerKg },
        { key: 'fxRate', label: 'Exchange rate (₹)', kind: 'number', value: (r) => r.fxRate },
      ]}
    />
  );
}

interface CurrentPricingRow {
  customerName: string;
  productLabel: string;
  itemType: string;
  size: string;
  gsm: number;
  color: string;
  currency: string;
  ratePerPiece: number | null;
  ratePerKg: number | null;
  quoteNo: string;
  asOf: string;
}
function CurrentPricingByCustomerReport() {
  const [customerId, setCustomerId] = useState<number | ''>('');
  const customers = useFetched<Customer[]>('/customers', []);
  const { data, loading, error } = useFetched<CurrentPricingRow[]>(`/reports/current-pricing-by-customer${customerId ? `?customerId=${customerId}` : ''}`, []);
  return (
    <ReportTable
      file="current-pricing"
      note="The latest price quoted to each customer for each article."
      filters={
        <Field style={{ width: 260 }}>
          <label>Customer</label>
          <SearchableSelect<number> value={customerId} onChange={setCustomerId} options={customers.data.map((c) => ({ value: c.id, label: c.name }))} placeholder="All customers" />
        </Field>
      }
      {...{ rows: data, loading, error: error ?? customers.error }}
      empty="Nothing has been quoted yet."
      columns={[
        { key: 'customerName', label: 'Customer', value: (r) => r.customerName },
        { key: 'productLabel', label: 'Product', value: (r) => r.productLabel },
        { key: 'itemType', label: 'Item', value: (r) => r.itemType },
        { key: 'size', label: 'Size (cm)', value: (r) => r.size },
        { key: 'gsm', label: 'GSM', kind: 'count', value: (r) => r.gsm },
        { key: 'color', label: 'Colour', value: (r) => r.color },
        { key: 'ratePerPiece', label: 'Per piece', kind: 'rate', value: (r) => r.ratePerPiece },
        { key: 'ratePerKg', label: 'Per kg', kind: 'rate', value: (r) => r.ratePerKg },
        { key: 'quoteNo', label: 'Quote', value: (r) => r.quoteNo, show: (r) => <span title={r.quoteNo}>{shortQuoteNo(r.quoteNo)}</span> },
        { key: 'asOf', label: 'Quoted', kind: 'date', value: (r) => r.asOf },
      ]}
    />
  );
}

const LOGGED_MASTERS: Record<string, string> = {
  Product: 'Products',
  Customer: 'Customers',
  RawMaterial: 'Raw materials',
  ItemType: 'Item types',
  AccessoryType: 'Accessory types',
  ProcessingCharge: 'Processing charges',
  HsnCode: 'HSN codes',
  ExchangeRate: 'Exchange rates',
  GeneralSetting: 'General settings',
  ScenarioRule: 'Scenario rules',
  Design: 'Product library',
  ProformaInvoice: 'Proforma invoices',
  Rights: 'User rights',
  EmailAlerts: 'Email alerts',
};
const FOR_ADMINS = ['Rights', 'EmailAlerts']; // what only an Admin can change, only an Admin can look up
interface ChangeLogRow {
  id: number;
  entityLabel: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  changes: { field: string; oldValue?: unknown; newValue?: unknown }[];
  changedBy: string;
  createdAt: string;
  currency?: string;
}
const ACTIONS = { CREATE: { label: 'Created', tone: 'approved' }, UPDATE: { label: 'Changed', tone: 'sent' }, DELETE: { label: 'Deleted', tone: 'rejected' } };

/** "weavingWastagePct" -> "Weaving wastage %", "ratePerKg" -> "Rate per kg". */
function fieldName(field: string): string {
  if (field.includes(' ')) return field; // already in words, as rights are
  const words = field
    .replace(/Pct$/, ' %')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\binr\b/, 'INR');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function changeValue(field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return 'blank';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number' && field.endsWith('Pct')) return pct(v);
  if (Array.isArray(v)) return v.map((x) => changeValue('', x)).join('; ') || 'none';
  if (typeof v === 'object') return Object.values(v).filter((x) => x !== null && x !== '').join(' ');
  return String(v);
}
function describeChanges(r: ChangeLogRow): string[] {
  if (r.action === 'DELETE') return [];
  return r.changes
    .filter((c) => r.action === 'UPDATE' || (c.newValue !== null && c.newValue !== undefined && c.newValue !== ''))
    .map((c) => (r.action === 'UPDATE' ? `${fieldName(c.field)}: ${changeValue(c.field, c.oldValue)} to ${changeValue(c.field, c.newValue)}` : `${fieldName(c.field)}: ${changeValue(c.field, c.newValue)}`));
}
function ChangeLogReport() {
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const [entityType, setEntityType] = useState('Product');
  const range = useDateRange();
  range.qs.set('entityType', entityType);
  const { data, loading, error } = useFetched<ChangeLogRow[]>(`/reports/change-log?${range.qs}`, []);
  return (
    <ReportTable
      file="change-log"
      filters={
        <>
          <Field>
            <label>Master</label>
            <select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {Object.entries(LOGGED_MASTERS).filter(([value]) => isAdmin || !FOR_ADMINS.includes(value)).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {range.fields}
        </>
      }
      {...{ rows: data, loading, error }}
      empty="Nothing in this master changed in these dates."
      columns={[
        { key: 'createdAt', label: 'When', kind: 'dateTime', value: (r) => r.createdAt },
        { key: 'changedBy', label: 'By', value: (r) => r.changedBy },
        { key: 'action', label: 'Action', value: (r) => ACTIONS[r.action].label, show: (r) => <span className={`badge ${ACTIONS[r.action].tone}`}>{ACTIONS[r.action].label}</span> },
        { key: 'entityLabel', label: 'Record', value: (r) => r.entityLabel },
        {
          key: 'changes',
          label: 'Changes',
          value: (r) => describeChanges(r).join('; '),
          show: (r) => {
            const lines = describeChanges(r);
            if (lines.length === 0) return '-';
            const list = lines.map((l) => <div key={l}>{l}</div>);
            return lines.length <= 4 ? (
              list
            ) : (
              <details>
                <summary>{r.action === 'CREATE' ? `Saved with ${lines.length} details` : `${lines.length} changes`}</summary>
                {list}
              </details>
            );
          },
        },
      ]}
    />
  );
}

const REPORTS = {
  'pipeline-summary': { label: 'Quote pipeline', group: 'Sales', body: PipelineSummaryReport },
  'win-loss': { label: 'Won and lost', group: 'Sales', body: WinLossReport },
  'sales-by-customer': { label: 'Sales by customer', group: 'Sales', body: SalesByCustomerReport },
  'sales-by-region': { label: 'Sales by region', group: 'Sales', body: SalesByRegionReport },
  'current-pricing-by-customer': { label: 'Current prices', group: 'Prices', body: CurrentPricingByCustomerReport },
  'pricing-history': { label: 'Price history of a product', group: 'Prices', body: PricingHistoryReport },
  'price-erosion': { label: 'Price negotiation', group: 'Prices', body: PriceErosionReport },
  'margin-profitability': { label: 'Margin and profit', group: 'Prices', body: MarginProfitabilityReport, costs: true },
  'dbk-summary': { label: 'Duty drawback (DBK)', group: 'Prices', body: DbkSummaryReport, costs: true },
  'locked-register': { label: 'Locked quotes', group: 'Records', body: LockedRegisterReport },
  'approval-turnaround': { label: 'Approval turnaround', group: 'Records', body: ApprovalTurnaroundReport },
  'raw-material-history': { label: 'Raw material rates', group: 'Records', body: RawMaterialHistoryReport, costs: true },
  'master-data': { label: 'Master data', group: 'Records', body: MasterDataReport },
  'change-log': { label: 'Changes to masters', group: 'Records', body: ChangeLogReport, costs: true },
} satisfies Record<string, { label: string; group: string; body: () => JSX.Element; costs?: boolean }>; // costs: only for whoever sees costs
type ReportId = keyof typeof REPORTS;
const REPORT_LIST = Object.entries(REPORTS) as [ReportId, (typeof REPORTS)[ReportId]][];

export function ReportsPage() {
  const seesCosts = useCan()('quotes.costs');
  const list = REPORT_LIST.filter(([, r]) => seesCosts || !('costs' in r));
  const groups = [...new Set(list.map(([, r]) => r.group))];
  // Which report is open lives in the address, so Back from a quote returns to it.
  const [params, setParams] = useSearchParams();
  const asked = params.get('report') as ReportId;
  const active: ReportId = list.some(([id]) => id === asked) ? asked : 'pipeline-summary';

  const Body = REPORTS[active].body;
  return (
    <div className="report-page">
      <nav className="report-nav" aria-label="Reports">
        {groups.map((group) => (
          <div key={group}>
            <div className="group">{group}</div>
            {list.filter(([, r]) => r.group === group).map(([id, r]) => (
              <Link key={id} to={`/reports?report=${id}`} aria-current={id === active ? 'page' : undefined}>
                {r.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="report-body">
        <select className="report-pick" aria-label="Report" value={active} onChange={(e) => setParams({ report: e.target.value })}>
          {groups.map((group) => (
            <optgroup key={group} label={group}>
              {list.filter(([, r]) => r.group === group).map(([id, r]) => (
                <option key={id} value={id}>
                  {r.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="toolbar">
          <h2>{REPORTS[active].label}</h2>
        </div>
        <Body key={active} />
      </div>
    </div>
  );
}
