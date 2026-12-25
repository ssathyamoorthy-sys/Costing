import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, openBinary, uploadFile, errorMessage } from '../api';
import type {
  AiMatchRef,
  CostCheckResult,
  CostingBreakup,
  CustomerPricingHistoryRow,
  Design,
  ExtractionResult,
  HsnCode,
  Incoterm,
  ItemType,
  Product,
  ProcessingCharge,
  Quote,
  QuoteLine,
  QuoteRevision,
  QuoteTemplate,
  QuoteTemplateGroup,
  QuoteTemplateGroupSummary,
  QuoteTemplateSummary,
  RawMaterial,
  SourcingType,
} from '../types';
import { isGarmentSize, sizeLabel2 } from '../types';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { AiExtractModal } from '../components/AiExtractModal';
import { AssignQuoteModal } from '../components/AssignQuote';
import { DesignPicker } from '../components/DesignPicker';
import { GreigeScenarioPanel } from '../components/GreigeScenarioPanel';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { StatusBadge } from '../components/StatusBadge';
import { useAction } from '../hooks/useAction';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRecentItems } from '../hooks/useRecentItems';
import { ALLOCATED_INCOTERMS, INCOTERM_LABELS, computeFreightAllocation } from '../lib/freightAllocation';
import { Field } from '../components/Field';
import { NumberInput } from '../components/NumberInput';
import { ProformaInvoices } from '../components/ProformaInvoices';
import { count, date, dateTime, money, num, pct, toPercentInput } from '../lib/format';
import { itemSize } from '../lib/itemSize';
import { quoteValue, ratePerSet as storedRatePerSet, shortQuoteNo, statusLabel } from '../lib/quoteStatus';

// Shows a small "AI guessed X" hint only when the AI couldn't confidently match an existing
// master-data record (matchedId is null) - once a real id is matched, the select is already
// pre-filled with it and no hint is needed.
function aiHint(ref?: AiMatchRef | null): string | null {
  if (!ref || ref.matchedId != null || !ref.guessedText) return null;
  return `AI read: "${ref.guessedText}"`;
}

// Inline per-field validation message - only shown once the merchandiser has tried to submit
// an invalid Set form (attemptedSubmit), so a fresh blank form doesn't open already covered in
// red. Mirrors the exact checks formIsValid() makes, just surfaced next to the specific field.
function FieldError({ show, message }: { show: boolean; message: string }) {
  if (!show) return null;
  return <div className="field-error">{message}</div>;
}

/** The margin and the export incentive are both shares of the price, so this share of it is the profit left
 * after cost and commission. Same rule as profitPerPiece() on the server. */
const marginWithDbk = (b: CostingBreakup) => b.effectiveMarginPctInclDbk ?? b.marginPct ?? 0;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const breakupRows: { key: keyof CostingBreakup; label: string }[] = [
  { key: 'yarnCostPerKg', label: 'Yarn cost (BOM, waste-adjusted)' },
  { key: 'weavingSizingCostPerKg', label: 'Weaving + sizing cost' },
  { key: 'firstVelourChargesPerKg', label: 'First velour charges' },
  { key: 'processingChargesPerKg', label: 'Processing charges (colour)' },
  { key: 'secondVelourChargesPerKg', label: 'Second velour charges' },
  { key: 'transportLocalPerKg', label: 'Local transport' },
  { key: 'stitchingPackingPerKg', label: 'Stitching + packing + accessories' },
  { key: 'wcInterestPerKg', label: 'W.C. interest (grossed up)' },
  { key: 'freightExportPerKg', label: 'Export freight' },
  { key: 'lcInterestPerKg', label: 'LC interest (grossed up)' },
  { key: 'subtotalBeforeMargin', label: 'Subtotal before margin/commission' },
  { key: 'marginPerKg', label: 'Margin' },
  { key: 'commissionPerKg', label: 'Commission (grossed up)' },
  { key: 'finalPricePerKgInr', label: 'Final price / kg (INR)' },
];

// Stages a traded product skips (backend/src/costing/sourcing.ts) are always 0 for it - left
// out of its cost stack rather than shown as a column of zeros, and the yarn line is really
// the purchase price.
const SKIPPED_BREAKUP_ROWS: Partial<Record<SourcingType, (keyof CostingBreakup)[]>> = {
  TRADED_SEMI_FINISHED: ['weavingSizingCostPerKg'],
  TRADED_FINISHED: ['weavingSizingCostPerKg', 'firstVelourChargesPerKg', 'processingChargesPerKg', 'secondVelourChargesPerKg', 'stitchingPackingPerKg'],
};
// What a segment is costed as: a product that is made in-house but has been switched to "buy the
// greige" is costed like bought semi-finished fabric (see backend costing/sourcing.ts).
function segmentSourcing(seg: { product?: { sourcingType?: SourcingType }; greigePricePerKg?: number | null; greigeBought?: boolean }): SourcingType | undefined {
  return seg.greigePricePerKg != null || seg.greigeBought ? 'TRADED_SEMI_FINISHED' : seg.product?.sourcingType;
}
function breakupRowsFor(sourcingType: SourcingType | undefined) {
  if (!sourcingType || sourcingType === 'MANUFACTURED') return breakupRows;
  const skipped = SKIPPED_BREAKUP_ROWS[sourcingType] ?? [];
  return breakupRows
    .filter((r) => !skipped.includes(r.key))
    .map((r) => (r.key === 'yarnCostPerKg' ? { ...r, label: 'Purchased material (loss-adjusted)' } : r));
}

interface FormYarnRow {
  slot: string;
  rawMaterialId: number | '';
  mixingPct: number;
  dyeingCostPerKg: number;
  dyeVariant: string;
}
interface FormPackagingCharge {
  description: string;
  ratePerPiece: string;
}
interface FormItem {
  itemTypeId: number | '';
  lengthCm: string;
  widthCm: string;
  fabricConsumptionSqm: string;
  gsm: string;
  qtyPerSet: string;
  hsnCodeId: number | '';
  packagingCharges: FormPackagingCharge[];
}
interface FormSegment {
  productId: number | '';
  yarnComponents: FormYarnRow[];
  items: FormItem[];
  // Set by "Duplicate (same yarn mix)" below - the yarn recipe was deliberately carried over
  // from another segment rather than the product master's own default, so picking a Product
  // for this segment must not silently overwrite it the way it normally would.
  yarnLocked?: boolean;
}
interface SetForm {
  color: string;
  articleRef: string;
  qtySets: string;
  targetPrice: string;
  segments: FormSegment[];
}

function emptyItem(): FormItem {
  return { itemTypeId: '', lengthCm: '', widthCm: '', fabricConsumptionSqm: '', gsm: '', qtyPerSet: '1', hsnCodeId: '', packagingCharges: [] };
}

/** What a saved segment looks like in the form's boxes. A garment is stored as 0 x 0: its length and width
 * start empty, so changing it to a flat item asks for a real size instead of accepting 0. */
function segmentToForm(seg: {
  productId: number;
  yarnComponents: { slot: string; rawMaterialId: number; mixingPct: number; dyeingCostPerKg?: number | null; dyeVariant?: string | null }[];
  items: {
    itemTypeId: number;
    lengthCm: number;
    widthCm: number;
    fabricConsumptionSqm?: number | null;
    gsm: number;
    qtyPerSet: number;
    hsnCodeId?: number | null;
    packagingCharges: { description: string; ratePerPiece: number }[];
  }[];
}): FormSegment {
  return {
    productId: seg.productId,
    yarnComponents: seg.yarnComponents.map((y) => ({
      slot: y.slot,
      rawMaterialId: y.rawMaterialId,
      mixingPct: y.mixingPct,
      dyeingCostPerKg: y.dyeingCostPerKg ?? 0,
      dyeVariant: y.dyeVariant ?? '',
    })),
    items: seg.items.map((it) => ({
      itemTypeId: it.itemTypeId,
      lengthCm: it.lengthCm ? String(it.lengthCm) : '',
      widthCm: it.widthCm ? String(it.widthCm) : '',
      fabricConsumptionSqm: it.fabricConsumptionSqm ? String(it.fabricConsumptionSqm) : '',
      gsm: String(it.gsm),
      qtyPerSet: String(it.qtyPerSet),
      hsnCodeId: it.hsnCodeId ?? '',
      packagingCharges: it.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: String(p.ratePerPiece) })),
    })),
  };
}
const moreThanZero = (v: string) => Number(v) > 0;
const wholeNumber = (v: string) => Number(v) > 0 && Number.isInteger(Number(v));

function breakupOf(item: { costBreakupJson?: string | null }): CostingBreakup | null {
  return item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
}
/** The margin a set was last priced at (every item in a set shares it). Null for roles that aren't sent costs. */
function lineMarginPct(line: QuoteLine): number | null {
  for (const seg of line.segments) for (const item of seg.items) {
    const m = breakupOf(item)?.marginPct;
    if (m != null) return m;
  }
  return null;
}
// The Pile slot carries the towel's loop/terry yarn - the single most commercially relevant
// yarn code to a merchandiser at a glance, so it's surfaced outside the Supervisor-only
// "Yarn recipe" breakdown table. A yarn-dyed product can split "Pile" across several rows
// with different dyeing costs/shades (see dyeVariant) - show the one with the highest
// mixing % as the representative one here.
function pileYarnCode(seg: { yarnComponents: { slot: string; mixingPct: number; rawMaterial?: { code: string } | null }[] }) {
  const pileRows = seg.yarnComponents.filter((c) => c.slot.trim().toLowerCase() === 'pile');
  if (pileRows.length === 0) return null;
  const pile = pileRows.reduce((a, b) => (b.mixingPct > a.mixingPct ? b : a));
  return pile.rawMaterial?.code ?? null;
}
// "Single Product" means truly one simple piece per set (1 segment, 1 item type, 1 pc/set).
// A single item type with qtyPerSet > 1 (e.g. a 4-pack sold as one set) is still a
// bundle-style quantity structure - it needs its own Qty/Set field, not a flattened "N pcs"
// that silently drops the per-set count.
function isSingleLine(segments: { items: { qtyPerSet: number }[] }[]): boolean {
  return segments.length === 1 && segments[0].items.length === 1 && segments[0].items[0].qtyPerSet === 1;
}
function emptySegment(): FormSegment {
  return { productId: '', yarnComponents: [], items: [emptyItem()] };
}
function emptySetForm(): SetForm {
  return { color: '', articleRef: '', qtySets: '1', targetPrice: '', segments: [emptySegment()] };
}

// Replace native window.confirm()/window.prompt() (no styling, block the whole tab, no
// keyboard trap/Escape handling) with Modal-based equivalents - state-driven since a React
// modal can't block execution synchronously the way the native dialogs did, so each call
// site passes its "what to do next" as onConfirm/onSubmit instead of branching on a return
// value inline.
interface ConfirmDialogState {
  title?: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}
interface PromptDialogState {
  title: string;
  message: string;
  defaultValue?: string;
  multiline?: boolean;
  submitLabel?: string;
  // The submit button stays disabled until something is typed (e.g. remarks that must be given).
  required?: boolean;
  onSubmit: (value: string) => void;
}

function PromptDialogModal({ state, onClose }: { state: PromptDialogState; onClose: () => void }) {
  const [value, setValue] = useState(state.defaultValue ?? '');
  return (
    <Modal title={state.title} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        {state.message}
      </p>
      {state.multiline ? (
        // eslint-disable-next-line jsx-a11y/no-autofocus
        <textarea rows={4} style={{ width: '100%' }} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      ) : (
        <input style={{ width: '100%' }} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      )}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={state.required && !value.trim()}
          onClick={() => {
            onClose();
            state.onSubmit(value);
          }}
        >
          {state.submitLabel ?? 'Save'}
        </button>
      </div>
    </Modal>
  );
}

export function QuoteDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [revisions, setRevisions] = useState<QuoteRevision[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [itemTypes, setItemTypes] = useState<ItemType[]>([]);
  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
  const [hsnCodes, setHsnCodes] = useState<HsnCode[]>([]);
  const [colors, setColors] = useState<ProcessingCharge[]>([]);
  // One change to the quote at a time: a second click while the first is on its way does nothing.
  const act = useAction();
  const { error, setError } = act;
  // The set form has its own, so a refusal shows beside its Save button and not at the top of the page.
  const saving = useAction();
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [promptDialog, setPromptDialog] = useState<PromptDialogState | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [costDrift, setCostDrift] = useState<CostCheckResult | null>(null);
  const [costDriftDismissed, setCostDriftDismissed] = useState(false);
  const [costDriftExpanded, setCostDriftExpanded] = useState(false);
  const [costDriftModalOpen, setCostDriftModalOpen] = useState(false);
  // Which quote id the auto-popup has already been shown for in this browser session - so it
  // prompts once per quote (the moment drift is first detected after opening it), not every
  // time load() re-runs afterward (e.g. after an unrelated edit elsewhere on the page).
  const costDriftModalShownForRef = useRef<number | null>(null);
  const [acceptedComponents, setAcceptedComponents] = useState<Record<number, Set<string>>>({});
  const [pricingHistory, setPricingHistory] = useState<CustomerPricingHistoryRow[]>([]);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [uploading, setUploading] = useState<'cost sheet' | 'purchase order' | null>(null);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const [showForm, setShowForm] = useState(false);
  // Goes up each time the form is opened, so opening it for another set starts a fresh comparison for
  // "are there unsaved changes?" and brings the form into view.
  const [formOpened, setFormOpened] = useState(0);
  const [editingLineId, setEditingLineId] = useState<number | null>(null);
  const [form, setForm] = useState<SetForm>(emptySetForm());
  const [mode, setMode] = useState<'single' | 'bundle'>('single');
  const [showYarnEditorSingle, setShowYarnEditorSingle] = useState(false);
  // Which set has the "buy the greige instead?" what-if panel open (null = none).
  const [greigeOpenLineId, setGreigeOpenLineId] = useState<number | null>(null);
  // Which segment the "Pick from library" dialog is open for (null = closed).
  const [designPickerSeg, setDesignPickerSeg] = useState<number | null>(null);
  // "New article (same yarn mix)": which existing set the open form was started from (banner only).
  const [newArticleFromSetNo, setNewArticleFromSetNo] = useState<number | null>(null);
  // Optional "also save this set as a template" on the form itself, so it isn't a separate
  // step after saving.
  const [alsoSaveTemplate, setAlsoSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templates, setTemplates] = useState<QuoteTemplateSummary[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateGroups, setTemplateGroups] = useState<QuoteTemplateGroupSummary[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');

  const [overrideForSegment, setOverrideForSegment] = useState<number | null>(null);
  const [overrideMaterialId, setOverrideMaterialId] = useState<number | ''>('');
  const [overridePrice, setOverridePrice] = useState('');
  const [overrideReason, setOverrideReason] = useState('');

  const [editMarginForLine, setEditMarginForLine] = useState<number | null>(null);
  const [marginInputPct, setMarginInputPct] = useState('');

  const [showTermsEditor, setShowTermsEditor] = useState(false);
  const [termsForm, setTermsForm] = useState({ marginPct: '', commissionPct: '', wcInterestPct: '', lcInterestPct: '' });

  const [assigning, setAssigning] = useState(false);
  const [editingEnquiryNo, setEditingEnquiryNo] = useState(false);
  const [enquiryNoInput, setEnquiryNoInput] = useState('');

  const [editingShipping, setEditingShipping] = useState(false);
  const [shippingForm, setShippingForm] = useState<{ incoterm: '' | Incoterm; freightTerms: string; containerCostTotal: string }>({
    incoterm: '',
    freightTerms: '',
    containerCostTotal: '',
  });

  const [aiHints, setAiHints] = useState<ExtractionResult | null>(null);
  const [showAiExtractForNewSet, setShowAiExtractForNewSet] = useState(false);
  // Set once the merchandiser has tried to save an invalid Set form - turns on the inline
  // per-field error messages below, instead of just silently disabling the submit button (which
  // gave no clue which of the many fields on a long form was the problem).
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  const [recentProducts, pushRecentProduct] = useRecentItems('product');
  const [recentRawMaterials, pushRecentRawMaterial] = useRecentItems('rawMaterial');
  const [recentHsnCodes, pushRecentHsnCode] = useRecentItems('hsnCode');

  // Resolves once the quote itself is back, so a button stays busy until the page shows its result.
  function load(): Promise<void> {
    const loaded = api
      .get<Quote>(`/quotes/${id}`)
      .then(setQuote)
      .catch((e) => setError(errorMessage(e)));
    api
      .get<QuoteRevision[]>(`/quotes/${id}/revisions`)
      .then(setRevisions)
      .catch(() => {});
    // Cost-revision drift: Supervisor/Admin/Finance-Manager-only, same as the itemized cost
    // breakup itself - the backend is an inert no-op for any other role, but there's no point
    // even issuing the request for one. Re-fetched every time load() runs (mount, and after
    // any mutation that already calls load()), so the banner clears itself once stored costs
    // catch up with live ones - including right after "Apply selected" below.
    if (user?.role === 'SUPERVISOR' || user?.role === 'ADMIN' || user?.role === 'FINANCE_MANAGER') {
      api
        .get<CostCheckResult>(`/quotes/${id}/cost-check`)
        .then((result) => {
          setCostDrift(result);
          // Prompt with a modal the moment drift is first found on this quote, rather than
          // relying on the merchandiser/supervisor to notice a banner - this is the "ask
          // whether to apply the new prices" the quote-drift feature exists for. Only once
          // per quote per session (ref, not state, so it survives the many other load() calls
          // a normal editing session triggers without re-popping every time).
          if (result.hasChanged && costDriftModalShownForRef.current !== Number(id)) {
            costDriftModalShownForRef.current = Number(id);
            setCostDriftModalOpen(true);
          }
        })
        .catch(() => {});
      // Same visibility rule as the cost breakup/drift above - a quick reference for the
      // approval decision, never sent to a Merchandiser.
      api
        .get<CustomerPricingHistoryRow[]>(`/quotes/${id}/customer-pricing-history`)
        .then(setPricingHistory)
        .catch(() => {});
    }
    return loaded;
  }
  useDocumentTitle(quote ? `${shortQuoteNo(quote.quoteNo)}, ${quote.customer.name}` : null);
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  function toggleCostDriftComponent(segmentId: number, key: string, allKeysForSegment: string[]) {
    setAcceptedComponents((prev) => {
      const current = prev[segmentId] ?? new Set(allKeysForSegment);
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...prev, [segmentId]: next };
    });
  }

  const acceptedCosts = (costDrift?.lines ?? [])
    .flatMap((line) => line.segments.map((seg) => ({ segmentId: seg.segmentId, keys: [...(acceptedComponents[seg.segmentId] ?? new Set(seg.components.map((c) => c.key)))] })))
    .filter((a) => a.keys.length > 0);
  function applyRevisedCosts() {
    act.run(async () => {
      await api.post(`/quotes/${id}/apply-revised-costs`, { accepted: acceptedCosts });
      setCostDriftExpanded(false);
      setCostDriftModalOpen(false);
      setAcceptedComponents({});
      await load();
    });
  }

  // Shared between the persistent inline banner's expanded state and the auto-popup modal
  // below, so the per-Set/per-component old-vs-new checklist isn't written out twice.
  function renderCostDriftLines() {
    if (!costDrift) return null;
    return costDrift.lines.map((line) => (
      <div key={line.lineId} style={{ marginBottom: 10 }}>
        <strong>{line.color}</strong>: {money(line.oldRate, currency, 4)} to {money(line.newRate, currency, 4)} per set
        {line.segments.map((seg) => {
          const allKeys = seg.components.map((c) => c.key);
          const checked = acceptedComponents[seg.segmentId] ?? new Set(allKeys);
          return (
            <table key={seg.segmentId} style={{ marginTop: 4, marginBottom: 8 }}>
              <thead>
                <tr>
                  {canEditLines && <th style={{ width: 30 }} />}
                  <th>{seg.productCode}</th>
                  <th className="right">Old</th>
                  <th className="right">New</th>
                </tr>
              </thead>
              <tbody>
                {seg.components.map((comp) => (
                  <tr key={comp.key}>
                    {canEditLines && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Use the new ${comp.label}`}
                          checked={checked.has(comp.key)}
                          onChange={() => toggleCostDriftComponent(seg.segmentId, comp.key, allKeys)}
                        />
                      </td>
                    )}
                    <td>{comp.label}</td>
                    <td className="mono muted right">
                      {num(comp.oldValue, 2)} {comp.unit}
                    </td>
                    <td className="mono right">
                      {num(comp.newValue, 2)} {comp.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          );
        })}
      </div>
    ));
  }
  // The error banner renders once, near the top of the page - but most of the buttons that can
  // fail (Match target price, margin overrides, etc.) live inside a Set card far down a long
  // quote. Without this, a failed action looks like it silently did nothing: the error was set,
  // but it's off-screen above the fold and nothing draws the eye back up to it.
  useEffect(() => {
    if (error) window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [error]);
  useEffect(() => {
    // Each master-data list the Set form needs - a silently-failed fetch used to just leave
    // its picker permanently empty with no explanation, which looked like a broken dropdown.
    const onFail = (what: string) => (e: unknown) => setError(`Could not load the ${what}: ${errorMessage(e)}`);
    api.get<Product[]>('/products').then(setProducts).catch(onFail('products'));
    api.get<ItemType[]>('/item-types').then(setItemTypes).catch(onFail('item types'));
    api.get<RawMaterial[]>('/raw-materials').then(setRawMaterials).catch(onFail('raw materials'));
    api.get<ProcessingCharge[]>('/processing-charges').then(setColors).catch(onFail('colours'));
    api.get<HsnCode[]>('/hsn-codes').then(setHsnCodes).catch(onFail('HSN codes'));
  }, []);
  useEffect(() => {
    if (!quote) return;
    const onFail = (e: unknown) => setError(`Could not load this customer's templates: ${errorMessage(e)}`);
    api.get<QuoteTemplateSummary[]>(`/quote-templates?customerId=${quote.customerId}`).then(setTemplates).catch(onFail);
    api.get<QuoteTemplateGroupSummary[]>(`/quote-template-groups?customerId=${quote.customerId}`).then(setTemplateGroups).catch(onFail);
  }, [quote?.customerId]);
  // Arriving here right after "Create from file/email" on the quotes list - the extraction
  // result rides along as router state. Pre-fill the new-set form with it once, then replace
  // the history entry so a refresh/back-nav doesn't re-trigger it (location.state is then
  // undefined, which naturally stops this effect from firing again).
  useEffect(() => {
    const state = location.state as { aiExtraction?: ExtractionResult } | null;
    if (state?.aiExtraction) {
      prefillFromAiExtraction(state.aiExtraction);
      navigate(location.pathname, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  // Arriving here from "Quote this design" in the product library: open a new set already filled
  // in from that design (once its master data has loaded), then clear the router state.
  useEffect(() => {
    const state = location.state as { designPrefill?: { designId: number; sizeIndex: number } } | null;
    const prefill = state?.designPrefill;
    if (!prefill || !quote || products.length === 0) return;
    navigate(location.pathname, { replace: true });
    api
      .get<Design>(`/designs/${prefill.designId}`)
      .then((d) => {
        startNewSet();
        applyDesignToSegment(0, d, prefill.sizeIndex);
      })
      .catch((e) => setError(`Could not load the library design: ${errorMessage(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, products.length, quote?.id]);

  // Unsaved-changes guard for the Set form: a snapshot of `form` is taken right after the form
  // opens (or its content is replaced wholesale - loading a template, an AI pre-fill), and
  // `formDirty` is just whether `form` has since diverged from that snapshot. Warn on tab
  // close/refresh (beforeunload) - the single biggest risk of silently losing a long form's
  // worth of typing - and on the form's own Cancel button.
  const [formBaseline, setFormBaseline] = useState('');
  useEffect(() => {
    if (!formOpened) return;
    setFormBaseline(JSON.stringify(form));
    document.getElementById('set-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpened]);
  const formDirty = showForm && JSON.stringify(form) !== formBaseline;
  useEffect(() => {
    if (!formDirty) return;
    function handler(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [formDirty]);

  if (!quote) return error ? <Alert type="error">{error}</Alert> : <p className="muted">Loading...</p>;

  const isOwner = quote.owner.id === user?.id;
  const isMerchandiser = user?.role === 'MERCHANDISER' || user?.role === 'SENIOR_MERCHANDISER' || user?.role === 'ADMIN';
  const isSupervisor = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  // Finance Manager only ever reviews (full cost/margin visibility, same as Supervisor) and
  // can click Lock & Finalize (CVN creation) - never pricing edits. Every view-only section
  // below is OR'd with isSupervisor; every pricing-mutation button stays isSupervisor-only,
  // nested inside the same section rather than gating the whole section on it.
  const isFinanceManager = user?.role === 'FINANCE_MANAGER' || user?.role === 'ADMIN';
  const isAdmin = user?.role === 'ADMIN';
  // Same role/ownership rule as who can create a quote in the first place, applied to this one -
  // a Merchandiser can only duplicate their own (they can't even see anyone else's), Supervisor/
  // Admin can duplicate any.
  const canDuplicate = (isMerchandiser && isOwner) || isSupervisor;
  // Once locked, pricing is irrevocable for everyone except Admin/Supervisor (emergency
  // escape hatch) - every price-mutating button in this page is gated on this, matching
  // assertNotLocked on the backend.
  const pricingLocked = quote.locked && !isAdmin && !isSupervisor;
  // Supervisor can keep negotiating (yarn/margin overrides, line edits) through APPROVED and
  // SENT - that's the whole point of a negotiation round - right up until the quote is locked.
  // The owner works on their own quote while it's a draft, or after a reviewer sent it back for
  // correction (RETURNED) - the quote is in the merchandiser's court in both cases.
  const ownerCanEdit = (quote.status === 'DRAFT' || quote.status === 'RETURNED') && isOwner && (isMerchandiser || isSupervisor);
  const canEditLines =
    !pricingLocked &&
    (ownerCanEdit ||
      (isSupervisor && ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT'].includes(quote.status)));
  const canSubmit = (quote.status === 'DRAFT' || quote.status === 'RETURNED') && isOwner && (isMerchandiser || isSupervisor) && quote.lines.length > 0;
  const canApproveOrReject = quote.status === 'PENDING_APPROVAL' && isSupervisor;
  // Sending back for correction (not a final rejection): the Supervisor/Admin, or the Senior
  // Merchandiser whose team the quote's owner is on - a manager's review before it reaches approval.
  const canSendBack =
    quote.status === 'PENDING_APPROVAL' &&
    (isSupervisor || (user?.role === 'SENIOR_MERCHANDISER' && quote.owner.managerId === user.id));
  const latestReturn = quote.returns?.[0];
  const canMarkSent = quote.status === 'APPROVED' && ((isOwner && isMerchandiser) || isSupervisor);
  const seesCosts = isSupervisor || isFinanceManager;
  const canOverridePrices = isSupervisor && !pricingLocked;
  const canLock = (isSupervisor || isFinanceManager) && (quote.status === 'SENT' || quote.status === 'CONVERTED_TO_ORDER') && !quote.locked;
  const canRecordOutcome = quote.status === 'SENT' && (isOwner || isSupervisor);
  const hasWorkflowActions = canSubmit || canApproveOrReject || canSendBack || canMarkSent || canLock || canRecordOutcome;
  const canSaveAsTemplate = canEditLines && quote.lines.length > 0;
  const currency = quote.currency;
  const productSourcing = (productId: number | ''): SourcingType => products.find((p) => p.id === productId)?.sourcingType ?? 'MANUFACTURED';

  /** Sends one change to this quote, then shows the quote as it now stands. */
  function change(path: string, body?: unknown, after?: () => void) {
    return act.run(async () => {
      await api.post(`/quotes/${quote!.id}/${path}`, body);
      after?.();
      await load();
    });
  }
  const download = (path: string, fileName: string) => {
    openBinary(`/quotes/${quote.id}/${path}`, fileName).catch((e) => setError(errorMessage(e)));
  };

  // --- Set builder form helpers ---

  /** Opens the form on something else. If it already holds unsaved typing, asks before throwing it away. */
  function replaceForm(open: () => void) {
    if (!formDirty) return open();
    setConfirmDialog({ title: 'Unsaved changes', message: 'The set you have open has changes that are not saved. Discard them?', confirmLabel: 'Discard', danger: true, onConfirm: open });
  }
  function showSetForm() {
    saving.setError(null);
    setShowForm(true);
    setFormOpened((n) => n + 1);
  }

  function resetTemplateOption() {
    setNewArticleFromSetNo(null);
    setAlsoSaveTemplate(false);
    setTemplateName('');
  }

  function startNewSet() {
    resetTemplateOption();
    setEditingLineId(null);
    setForm(emptySetForm());
    setMode('single');
    setShowYarnEditorSingle(false);
    setSelectedTemplateId('');
    setAiHints(null);
    setAttemptedSubmit(false);
    showSetForm();
  }

  function startEditSet(line: QuoteLine) {
    resetTemplateOption();
    setEditingLineId(line.id);
    setForm({
      color: line.color,
      articleRef: line.articleRef ?? '',
      qtySets: String(line.qtySets),
      targetPrice: line.targetPrice != null ? String(line.targetPrice) : '',
      segments: line.segments.map(segmentToForm),
    });
    setMode(isSingleLine(line.segments) ? 'single' : 'bundle');
    setShowYarnEditorSingle(false);
    setSelectedTemplateId('');
    setAiHints(null);
    setAttemptedSubmit(false);
    showSetForm();
  }

  // Fills one segment from a product-library design: the costing product it is linked to (and so
  // that product's default yarn recipe), the item type, and the chosen size/GSM. Colour, quantity
  // and target price are the merchandiser's to enter - a design's colourway names aren't
  // processing-charge colours, so they are deliberately not copied.
  function applyDesignToSegment(segIdx: number, design: Design, sizeIndex: number) {
    const size = design.sizes[sizeIndex] ?? design.sizes[0];
    // A garment size (bathrobe) is a name + GSM: there is no length or width to copy - the quote
    // asks for its fabric consumption instead.
    const garmentSize = !!size && isGarmentSize(size);
    const product = design.productId ? products.find((p) => p.id === design.productId) : undefined;
    setForm((f) => ({
      ...f,
      articleRef: f.articleRef.trim() ? f.articleRef : design.code,
      segments: f.segments.map((seg, i) =>
        i !== segIdx
          ? seg
          : {
              ...seg,
              items: seg.items.map((it, ii) =>
                ii !== 0
                  ? it
                  : {
                      ...it,
                      itemTypeId: design.itemTypeId ?? it.itemTypeId,
                      widthCm: size && !garmentSize ? String(size.widthCm) : it.widthCm,
                      lengthCm: size && !garmentSize ? String(size.lengthCm) : it.lengthCm,
                      gsm: size?.gsm ? String(size.gsm) : it.gsm,
                    },
              ),
            },
      ),
    }));
    if (product) setSegmentProduct(segIdx, product.id);
    setImportMessage(
      `Filled in from library design ${design.code}, ${design.name}${size ? ` (${sizeLabel2(size).replace(' / ', ', ')})` : ''}.` +
        (product ? '' : ' It is not linked to a costing product, so choose the product yourself.') +
        (garmentSize ? ' Now enter the fabric consumption, colour, quantity and target price.' : ' Now enter the colour, quantity and target price.'),
    );
  }

  // Starts a brand-new set (its own article ref., target price, quantity and "Save as template")
  // from an existing one: same product(s), same yarn mix, same sized items - only the things that
  // identify a different article are left blank. Unlike "+ Add another size" / "Duplicate (same
  // yarn mix)" below, which add a size or segment to the SAME set (one article, one target price),
  // this creates a separate set that is priced and templated on its own.
  function startNewArticleFrom(line: QuoteLine, lineIdx: number) {
    startEditSet(line);
    setEditingLineId(null);
    setNewArticleFromSetNo(lineIdx + 1);
    setForm((f) => ({
      ...f,
      articleRef: '',
      targetPrice: '',
      segments: f.segments.map((seg) => ({ ...seg, yarnLocked: true })),
    }));
    setSelectedTemplateId('');
  }

  // Builds a SetForm from an AI extraction result, the same way loadTemplate() builds one from
  // a saved recipe - matchedId becomes the real form id when the AI was confident, otherwise
  // the field is left blank and its guess is surfaced via aiHints for the merchandiser to
  // resolve manually. Nothing here is saved - it only opens the normal, unmodified set form.
  function prefillFromAiExtraction(result: ExtractionResult) {
    resetTemplateOption();
    setAttemptedSubmit(false);
    setEditingLineId(null);
    const segments = result.segments.length
      ? result.segments.map((seg) => ({
          productId: seg.product.matchedId ?? ('' as number | ''),
          yarnComponents: seg.yarnComponents.map((y) => ({
            slot: y.slot,
            rawMaterialId: y.rawMaterial.matchedId ?? ('' as number | ''),
            mixingPct: y.mixingPct ?? 0,
            dyeingCostPerKg: 0,
            dyeVariant: '',
          })),
          items: seg.items.map((it) => ({
            itemTypeId: it.itemType.matchedId ?? ('' as number | ''),
            lengthCm: it.lengthCm != null ? String(it.lengthCm) : '',
            widthCm: it.widthCm != null ? String(it.widthCm) : '',
            fabricConsumptionSqm: '',
            gsm: it.gsm != null ? String(it.gsm) : '',
            qtyPerSet: it.qtyPerSet != null ? String(it.qtyPerSet) : '1',
            hsnCodeId: it.hsnCode.matchedId ?? ('' as number | ''),
            packagingCharges: [],
          })),
        }))
      : [emptySegment()];
    setForm({
      color: result.color ?? '',
      articleRef: '',
      qtySets: result.qtySets != null ? String(result.qtySets) : '1',
      targetPrice: result.targetPrice != null ? String(result.targetPrice) : '',
      segments,
    });
    const single = segments.length === 1 && segments[0].items.length === 1 && segments[0].items[0].qtyPerSet === '1';
    setMode(single ? 'single' : 'bundle');
    setShowYarnEditorSingle(true); // AI-filled yarn always needs a look, even in single mode
    setSelectedTemplateId('');
    setAiHints(result);
    showSetForm();
  }

  // Deliberately structural only (not qtyPerSet) - toSingleMode() below already knows how to
  // merge a qtyPerSet > 1 single item into a flat piece count, so that manual conversion
  // stays available even when the line isn't already "single" shaped.
  function canUseSingleMode(f: SetForm) {
    return f.segments.length === 1 && f.segments[0].items.length === 1;
  }
  function toSingleMode() {
    setForm((f) => {
      const totalQty = Math.round(Number(f.qtySets || 1) * Number(f.segments[0].items[0].qtyPerSet || 1));
      return {
        ...f,
        qtySets: String(totalQty),
        segments: [{ ...f.segments[0], items: [{ ...f.segments[0].items[0], qtyPerSet: '1' }] }],
      };
    });
    setMode('single');
  }

  function loadTemplate(templateId: number) {
    saving.run(() => fillFromTemplate(templateId));
  }
  async function fillFromTemplate(templateId: number) {
    const template = await api.get<QuoteTemplate>(`/quote-templates/${templateId}`);
    setSelectedTemplateId(String(templateId));
    setForm({
      color: template.color,
      articleRef: template.articleRef ?? template.name,
      qtySets: String(template.qtySets),
      targetPrice: '',
      segments: template.segments.map(segmentToForm),
    });
    setMode(isSingleLine(template.segments) ? 'single' : 'bundle');
    setShowYarnEditorSingle(false);
    setAiHints(null);
    setAttemptedSubmit(false);
  }

  function saveLineAsTemplate(lineId: number) {
    const line = quote!.lines.find((l) => l.id === lineId);
    setPromptDialog({
      title: 'Save as template',
      message: 'A name for it, such as "Standard gift set":',
      defaultValue: line?.articleRef ?? '',
      onSubmit: (name) => {
        if (name.trim()) doSaveLineAsTemplate(lineId, name.trim());
      },
    });
  }
  async function doSaveLineAsTemplate(lineId: number, name: string, overwrite = false) {
    try {
      await api.post(`/quotes/${quote!.id}/lines/${lineId}/save-as-template`, { name, overwrite: overwrite || undefined });
      const list = await api.get<QuoteTemplateSummary[]>(`/quote-templates?customerId=${quote!.customerId}`);
      setTemplates(list);
      setImportMessage(`Saved as template "${name}". Find it under "Start from a template" when you add a set for this customer.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.existingTemplateId) {
        setConfirmDialog({
          message: `${String(e.body.error).replace(/\.$/, '')}. Replace it with this set?`,
          confirmLabel: 'Replace',
          onConfirm: () => doSaveLineAsTemplate(lineId, name, true),
        });
        return;
      }
      setError(errorMessage(e));
    }
  }

  function saveQuoteAsTemplateGroup() {
    setPromptDialog({
      title: 'Save quote as template',
      message: 'A name for it, such as "Monthly order". Every set in this quote is saved under it:',
      onSubmit: (name) => {
        if (name.trim()) doSaveQuoteAsTemplateGroup(name.trim());
      },
    });
  }
  async function doSaveQuoteAsTemplateGroup(name: string, overwrite = false) {
    try {
      await api.post(`/quotes/${quote!.id}/save-as-template-group`, { name, overwrite: overwrite || undefined });
      const list = await api.get<QuoteTemplateGroupSummary[]>(`/quote-template-groups?customerId=${quote!.customerId}`);
      setTemplateGroups(list);
      setImportMessage(`Saved "${name}" (${count(quote!.lines.length, 'set')}). Find it under "Add all sets from a saved quote" when you next quote this customer.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.existingGroupId) {
        setConfirmDialog({
          message: `${String(e.body.error).replace(/\.$/, '')}. Replace it with the sets in this quote?`,
          confirmLabel: 'Replace',
          onConfirm: () => doSaveQuoteAsTemplateGroup(name, true),
        });
        return;
      }
      setError(errorMessage(e));
    }
  }

  // Re-creates every Set from a saved whole-quote recipe in one go, reusing the same
  // per-line create endpoint used everywhere else - each Set is priced fresh off today's
  // rates, and the result is a normal editable QuoteLine (add/remove items works as usual).
  function applyTemplateGroup(groupId: number) {
    setSelectedGroupId(String(groupId));
    act.run(async () => {
      const group = await api.get<QuoteTemplateGroup>(`/quote-template-groups/${groupId}`);
      const allWarnings: string[] = [];
      let added = 0;
      try {
        for (const template of group.templates) {
          const res = await api.post<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines`, {
            color: template.color,
            articleRef: template.articleRef ?? template.name,
            qtySets: template.qtySets,
            segments: template.segments.map((seg) => ({
              productId: seg.productId,
              yarnComponents: seg.yarnComponents.map((y) => ({ slot: y.slot, rawMaterialId: y.rawMaterialId, mixingPct: y.mixingPct, dyeingCostPerKg: y.dyeingCostPerKg ?? 0, dyeVariant: y.dyeVariant ?? undefined })),
              items: seg.items.map((it) => ({
                itemTypeId: it.itemTypeId,
                lengthCm: it.lengthCm,
                widthCm: it.widthCm,
                fabricConsumptionSqm: it.fabricConsumptionSqm ?? undefined,
                gsm: it.gsm,
                qtyPerSet: it.qtyPerSet,
                packagingCharges: it.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })),
              })),
            })),
          });
          added += 1;
          allWarnings.push(...res.warnings);
        }
      } catch (e) {
        // Say how far it got: starting again would add the first ones a second time.
        const at = group.templates[added];
        throw new Error(`${added ? `Added ${added} of ${count(group.templates.length, 'set')}, then stopped` : 'Nothing was added. Stopped'} at "${at?.articleRef || at?.name || at?.color}": ${errorMessage(e)}`);
      } finally {
        setWarnings(allWarnings);
        await load();
      }
    }).finally(() => setSelectedGroupId(''));
  }

  function cancelForm() {
    if (formDirty) {
      setConfirmDialog({ title: 'Unsaved changes', message: 'Discard your changes to this set?', confirmLabel: 'Discard', danger: true, onConfirm: doCancelForm });
      return;
    }
    doCancelForm();
  }
  function doCancelForm() {
    setShowForm(false);
    setEditingLineId(null);
    resetTemplateOption();
    setAiHints(null);
    setAttemptedSubmit(false);
  }

  function addSegment() {
    setForm((f) => ({ ...f, segments: [...f.segments, emptySegment()] }));
  }
  function removeSegment(segIdx: number) {
    setForm((f) => ({ ...f, segments: f.segments.filter((_, i) => i !== segIdx) }));
  }
  // Inserts a copy of this segment right after it, carrying over its yarn recipe exactly
  // (same raw materials/mixing %/dyeing cost) but with an empty product and a fresh item -
  // for the common case of several products/sizes deliberately priced off the same shared
  // yarn mix, so that recipe doesn't need to be re-entered slot by slot each time.
  function duplicateSegment(segIdx: number) {
    setForm((f) => {
      const source = f.segments[segIdx];
      const clone: FormSegment = {
        productId: '',
        yarnComponents: source.yarnComponents.map((c) => ({ ...c })),
        items: [emptyItem()],
        yarnLocked: true,
      };
      const segments = [...f.segments];
      segments.splice(segIdx + 1, 0, clone);
      return { ...f, segments };
    });
  }
  function setSegmentProduct(segIdx: number, productId: number) {
    if (productId) pushRecentProduct(productId);
    const product = products.find((p) => p.id === productId);
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) =>
        i === segIdx
          ? {
              ...seg,
              productId,
              // A locked (duplicated) yarn recipe stays exactly as carried over - picking a
              // product here only drives the product-level process parameters (weaving cost,
              // rejection %, etc.), not the yarn mix itself.
              yarnComponents: seg.yarnLocked
                ? seg.yarnComponents
                : (product?.yarnComponents ?? []).map((c) => ({
                    slot: c.slot,
                    rawMaterialId: c.rawMaterialId,
                    mixingPct: c.mixingPct,
                    dyeingCostPerKg: c.dyeingCostPerKg ?? 0,
                    dyeVariant: c.dyeVariant ?? '',
                  })),
            }
          : seg,
      ),
    }));
  }
  function addYarnRow(segIdx: number) {
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) =>
        i === segIdx ? { ...seg, yarnComponents: [...seg.yarnComponents, { slot: '', rawMaterialId: '', mixingPct: 0, dyeingCostPerKg: 0, dyeVariant: '' }] } : seg,
      ),
    }));
  }
  // Quick way to split a slot (e.g. "Pile") into another dye variant/shade without retyping the
  // slot name - inserts a blank sibling row right after the one being duplicated, same slot,
  // mixing %/material/dyeing cost left for the user to fill in for the new variant.
  function addYarnVariant(segIdx: number, afterRowIdx: number) {
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) => {
        if (i !== segIdx) return seg;
        const slot = seg.yarnComponents[afterRowIdx]?.slot ?? '';
        const next = [...seg.yarnComponents];
        next.splice(afterRowIdx + 1, 0, { slot, rawMaterialId: '', mixingPct: 0, dyeingCostPerKg: 0, dyeVariant: '' });
        return { ...seg, yarnComponents: next };
      }),
    }));
  }
  function updateYarnRow(segIdx: number, rowIdx: number, patch: Partial<FormYarnRow>) {
    if (patch.rawMaterialId) pushRecentRawMaterial(patch.rawMaterialId);
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) =>
        i === segIdx ? { ...seg, yarnComponents: seg.yarnComponents.map((r, ri) => (ri === rowIdx ? { ...r, ...patch } : r)) } : seg,
      ),
    }));
  }
  function removeYarnRow(segIdx: number, rowIdx: number) {
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) => (i === segIdx ? { ...seg, yarnComponents: seg.yarnComponents.filter((_, ri) => ri !== rowIdx) } : seg)),
    }));
  }
  function addItem(segIdx: number) {
    setForm((f) => ({ ...f, segments: f.segments.map((seg, i) => (i === segIdx ? { ...seg, items: [...seg.items, emptyItem()] } : seg)) }));
  }
  function removeItem(segIdx: number, itemIdx: number) {
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) => (i === segIdx ? { ...seg, items: seg.items.filter((_, ii) => ii !== itemIdx) } : seg)),
    }));
  }
  // Clones an item row (size, GSM, HSN, packaging charges - everything) as a new row right
  // after it - saves retyping when a bundle's next item is near-identical to the one above.
  function duplicateItem(segIdx: number, itemIdx: number) {
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) => {
        if (i !== segIdx) return seg;
        const source = seg.items[itemIdx];
        const clone: FormItem = { ...source, packagingCharges: source.packagingCharges.map((p) => ({ ...p })) };
        const next = [...seg.items];
        next.splice(itemIdx + 1, 0, clone);
        return { ...seg, items: next };
      }),
    }));
  }
  // Single Product mode is just the 1-segment/1-item case of the same data model as Set/Bundle
  // - this reuses duplicateItem() to add a second size of the same product/yarn mix, then
  // switches to the Set/Bundle view (where multiple items render with their own duplicate/
  // remove controls), since the form's shape genuinely no longer qualifies as "single."
  function addSizeFromSingle(segIdx: number) {
    duplicateItem(segIdx, 0);
    setMode('bundle');
  }
  function updateItem(segIdx: number, itemIdx: number, patch: Partial<FormItem>) {
    if (patch.hsnCodeId) pushRecentHsnCode(patch.hsnCodeId);
    setForm((f) => ({
      ...f,
      segments: f.segments.map((seg, i) =>
        i === segIdx ? { ...seg, items: seg.items.map((it, ii) => (ii === itemIdx ? { ...it, ...patch } : it)) } : seg,
      ),
    }));
  }
  function addPackagingCharge(segIdx: number, itemIdx: number) {
    updateItem(segIdx, itemIdx, {
      packagingCharges: [...form.segments[segIdx].items[itemIdx].packagingCharges, { description: '', ratePerPiece: '' }],
    });
  }
  function updatePackagingCharge(segIdx: number, itemIdx: number, chargeIdx: number, patch: Partial<FormPackagingCharge>) {
    const item = form.segments[segIdx].items[itemIdx];
    updateItem(segIdx, itemIdx, {
      packagingCharges: item.packagingCharges.map((c, ci) => (ci === chargeIdx ? { ...c, ...patch } : c)),
    });
  }
  function removePackagingCharge(segIdx: number, itemIdx: number, chargeIdx: number) {
    const item = form.segments[segIdx].items[itemIdx];
    updateItem(segIdx, itemIdx, { packagingCharges: item.packagingCharges.filter((_, ci) => ci !== chargeIdx) });
  }

  const isGarmentItem = (it: FormItem) => itemTypes.find((t) => t.id === it.itemTypeId)?.sizingMethod === 'FABRIC_CONSUMPTION';

  function yarnIsValid(seg: FormSegment) {
    return seg.yarnComponents.length > 0 && seg.yarnComponents.every((y) => y.rawMaterialId && y.slot.trim() && Number(y.mixingPct) > 0);
  }
  function formIsValid() {
    if (!form.color.trim() || !wholeNumber(form.qtySets)) return false;
    if (form.targetPrice && !moreThanZero(form.targetPrice)) return false;
    if (alsoSaveTemplate && !templateName.trim()) return false;
    return form.segments.every(
      (seg) =>
        seg.productId &&
        yarnIsValid(seg) &&
        seg.items.length > 0 &&
        seg.items.every(
          (it) =>
            it.itemTypeId &&
            moreThanZero(it.gsm) &&
            wholeNumber(it.qtyPerSet) &&
            (isGarmentItem(it) ? moreThanZero(it.fabricConsumptionSqm) : moreThanZero(it.lengthCm) && moreThanZero(it.widthCm)),
        ),
    );
  }

  function buildPayload() {
    return {
      color: form.color.trim(),
      articleRef: form.articleRef.trim() || undefined,
      qtySets: Number(form.qtySets),
      targetPrice: form.targetPrice ? Number(form.targetPrice) : undefined,
      segments: form.segments.map((seg) => ({
        productId: Number(seg.productId),
        yarnComponents: seg.yarnComponents.map((y) => ({
          slot: y.slot.trim(),
          rawMaterialId: Number(y.rawMaterialId),
          mixingPct: Number(y.mixingPct),
          dyeingCostPerKg: Number(y.dyeingCostPerKg) || 0,
          dyeVariant: y.dyeVariant.trim() || undefined,
        })),
        items: seg.items.map((it) => {
          const isGarment = isGarmentItem(it);
          return {
            itemTypeId: Number(it.itemTypeId),
            lengthCm: isGarment ? 0 : Number(it.lengthCm),
            widthCm: isGarment ? 0 : Number(it.widthCm),
            fabricConsumptionSqm: isGarment ? Number(it.fabricConsumptionSqm) : undefined,
            gsm: Number(it.gsm),
            qtyPerSet: Number(it.qtyPerSet),
            hsnCodeId: it.hsnCodeId ? Number(it.hsnCodeId) : undefined,
            packagingCharges: it.packagingCharges
              .filter((p) => p.description && p.ratePerPiece)
              .map((p) => ({ description: p.description, ratePerPiece: Number(p.ratePerPiece) })),
          };
        }),
      })),
    };
  }

  function submitSet() {
    if (!formIsValid()) {
      setAttemptedSubmit(true);
      // Something missing in a recipe that is folded away would be marked where nobody can see it.
      if (form.segments.some((seg) => seg.productId && !yarnIsValid(seg))) setShowYarnEditorSingle(true);
      return;
    }
    saving.run(async () => {
      const payload = buildPayload();
      const res = editingLineId
        ? await api.put<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines/${editingLineId}`, payload)
        : await api.post<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines`, payload);
      const templateToSave = alsoSaveTemplate ? templateName.trim() : '';
      setError(null);
      setWarnings(res.warnings);
      setImportMessage(null);
      doCancelForm();
      setForm(emptySetForm());
      await load();
      if (templateToSave) await doSaveLineAsTemplate(res.line.id, templateToSave);
    });
  }

  function removeLine(lineId: number, setNo: number) {
    setConfirmDialog({ title: `Remove set ${setNo}?`, message: 'It is taken off this quote. This cannot be undone.', confirmLabel: 'Remove', danger: true, onConfirm: () => doRemoveLine(lineId) });
  }
  function doRemoveLine(lineId: number) {
    act.run(async () => {
      await api.del(`/quotes/${quote!.id}/lines/${lineId}`);
      if (editingLineId === lineId) doCancelForm();
      await load();
    });
  }

  function sendBackQuote() {
    setPromptDialog({
      title: 'Send back for correction',
      message: `Tell ${quote!.owner.name} what to correct. They can then edit the quote and submit it again.`,
      multiline: true,
      required: true,
      submitLabel: 'Send back',
      onSubmit: (remarks) => change('return', { remarks: remarks.trim() }),
    });
  }
  function rejectQuote() {
    setPromptDialog({
      title: 'Reject this quote',
      message: 'This ends the quote. To have it corrected and submitted again, use "Send back for correction" instead. Reason:',
      multiline: true,
      submitLabel: 'Reject',
      onSubmit: (remarks) => change('reject', { remarks: remarks.trim() || undefined }),
    });
  }
  // The outcome can only be recorded once, so a slip of the mouse must not record it.
  function recordOutcome(status: 'CONVERTED_TO_ORDER' | 'LOST_PRICE' | 'LOST_MOQ' | 'LOST_LEAD_TIME') {
    const won = status === 'CONVERTED_TO_ORDER';
    setConfirmDialog({
      title: won ? 'Record this quote as an order?' : `Record this quote as "${statusLabel(status)}"?`,
      message: won ? 'The outcome cannot be changed afterwards.' : 'That closes the quote. The outcome cannot be changed afterwards.',
      confirmLabel: won ? 'Converted to order' : statusLabel(status),
      danger: !won,
      onConfirm: () => change('status', { status }),
    });
  }
  function deleteQuote() {
    setConfirmDialog({
      title: `Delete ${shortQuoteNo(quote!.quoteNo)}?`,
      message: `The quote for ${quote!.customer.name} and everything in it is deleted for good. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: doDeleteQuote,
    });
  }
  function doDeleteQuote() {
    act.run(async () => {
      await api.del(`/quotes/${quote!.id}`);
      navigate('/quotes');
    });
  }

  function duplicateQuote() {
    act.run(async () => {
      const copy = await api.post<Quote>(`/quotes/${quote!.id}/duplicate`);
      navigate(`/quotes/${copy.id}`);
    });
  }

  function lockQuote() {
    setConfirmDialog({
      title: 'Lock and finalize this quote?',
      message: (
        <>
          A permanent Cost Verification Number (CVN) is issued and the pricing is closed to merchandisers. <strong>This cannot be undone.</strong>
        </>
      ),
      confirmLabel: 'Lock & finalize',
      danger: true,
      onConfirm: () => change('lock'),
    });
  }

  function handleCostSheetUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setImportMessage(null);
    setUploading('cost sheet');
    act.run(async () => {
      const result = await uploadFile<{
        changed: boolean;
        materialsUpdated?: number;
        marginsUpdated?: number;
        commercialTermsUpdated?: string[];
        warnings: string[];
      }>(`/quotes/${quote!.id}/import-costsheet`, file);

      if (result.changed) {
        const parts: string[] = [];
        if (result.materialsUpdated) parts.push(count(result.materialsUpdated, 'yarn price'));
        if (result.marginsUpdated) parts.push(count(result.marginsUpdated, 'set margin'));
        if (result.commercialTermsUpdated?.length) parts.push(`commercial terms (${result.commercialTermsUpdated.join(', ')})`);
        setImportMessage(`Updated from cost sheet: ${parts.join(', ') || 'quote recalculated'}.`);
      } else {
        setImportMessage("Nothing changed: the file matches what is already on the quote.");
      }
      setWarnings(result.warnings || []);
      await load();
    }).finally(() => setUploading(null));
  }

  function handlePurchaseOrderUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploading('purchase order');
    act.run(async () => {
      await uploadFile(`/quotes/${quote!.id}/purchase-order`, file);
      await load();
    }).finally(() => setUploading(null));
  }

  function applyLineMarginOverride(lineId: number) {
    if (marginInputPct === '') return;
    change(`lines/${lineId}/margin-override`, { marginPctOverride: Number(marginInputPct) / 100 }, () => setEditMarginForLine(null));
  }

  function submitOverride(segmentId: number) {
    if (!overrideMaterialId || !moreThanZero(overridePrice)) return;
    change(
      `segments/${segmentId}/material-override`,
      { rawMaterialId: overrideMaterialId, overridePricePerKg: Number(overridePrice), reason: overrideReason.trim() || undefined },
      () => setOverrideForSegment(null),
    );
  }

  function openTermsEditor() {
    setTermsForm({
      marginPct: quote!.marginPctOverride != null ? String(toPercentInput(quote!.marginPctOverride)) : '',
      commissionPct: quote!.commissionPctOverride != null ? String(toPercentInput(quote!.commissionPctOverride)) : '',
      wcInterestPct: quote!.wcInterestPctOverride != null ? String(toPercentInput(quote!.wcInterestPctOverride)) : '',
      lcInterestPct: quote!.lcInterestPctOverride != null ? String(toPercentInput(quote!.lcInterestPctOverride)) : '',
    });
    setShowTermsEditor(true);
  }

  function saveTerms(terms: typeof termsForm) {
    const fraction = (v: string) => (v === '' ? null : Number(v) / 100);
    change(
      'terms-override',
      {
        marginPctOverride: fraction(terms.marginPct),
        commissionPctOverride: fraction(terms.commissionPct),
        wcInterestPctOverride: fraction(terms.wcInterestPct),
        lcInterestPctOverride: fraction(terms.lcInterestPct),
      },
      () => setShowTermsEditor(false),
    );
  }

  function openEnquiryNoEditor() {
    setEnquiryNoInput(quote!.customerEnquiryNo || '');
    setEditingEnquiryNo(true);
  }

  function saveEnquiryNo() {
    act.run(async () => {
      await api.put(`/quotes/${quote!.id}/details`, { customerEnquiryNo: enquiryNoInput.trim() || null });
      setEditingEnquiryNo(false);
      await load();
    });
  }

  function openShippingEditor() {
    setShippingForm({
      incoterm: quote!.incoterm ?? '',
      freightTerms: quote!.freightTerms || '',
      containerCostTotal: quote!.containerCostTotal != null ? String(quote!.containerCostTotal) : '',
    });
    setEditingShipping(true);
  }

  function saveShipping() {
    act.run(async () => {
      await api.put(`/quotes/${quote!.id}/details`, {
        incoterm: shippingForm.incoterm || null,
        freightTerms: shippingForm.freightTerms.trim() || null,
        containerCostTotal: shippingForm.containerCostTotal ? Number(shippingForm.containerCostTotal) : null,
      });
      setEditingShipping(false);
      await load();
    });
  }

  function segmentMixingTotal(seg: FormSegment) {
    return seg.yarnComponents.reduce((s, r) => s + (Number(r.mixingPct) || 0), 0);
  }

  // A slot (e.g. "Pile") can be split across several rows with different dye variants/shades -
  // sums each slot's mixing % across all its rows, so the running subtotal can be shown once
  // per group (on its last row) instead of repeating a total that's only meaningful combined.
  function yarnSlotTotal(seg: FormSegment, slot: string): number {
    const key = slot.trim().toLowerCase();
    return seg.yarnComponents.reduce((s, r) => (r.slot.trim().toLowerCase() === key ? s + (Number(r.mixingPct) || 0) : s), 0);
  }
  function isLastRowOfSlot(seg: FormSegment, rowIdx: number): boolean {
    const key = seg.yarnComponents[rowIdx].slot.trim().toLowerCase();
    return !seg.yarnComponents.some((r, i) => i > rowIdx && r.slot.trim().toLowerCase() === key);
  }
  function yarnSlotRowCount(seg: FormSegment, slot: string): number {
    const key = slot.trim().toLowerCase();
    return seg.yarnComponents.filter((r) => r.slot.trim().toLowerCase() === key).length;
  }

  // Revenue-weighted blended margin across every set in the quote - lets a supervisor see
  // the whole enquiry's profitability at a glance, not just one set at a time (e.g. right
  // after "Match to target price" moves one set's margin without changing the others).
  function consolidatedMargin(): { totalRevenue: number; totalMargin: number; blendedPct: number } | null {
    let totalRevenue = 0;
    let totalMargin = 0;
    for (const line of quote!.lines) {
      const revenue = (storedRatePerSet(line)?.[currency] ?? 0) * line.qtySets;
      const marginPct = lineMarginPct(line);
      if (marginPct == null || revenue <= 0) continue;
      totalRevenue += revenue;
      totalMargin += revenue * marginPct;
    }
    return totalRevenue > 0 ? { totalRevenue, totalMargin, blendedPct: totalMargin / totalRevenue } : null;
  }

  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });

  const consolidated = seesCosts ? consolidatedMargin() : null;
  const customerMargin = quote.marginPctOverride ?? quote.customer.marginPct;
  const TERMS = [
    { key: 'marginPct', label: 'Margin', override: quote.marginPctOverride, standard: quote.customer.marginPct },
    { key: 'commissionPct', label: 'Commission', override: quote.commissionPctOverride, standard: quote.customer.commissionPct },
    { key: 'wcInterestPct', label: 'W.C. interest', override: quote.wcInterestPctOverride, standard: quote.customer.wcInterestPct },
    { key: 'lcInterestPct', label: 'LC interest', override: quote.lcInterestPctOverride, standard: quote.customer.lcInterestPct },
  ] as const;
  const termsOverridden = TERMS.some((t) => t.override != null);
  const canEditDetails = ownerCanEdit || isSupervisor;
  const canUploadPO = !quote.locked && ((isOwner && isMerchandiser) || isSupervisor);

  // The dialog and the banner offer the same thing; only someone who can act on it is interrupted by the dialog.
  const costChange = costDrift && `${money(costDrift.oldTotal, currency)} to ${money(costDrift.newTotal, currency)} (${costDrift.deltaPct >= 0 ? '+' : ''}${costDrift.deltaPct.toFixed(1)}%)`;
  const applyCostsButton = (small: boolean) => (
    <button className={`btn primary${small ? ' small' : ''}`} disabled={act.busy || acceptedCosts.length === 0} onClick={applyRevisedCosts}>
      {act.busy ? 'Applying...' : 'Apply selected'}
    </button>
  );

  function setCard(line: QuoteLine, lineIdx: number) {
    const setNo = lineIdx + 1;
    const ratePerSet = storedRatePerSet(line)?.[currency];
    const isExpanded = expanded[line.id];
    const isSingle = isSingleLine(line.segments);
    const singleSeg = isSingle ? line.segments[0] : null;
    const singleItem = isSingle ? line.segments[0].items[0] : null;
    const allItems = line.segments.flatMap((seg) => seg.items.map((item) => ({ seg, item })));
    const packaging = allItems.flatMap(({ item }) =>
      item.packagingCharges.map((p) => `${isSingle ? '' : `${item.itemType?.name}: `}${p.description} (${money(p.ratePerPiece, 'INR')} a piece)`),
    );
    // Preview of the margin "Match target price" would set - see the endpoint's own
    // comment in routes/quotes.ts for the derivation.
    let requiredMarginPct: number | null = null;
    if (seesCosts && ratePerSet != null && line.targetPrice) {
      const commission = quote!.commissionPctOverride ?? quote!.customer.commissionPct;
      const currentMargin = line.marginPctOverride ?? customerMargin;
      requiredMarginPct = 1 - commission - (ratePerSet * (1 - (currentMargin + commission))) / line.targetPrice;
    }
    // item.qtyKg is "one set's worth" (pieceWeight x qtyPerSet / 1000) - multiplying by
    // qtySets gives the total weight for the full order quantity.
    const lineTotalKg = allItems.reduce((sum, { item }) => sum + (item.qtyKg ?? 0), 0) * line.qtySets;
    // Container freight for one set's worth of pieces (one piece's allocation x how many
    // pieces of it go into a set).
    const freightPerSet = freight.applies ? allItems.reduce((sum, { item }) => sum + freight.perPiece(item.pieceWeightGrams) * item.qtyPerSet, 0) : 0;
    const boughtAt = line.segments.find((sg) => sg.greigePricePerKg != null)?.greigePricePerKg;
    const isBought = boughtAt != null || line.segments.some((sg) => sg.greigeBought);
    const difference = ratePerSet != null && line.targetPrice ? ratePerSet - line.targetPrice : null;

    return (
      <section className="line-card" key={line.id} aria-label={`Set ${setNo}`}>
        <div className="set-top">
          <div className="set-what">
            <h3>
              <span className="set-no">Set {setNo}</span>
              {isSingle ? [singleSeg!.product?.code, singleSeg!.product?.name].filter(Boolean).join(', ') : `Bundle of ${allItems.length} items`}
              {isBought && (
                <span className="tag warn" title="This set is costed as bought fabric, not woven in-house">
                  Greige bought{seesCosts && boughtAt != null ? ` at ${money(boughtAt, 'INR')}/kg` : ''}
                </span>
              )}
            </h3>
            <dl className="facts">
              {isSingle && (
                <>
                  <Fact label="Item">{singleItem!.itemType?.name}</Fact>
                  <Fact label="Size">{itemSize(singleItem!)}</Fact>
                  <Fact label="GSM">{singleItem!.gsm}</Fact>
                </>
              )}
              <Fact label="Colour">{line.color}</Fact>
              <Fact label="Quantity">{isSingle ? `${num(line.qtySets)} pcs` : count(line.qtySets, 'set')}</Fact>
              <Fact label="Weight">{num(lineTotalKg, 2)} kg</Fact>
              {line.articleRef && <Fact label="Article ref.">{line.articleRef}</Fact>}
              {isSingle && pileYarnCode(singleSeg!) && <Fact label="Pile yarn">{pileYarnCode(singleSeg!)}</Fact>}
              {packaging.length > 0 && <Fact label="Extra packaging">{packaging.join('; ')}</Fact>}
            </dl>
          </div>
          <div className="set-price">
            <div>
              <span className="figure">{money(ratePerSet, currency, 4)}</span> per {isSingle ? 'piece' : 'set'}
            </div>
            {freight.applies && (
              <div className="muted">
                plus {money(freightPerSet, currency, 4)} freight ({INCOTERM_LABELS[quote!.incoterm as Incoterm]})
              </div>
            )}
            <div>
              <strong>{ratePerSet != null ? money((ratePerSet + freightPerSet) * line.qtySets, currency) : '-'}</strong> for {isSingle ? `${num(line.qtySets)} pcs` : count(line.qtySets, 'set')}
            </div>
          </div>
        </div>

        {!isSingle && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Item</th>
                  <th>Size</th>
                  <th className="right">GSM</th>
                  <th className="right">Pieces per set</th>
                  <th className="right">Weight (kg)</th>
                  <th className="right">Rate per piece</th>
                  {freight.applies && <th className="right">Freight per piece</th>}
                </tr>
              </thead>
              <tbody>
                {allItems.map(({ seg, item }) => (
                  <tr key={item.id}>
                    <td>
                      {[seg.product?.code, seg.product?.name].filter(Boolean).join(', ')}
                      {pileYarnCode(seg) && <span className="muted"> (pile yarn {pileYarnCode(seg)})</span>}
                    </td>
                    <td>{item.itemType?.name}</td>
                    <td>{itemSize(item)}</td>
                    <td className="right mono">{item.gsm}</td>
                    <td className="right mono">{item.qtyPerSet}</td>
                    <td className="right mono">{num(item.qtyKg != null ? item.qtyKg * line.qtySets : null, 2)}</td>
                    <td className="right mono">{money(breakupOf(item)?.ratePerPiece?.[currency], currency, 4)}</td>
                    {freight.applies && <td className="right mono">{money(freight.perPiece(item.pieceWeightGrams), currency, 4)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {seesCosts && (
          <div className="set-costing">
            <dl className="facts">
              <Fact label={line.marginPctOverride != null ? 'Margin (set for this set)' : 'Margin'}>
                {editMarginForLine === line.id ? (
                  <span className="tag-row">
                    <input
                      type="number"
                      step="any"
                      aria-label="Margin % for this set"
                      autoFocus
                      style={{ width: 100 }}
                      value={marginInputPct}
                      onChange={(e) => setMarginInputPct(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && applyLineMarginOverride(line.id)}
                    />
                    <button className="btn primary small" disabled={act.busy || marginInputPct === ''} onClick={() => applyLineMarginOverride(line.id)}>
                      Apply
                    </button>
                    <button className="btn small" onClick={() => setEditMarginForLine(null)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <span className="tag-row">
                    <strong>{pct(lineMarginPct(line) ?? line.marginPctOverride ?? customerMargin)}</strong>
                    {canOverridePrices && (
                      <button
                        className="btn small"
                        onClick={() => {
                          setEditMarginForLine(line.id);
                          setMarginInputPct(String(toPercentInput(line.marginPctOverride ?? customerMargin)));
                        }}
                      >
                        Change
                      </button>
                    )}
                    {canOverridePrices && line.marginPctOverride != null && (
                      <button className="btn small" disabled={act.busy} onClick={() => change(`lines/${line.id}/clear-margin-override`)}>
                        Use the quote's margin
                      </button>
                    )}
                  </span>
                )}
              </Fact>
              {line.targetPrice != null && (
                <>
                  <Fact label="Target price">{money(line.targetPrice, currency, 4)}</Fact>
                  <Fact label="Against target">
                    {difference == null ? '-' : Math.abs(difference) < 0.00005 ? 'On target' : `${money(Math.abs(difference), currency, 4)} ${difference > 0 ? 'above' : 'below'}`}
                  </Fact>
                  <Fact label="Margin at target">
                    <span className="tag-row">
                      {pct(requiredMarginPct)}
                      {canOverridePrices && (
                        <button className="btn small" disabled={act.busy} onClick={() => change(`lines/${line.id}/match-target-price`)}>
                          Match target price
                        </button>
                      )}
                    </span>
                  </Fact>
                </>
              )}
            </dl>
          </div>
        )}

        <div className="set-actions">
          {seesCosts && (
            <>
              <button className="btn small" aria-expanded={!!isExpanded} onClick={() => setExpanded((e) => ({ ...e, [line.id]: !e[line.id] }))}>
                {isExpanded ? 'Hide costing' : 'Show costing'}
              </button>
              <button
                className="btn small"
                aria-expanded={greigeOpenLineId === line.id}
                onClick={() => setGreigeOpenLineId(greigeOpenLineId === line.id ? null : line.id)}
                title="Compare making this in-house with buying the greige fabric outside, at the price you quoted"
              >
                Buy greige?
              </button>
            </>
          )}
          {canEditLines && (
            <>
              <button className="btn small" onClick={() => replaceForm(() => startEditSet(line))}>
                Edit
              </button>
              <button
                className="btn small"
                onClick={() => replaceForm(() => startNewArticleFrom(line, lineIdx))}
                title="Start another article with its own reference, target price and template, using this set's product, yarn mix and sizes"
              >
                New article (same yarn mix)
              </button>
              <button className="btn small" onClick={() => saveLineAsTemplate(line.id)} title="Keep this set for repeat orders from this customer">
                Save as template
              </button>
              <button className="btn small danger-ghost" onClick={() => removeLine(line.id, setNo)}>
                Remove
              </button>
            </>
          )}
        </div>

        {greigeOpenLineId === line.id && seesCosts && (
          <GreigeScenarioPanel quoteId={quote!.id} quoteNo={quote!.quoteNo} line={line} canApply={canOverridePrices} onClose={() => setGreigeOpenLineId(null)} onChanged={load} />
        )}
        {isExpanded && seesCosts && line.segments.map((seg) => segmentCosting(line, seg, !isSingle))}
      </section>
    );
  }

  // What the price of one segment is made of. Supervisor, Admin and Finance only: nobody else is sent these figures.
  function segmentCosting(line: QuoteLine, seg: QuoteLine['segments'][number], named: boolean) {
    const sourcing = segmentSourcing(seg);
    const bought = !!sourcing && sourcing !== 'MANUFACTURED';
    const costed = seg.items.map((item) => ({ item, b: breakupOf(item) })).filter((x): x is { item: typeof x.item; b: CostingBreakup } => !!x.b && 'yarnCostPerKg' in x.b);
    const greige = seg.greigePricePerKg != null || seg.greigeBought;
    const itemName = (item: (typeof seg.items)[number]) => `${item.itemType?.name ?? 'Item'}, ${itemSize(item)}`;
    const overriding = overrideForSegment === seg.id ? seg.yarnComponents.find((c) => c.rawMaterialId === overrideMaterialId) : undefined;
    return (
      <div key={seg.id} className="set-detail">
        {named && <h4>{[seg.product?.code, seg.product?.name].filter(Boolean).join(', ')}</h4>}
        {costed.map(({ item, b }) => (
          <div key={item.id} className="set-figures">
            {costed.length > 1 && <div className="label">{itemName(item)}</div>}
            <div className="highlight-stats">
              {[
                ['Rate per kg', money(b.ratePerKg?.[currency], currency)],
                ['Margin', pct(b.marginPct ?? 0)],
                ['Margin incl. DBK + ROSCTL/RODEP', pct(marginWithDbk(b))],
                [bought ? 'Purchased material per kg' : 'Yarn cost per kg (BOM)', money(b.yarnCostPerKg, 'INR')],
                ['Total loss', pct(b.bomMultiplier ? 1 - 1 / b.bomMultiplier : 0)],
                ['Total profit per piece (after commission, with DBK)', money(marginWithDbk(b) * (b.ratePerPiece?.[currency] ?? 0), currency, 4)],
              ].map(([label, value]) => (
                <div className="stat-tile" key={label}>
                  <div className="stat-label">{label}</div>
                  <div className="stat-value">{value}</div>
                </div>
              ))}
            </div>
          </div>
        ))}

        <div className="cost-grid">
          {costed.length > 0 && (
            <div className="table-scroll">
              <h4>Cost build-up</h4>
              <table className="breakup-table">
                <thead>
                  <tr>
                    <th>INR per kg</th>
                    {costed.map(({ item }) => (
                      <th className="right" key={item.id}>
                        {costed.length > 1 ? itemName(item) : item.itemType?.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {breakupRowsFor(sourcing).map((r) => (
                    <tr key={r.key} className={r.key === 'subtotalBeforeMargin' || r.key === 'finalPricePerKgInr' ? 'sum' : undefined}>
                      <td>{r.label}</td>
                      {costed.map(({ item, b }) => (
                        <td className="right mono" key={item.id}>
                          {money(Number(b[r.key]), 'INR', 4)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {costed.some(({ b }) => b.hsnCode) && (
                    <tr>
                      <td>HSN code (DBK + ROSCTL/RODEP)</td>
                      {costed.map(({ item, b }) => (
                        <td className="right mono" key={item.id}>
                          {b.hsnCode ? `${b.hsnCode} (${pct(b.totalIncentivePct ?? 0)})` : '-'}
                        </td>
                      ))}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          <div className="table-scroll">
            <h4>{bought ? 'Purchased material and the price used' : 'Yarn recipe and the prices used'}</h4>
            <table>
              <thead>
                <tr>
                  <th>Slot</th>
                  <th>Material</th>
                  <th className="right">{bought ? 'Share %' : 'Mixing %'}</th>
                  <th className="right">Price per kg</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {greige ? (
                  <tr>
                    <td>Greige fabric</td>
                    <td>Bought greige (the yarn recipe is kept, not used)</td>
                    <td className="right mono">100</td>
                    <td className="right mono">{money(seg.greigePricePerKg, 'INR')}</td>
                    <td />
                  </tr>
                ) : (
                  seg.yarnComponents.map((c) => {
                    const ov = seg.materialOverrides?.find((o) => o.rawMaterialId === c.rawMaterialId);
                    const masterRate = rawMaterials.find((m) => m.id === c.rawMaterialId)?.currentRate?.pricePerKg ?? null;
                    return (
                      <tr key={c.id}>
                        <td>{c.slot}</td>
                        <td>{c.rawMaterial?.code}</td>
                        <td className="right mono">{c.mixingPct}</td>
                        <td className="right mono">
                          {money(ov?.overridePricePerKg ?? masterRate, 'INR')}
                          {ov && (
                            <div className="hint">
                              set for this quote{ov.reason ? `: ${ov.reason}` : ''}
                              {masterRate != null && ` (list price ${money(masterRate, 'INR')})`}
                            </div>
                          )}
                        </td>
                        <td className="right">
                          {canOverridePrices && (
                            <button
                              className="btn small"
                              onClick={() => {
                                setOverrideForSegment(seg.id!);
                                setOverrideMaterialId(c.rawMaterialId);
                                setOverridePrice(String(ov?.overridePricePerKg ?? masterRate ?? ''));
                                setOverrideReason(ov?.reason ?? '');
                              }}
                            >
                              Override price
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>

            {overrideForSegment === seg.id && canOverridePrices && (
              <div className="inline-form">
                <h4>Price of {overriding?.rawMaterial?.code ?? 'this material'} for set {quote!.lines.indexOf(line) + 1}</h4>
                <div className="form-grid">
                  <Field>
                    <label>Price per kg (₹)</label>
                    <input type="number" step="any" min={0} value={overridePrice} onChange={(e) => setOverridePrice(e.target.value)} />
                  </Field>
                  <Field>
                    <label>Reason (sent to Purchase)</label>
                    <input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="Bulk deal for this order" />
                  </Field>
                </div>
                <div className="modal-actions">
                  <button className="btn" onClick={() => setOverrideForSegment(null)}>
                    Cancel
                  </button>
                  <button className="btn primary" disabled={act.busy || !moreThanZero(overridePrice)} onClick={() => submitOverride(seg.id!)}>
                    {act.busy ? 'Applying...' : 'Apply price'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  function itemFields(seg: FormSegment, segIdx: number, item: FormItem, itemIdx: number) {
    const hints = aiHints?.segments[segIdx]?.items[itemIdx];
    const set = (patch: Partial<FormItem>) => updateItem(segIdx, itemIdx, patch);
    return (
      <div key={itemIdx} className={mode === 'bundle' ? 'item-box' : undefined}>
        <div className="form-grid">
          <Field>
            <label>Item type</label>
            <SearchableSelect<number> value={item.itemTypeId} onChange={(v) => set({ itemTypeId: v })} options={itemTypes.map((it) => ({ value: it.id, label: it.name }))} />
            {aiHint(hints?.itemType) && <span className="hint warn">{aiHint(hints?.itemType)}</span>}
            <FieldError show={attemptedSubmit && !item.itemTypeId} message="Choose an item type." />
          </Field>
          {isGarmentItem(item) ? (
            <Field>
              <label>Fabric consumption (sq.m a piece)</label>
              <input type="number" step="any" min={0} value={item.fabricConsumptionSqm} onChange={(e) => set({ fabricConsumptionSqm: e.target.value })} />
              <FieldError show={attemptedSubmit && !moreThanZero(item.fabricConsumptionSqm)} message="Enter the fabric used for one piece." />
            </Field>
          ) : (
            <>
              <Field>
                <label>Width (cm)</label>
                <input type="number" step="any" min={0} value={item.widthCm} onChange={(e) => set({ widthCm: e.target.value })} />
                <FieldError show={attemptedSubmit && !moreThanZero(item.widthCm)} message="Enter a width above 0." />
              </Field>
              <Field>
                <label>Length (cm)</label>
                <input type="number" step="any" min={0} value={item.lengthCm} onChange={(e) => set({ lengthCm: e.target.value })} />
                <FieldError show={attemptedSubmit && !moreThanZero(item.lengthCm)} message="Enter a length above 0." />
              </Field>
            </>
          )}
          <Field>
            <label>GSM</label>
            <input type="number" step="any" min={0} value={item.gsm} onChange={(e) => set({ gsm: e.target.value })} />
            <FieldError show={attemptedSubmit && !moreThanZero(item.gsm)} message="Enter a GSM above 0." />
          </Field>
          {mode === 'bundle' && (
            <Field>
              <label>Pieces per set</label>
              <input type="number" min={1} step={1} value={item.qtyPerSet} onChange={(e) => set({ qtyPerSet: e.target.value })} />
              <FieldError show={attemptedSubmit && !wholeNumber(item.qtyPerSet)} message="Enter a whole number, 1 or more." />
            </Field>
          )}
          <Field>
            <label>HSN code (duty drawback)</label>
            <SearchableSelect
              value={item.hsnCodeId}
              onChange={(v) => set({ hsnCodeId: v === '' ? '' : Number(v) })}
              options={hsnCodes.map((h) => ({ value: h.id, label: h.hsCode, sublabel: h.description }))}
              recentValues={recentHsnCodes}
              placeholder="None"
            />
            {aiHint(hints?.hsnCode) && <span className="hint warn">{aiHint(hints?.hsnCode)}</span>}
          </Field>
        </div>

        {/* Bought packed and resold as-is: pricing drops any packaging charge for these
            (sourcing.ts), so don't offer a field that would silently not count. */}
        {productSourcing(seg.productId) !== 'TRADED_FINISHED' &&
          item.packagingCharges.map((charge, chargeIdx) => (
            <div key={chargeIdx} className="tag-row" style={{ marginTop: 10 }}>
              <input
                aria-label="Packaging charge"
                placeholder="Extra packaging, such as a gift box"
                value={charge.description}
                onChange={(e) => updatePackagingCharge(segIdx, itemIdx, chargeIdx, { description: e.target.value })}
                style={{ flex: 1, minWidth: 0, maxWidth: 420 }}
              />
              <input
                type="number"
                step="any"
                aria-label="Rupees a piece"
                placeholder="₹ a piece"
                value={charge.ratePerPiece}
                onChange={(e) => updatePackagingCharge(segIdx, itemIdx, chargeIdx, { ratePerPiece: e.target.value })}
                style={{ width: 110 }}
              />
              <button className="btn small danger-ghost" onClick={() => removePackagingCharge(segIdx, itemIdx, chargeIdx)}>
                Remove
              </button>
            </div>
          ))}
        <div className="tag-row" style={{ marginTop: 10 }}>
          {productSourcing(seg.productId) !== 'TRADED_FINISHED' && (
            <button className="btn small" onClick={() => addPackagingCharge(segIdx, itemIdx)}>
              + Add packaging charge
            </button>
          )}
          {mode === 'bundle' && (
            <button className="btn small" title="Add another item like this one" onClick={() => duplicateItem(segIdx, itemIdx)}>
              Duplicate item
            </button>
          )}
          {mode === 'bundle' && seg.items.length > 1 && (
            <button className="btn small danger-ghost" onClick={() => removeItem(segIdx, itemIdx)}>
              Remove item
            </button>
          )}
        </div>
      </div>
    );
  }

  function yarnFields(seg: FormSegment, segIdx: number) {
    const manufactured = productSourcing(seg.productId) === 'MANUFACTURED';
    const isYarnDyed = products.find((p) => p.id === seg.productId)?.colorMethod === 'YARN_DYED';
    const onFile = editingLineId ? quote!.lines.find((l) => l.id === editingLineId)?.segments[segIdx] : undefined;
    const total = segmentMixingTotal(seg);
    if (mode === 'single' && !showYarnEditorSingle) {
      return (
        <div>
          <button className="btn small" onClick={() => setShowYarnEditorSingle(true)}>
            {manufactured ? 'Edit yarn recipe' : 'Edit purchased material'}
          </button>
        </div>
      );
    }
    return (
      <div>
        <div className="panel-head">
          <h4>
            {manufactured ? 'Yarn recipe' : 'Purchased material'}{' '}
            {seg.yarnComponents.length > 0 && <span className={`count${Math.abs(total - 100) > 0.5 ? ' off' : ''}`}>adds up to {total.toFixed(1)}%</span>}
          </h4>
          {mode === 'single' && (
            <button className="btn small quiet" onClick={() => setShowYarnEditorSingle(false)}>
              Hide
            </button>
          )}
        </div>
        {(onFile?.greigePricePerKg != null || onFile?.greigeBought) && (
          <p className="hint">This product is costed as bought greige. The recipe is kept but not used until it is switched back (Buy greige? on the set).</p>
        )}
        <div className="table-scroll overflow-visible">
          <table>
            <thead>
              <tr>
                <th>Slot</th>
                <th>Raw material</th>
                <th className="right">Mixing %</th>
                {isYarnDyed && (
                  <>
                    <th className="right">Dyeing cost per kg (₹)</th>
                    <th>Dye variant or shade</th>
                  </>
                )}
                <th />
              </tr>
            </thead>
            <tbody>
              {seg.yarnComponents.map((row, rowIdx) => {
                const hint = aiHint(aiHints?.segments[segIdx]?.yarnComponents[rowIdx]?.rawMaterial);
                return (
                  <tr key={rowIdx}>
                    <td>
                      <input aria-label="Slot" value={row.slot} onChange={(e) => updateYarnRow(segIdx, rowIdx, { slot: e.target.value })} style={{ width: 110 }} />
                      <FieldError show={attemptedSubmit && !row.slot.trim()} message="Name the slot." />
                    </td>
                    <td>
                      <SearchableSelect
                        value={row.rawMaterialId}
                        onChange={(v) => updateYarnRow(segIdx, rowIdx, { rawMaterialId: v === '' ? '' : Number(v) })}
                        options={rawMaterials.map((m) => ({ value: m.id, label: m.code, sublabel: m.description ?? undefined }))}
                        recentValues={recentRawMaterials}
                        style={{ minWidth: 160 }}
                      />
                      {hint && <div className="hint warn">{hint}</div>}
                      <FieldError show={attemptedSubmit && !row.rawMaterialId} message="Choose a raw material." />
                    </td>
                    <td className="right">
                      <NumberInput
                        aria-label="Mixing %"
                        value={row.mixingPct}
                        onChange={(n) => updateYarnRow(segIdx, rowIdx, { mixingPct: n })}
                        style={{ width: 84, textAlign: 'right' }}
                      />
                      {yarnSlotRowCount(seg, row.slot) > 1 && isLastRowOfSlot(seg, rowIdx) && (
                        <div className="hint">
                          {row.slot} in all: {yarnSlotTotal(seg, row.slot).toFixed(1)}%
                        </div>
                      )}
                      <FieldError show={attemptedSubmit && !(Number(row.mixingPct) > 0)} message="Above 0." />
                    </td>
                    {isYarnDyed && (
                      <>
                        <td className="right">
                          <NumberInput
                            aria-label="Dyeing cost per kg"
                            value={row.dyeingCostPerKg}
                            onChange={(n) => updateYarnRow(segIdx, rowIdx, { dyeingCostPerKg: n })}
                            style={{ width: 100, textAlign: 'right' }}
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Dye variant or shade"
                            value={row.dyeVariant}
                            onChange={(e) => updateYarnRow(segIdx, rowIdx, { dyeVariant: e.target.value })}
                            placeholder={row.dyeingCostPerKg ? 'VAT Dark' : 'White / Undyed'}
                            style={{ width: 140 }}
                          />
                        </td>
                      </>
                    )}
                    <td className="right">
                      <div className="tag-row" style={{ justifyContent: 'flex-end' }}>
                        {isYarnDyed && (
                          <button className="btn small" title="Split this slot into another dye variant" onClick={() => addYarnVariant(segIdx, rowIdx)}>
                            + Variant
                          </button>
                        )}
                        <button className="btn small danger-ghost" onClick={() => removeYarnRow(segIdx, rowIdx)}>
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
        <FieldError show={attemptedSubmit && !!seg.productId && seg.yarnComponents.length === 0} message="Add at least one slot." />
        <button className="btn small" style={{ marginTop: 8 }} onClick={() => addYarnRow(segIdx)}>
          + Add slot
        </button>
      </div>
    );
  }

  const editingSetNo = editingLineId ? quote.lines.findIndex((l) => l.id === editingLineId) + 1 : 0;
  const setFormPanel = canEditLines && showForm && (
    <div className="panel set-form" id="set-form">
      <div className="panel-head">
        <h3>{editingSetNo ? `Edit set ${editingSetNo}` : newArticleFromSetNo ? 'New article' : 'New set'}</h3>
        <div className="segmented" role="group" aria-label="What is being quoted">
          <button aria-pressed={mode === 'single'} onClick={toSingleMode} disabled={!canUseSingleMode(form)} title={canUseSingleMode(form) ? undefined : 'Remove the extra segments and items first'}>
            Single product
          </button>
          <button aria-pressed={mode === 'bundle'} onClick={() => setMode('bundle')}>
            Set or bundle
          </button>
        </div>
      </div>
      {newArticleFromSetNo != null && (
        <Alert type="success">
          Started from set {newArticleFromSetNo}: its product, yarn mix and sizes are filled in. Enter this article's own reference, colour, quantity and target
          price. It is saved as a separate set.
        </Alert>
      )}
      {aiHints && (
        <Alert type="success">
          Filled in from your upload. Check every box before saving; where nothing matched, the text that was read is shown below the box.
          {aiHints.warnings.length > 0 && (
            <ul>
              {aiHints.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      {mode === 'bundle' && (
        <p className="muted" style={{ margin: '0 0 14px', maxWidth: '80ch' }}>
          For items sold together at one price, such as a bath towel with a hand towel. Each segment below is one yarn quality, and can hold several items made from it.
        </p>
      )}

      <div className="form-grid">
        {!editingLineId && templates.length > 0 && (
          <Field>
            <label>Start from a template</label>
            <SearchableSelect<number>
              value={selectedTemplateId === '' ? '' : Number(selectedTemplateId)}
              onChange={(v) => (v !== '' ? loadTemplate(v) : setSelectedTemplateId(''))}
              options={templates.map((t) => ({ value: t.id, label: t.name }))}
              placeholder="None"
              disabled={saving.busy}
            />
          </Field>
        )}
        <Field>
          <label>Colour</label>
          <SearchableSelect<string>
            value={form.color}
            onChange={(v) => setForm({ ...form, color: v === '' ? '' : v })}
            options={colors.map((c) => ({ value: c.color, label: c.color }))}
            allowFreeText
            placeholder="Type or choose"
          />
          <FieldError show={attemptedSubmit && !form.color.trim()} message="Enter a colour." />
        </Field>
        <Field>
          <label>Article ref.</label>
          <input value={form.articleRef} onChange={(e) => setForm({ ...form, articleRef: e.target.value })} />
        </Field>
        <Field>
          <label>{mode === 'single' ? 'Quantity (pcs)' : 'Sets ordered'}</label>
          <input type="number" min={1} step={1} value={form.qtySets} onChange={(e) => setForm({ ...form, qtySets: e.target.value })} />
          <FieldError show={attemptedSubmit && !wholeNumber(form.qtySets)} message="Enter a whole number, 1 or more." />
        </Field>
        <Field>
          <label>
            Target price per {mode === 'single' ? 'piece' : 'set'} ({currency}) <span className="muted">optional</span>
          </label>
          <input type="number" step="any" min={0} value={form.targetPrice} onChange={(e) => setForm({ ...form, targetPrice: e.target.value })} />
          <FieldError show={attemptedSubmit && !!form.targetPrice && !moreThanZero(form.targetPrice)} message="Enter a price above 0, or leave it empty." />
        </Field>
      </div>

      {form.segments.map((seg, segIdx) => {
        const productHint = aiHint(aiHints?.segments[segIdx]?.product);
        return (
          <div key={segIdx} className="segment-box">
            {mode === 'bundle' && (
              <div className="panel-head">
                <h4>Segment {segIdx + 1}</h4>
                <div className="tag-row">
                  <button className="btn small" onClick={() => duplicateSegment(segIdx)} title="Add another product priced off this same yarn mix, without entering the recipe again">
                    Duplicate (same yarn mix)
                  </button>
                  {form.segments.length > 1 && (
                    <button className="btn small danger-ghost" onClick={() => removeSegment(segIdx)}>
                      Remove segment
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="product-row">
              <Field style={{ width: 340 }}>
                <label>Product (quality)</label>
                <SearchableSelect
                  value={seg.productId}
                  onChange={(v) => setSegmentProduct(segIdx, Number(v))}
                  options={products.map((p) => ({ value: p.id, label: p.code, sublabel: p.name ?? undefined }))}
                  recentValues={recentProducts}
                />
                {productHint && <span className="hint warn">{productHint}</span>}
                <FieldError show={attemptedSubmit && !seg.productId} message="Choose a product." />
              </Field>
              <button className="btn" onClick={() => setDesignPickerSeg(segIdx)} title="Choose a design from the product library to fill in the product, item type and size">
                Pick from library...
              </button>
            </div>
            {yarnFields(seg, segIdx)}
            {seg.items.map((item, itemIdx) => itemFields(seg, segIdx, item, itemIdx))}
            <div>
              {mode === 'bundle' ? (
                <button className="btn small" onClick={() => addItem(segIdx)}>
                  + Add item to this segment
                </button>
              ) : (
                <button className="btn small" title="Adds a second size of this product to the same set" onClick={() => addSizeFromSingle(segIdx)}>
                  {productSourcing(seg.productId) === 'MANUFACTURED' ? '+ Add another size (same product and yarn mix)' : '+ Add another size (same product)'}
                </button>
              )}
            </div>
          </div>
        );
      })}
      {mode === 'bundle' && (
        <button className="btn" onClick={addSegment}>
          + Add segment (another yarn quality)
        </button>
      )}

      <div className="set-form-end">
        {(saving.error || (attemptedSubmit && !formIsValid())) && <Alert type="error">{saving.error ?? 'Some boxes still need filling in. They are marked in red.'}</Alert>}
        <div className="tag-row">
          <label className="check">
            <input
              type="checkbox"
              checked={alsoSaveTemplate}
              onChange={(e) => {
                setAlsoSaveTemplate(e.target.checked);
                if (e.target.checked && !templateName.trim()) {
                  const firstCode = products.find((p) => p.id === form.segments[0]?.productId)?.code;
                  setTemplateName(form.articleRef.trim() || [firstCode, form.color].filter(Boolean).join(', '));
                }
              }}
            />
            Also save as a template for repeat orders
          </label>
          {alsoSaveTemplate && <input aria-label="Template name" placeholder="Template name" value={templateName} onChange={(e) => setTemplateName(e.target.value)} style={{ width: 260 }} />}
          <FieldError show={attemptedSubmit && alsoSaveTemplate && !templateName.trim()} message="Enter a template name." />
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={cancelForm} disabled={saving.busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={submitSet} disabled={saving.busy}>
            {saving.busy ? 'Working...' : editingLineId ? 'Save set' : 'Add set'}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div>
      <Link to="/quotes" className="back-link">
        All quotes
      </Link>
      <div className="toolbar">
        <h2>
          {shortQuoteNo(quote.quoteNo)} <span className="for">{quote.customer.name}</span> <StatusBadge status={quote.status} />
        </h2>
        {hasWorkflowActions && (
          <div className="action-group">
            {canSendBack && (
              <button className="btn" disabled={act.busy} onClick={sendBackQuote} title="Return this quote to the merchandiser with remarks, so they can correct it and submit again">
                Send back for correction
              </button>
            )}
            {canApproveOrReject && (
              <>
                <button className="btn danger-ghost" disabled={act.busy} onClick={rejectQuote}>
                  Reject
                </button>
                <button className="btn success" disabled={act.busy} onClick={() => change('approve')}>
                  Approve
                </button>
              </>
            )}
            {canRecordOutcome && (
              <>
                {(['LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME'] as const).map((s) => (
                  <button key={s} className="btn danger-ghost" disabled={act.busy} onClick={() => recordOutcome(s)}>
                    {statusLabel(s)}
                  </button>
                ))}
                <button className="btn success" disabled={act.busy} onClick={() => recordOutcome('CONVERTED_TO_ORDER')}>
                  Converted to order
                </button>
              </>
            )}
            {canLock && (
              <button className="btn primary" disabled={act.busy} onClick={lockQuote} title="Issues a permanent Cost Verification Number (CVN) and closes the pricing">
                Lock &amp; finalize
              </button>
            )}
            {canMarkSent && (
              <button className="btn primary" disabled={act.busy} onClick={() => change('mark-sent')}>
                Mark as sent to customer
              </button>
            )}
            {canSubmit && (
              <button className="btn primary" disabled={act.busy} onClick={() => change('submit')}>
                {quote.status === 'RETURNED' ? 'Resubmit for approval' : 'Submit for approval'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="doc-bar">
        <button className="btn small" onClick={() => download('pdf', `${quote.quoteNo}.pdf`)}>
          Download PDF
        </button>
        <button className="btn small" onClick={() => download('xlsx', `${quote.quoteNo}.xlsx`)}>
          Download Excel
        </button>
        {seesCosts && (
          <button className="btn small" onClick={() => download('xlsx-detailed', `${quote.quoteNo}-detailed.xlsx`)} title="The full cost build-up as live Excel formulas, one sheet per item">
            Cost sheet (Excel with formulas)
          </button>
        )}
        {canOverridePrices && (
          <label className={`btn small${act.busy ? ' disabled' : ''}`}>
            {uploading === 'cost sheet' ? 'Uploading...' : 'Upload revised cost sheet'}
            <input type="file" accept=".xlsx" className="file-in-button" onChange={handleCostSheetUpload} disabled={act.busy} />
          </label>
        )}
        <span className="gap" />
        {canSaveAsTemplate && (
          <button className="btn small" onClick={saveQuoteAsTemplateGroup} title="Keep every set in this quote under one name, to add them all to a later quote">
            Save quote as template
          </button>
        )}
        {canDuplicate && (
          <button className="btn small" onClick={duplicateQuote} disabled={act.busy} title="Start a new draft with every set copied from this one">
            Duplicate quote
          </button>
        )}
        {isSupervisor && (
          <button className="btn small danger-ghost" onClick={deleteQuote} disabled={act.busy}>
            Delete quote
          </button>
        )}
      </div>

      {error && <Alert type="error">{error}</Alert>}
      {importMessage && <Alert type="success">{importMessage}</Alert>}
      {quote.status === 'RETURNED' && latestReturn && (
        <Alert type="warning">
          <strong>Sent back for correction</strong> by {latestReturn.returnedBy.name} on {dateTime(latestReturn.returnedAt)}:
          <div style={{ margin: '6px 0', whiteSpace: 'pre-wrap' }}>&ldquo;{latestReturn.remarks}&rdquo;</div>
          {ownerCanEdit ? 'Make the corrections below, then press "Resubmit for approval".' : `Waiting for ${quote.owner.name} to correct it and resubmit.`}
        </Alert>
      )}
      {costDrift?.hasChanged && !costDriftDismissed && (
        <Alert type="warning">
          <div className="tag-row">
            <span>Costs have changed since this quote was priced: {costChange}.</span>
            <button className="btn small" aria-expanded={costDriftExpanded} onClick={() => setCostDriftExpanded((v) => !v)}>
              {costDriftExpanded ? 'Hide details' : 'Review changes'}
            </button>
            {canEditLines && applyCostsButton(true)}
            <button className="btn small quiet" onClick={() => setCostDriftDismissed(true)}>
              Dismiss
            </button>
          </div>
          {costDriftExpanded && <div style={{ marginTop: 10 }}>{renderCostDriftLines()}</div>}
        </Alert>
      )}
      {assigning && <AssignQuoteModal quote={quote} onClose={() => setAssigning(false)} onAssigned={load} />}
      {costDriftModalOpen && canEditLines && costDrift?.hasChanged && (
        <Modal title="Costs have changed since this quote was priced" onClose={() => setCostDriftModalOpen(false)} error={error}>
          <p style={{ marginTop: 0 }}>
            At today's yarn and processing rates this quote goes from {costChange}. Choose which changes to carry into it, or come back to this later.
          </p>
          {renderCostDriftLines()}
          <div className="modal-actions">
            <button className="btn" onClick={() => setCostDriftModalOpen(false)}>
              Review later
            </button>
            {applyCostsButton(false)}
          </div>
        </Modal>
      )}
      {warnings.map((w, i) => (
        <Alert key={i} type="warning">
          {w}
        </Alert>
      ))}
      {quote.remarks && <Alert type={quote.status === 'REJECTED' ? 'error' : 'success'}>Remarks: {quote.remarks}</Alert>}

      {quote.locked && (
        <div className="cvn-panel">
          <h3>Locked and finalized</h3>
          <dl className="facts">
            <Fact label="Cost Verification Number (CVN)">
              <span className="cvn-number">{quote.finalReferenceNo}</span>
            </Fact>
            <Fact label="Locked by">{quote.lockedBy?.name ?? '-'}</Fact>
            <Fact label="Locked at">{dateTime(quote.lockedAt)}</Fact>
          </dl>
        </div>
      )}

      <div className="panel">
        <dl className="facts">
          <Fact label="Quote value">
            <strong>{quote.lines.length ? money(quoteValue(quote), currency) : '-'}</strong>
            {freight.applies && <span className="muted"> plus {money(quote.containerCostTotal, currency)} freight</span>}
          </Fact>
          <Fact label="Customer enquiry no.">
            {editingEnquiryNo ? (
              <span className="tag-row">
                <input aria-label="Customer enquiry no." autoFocus value={enquiryNoInput} onChange={(e) => setEnquiryNoInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEnquiryNo()} style={{ width: 170 }} />
                <button className="btn small primary" onClick={saveEnquiryNo} disabled={act.busy}>
                  Save
                </button>
                <button className="btn small" onClick={() => setEditingEnquiryNo(false)}>
                  Cancel
                </button>
              </span>
            ) : (
              <>
                {quote.customerEnquiryNo || <span className="muted">Not set</span>}
                {canEditDetails && ' '}
                {canEditDetails && (
                  <button className="link" aria-label="Edit the customer enquiry number" onClick={openEnquiryNoEditor}>
                    Edit
                  </button>
                )}
              </>
            )}
          </Fact>
          <Fact label="Payment terms">{quote.paymentTerms || '-'}</Fact>
          <Fact label="Freight terms">
            {freight.termsLabel || quote.freightTerms || '-'}
            {quote.incoterm && ALLOCATED_INCOTERMS.includes(quote.incoterm) && quote.containerCostTotal != null && (
              <span className="muted"> (container cost {money(quote.containerCostTotal, currency)})</span>
            )}
            {' '}
            {!editingShipping && canEditDetails && !pricingLocked && (
              <button className="link" aria-label="Edit the freight terms" onClick={openShippingEditor}>
                Edit
              </button>
            )}
          </Fact>
          <Fact label="Assigned to">
            {quote.owner.name}{' '}
            {isSupervisor && (
              <button className="link" aria-label="Assign this quote to someone else" onClick={() => setAssigning(true)}>
                Change
              </button>
            )}
          </Fact>
          <Fact label="Created by">{quote.createdBy?.name}</Fact>
          <Fact label="Last edited">{dateTime(quote.updatedAt)}</Fact>
          {shortQuoteNo(quote.quoteNo) !== quote.quoteNo && <Fact label="Temporary number">{quote.quoteNo}</Fact>}
          <Fact label="Purchase order">
            {quote.purchaseOrderFileName ? (
              <>
                <button className="link" onClick={() => download('purchase-order', quote.purchaseOrderFileName!)}>
                  {quote.purchaseOrderFileName}
                </button>
                <div className="hint">
                  Uploaded by {quote.purchaseOrderUploadedBy?.name}
                  {quote.purchaseOrderUploadedAt && `, ${date(quote.purchaseOrderUploadedAt)}`}
                </div>
              </>
            ) : (
              <span className="muted">{canLock || quote.status === 'CONVERTED_TO_ORDER' ? 'None yet, needed before "Lock & finalize"' : 'None yet'}</span>
            )}
            {' '}
            {canUploadPO && (
              <label className={`link${act.busy ? ' disabled' : ''}`}>
                {uploading === 'purchase order' ? 'Uploading...' : quote.purchaseOrderFileName ? 'Replace' : 'Upload'}
                <input type="file" accept=".pdf,.jpg,.jpeg,.png" className="file-in-button" aria-label="Upload the purchase order" onChange={handlePurchaseOrderUpload} disabled={act.busy} />
              </label>
            )}
          </Fact>
        </dl>

        {editingShipping && (
          <div className="inline-form">
            <div className="form-grid">
              <Field>
                <label>Incoterm</label>
                <select value={shippingForm.incoterm} onChange={(e) => setShippingForm({ ...shippingForm, incoterm: e.target.value as '' | Incoterm })}>
                  <option value="">FOB (default)</option>
                  {ALLOCATED_INCOTERMS.map((it) => (
                    <option key={it} value={it}>
                      {INCOTERM_LABELS[it]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field>
                <label>{shippingForm.incoterm === 'DOOR_DELIVERY' ? 'Delivery address' : 'Port of discharge or freight terms'}</label>
                <input value={shippingForm.freightTerms} onChange={(e) => setShippingForm({ ...shippingForm, freightTerms: e.target.value })} />
              </Field>
              {shippingForm.incoterm && ALLOCATED_INCOTERMS.includes(shippingForm.incoterm) && (
                <Field>
                  <label>Container cost, total ({currency})</label>
                  <input type="number" step="any" min={0} value={shippingForm.containerCostTotal} onChange={(e) => setShippingForm({ ...shippingForm, containerCostTotal: e.target.value })} />
                </Field>
              )}
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setEditingShipping(false)}>
                Cancel
              </button>
              <button className="btn primary" onClick={saveShipping} disabled={act.busy}>
                {act.busy ? 'Saving...' : 'Save freight terms'}
              </button>
            </div>
          </div>
        )}
      </div>

      <ProformaInvoices quote={quote} />

      {seesCosts && (
        <div className="panel">
          <div className="panel-head">
            <h3>Margin and terms</h3>
            {canOverridePrices && !showTermsEditor && (
              <button className="btn small" onClick={openTermsEditor}>
                Change terms for this quote
              </button>
            )}
          </div>
          {showTermsEditor ? (
            <>
              <div className="form-grid">
                {TERMS.map((t) => (
                  <Field key={t.key}>
                    <label>
                      {t.label} % <span className="muted">customer: {pct(t.standard)}</span>
                    </label>
                    <input
                      type="number"
                      step="any"
                      placeholder={String(toPercentInput(t.standard))}
                      value={termsForm[t.key]}
                      onChange={(e) => setTermsForm((f) => ({ ...f, [t.key]: e.target.value }))}
                    />
                  </Field>
                ))}
              </div>
              <p className="hint">Leave a box empty to use the customer's own figure. Saving prices every set in this quote again.</p>
              <div className="modal-actions">
                {termsOverridden && (
                  <button className="btn" disabled={act.busy} onClick={() => saveTerms({ marginPct: '', commissionPct: '', wcInterestPct: '', lcInterestPct: '' })}>
                    Go back to the customer's terms
                  </button>
                )}
                <button className="btn" onClick={() => setShowTermsEditor(false)}>
                  Cancel
                </button>
                <button className="btn primary" disabled={act.busy} onClick={() => saveTerms(termsForm)}>
                  {act.busy ? 'Saving...' : 'Save terms'}
                </button>
              </div>
            </>
          ) : (
            <dl className="facts">
              {consolidated && (
                <>
                  <Fact label="Margin across the quote">
                    <span className="figure">{pct(consolidated.blendedPct)}</span>
                  </Fact>
                  <Fact label="Total margin">
                    <span className="figure">{money(consolidated.totalMargin, currency)}</span>
                  </Fact>
                </>
              )}
              {TERMS.map((t) => (
                <Fact key={t.key} label={t.key === 'marginPct' ? 'Standard margin' : t.label}>
                  {pct(t.override ?? t.standard)}
                  {t.override != null && <span className="muted"> (customer: {pct(t.standard)})</span>}
                </Fact>
              ))}
            </dl>
          )}
        </div>
      )}

      {seesCosts && quote.lines.length > 0 && (
        <>
          <h3 className="section">All items</h3>
          <div className="panel">
            <table>
              <thead>
                <tr>
                  <th>Set</th>
                  <th>Product</th>
                  <th>Article</th>
                  <th>Item</th>
                  <th>Size</th>
                  <th className="right">GSM</th>
                  <th className="right">Pieces per set</th>
                  <th className="right">Pieces</th>
                  <th className="right">Weight (kg)</th>
                  <th className="right">Rate per kg</th>
                  <th className="right">Rate per piece</th>
                  <th className="right">Margin</th>
                  <th className="right">Total margin</th>
                </tr>
              </thead>
              <tbody>
                {quote.lines.flatMap((line, lineIdx) =>
                  line.segments.flatMap((seg) =>
                    seg.items.map((item) => {
                      const b = breakupOf(item);
                      const pieces = item.qtyPerSet * line.qtySets;
                      const perPiece = b?.ratePerPiece?.[currency];
                      return (
                        <tr key={`${line.id}-${item.id}`}>
                          <td>{lineIdx + 1}</td>
                          <td>{[seg.product?.code, seg.product?.name].filter(Boolean).join(', ')}</td>
                          <td>{line.articleRef || '-'}</td>
                          <td>{item.itemType?.name}</td>
                          <td className="mono">{itemSize(item)}</td>
                          <td className="right mono">{item.gsm}</td>
                          <td className="right mono">{item.qtyPerSet}</td>
                          <td className="right mono">{num(pieces)}</td>
                          <td className="right mono">{num((item.qtyKg ?? 0) * line.qtySets, 2)}</td>
                          <td className="right mono">{money(b?.ratePerKg?.[currency], currency, 4)}</td>
                          <td className="right mono">{money(perPiece, currency, 4)}</td>
                          <td className="right mono">{pct(b?.marginPct)}</td>
                          <td className="right mono">{money(perPiece != null && b?.marginPct != null ? perPiece * pieces * b.marginPct : null, currency)}</td>
                        </tr>
                      );
                    }),
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="section">{quote.lines.length ? count(quote.lines.length, 'set') : 'Sets'}</h3>
      {quote.lines.map((line, lineIdx) => (
        <Fragment key={line.id}>
          {setCard(line, lineIdx)}
          {editingLineId === line.id && setFormPanel}
        </Fragment>
      ))}
      {quote.lines.length === 0 && !showForm && (
        <div className="panel empty">{canEditLines ? 'Nothing quoted yet. Add the first set: a product, its size and GSM, and the quantity.' : 'Nothing quoted yet.'}</div>
      )}
      {!editingLineId && setFormPanel}

      {canEditLines && !showForm && (
        <div className="tag-row add-set">
          <button className="btn primary" onClick={startNewSet}>
            + Add set
          </button>
          <button className="btn" onClick={() => setShowAiExtractForNewSet(true)} title="Reads a screenshot, an Excel file or a pasted e-mail and fills in a new set for you to check">
            Fill in a set from a file or e-mail
          </button>
          {templateGroups.length > 0 && (
            <SearchableSelect<number>
              value={selectedGroupId === '' ? '' : Number(selectedGroupId)}
              disabled={act.busy}
              onChange={(v) => {
                if (v !== '') applyTemplateGroup(v);
              }}
              options={templateGroups.map((g) => ({ value: g.id, label: `${g.name} (${count(g.setCount, 'set')})` }))}
              placeholder={selectedGroupId ? 'Adding the sets...' : 'Add all sets from a saved quote'}
              style={{ width: 290 }}
            />
          )}
        </div>
      )}

      {seesCosts && pricingHistory.length > 0 && (
        <>
          <h3 className="section">What {quote.customer.name} was quoted before</h3>
          <div className="scroll-box panel-gap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Quote</th>
                  <th>Article</th>
                  <th>Product</th>
                  <th>Item</th>
                  <th>Size</th>
                  <th>Colour</th>
                  <th className="right">Rate per kg</th>
                  <th className="right">Rate per piece</th>
                </tr>
              </thead>
              <tbody>
                {pricingHistory.map((r, i) => (
                  <tr key={i}>
                    <td className="mono">{date(r.date)}</td>
                    <td className="mono">{shortQuoteNo(r.quoteNo)}</td>
                    <td>{r.articleRef || '-'}</td>
                    <td>{r.productCode}</td>
                    <td>{r.itemType}</td>
                    <td className="mono">{r.size.replace(/^([\d.]+)x([\d.]+)$/, '$1 x $2 cm')}</td>
                    <td>{r.color}</td>
                    <td className="right mono">{money(r.ratePerKg, r.currency, 4)}</td>
                    <td className="right mono">{money(r.ratePerPiece, r.currency, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {revisions.length > 0 && (
        <>
          <h3 className="section">Price changes since it was first quoted</h3>
          <div className="scroll-box panel-gap">
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>When</th>
                  <th>By</th>
                  <th>Price per set at that point</th>
                </tr>
              </thead>
              <tbody>
                {revisions.map((r) => (
                  <tr key={r.id}>
                    <td>{r.revisionNo}</td>
                    <td className="mono">{dateTime(r.createdAt)}</td>
                    <td>{r.createdBy?.name ?? '-'}</td>
                    <td>{r.snapshot.lines.map((l) => `${l.color} ${money(l.ratePerSet?.[currency], currency, 4)}`).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {quote.returns && quote.returns.length > 0 && (
        <>
          <h3 className="section">Corrections asked for</h3>
          <div className="scroll-box panel-gap">
            <table>
              <thead>
                <tr>
                  <th>Sent back</th>
                  <th>By</th>
                  <th>Remarks</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {quote.returns.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{dateTime(r.returnedAt)}</td>
                    <td>{r.returnedBy.name}</td>
                    <td style={{ whiteSpace: 'pre-wrap' }}>{r.remarks}</td>
                    <td className="mono">{r.resubmittedAt ? `Resubmitted ${dateTime(r.resubmittedAt)}` : 'Waiting for the merchandiser'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {designPickerSeg !== null && (
        <DesignPicker
          title="Pick a design from the library"
          mode="single"
          onClose={() => setDesignPickerSeg(null)}
          onConfirm={(chosen, sizeIndex) => {
            applyDesignToSegment(designPickerSeg, chosen[0], sizeIndex);
            setDesignPickerSeg(null);
          }}
        />
      )}
      {showAiExtractForNewSet && (
        <AiExtractModal
          quoteId={quote.id}
          onClose={() => setShowAiExtractForNewSet(false)}
          onExtracted={(result) => {
            setShowAiExtractForNewSet(false);
            prefillFromAiExtraction(result);
          }}
        />
      )}
      {confirmDialog && (
        <Modal title={confirmDialog.title ?? 'Please confirm'} onClose={() => setConfirmDialog(null)}>
          <p style={{ marginTop: 0 }}>{confirmDialog.message}</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmDialog(null)}>
              Cancel
            </button>
            <button
              className={`btn ${confirmDialog.danger ? 'danger' : 'primary'}`}
              onClick={() => {
                const onConfirm = confirmDialog.onConfirm;
                setConfirmDialog(null);
                onConfirm();
              }}
            >
              {confirmDialog.confirmLabel ?? 'Confirm'}
            </button>
          </div>
        </Modal>
      )}
      {promptDialog && <PromptDialogModal state={promptDialog} onClose={() => setPromptDialog(null)} />}
    </div>
  );
}
