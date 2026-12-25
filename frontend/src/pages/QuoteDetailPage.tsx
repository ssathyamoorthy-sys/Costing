import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, openBinary, uploadFile } from '../api';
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
import { DesignPicker } from '../components/DesignPicker';
import { GreigeScenarioPanel } from '../components/GreigeScenarioPanel';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { useRecentItems } from '../hooks/useRecentItems';
import { ALLOCATED_INCOTERMS, INCOTERM_LABELS, computeFreightAllocation } from '../lib/freightAllocation';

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
  return (
    <div style={{ color: 'var(--danger)', fontSize: 11, marginTop: 2 }}>
      {message}
    </div>
  );
}

const CURRENCY_SYMBOL: Record<string, string> = { INR: '₹', USD: '$', GBP: '£', EUR: '€' };

function statusBadgeClass(status: string) {
  switch (status) {
    case 'DRAFT':
      return 'draft';
    case 'PENDING_APPROVAL':
      return 'pending';
    case 'RETURNED':
      return 'returned';
    case 'APPROVED':
    case 'CONVERTED_TO_ORDER':
      return 'approved';
    case 'REJECTED':
    case 'LOST_PRICE':
    case 'LOST_MOQ':
    case 'LOST_LEAD_TIME':
      return 'rejected';
    case 'SENT':
      return 'sent';
    default:
      return 'draft';
  }
}

function statusLabel(status: string) {
  switch (status) {
    case 'RETURNED':
      return 'Returned for correction';
    case 'CONVERTED_TO_ORDER':
      return 'Converted to Order';
    case 'LOST_PRICE':
      return 'Lost - Price';
    case 'LOST_MOQ':
      return 'Lost - MOQ';
    case 'LOST_LEAD_TIME':
      return 'Lost - Lead Time';
    default:
      return status.replace(/_/g, ' ');
  }
}

const breakupRows: { key: keyof CostingBreakup; label: string }[] = [
  { key: 'yarnCostPerKg', label: 'Yarn cost (BOM, waste-adjusted)' },
  { key: 'weavingSizingCostPerKg', label: 'Weaving + sizing cost' },
  { key: 'firstVelourChargesPerKg', label: 'First velour charges' },
  { key: 'processingChargesPerKg', label: 'Processing charges (color)' },
  { key: 'secondVelourChargesPerKg', label: 'Second velour charges' },
  { key: 'transportLocalPerKg', label: 'Local transport' },
  { key: 'stitchingPackingPerKg', label: 'Stitching + packing + accessories' },
  { key: 'wcInterestPerKg', label: 'W.C. Interest (grossed up)' },
  { key: 'freightExportPerKg', label: 'Export freight' },
  { key: 'lcInterestPerKg', label: 'LC Interest (grossed up)' },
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
// Garment items (fabricConsumptionSqm set, lengthCm/widthCm left at the 0 sentinel) show
// the fabric consumption instead of a meaningless "0x0cm".
function sizeLabel(item: { lengthCm: number; widthCm: number; fabricConsumptionSqm?: number | null }) {
  return item.fabricConsumptionSqm ? `${item.fabricConsumptionSqm} sqm fabric` : `${item.widthCm}x${item.lengthCm}cm`;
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
  const [error, setError] = useState<string | null>(null);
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
  const [applyingRevisedCosts, setApplyingRevisedCosts] = useState(false);
  const [pricingHistory, setPricingHistory] = useState<CustomerPricingHistoryRow[]>([]);
  const [duplicating, setDuplicating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [uploadingPO, setUploadingPO] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const [showForm, setShowForm] = useState(false);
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
  const [applyingGroup, setApplyingGroup] = useState(false);

  const [overrideForSegment, setOverrideForSegment] = useState<number | null>(null);
  const [overrideMaterialId, setOverrideMaterialId] = useState<number | ''>('');
  const [overridePrice, setOverridePrice] = useState('');
  const [overrideReason, setOverrideReason] = useState('');

  const [editMarginForLine, setEditMarginForLine] = useState<number | null>(null);
  const [marginInputPct, setMarginInputPct] = useState('');

  const [showTermsEditor, setShowTermsEditor] = useState(false);
  const [termsForm, setTermsForm] = useState({ marginPct: '', commissionPct: '', wcInterestPct: '', lcInterestPct: '' });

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

  function load() {
    api
      .get<Quote>(`/quotes/${id}`)
      .then(setQuote)
      .catch((e) => setError(e.message));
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
  }
  useEffect(load, [id]);
  // Dismissing the banner is per-quote, for the current viewing session only - reset it when
  // navigating to a different quote (QuoteDetailPage doesn't remount on an id route-param
  // change, so without this a dismissal would wrongly carry over to the next quote viewed).
  useEffect(() => {
    setCostDriftDismissed(false);
    setCostDriftExpanded(false);
    setCostDriftModalOpen(false);
    setAcceptedComponents({});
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

  async function applyRevisedCosts() {
    if (!quote || !costDrift) return;
    setApplyingRevisedCosts(true);
    setError(null);
    try {
      const accepted = costDrift.lines
        .flatMap((line) =>
          line.segments.map((seg) => {
            const checked = acceptedComponents[seg.segmentId] ?? new Set(seg.components.map((c) => c.key));
            return { segmentId: seg.segmentId, keys: [...checked] };
          }),
        )
        .filter((a) => a.keys.length > 0);
      await api.post(`/quotes/${quote.id}/apply-revised-costs`, { accepted });
      setCostDriftExpanded(false);
      setCostDriftModalOpen(false);
      setAcceptedComponents({});
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setApplyingRevisedCosts(false);
    }
  }

  // Shared between the persistent inline banner's expanded state and the auto-popup modal
  // below, so the per-Set/per-component old-vs-new checklist isn't written out twice.
  function renderCostDriftLines() {
    if (!costDrift) return null;
    return costDrift.lines.map((line) => (
      <div key={line.lineId} style={{ marginBottom: 10 }}>
        <strong>{line.color}</strong>: {symbol}
        {line.oldRate.toFixed(2)} &rarr; {symbol}
        {line.newRate.toFixed(2)} / set
        {line.segments.map((seg) => {
          const allKeys = seg.components.map((c) => c.key);
          const checked = acceptedComponents[seg.segmentId] ?? new Set(allKeys);
          return (
            <table key={seg.segmentId} style={{ marginTop: 4, marginBottom: 8, fontSize: 13 }}>
              <thead>
                <tr>
                  <th></th>
                  <th>{seg.productCode}</th>
                  <th className="right">Old</th>
                  <th className="right">New</th>
                </tr>
              </thead>
              <tbody>
                {seg.components.map((comp) => (
                  <tr key={comp.key}>
                    <td>
                      {canEditLines && (
                        <input
                          type="checkbox"
                          checked={checked.has(comp.key)}
                          onChange={() => toggleCostDriftComponent(seg.segmentId, comp.key, allKeys)}
                        />
                      )}
                    </td>
                    <td>{comp.label}</td>
                    <td className="mono muted right">
                      {comp.oldValue.toFixed(2)} {comp.unit}
                    </td>
                    <td className="mono right">
                      {comp.newValue.toFixed(2)} {comp.unit}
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
    const onFail = (what: string) => (e: unknown) => setError(`Failed to load ${what}: ${e instanceof ApiError ? e.message : String(e)}`);
    api.get<Product[]>('/products').then(setProducts).catch(onFail('products'));
    api.get<ItemType[]>('/item-types').then(setItemTypes).catch(onFail('item types'));
    api.get<RawMaterial[]>('/raw-materials').then(setRawMaterials).catch(onFail('raw materials'));
    api.get<ProcessingCharge[]>('/processing-charges').then(setColors).catch(onFail('colors'));
    api.get<HsnCode[]>('/hsn-codes').then(setHsnCodes).catch(onFail('HSN codes'));
  }, []);
  useEffect(() => {
    if (!quote) return;
    api.get<QuoteTemplateSummary[]>(`/quote-templates?customerId=${quote.customerId}`).then(setTemplates);
    api.get<QuoteTemplateGroupSummary[]>(`/quote-template-groups?customerId=${quote.customerId}`).then(setTemplateGroups);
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
      .catch((e) => setError(`Could not load the library design: ${e instanceof ApiError ? e.message : String(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, products.length, quote?.id]);

  // Unsaved-changes guard for the Set form: a snapshot of `form` is taken right after the form
  // opens (or its content is replaced wholesale - loading a template, an AI pre-fill), and
  // `formDirty` is just whether `form` has since diverged from that snapshot. Warn on tab
  // close/refresh (beforeunload) - the single biggest risk of silently losing a long form's
  // worth of typing - and on the form's own Cancel button.
  const formBaselineRef = useRef<string>('');
  useEffect(() => {
    if (showForm) formBaselineRef.current = JSON.stringify(form);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForm]);
  const formDirty = showForm && JSON.stringify(form) !== formBaselineRef.current;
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

  const isOwner = quote.createdById === user?.id;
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
  const ownerCanEdit = (quote.status === 'DRAFT' || quote.status === 'RETURNED') && isOwner && isMerchandiser;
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
    (isSupervisor || (user?.role === 'SENIOR_MERCHANDISER' && quote.createdBy?.managerId === user.id));
  const latestReturn = quote.returns?.[0];
  const canMarkSent = quote.status === 'APPROVED';
  const canLock = (isSupervisor || isFinanceManager) && (quote.status === 'SENT' || quote.status === 'CONVERTED_TO_ORDER') && !quote.locked;
  const canRecordOutcome = quote.status === 'SENT' && (isOwner || isSupervisor);
  const hasWorkflowActions = canSubmit || canApproveOrReject || canSendBack || canMarkSent || canLock || canRecordOutcome;
  const canSaveAsTemplate = canEditLines && quote.lines.length > 0;
  const currency = quote.currency;
  const symbol = CURRENCY_SYMBOL[currency] || '';
  const productSourcing = (productId: number | ''): SourcingType => products.find((p) => p.id === productId)?.sourcingType ?? 'MANUFACTURED';

  // --- Set builder form helpers ---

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
    setShowForm(true);
  }

  function startEditSet(line: QuoteLine) {
    resetTemplateOption();
    setEditingLineId(line.id);
    setForm({
      color: line.color,
      articleRef: line.articleRef ?? '',
      qtySets: String(line.qtySets),
      targetPrice: line.targetPrice != null ? String(line.targetPrice) : '',
      segments: line.segments.map((seg) => ({
        productId: seg.productId,
        yarnComponents: seg.yarnComponents.map((y) => ({ slot: y.slot, rawMaterialId: y.rawMaterialId, mixingPct: y.mixingPct, dyeingCostPerKg: y.dyeingCostPerKg ?? 0, dyeVariant: y.dyeVariant ?? '' })),
        items: seg.items.map((it) => ({
          itemTypeId: it.itemTypeId,
          lengthCm: String(it.lengthCm),
          widthCm: String(it.widthCm),
          fabricConsumptionSqm: it.fabricConsumptionSqm ? String(it.fabricConsumptionSqm) : '',
          gsm: String(it.gsm),
          qtyPerSet: String(it.qtyPerSet),
          hsnCodeId: it.hsnCodeId ?? '',
          packagingCharges: it.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: String(p.ratePerPiece) })),
        })),
      })),
    });
    setMode(isSingleLine(line.segments) ? 'single' : 'bundle');
    setShowYarnEditorSingle(false);
    setSelectedTemplateId('');
    setAiHints(null);
    setAttemptedSubmit(false);
    setShowForm(true);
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
      `Filled in from library design ${design.code} - ${design.name}${size ? ` (${sizeLabel2(size).replace(' / ', ', ')})` : ''}.` +
        (product ? '' : ' It is not linked to a costing product, so pick the Product yourself.') +
        (garmentSize ? ' Now enter the fabric consumption, colour, quantity and target price.' : ' Now enter the colour, quantity and target price.'),
    );
  }

  // Starts a brand-new set (its own Article Ref#, target price, quantity and "Save as template")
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
    window.setTimeout(() => document.getElementById('set-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }

  // Builds a SetForm from an AI extraction result, the same way loadTemplate() builds one from
  // a saved recipe - matchedId becomes the real form id when the AI was confident, otherwise
  // the field is left blank and its guess is surfaced via aiHints for the merchandiser to
  // resolve manually. Nothing here is saved - it only opens the normal, unmodified set form.
  function prefillFromAiExtraction(result: ExtractionResult) {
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
    setShowForm(true);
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

  async function loadTemplate(templateId: number) {
    setSelectedTemplateId(String(templateId));
    const template = await api.get<QuoteTemplate>(`/quote-templates/${templateId}`);
    setForm({
      color: template.color,
      articleRef: template.articleRef ?? template.name,
      qtySets: String(template.qtySets),
      targetPrice: '',
      segments: template.segments.map((seg) => ({
        productId: seg.productId,
        yarnComponents: seg.yarnComponents.map((y) => ({ slot: y.slot, rawMaterialId: y.rawMaterialId, mixingPct: y.mixingPct, dyeingCostPerKg: y.dyeingCostPerKg ?? 0, dyeVariant: y.dyeVariant ?? '' })),
        items: seg.items.map((it) => ({
          itemTypeId: it.itemTypeId,
          lengthCm: String(it.lengthCm),
          widthCm: String(it.widthCm),
          fabricConsumptionSqm: it.fabricConsumptionSqm ? String(it.fabricConsumptionSqm) : '',
          gsm: String(it.gsm),
          qtyPerSet: String(it.qtyPerSet),
          hsnCodeId: '' as number | '',
          packagingCharges: it.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: String(p.ratePerPiece) })),
        })),
      })),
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
      message: 'Name this template (e.g. "Greenline Standard Gift Set"):',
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
      setImportMessage(`Saved as template "${name}". It'll show up under "Load from template" next time you quote this customer.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.existingTemplateId) {
        setConfirmDialog({
          message: `${e.body.error}. Overwrite it with this set's current recipe?`,
          confirmLabel: 'Overwrite',
          onConfirm: () => doSaveLineAsTemplate(lineId, name, true),
        });
        return;
      }
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  function saveQuoteAsTemplateGroup() {
    setPromptDialog({
      title: 'Save quote as template',
      message: 'Name this whole-quote recipe (e.g. "Greenline Monthly Order"):',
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
      setImportMessage(`Saved as recipe "${name}" (${quote!.lines.length} set(s)). It'll show up under "Apply saved recipe" next time you quote this customer.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.existingGroupId) {
        setConfirmDialog({
          message: `${e.body.error}. Overwrite it with this quote's current sets?`,
          confirmLabel: 'Overwrite',
          onConfirm: () => doSaveQuoteAsTemplateGroup(name, true),
        });
        return;
      }
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  // Re-creates every Set from a saved whole-quote recipe in one go, reusing the same
  // per-line create endpoint used everywhere else - each Set is priced fresh off today's
  // rates, and the result is a normal editable QuoteLine (add/remove items works as usual).
  async function applyTemplateGroup(groupId: number) {
    setSelectedGroupId(String(groupId));
    setApplyingGroup(true);
    setError(null);
    try {
      const group = await api.get<QuoteTemplateGroup>(`/quote-template-groups/${groupId}`);
      const allWarnings: string[] = [];
      for (const template of group.templates) {
        const payload = {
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
        };
        const res = await api.post<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines`, payload);
        allWarnings.push(...res.warnings);
      }
      setWarnings(allWarnings);
      setSelectedGroupId('');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setApplyingGroup(false);
    }
  }

  function cancelForm() {
    if (formDirty) {
      setConfirmDialog({ message: 'Discard your unsaved changes to this set?', confirmLabel: 'Discard', danger: true, onConfirm: doCancelForm });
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

  function formIsValid() {
    if (!form.color || !form.qtySets) return false;
    if (alsoSaveTemplate && !templateName.trim()) return false;
    for (const seg of form.segments) {
      if (!seg.productId || seg.yarnComponents.length === 0) return false;
      for (const y of seg.yarnComponents) {
        if (!y.rawMaterialId) return false;
      }
      if (seg.items.length === 0) return false;
      for (const it of seg.items) {
        if (!it.itemTypeId || !it.gsm || !it.qtyPerSet) return false;
        const isGarment = itemTypes.find((t) => t.id === it.itemTypeId)?.sizingMethod === 'FABRIC_CONSUMPTION';
        if (isGarment ? !it.fabricConsumptionSqm : !it.lengthCm || !it.widthCm) return false;
      }
    }
    return true;
  }

  function buildPayload() {
    return {
      color: form.color,
      articleRef: form.articleRef.trim() || undefined,
      qtySets: Number(form.qtySets),
      targetPrice: form.targetPrice ? Number(form.targetPrice) : undefined,
      segments: form.segments.map((seg) => ({
        productId: Number(seg.productId),
        yarnComponents: seg.yarnComponents.map((y) => ({
          slot: y.slot,
          rawMaterialId: Number(y.rawMaterialId),
          mixingPct: Number(y.mixingPct),
          dyeingCostPerKg: Number(y.dyeingCostPerKg) || 0,
          dyeVariant: y.dyeVariant.trim() || undefined,
        })),
        items: seg.items.map((it) => {
          const isGarment = itemTypes.find((t) => t.id === it.itemTypeId)?.sizingMethod === 'FABRIC_CONSUMPTION';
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

  async function submitSet() {
    setError(null);
    try {
      const payload = buildPayload();
      const res = editingLineId
        ? await api.put<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines/${editingLineId}`, payload)
        : await api.post<{ line: QuoteLine; warnings: string[] }>(`/quotes/${quote!.id}/lines`, payload);
      setWarnings(res.warnings);
      const templateToSave = alsoSaveTemplate ? templateName.trim() : '';
      setShowForm(false);
      setEditingLineId(null);
      setForm(emptySetForm());
      setAiHints(null);
      setAttemptedSubmit(false);
      resetTemplateOption();
      load();
      if (templateToSave) await doSaveLineAsTemplate(res.line.id, templateToSave);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  function removeLine(lineId: number) {
    setConfirmDialog({ message: 'Remove this set?', confirmLabel: 'Remove', danger: true, onConfirm: () => doRemoveLine(lineId) });
  }
  async function doRemoveLine(lineId: number) {
    try {
      await api.del(`/quotes/${quote!.id}/lines/${lineId}`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function submitQuote() {
    try {
      await api.post(`/quotes/${quote!.id}/submit`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  async function approveQuote() {
    try {
      await api.post(`/quotes/${quote!.id}/approve`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  function sendBackQuote() {
    setPromptDialog({
      title: 'Send back for correction',
      message: `Tell ${quote!.createdBy?.name ?? 'the merchandiser'} what to correct. They can then edit the quote and submit it again:`,
      multiline: true,
      required: true,
      submitLabel: 'Send back',
      onSubmit: (remarks) => doSendBackQuote(remarks.trim()),
    });
  }
  async function doSendBackQuote(remarks: string) {
    try {
      await api.post(`/quotes/${quote!.id}/return`, { remarks });
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  function rejectQuote() {
    setPromptDialog({
      title: 'Reject quote',
      message: 'Reason for rejecting this quote:',
      multiline: true,
      submitLabel: 'Reject',
      onSubmit: (remarks) => doRejectQuote(remarks.trim() || undefined),
    });
  }
  async function doRejectQuote(remarks: string | undefined) {
    try {
      await api.post(`/quotes/${quote!.id}/reject`, { remarks });
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  async function markSent() {
    try {
      await api.post(`/quotes/${quote!.id}/mark-sent`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  async function setEnquiryStatus(status: 'CONVERTED_TO_ORDER' | 'LOST_PRICE' | 'LOST_MOQ' | 'LOST_LEAD_TIME') {
    try {
      await api.post(`/quotes/${quote!.id}/status`, { status });
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }
  function deleteQuote() {
    setConfirmDialog({
      message: `Delete quote ${quote!.quoteNo}? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: doDeleteQuote,
    });
  }
  async function doDeleteQuote() {
    try {
      await api.del(`/quotes/${quote!.id}`);
      navigate('/quotes');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function duplicateQuote() {
    setDuplicating(true);
    try {
      const copy = await api.post<Quote>(`/quotes/${quote!.id}/duplicate`);
      navigate(`/quotes/${copy.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setDuplicating(false);
    }
  }

  function lockQuote() {
    setConfirmDialog({
      title: 'Lock & Finalize',
      message: (
        <>
          A permanent Cost Verification Number (CVN) will be generated, and pricing can never be changed again (only an Admin could still
          touch it). <strong>This cannot be undone.</strong>
        </>
      ),
      confirmLabel: 'Lock & Finalize',
      danger: true,
      onConfirm: doLockQuote,
    });
  }
  async function doLockQuote() {
    try {
      await api.post(`/quotes/${quote!.id}/lock`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function matchTargetPrice(lineId: number) {
    try {
      await api.post(`/quotes/${quote!.id}/lines/${lineId}/match-target-price`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function clearLineMarginOverride(lineId: number) {
    try {
      await api.post(`/quotes/${quote!.id}/lines/${lineId}/clear-margin-override`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function handleCostSheetUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setImporting(true);
    setImportMessage(null);
    setError(null);
    try {
      const result = await uploadFile<{
        changed: boolean;
        materialsUpdated?: number;
        marginsUpdated?: number;
        commercialTermsUpdated?: string[];
        warnings: string[];
      }>(`/quotes/${quote!.id}/import-costsheet`, file);

      if (result.changed) {
        const parts: string[] = [];
        if (result.materialsUpdated) parts.push(`${result.materialsUpdated} yarn price(s)`);
        if (result.marginsUpdated) parts.push(`${result.marginsUpdated} set margin(s)`);
        if (result.commercialTermsUpdated?.length) parts.push(`commercial terms (${result.commercialTermsUpdated.join(', ')})`);
        setImportMessage(`Updated from cost sheet: ${parts.join(', ') || 'quote recalculated'}.`);
      } else {
        setImportMessage("Nothing changed - the file matched what's already on the quote.");
      }
      setWarnings(result.warnings || []);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  async function handlePurchaseOrderUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploadingPO(true);
    setError(null);
    try {
      await uploadFile(`/quotes/${quote!.id}/purchase-order`, file);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setUploadingPO(false);
    }
  }

  async function applyLineMarginOverride(lineId: number) {
    if (marginInputPct === '') return;
    try {
      await api.post(`/quotes/${quote!.id}/lines/${lineId}/margin-override`, { marginPctOverride: Number(marginInputPct) / 100 });
      setEditMarginForLine(null);
      setMarginInputPct('');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function submitOverride(segmentId: number) {
    if (!overrideMaterialId || !overridePrice) return;
    try {
      await api.post(`/quotes/${quote!.id}/segments/${segmentId}/material-override`, {
        rawMaterialId: overrideMaterialId,
        overridePricePerKg: Number(overridePrice),
        reason: overrideReason || undefined,
      });
      setOverrideForSegment(null);
      setOverrideMaterialId('');
      setOverridePrice('');
      setOverrideReason('');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  function openTermsEditor() {
    setTermsForm({
      marginPct: quote!.marginPctOverride != null ? String(quote!.marginPctOverride * 100) : '',
      commissionPct: quote!.commissionPctOverride != null ? String(quote!.commissionPctOverride * 100) : '',
      wcInterestPct: quote!.wcInterestPctOverride != null ? String(quote!.wcInterestPctOverride * 100) : '',
      lcInterestPct: quote!.lcInterestPctOverride != null ? String(quote!.lcInterestPctOverride * 100) : '',
    });
    setShowTermsEditor(true);
  }

  async function saveTermsOverride() {
    try {
      await api.post(`/quotes/${quote!.id}/terms-override`, {
        marginPctOverride: termsForm.marginPct === '' ? null : Number(termsForm.marginPct) / 100,
        commissionPctOverride: termsForm.commissionPct === '' ? null : Number(termsForm.commissionPct) / 100,
        wcInterestPctOverride: termsForm.wcInterestPct === '' ? null : Number(termsForm.wcInterestPct) / 100,
        lcInterestPctOverride: termsForm.lcInterestPct === '' ? null : Number(termsForm.lcInterestPct) / 100,
      });
      setShowTermsEditor(false);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function clearTermsOverride() {
    try {
      await api.post(`/quotes/${quote!.id}/terms-override`, {
        marginPctOverride: null,
        commissionPctOverride: null,
        wcInterestPctOverride: null,
        lcInterestPctOverride: null,
      });
      setShowTermsEditor(false);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  function openEnquiryNoEditor() {
    setEnquiryNoInput(quote!.customerEnquiryNo || '');
    setEditingEnquiryNo(true);
  }

  async function saveEnquiryNo() {
    try {
      await api.put(`/quotes/${quote!.id}/details`, { customerEnquiryNo: enquiryNoInput || null });
      setEditingEnquiryNo(false);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  function openShippingEditor() {
    setShippingForm({
      incoterm: quote!.incoterm ?? '',
      freightTerms: quote!.freightTerms || '',
      containerCostTotal: quote!.containerCostTotal != null ? String(quote!.containerCostTotal) : '',
    });
    setEditingShipping(true);
  }

  async function saveShipping() {
    try {
      await api.put(`/quotes/${quote!.id}/details`, {
        incoterm: shippingForm.incoterm || null,
        freightTerms: shippingForm.freightTerms || null,
        containerCostTotal: shippingForm.containerCostTotal ? Number(shippingForm.containerCostTotal) : null,
      });
      setEditingShipping(false);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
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
    let anyPriced = false;
    for (const line of quote!.lines) {
      const rollup: { ratePerSet?: Record<string, number> } | null = line.costBreakupJson ? JSON.parse(line.costBreakupJson) : null;
      const revenue = (rollup?.ratePerSet?.[currency] ?? 0) * line.qtySets;
      let marginPct: number | null = null;
      outer: for (const seg of line.segments) {
        for (const item of seg.items) {
          if (!item.costBreakupJson) continue;
          const b: CostingBreakup = JSON.parse(item.costBreakupJson);
          if (b.marginPct != null) {
            marginPct = b.marginPct;
            break outer;
          }
        }
      }
      if (marginPct != null && revenue > 0) {
        anyPriced = true;
        totalRevenue += revenue;
        totalMargin += revenue * marginPct;
      }
    }
    if (!anyPriced) return null;
    return { totalRevenue, totalMargin, blendedPct: totalRevenue > 0 ? totalMargin / totalRevenue : 0 };
  }

  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });

  return (
    <div>
      <div className="toolbar">
        <div>
          <h2 style={{ marginBottom: 4 }}>
            Quote {quote.quoteNo} <span className={`badge ${statusBadgeClass(quote.status)}`}>{statusLabel(quote.status)}</span>
          </h2>
          {editingEnquiryNo ? (
            <div className="tag-row" style={{ marginBottom: 8 }}>
              <span className="muted" style={{ fontSize: 13 }}>
                Customer enquiry no.
              </span>
              <input
                value={enquiryNoInput}
                onChange={(e) => setEnquiryNoInput(e.target.value)}
                placeholder="their RFQ / reference number"
                style={{ width: 220 }}
              />
              <button className="btn small primary" onClick={saveEnquiryNo}>
                Save
              </button>
              <button className="btn small" onClick={() => setEditingEnquiryNo(false)}>
                Cancel
              </button>
            </div>
          ) : (
            (ownerCanEdit || isSupervisor) && (
              <p className="muted" style={{ marginTop: 0, marginBottom: 8, fontSize: 13 }}>
                Customer enquiry no.: {quote.customerEnquiryNo || <em>not set</em>}{' '}
                <button className="btn small" onClick={openEnquiryNoEditor} style={{ marginLeft: 6 }}>
                  Edit
                </button>
              </p>
            )
          )}
          {!editingEnquiryNo && !(ownerCanEdit || isSupervisor) && quote.customerEnquiryNo && (
            <p className="muted" style={{ marginTop: 0, marginBottom: 8, fontSize: 13 }}>
              Customer enquiry no.: {quote.customerEnquiryNo}
            </p>
          )}
        </div>
        <div className="action-bar">
          {hasWorkflowActions && (
            <div className="action-group">
              {canSubmit && (
                <button className="btn primary" onClick={submitQuote}>
                  {quote.status === 'RETURNED' ? 'Resubmit for approval' : 'Submit for approval'}
                </button>
              )}
              {canApproveOrReject && (
                <>
                  <button className="btn success" onClick={approveQuote}>
                    Approve
                  </button>
                  <button className="btn danger" onClick={rejectQuote}>
                    Reject
                  </button>
                </>
              )}
              {canSendBack && (
                <button
                  className="btn"
                  onClick={sendBackQuote}
                  title="Return this quote to the merchandiser with remarks, so they can correct it and submit again"
                >
                  Send back for correction
                </button>
              )}
              {canMarkSent && (
                <button className="btn primary" onClick={markSent}>
                  Mark as sent to customer
                </button>
              )}
              {canLock && (
                <button className="btn primary" onClick={lockQuote} title="Generates a permanent Cost Verification Number (CVN) and freezes pricing for good">
                  Lock &amp; Finalize
                </button>
              )}
              {canRecordOutcome && (
                <>
                  <button className="btn success" onClick={() => setEnquiryStatus('CONVERTED_TO_ORDER')}>
                    Converted to Order
                  </button>
                  <button className="btn danger-ghost" onClick={() => setEnquiryStatus('LOST_PRICE')}>
                    Lost - Price
                  </button>
                  <button className="btn danger-ghost" onClick={() => setEnquiryStatus('LOST_MOQ')}>
                    Lost - MOQ
                  </button>
                  <button className="btn danger-ghost" onClick={() => setEnquiryStatus('LOST_LEAD_TIME')}>
                    Lost - Lead Time
                  </button>
                </>
              )}
            </div>
          )}
          <div className="action-group">
            <button className="btn" onClick={() => openBinary(`/quotes/${quote.id}/pdf`, `${quote.quoteNo}.pdf`)}>
              Download PDF
            </button>
            <button className="btn" onClick={() => openBinary(`/quotes/${quote.id}/xlsx`, `${quote.quoteNo}.xlsx`)}>
              Download Excel
            </button>
            {(isSupervisor || isFinanceManager) && (
              <button
                className="btn"
                onClick={() => openBinary(`/quotes/${quote.id}/xlsx-detailed`, `${quote.quoteNo}-detailed.xlsx`)}
                title="Full cost build-up as live Excel formulas, one sheet per item"
              >
                Download Excel (with formulas)
              </button>
            )}
            {isSupervisor && !pricingLocked && (
              <label className={`btn${importing ? ' disabled' : ''}`} style={{ cursor: importing ? 'default' : 'pointer' }}>
                {importing ? 'Uploading...' : 'Upload revised cost sheet'}
                <input type="file" accept=".xlsx" onChange={handleCostSheetUpload} disabled={importing} style={{ display: 'none' }} />
              </label>
            )}
          </div>
          {(canSaveAsTemplate || canDuplicate) && (
            <div className="action-group">
              {canSaveAsTemplate && (
                <button className="btn" onClick={saveQuoteAsTemplateGroup} title="Save every set in this quote as one named, reusable recipe">
                  Save quote as template
                </button>
              )}
              {canDuplicate && (
                <button
                  className="btn"
                  onClick={duplicateQuote}
                  disabled={duplicating}
                  title="Create a new DRAFT quote with every Set/Segment/Item copied from this one"
                >
                  {duplicating ? 'Duplicating...' : 'Duplicate quote'}
                </button>
              )}
            </div>
          )}
          <div className="action-group">
            <button className="btn" onClick={() => navigate('/quotes')}>
              Back to list
            </button>
            {isSupervisor && (
              <button className="btn danger" onClick={deleteQuote}>
                Delete quote
              </button>
            )}
          </div>
        </div>
      </div>

      {error && <Alert type="error">{error}</Alert>}
      {importMessage && <Alert type="success">{importMessage}</Alert>}
      {quote.status === 'RETURNED' && latestReturn && (
        <Alert type="warning">
          <strong>Sent back for correction</strong> by {latestReturn.returnedBy.name} on {new Date(latestReturn.returnedAt).toLocaleString()}:
          <div style={{ margin: '6px 0', whiteSpace: 'pre-wrap' }}>&ldquo;{latestReturn.remarks}&rdquo;</div>
          {ownerCanEdit
            ? 'Make the corrections below, then press "Resubmit for approval".'
            : `Waiting for ${quote.createdBy?.name ?? 'the merchandiser'} to correct it and resubmit.`}
        </Alert>
      )}
      {quote.returns && quote.returns.length > 0 && (
        <details className="panel" style={{ padding: '10px 16px' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            Correction history ({quote.returns.length} time{quote.returns.length === 1 ? '' : 's'} sent back)
          </summary>
          <div className="scroll-box" style={{ marginTop: 10 }}>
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
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>{new Date(r.returnedAt).toLocaleString()}</td>
                    <td>{r.returnedBy.name}</td>
                    <td style={{ whiteSpace: 'pre-wrap' }}>{r.remarks}</td>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                      {r.resubmittedAt ? `Resubmitted ${new Date(r.resubmittedAt).toLocaleString()}` : 'Waiting for merchandiser'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {costDrift?.hasChanged && !costDriftDismissed && (
        <Alert type="warning">
          <div>
            Costs have changed since this quote was priced: {symbol}
            {costDrift.oldTotal.toFixed(2)} &rarr; {symbol}
            {costDrift.newTotal.toFixed(2)} ({costDrift.deltaPct >= 0 ? '+' : ''}
            {costDrift.deltaPct.toFixed(1)}%).
            <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setCostDriftExpanded((v) => !v)}>
              {costDriftExpanded ? 'Hide details' : 'Review changes'}
            </button>
            {canEditLines && (
              <button className="btn small primary" style={{ marginLeft: 8 }} disabled={applyingRevisedCosts} onClick={applyRevisedCosts}>
                {applyingRevisedCosts ? 'Applying...' : 'Apply selected'}
              </button>
            )}
            <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setCostDriftDismissed(true)}>
              Dismiss
            </button>
          </div>
          {costDriftExpanded && <div style={{ marginTop: 10 }}>{renderCostDriftLines()}</div>}
        </Alert>
      )}
      {costDriftModalOpen && costDrift?.hasChanged && (
        <Modal
          title="Costs have changed since this quote was priced"
          onClose={() => setCostDriftModalOpen(false)}
        >
          <p>
            {symbol}
            {costDrift.oldTotal.toFixed(2)} &rarr; {symbol}
            {costDrift.newTotal.toFixed(2)} ({costDrift.deltaPct >= 0 ? '+' : ''}
            {costDrift.deltaPct.toFixed(1)}%)
            {' - '}raw material/processing rates used to price this quote have since changed. Review which
            of the changes below to carry into this quote, or come back to it later.
          </p>
          {renderCostDriftLines()}
          <div className="modal-actions">
            <button className="btn" onClick={() => setCostDriftModalOpen(false)}>
              Review later
            </button>
            {canEditLines && (
              <button className="btn primary" disabled={applyingRevisedCosts} onClick={applyRevisedCosts}>
                {applyingRevisedCosts ? 'Applying...' : 'Apply selected'}
              </button>
            )}
          </div>
        </Modal>
      )}
      {warnings.map((w, i) => (
        <Alert key={i} type="warning">
          {w}
        </Alert>
      ))}
      {quote.remarks && <Alert type={quote.status === 'REJECTED' ? 'error' : 'success'}>Remarks: {quote.remarks}</Alert>}

      <div className="panel" style={{ marginBottom: 14 }}>
        <h4 style={{ margin: '0 0 8px' }}>Purchase Order</h4>
        {quote.purchaseOrderFileName ? (
          <p style={{ margin: 0 }}>
            <button className="btn small" onClick={() => openBinary(`/quotes/${quote.id}/purchase-order`, quote.purchaseOrderFileName!)}>
              Download {quote.purchaseOrderFileName}
            </button>
            <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>
              Uploaded by {quote.purchaseOrderUploadedBy?.name}
              {quote.purchaseOrderUploadedAt && ` on ${new Date(quote.purchaseOrderUploadedAt).toLocaleDateString()}`}
            </span>
          </p>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            No Purchase Order on file yet - required before Lock &amp; Finalize can generate the CVN.
          </p>
        )}
        {!quote.locked && ((isOwner && isMerchandiser) || isSupervisor) && (
          <label
            className={`btn small${uploadingPO ? ' disabled' : ''}`}
            style={{ marginTop: 8, cursor: uploadingPO ? 'default' : 'pointer', display: 'inline-block' }}
          >
            {uploadingPO ? 'Uploading...' : quote.purchaseOrderFileName ? 'Replace Purchase Order' : 'Upload Purchase Order'}
            <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={handlePurchaseOrderUpload} disabled={uploadingPO} style={{ display: 'none' }} />
          </label>
        )}
      </div>

      {quote.locked && (
        <div className="cvn-panel" style={{ marginBottom: 20 }}>
          <span className="cvn-heading">Locked &amp; Finalized</span> - pricing is irrevocable.
          <div className="form-grid" style={{ marginTop: 10 }}>
            <div>
              <div className="muted" style={{ fontSize: 12 }}>
                Cost Verification Number (CVN)
              </div>
              <span className="cvn-number">{quote.finalReferenceNo}</span>
            </div>
            <div>
              <div className="muted" style={{ fontSize: 12 }}>
                Locked by
              </div>
              {quote.lockedBy?.name ?? '-'}
            </div>
            <div>
              <div className="muted" style={{ fontSize: 12 }}>
                Locked at
              </div>
              {quote.lockedAt ? new Date(quote.lockedAt).toLocaleString() : '-'}
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="form-grid">
          <div>
            <div className="muted" style={{ fontSize: 12 }}>
              Customer
            </div>
            <strong>{quote.customer?.name}</strong>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>
              Payment Terms
            </div>
            {quote.paymentTerms || '-'}
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>
              Freight Terms
            </div>
            {freight.termsLabel || quote.freightTerms || '-'}
            {quote.incoterm && ALLOCATED_INCOTERMS.includes(quote.incoterm) && quote.containerCostTotal != null && (
              <span className="muted" style={{ marginLeft: 6, fontSize: 12 }}>
                (container cost {quote.containerCostTotal.toLocaleString()} {quote.currency})
              </span>
            )}
            {!editingShipping && (ownerCanEdit || isSupervisor) && (
              <button className="btn small" onClick={openShippingEditor} style={{ marginLeft: 6 }}>
                Edit
              </button>
            )}
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>
              Created by
            </div>
            {quote.createdBy?.name}
          </div>
        </div>

        {editingShipping && (
          <div className="form-grid" style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div className="field">
              <label>Incoterm</label>
              <select
                value={shippingForm.incoterm}
                onChange={(e) => setShippingForm({ ...shippingForm, incoterm: e.target.value as '' | Incoterm })}
              >
                <option value="">FOB (default)</option>
                {ALLOCATED_INCOTERMS.map((it) => (
                  <option key={it} value={it}>
                    {INCOTERM_LABELS[it]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>{shippingForm.incoterm === 'DOOR_DELIVERY' ? 'Delivery address' : 'Port of discharge / freight terms'}</label>
              <input
                value={shippingForm.freightTerms}
                onChange={(e) => setShippingForm({ ...shippingForm, freightTerms: e.target.value })}
              />
            </div>
            {shippingForm.incoterm && ALLOCATED_INCOTERMS.includes(shippingForm.incoterm) && (
              <div className="field">
                <label>Container cost, total ({quote.currency})</label>
                <input
                  type="number"
                  value={shippingForm.containerCostTotal}
                  onChange={(e) => setShippingForm({ ...shippingForm, containerCostTotal: e.target.value })}
                />
              </div>
            )}
            <div className="field" style={{ alignSelf: 'end' }}>
              <div className="tag-row">
                <button className="btn small primary" onClick={saveShipping}>
                  Save
                </button>
                <button className="btn small" onClick={() => setEditingShipping(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {revisions.length > 0 && (
        <div className="panel">
          <strong>Negotiation / revision history</strong>
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            A snapshot of the price is saved automatically each time it changes after the customer has been quoted.
          </p>
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Rev #</th>
                <th>When</th>
                <th>By</th>
                <th>Sets &amp; prices at that point ({currency})</th>
              </tr>
            </thead>
            <tbody>
              {revisions.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.revisionNo}</td>
                  <td>{new Date(r.createdAt).toLocaleString()}</td>
                  <td>{r.createdBy?.name ?? '-'}</td>
                  <td>
                    {r.snapshot.lines
                      .map((l) => `${l.color} - ${symbol}${(l.ratePerSet?.[currency] ?? 0).toFixed(4)}`)
                      .join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(isSupervisor || isFinanceManager) && (
        <div className="panel">
          <div className="tag-row" style={{ justifyContent: 'space-between' }}>
            <strong>Commercial terms for this quote</strong>
            {isSupervisor && !showTermsEditor && !pricingLocked && (
              <button className="btn small" onClick={openTermsEditor}>
                {[quote.marginPctOverride, quote.commissionPctOverride, quote.wcInterestPctOverride, quote.lcInterestPctOverride].some(
                  (v) => v != null,
                )
                  ? 'Edit overrides'
                  : 'Override terms'}
              </button>
            )}
          </div>

          {!showTermsEditor && (
            <div className="form-grid" style={{ marginTop: 10 }}>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>
                  Margin %
                </div>
                {quote.marginPctOverride != null ? (
                  <>
                    {(quote.marginPctOverride * 100).toFixed(2)}%{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      (customer default {(quote.customer.marginPct * 100).toFixed(2)}%)
                    </span>
                  </>
                ) : (
                  `${(quote.customer.marginPct * 100).toFixed(2)}%`
                )}
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>
                  Commission %
                </div>
                {quote.commissionPctOverride != null ? (
                  <>
                    {(quote.commissionPctOverride * 100).toFixed(2)}%{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      (customer default {(quote.customer.commissionPct * 100).toFixed(2)}%)
                    </span>
                  </>
                ) : (
                  `${(quote.customer.commissionPct * 100).toFixed(2)}%`
                )}
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>
                  WC Interest %
                </div>
                {quote.wcInterestPctOverride != null ? (
                  <>
                    {(quote.wcInterestPctOverride * 100).toFixed(2)}%{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      (customer default {(quote.customer.wcInterestPct * 100).toFixed(2)}%)
                    </span>
                  </>
                ) : (
                  `${(quote.customer.wcInterestPct * 100).toFixed(2)}%`
                )}
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12 }}>
                  LC Interest %
                </div>
                {quote.lcInterestPctOverride != null ? (
                  <>
                    {(quote.lcInterestPctOverride * 100).toFixed(2)}%{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      (customer default {(quote.customer.lcInterestPct * 100).toFixed(2)}%)
                    </span>
                  </>
                ) : (
                  `${(quote.customer.lcInterestPct * 100).toFixed(2)}%`
                )}
              </div>
            </div>
          )}

          {showTermsEditor && (
            <div style={{ marginTop: 10 }}>
              <div className="form-grid">
                <div>
                  <label>Margin % (default {(quote.customer.marginPct * 100).toFixed(2)})</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={(quote.customer.marginPct * 100).toFixed(2)}
                    value={termsForm.marginPct}
                    onChange={(e) => setTermsForm((f) => ({ ...f, marginPct: e.target.value }))}
                  />
                </div>
                <div>
                  <label>Commission % (default {(quote.customer.commissionPct * 100).toFixed(2)})</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={(quote.customer.commissionPct * 100).toFixed(2)}
                    value={termsForm.commissionPct}
                    onChange={(e) => setTermsForm((f) => ({ ...f, commissionPct: e.target.value }))}
                  />
                </div>
                <div>
                  <label>WC Interest % (default {(quote.customer.wcInterestPct * 100).toFixed(2)})</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={(quote.customer.wcInterestPct * 100).toFixed(2)}
                    value={termsForm.wcInterestPct}
                    onChange={(e) => setTermsForm((f) => ({ ...f, wcInterestPct: e.target.value }))}
                  />
                </div>
                <div>
                  <label>LC Interest % (default {(quote.customer.lcInterestPct * 100).toFixed(2)})</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={(quote.customer.lcInterestPct * 100).toFixed(2)}
                    value={termsForm.lcInterestPct}
                    onChange={(e) => setTermsForm((f) => ({ ...f, lcInterestPct: e.target.value }))}
                  />
                </div>
              </div>
              <div className="tag-row" style={{ marginTop: 10 }}>
                <button className="btn primary small" onClick={saveTermsOverride}>
                  Save
                </button>
                <button className="btn small" onClick={clearTermsOverride}>
                  Clear all overrides
                </button>
                <button className="btn small" onClick={() => setShowTermsEditor(false)}>
                  Cancel
                </button>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                Leave a field blank to use the customer's standard value. Saving recalculates every set in this quote.
              </div>
            </div>
          )}
        </div>
      )}

      {(isSupervisor || isFinanceManager) && pricingHistory.length > 0 && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <h4 style={{ margin: '0 0 8px' }}>Customer pricing history</h4>
          <p className="muted" style={{ fontSize: 12, marginTop: 0, marginBottom: 8 }}>
            What {quote.customer.name} was previously quoted for the same product(s) - most recent first, up to the
            last 25 entries.
          </p>
          <div className="scroll-box">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Quote No</th>
                <th>Article</th>
                <th>Product</th>
                <th>Item</th>
                <th>Size (cm)</th>
                <th>Color</th>
                <th className="right">Rate/Kg</th>
                <th className="right">Rate/Pc</th>
              </tr>
            </thead>
            <tbody>
              {pricingHistory.map((r, i) => {
                const rowSymbol = CURRENCY_SYMBOL[r.currency] || '';
                return (
                  <tr key={i}>
                    <td className="muted">{new Date(r.date).toLocaleDateString()}</td>
                    <td className="mono">{r.quoteNo}</td>
                    <td>{r.articleRef || <span className="muted">-</span>}</td>
                    <td>{r.productCode}</td>
                    <td>{r.itemType}</td>
                    <td>{r.size}</td>
                    <td>{r.color}</td>
                    <td className="right mono">{r.ratePerKg != null ? `${rowSymbol}${r.ratePerKg.toFixed(4)}` : '-'}</td>
                    <td className="right mono">{r.ratePerPiece != null ? `${rowSymbol}${r.ratePerPiece.toFixed(4)}` : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {(isSupervisor || isFinanceManager) &&
        quote.lines.length > 0 &&
        (() => {
          const consolidated = consolidatedMargin();
          if (!consolidated) return null;
          return (
            <div className="panel" style={{ marginBottom: 14 }}>
              <h4 style={{ margin: '0 0 8px' }}>Consolidated margin - whole enquiry</h4>
              <div className="highlight-stats">
                <div className="stat-tile">
                  <div className="stat-label">Blended margin %</div>
                  <div className="stat-value">{(consolidated.blendedPct * 100).toFixed(2)}%</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-label">Total revenue ({currency})</div>
                  <div className="stat-value">
                    {symbol}
                    {consolidated.totalRevenue.toFixed(2)}
                  </div>
                </div>
                <div className="stat-tile">
                  <div className="stat-label">Total margin ({currency})</div>
                  <div className="stat-value">
                    {symbol}
                    {consolidated.totalMargin.toFixed(2)}
                  </div>
                </div>
              </div>
              <p className="muted" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
                Revenue-weighted across every priced set in this quote, in {currency} - updates immediately after any
                margin change (e.g. "Match to target price" on one set).
              </p>
            </div>
          );
        })()}

      {(isSupervisor || isFinanceManager) && quote.lines.length > 0 && (
        <div className="panel" style={{ marginBottom: 14, overflowX: 'auto' }}>
          <h4 style={{ margin: '0 0 8px' }}>Quote summary</h4>
          <table>
            <thead>
              <tr>
                <th>Set #</th>
                <th>Segment (Quality)</th>
                <th>Article</th>
                <th>Item</th>
                <th>Size (cm)</th>
                <th className="right">GSM</th>
                <th className="right">Qty/Set</th>
                <th className="right">Qty in Pcs</th>
                <th className="right">Qty in Kg</th>
                <th className="right">Rate/Kg ({currency})</th>
                <th className="right">Rate/Pc ({currency})</th>
                <th className="right">Margin %</th>
                <th className="right">Total Margin</th>
              </tr>
            </thead>
            <tbody>
              {quote.lines.flatMap((line, lineIdx) =>
                line.segments.flatMap((seg) =>
                  seg.items.map((item, itemIdx) => {
                    const b: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
                    const qtyPcs = item.qtyPerSet * line.qtySets;
                    const qtyKgTotal = (item.qtyKg ?? 0) * line.qtySets;
                    const ratePerKg = b?.ratePerKg?.[currency] ?? null;
                    const ratePerPiece = b?.ratePerPiece?.[currency] ?? null;
                    const marginPct = b?.marginPct ?? null;
                    const totalMargin = ratePerPiece != null && marginPct != null ? ratePerPiece * qtyPcs * marginPct : null;
                    return (
                      <tr key={`${line.id}-${seg.id ?? 0}-${itemIdx}`}>
                        <td>{lineIdx + 1}</td>
                        <td>
                          {seg.product?.code}
                          {seg.product?.name ? ` (${seg.product.name})` : ''}
                        </td>
                        <td className="muted">{line.articleRef || '-'}</td>
                        <td>{item.itemType?.name}</td>
                        <td className="mono">{sizeLabel(item)}</td>
                        <td className="right mono">{item.gsm}</td>
                        <td className="right mono">{item.qtyPerSet}</td>
                        <td className="right mono">{qtyPcs.toLocaleString()}</td>
                        <td className="right mono">{qtyKgTotal.toFixed(3)}</td>
                        <td className="right mono">{ratePerKg != null ? ratePerKg.toFixed(4) : '-'}</td>
                        <td className="right mono">{ratePerPiece != null ? `${symbol}${ratePerPiece.toFixed(2)}` : '-'}</td>
                        <td className="right mono">{marginPct != null ? `${(marginPct * 100).toFixed(2)}%` : '-'}</td>
                        <td className="right mono">{totalMargin != null ? `${symbol}${totalMargin.toFixed(2)}` : '-'}</td>
                      </tr>
                    );
                  }),
                ),
              )}
            </tbody>
          </table>
        </div>
      )}

      {quote.lines.map((line, lineIdx) => {
        const setRollup: { ratePerSet: Record<string, number> } | null = line.costBreakupJson ? JSON.parse(line.costBreakupJson) : null;
        const ratePerSet = setRollup?.ratePerSet?.[currency];
        // Preview of the margin "Match target price" would set - see the endpoint's own
        // comment in routes/quotes.ts for the derivation.
        let requiredMarginPct: number | null = null;
        if (ratePerSet != null && line.targetPrice) {
          const commission = quote.commissionPctOverride ?? quote.customer.commissionPct;
          const currentMargin = line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;
          const c = ratePerSet * (1 - (currentMargin + commission));
          requiredMarginPct = 1 - commission - c / line.targetPrice;
        }
        const isExpanded = expanded[line.id];
        const isSingle = isSingleLine(line.segments);
        const singleSeg = isSingle ? line.segments[0] : null;
        const singleItem = isSingle ? singleSeg!.items[0] : null;
        const singleLabel = singleSeg?.product?.name || singleSeg?.product?.code || '';
        const showDetailsButton = !isSingle || isSupervisor || isFinanceManager;
        // item.qtyKg is "one set's worth" (pieceWeight x qtyPerSet / 1000) - multiplying by
        // qtySets gives the total weight for the full order quantity.
        const lineTotalKg = line.segments.reduce(
          (sum, seg) => sum + seg.items.reduce((s, it) => s + (it.qtyKg ?? 0), 0),
          0,
        ) * line.qtySets;
        // Container freight for one set's worth of pieces (one piece's allocation x how many
        // pieces of it go into a set) - matches the "Combined price / set" row below.
        const lineFreightPerSet = freight.applies
          ? line.segments.reduce((sum, seg) => sum + seg.items.reduce((s, it) => s + freight.perPiece(it.pieceWeightGrams) * it.qtyPerSet, 0), 0)
          : 0;

        function segmentDetail(seg: (typeof line.segments)[number]) {
          const segLabel = seg.product?.name || seg.product?.code || `Product ${seg.productId}`;
          return (
            <div key={seg.id} style={{ marginBottom: 18, paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
              {!isSingle && (
                <h4 style={{ margin: '0 0 8px' }}>
                  Segment: {seg.product?.code} - {segLabel}
                  {pileYarnCode(seg) && <span className="muted"> - Pile Yarn: {pileYarnCode(seg)}</span>}
                </h4>
              )}

              {!isSingle && (
                <table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Size (cm)</th>
                      <th className="right">GSM</th>
                      <th className="right">Qty/Set</th>
                      <th className="right">Qty in Kg</th>
                      <th className="right">Rate/Pc</th>
                      {freight.applies && <th className="right">Freight/Pc</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {seg.items.map((item) => {
                      const b: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
                      const totalKg = item.qtyKg != null ? item.qtyKg * line.qtySets : null;
                      const freightPc = freight.perPiece(item.pieceWeightGrams);
                      return (
                        <Fragment key={item.id}>
                          <tr>
                            <td>{item.itemType?.name}</td>
                            <td>{sizeLabel(item)}</td>
                            <td className="right mono">{item.gsm}</td>
                            <td className="right mono">{item.qtyPerSet}</td>
                            <td className="right mono">{totalKg != null ? totalKg.toFixed(2) : '-'}</td>
                            <td className="right mono">{b?.ratePerPiece?.[currency] != null ? `${symbol}${b.ratePerPiece[currency].toFixed(4)}` : '-'}</td>
                            {freight.applies && <td className="right mono">{`${symbol}${freightPc.toFixed(4)}`}</td>}
                          </tr>
                          {item.packagingCharges.length > 0 && (
                            <tr>
                              <td colSpan={freight.applies ? 7 : 6} className="muted" style={{ fontSize: 12 }}>
                                + Packaging: {item.packagingCharges.map((p) => `${p.description} (₹${p.ratePerPiece}/pc)`).join(', ')}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {(isSupervisor || isFinanceManager) && (
                <>
                  {seg.items.map((item) => {
                    const b: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
                    if (!b || !('yarnCostPerKg' in b)) return null;
                    const totalLossPct = b.bomMultiplier ? 1 - 1 / b.bomMultiplier : 0;
                    return (
                      <div key={`hl-${item.id}`}>
                        <div className="highlight-stats">
                          <div className="stat-tile">
                            <div className="stat-label">Rate / Kg</div>
                            <div className="stat-value">
                              {symbol}
                              {(b.ratePerKg?.[currency] ?? 0).toFixed(2)}
                            </div>
                          </div>
                          <div className="stat-tile">
                            <div className="stat-label">Margin %</div>
                            <div className="stat-value">{((b.marginPct ?? 0) * 100).toFixed(2)}%</div>
                          </div>
                          <div className="stat-tile">
                            <div className="stat-label">Margin % incl. DBK+ROSCTL/RODEP</div>
                            <div className="stat-value">{((b.effectiveMarginPctInclDbk ?? b.marginPct ?? 0) * 100).toFixed(2)}%</div>
                          </div>
                          <div className="stat-tile">
                            <div className="stat-label">
                              {segmentSourcing(seg) && segmentSourcing(seg) !== 'MANUFACTURED' ? 'Purchased material / kg' : 'Total BOM (yarn cost/kg)'}
                            </div>
                            <div className="stat-value">₹{b.yarnCostPerKg.toFixed(2)}</div>
                          </div>
                          <div className="stat-tile">
                            <div className="stat-label">Total Loss %</div>
                            <div className="stat-value">{(totalLossPct * 100).toFixed(2)}%</div>
                          </div>
                          <div className="stat-tile">
                            <div className="stat-label">Total Profit / pc ({currency})</div>
                            <div className="stat-value">
                              {symbol}
                              {(b.profitInclDbk?.[currency] ?? 0).toFixed(4)}
                            </div>
                          </div>
                        </div>
                        <table className="breakup-table" key={`bk-${item.id}`} style={{ marginTop: 8 }}>
                        <thead>
                          <tr>
                            <th>{item.itemType?.name} - cost stack (per kg, INR)</th>
                            <th>Value</th>
                          </tr>
                        </thead>
                        <tbody>
                          {breakupRowsFor(segmentSourcing(seg)).map((r) => (
                            <tr key={r.key}>
                              <td>{r.label}</td>
                              <td className="mono">₹{Number(b[r.key]).toFixed(4)}</td>
                            </tr>
                          ))}
                          {b.hsnCode && (
                            <tr>
                              <td>HSN Code (DBK+ROSCTL/RODEP)</td>
                              <td className="mono">
                                {b.hsnCode} ({((b.totalIncentivePct ?? 0) * 100).toFixed(2)}%)
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                      </div>
                    );
                  })}

                  <div style={{ marginTop: 10 }}>
                    <h4 style={{ margin: '0 0 8px' }}>
                      {segmentSourcing(seg) && segmentSourcing(seg) !== 'MANUFACTURED' ? 'Purchased material (price used)' : 'Yarn recipe (raw material price used)'}
                    </h4>
                    <table>
                      <thead>
                        <tr>
                          <th>Slot</th>
                          <th>Material</th>
                          <th className="right">{segmentSourcing(seg) && segmentSourcing(seg) !== 'MANUFACTURED' ? 'Share %' : 'Mixing %'}</th>
                          <th className="right">Current Price (₹/kg)</th>
                          <th className="right">Override</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {(seg.greigePricePerKg != null || seg.greigeBought) && (
                          <tr>
                            <td>Greige fabric</td>
                            <td>Bought greige (the yarn recipe is kept, not used)</td>
                            <td className="right mono">100</td>
                            <td className="right mono">{seg.greigePricePerKg != null ? `₹${seg.greigePricePerKg}` : '-'}</td>
                            <td className="right mono">-</td>
                            <td></td>
                          </tr>
                        )}
                        {!(seg.greigePricePerKg != null || seg.greigeBought) && seg.yarnComponents.map((c) => {
                          const ov = seg.materialOverrides?.find((o) => o.rawMaterialId === c.rawMaterialId);
                          const masterRate = rawMaterials.find((m) => m.id === c.rawMaterialId)?.currentRate?.pricePerKg ?? null;
                          const effectivePrice = ov?.overridePricePerKg ?? masterRate;
                          return (
                            <tr key={c.id}>
                              <td>{c.slot}</td>
                              <td>{c.rawMaterial?.code}</td>
                              <td className="right mono">{c.mixingPct}</td>
                              <td className="right mono">{effectivePrice != null ? `₹${effectivePrice}` : '-'}</td>
                              <td className="right mono">{ov ? `₹${ov.overridePricePerKg} (${ov.reason || 'override'})` : '-'}</td>
                              <td className="right">
                                {isSupervisor && !pricingLocked && (
                                  <button
                                    className="btn small"
                                    onClick={() => {
                                      setOverrideForSegment(seg.id!);
                                      setOverrideMaterialId(c.rawMaterialId);
                                      setOverridePrice(String(ov?.overridePricePerKg ?? masterRate ?? ''));
                                    }}
                                  >
                                    Override price
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    {overrideForSegment === seg.id && (
                      <div className="panel" style={{ marginTop: 10, background: 'var(--blue-light)' }}>
                        <div className="form-grid">
                          <div className="field">
                            <label>Override price / kg (₹)</label>
                            <input type="number" value={overridePrice} onChange={(e) => setOverridePrice(e.target.value)} />
                          </div>
                          <div className="field">
                            <label>Reason (notified to Purchase)</label>
                            <input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="e.g. bulk deal for this order" />
                          </div>
                        </div>
                        <div className="modal-actions">
                          <button className="btn" onClick={() => setOverrideForSegment(null)}>
                            Cancel
                          </button>
                          <button className="btn primary" onClick={() => submitOverride(seg.id!)}>
                            Apply override
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        }

        return (
          <div className="line-card" key={line.id}>
            <div className="line-head">
              <div>
                <strong>Set #{lineIdx + 1}</strong>
                {isSingle ? (
                  <>
                    {' '}
                    - {singleSeg!.product?.code}
                    {singleLabel ? ` (${singleLabel})` : ''} - {singleItem!.itemType?.name} - {line.color} - {sizeLabel(singleItem!)}, GSM{' '}
                    {singleItem!.gsm}
                    {pileYarnCode(singleSeg!) && ` - Pile Yarn: ${pileYarnCode(singleSeg!)}`} - Qty {line.qtySets.toLocaleString()} pcs (
                    {lineTotalKg.toFixed(2)} kg)
                    {line.articleRef && ` - Article Ref#: ${line.articleRef}`}
                  </>
                ) : (
                  <>
                    {' '}
                    - Color: {line.color} - {line.qtySets.toLocaleString()} set(s) ordered
                    {line.articleRef && ` - Article Ref#: ${line.articleRef}`}
                    <span className="muted"> ({line.segments.length} segments, bundled)</span>
                  </>
                )}
                {isSingle && singleItem!.packagingCharges.length > 0 && (
                  <div className="muted" style={{ fontSize: 12 }}>
                    + Packaging: {singleItem!.packagingCharges.map((p) => `${p.description} (₹${p.ratePerPiece}/pc)`).join(', ')}
                  </div>
                )}
              </div>
              <div className="tag-row">
                {line.segments.some((sg) => sg.greigePricePerKg != null || sg.greigeBought) && (
                  <span className="tag" style={{ background: 'var(--warning-bg)' }} title="This set is costed as bought fabric, not woven in-house">
                    Greige bought
                    {(isSupervisor || isFinanceManager) && line.segments.find((sg) => sg.greigePricePerKg != null) ? ` @ ₹${line.segments.find((sg) => sg.greigePricePerKg != null)!.greigePricePerKg}/kg` : ''}
                  </span>
                )}
                {(isSupervisor || isFinanceManager) && (
                  <button
                    className={`btn small ${greigeOpenLineId === line.id ? 'primary' : ''}`}
                    onClick={() => setGreigeOpenLineId(greigeOpenLineId === line.id ? null : line.id)}
                    title="Compare making this in-house with buying the greige fabric outside - at the price you quoted"
                  >
                    Buy greige?
                  </button>
                )}
                {showDetailsButton && (
                  <button className="btn small" onClick={() => setExpanded((e) => ({ ...e, [line.id]: !e[line.id] }))}>
                    {isExpanded ? 'Hide' : 'Show'} details
                  </button>
                )}
                {canEditLines && (
                  <>
                    <button className="btn small" onClick={() => saveLineAsTemplate(line.id)} title="Save this set's recipe for repeat orders from this customer">
                      Save as template
                    </button>
                    <button
                      className="btn small"
                      onClick={() => startNewArticleFrom(line, lineIdx)}
                      title="Start another article - its own Article Ref#, target price and template - using this set's product, yarn mix and sizes"
                    >
                      New article (same yarn mix)
                    </button>
                    <button className="btn small" onClick={() => startEditSet(line)}>
                      Edit
                    </button>
                    <button className="btn small danger" onClick={() => removeLine(line.id)}>
                      Remove
                    </button>
                  </>
                )}
              </div>
            </div>

            <table>
              <thead>
                <tr>
                  <th></th>
                  <th className="right">{currency}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{isSingle ? 'Rate / Piece' : 'Combined price / set'}</td>
                  <td className="right mono">{ratePerSet != null ? `${symbol}${ratePerSet.toFixed(4)}` : '-'}</td>
                </tr>
                {freight.applies && (
                  <tr>
                    <td className="muted">+ Freight ({INCOTERM_LABELS[quote.incoterm as Incoterm]})</td>
                    <td className="right mono muted">{`${symbol}${lineFreightPerSet.toFixed(4)}`}</td>
                  </tr>
                )}
                <tr>
                  <td>
                    Total for {line.qtySets.toLocaleString()} {isSingle ? 'pcs' : 'set(s)'}
                    <span className="muted"> ({lineTotalKg.toFixed(2)} kg)</span>
                  </td>
                  <td className="right mono">
                    {ratePerSet != null ? `${symbol}${((ratePerSet + lineFreightPerSet) * line.qtySets).toFixed(2)}` : '-'}
                  </td>
                </tr>
              </tbody>
            </table>

            {(isSupervisor || isFinanceManager) && (
              <div style={{ marginTop: 8 }}>
                <div className="tag-row" style={{ alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    Margin for this set:{' '}
                    {line.marginPctOverride != null ? (
                      <strong>{(line.marginPctOverride * 100).toFixed(2)}% (override)</strong>
                    ) : (
                      'using quote/customer default'
                    )}
                  </span>
                  {isSupervisor && !pricingLocked && editMarginForLine !== line.id && (
                    <button
                      className="btn small"
                      onClick={() => {
                        setEditMarginForLine(line.id);
                        setMarginInputPct(line.marginPctOverride != null ? String(line.marginPctOverride * 100) : '');
                      }}
                    >
                      Set margin %
                    </button>
                  )}
                  {isSupervisor && !pricingLocked && line.marginPctOverride != null && (
                    <button className="btn small" onClick={() => clearLineMarginOverride(line.id)}>
                      Clear override
                    </button>
                  )}
                </div>
                {editMarginForLine === line.id && (
                  <div className="tag-row" style={{ marginTop: 6 }}>
                    <input
                      type="number"
                      step="0.01"
                      style={{ maxWidth: 120 }}
                      value={marginInputPct}
                      onChange={(e) => setMarginInputPct(e.target.value)}
                      placeholder="Margin %"
                    />
                    <button className="btn primary small" onClick={() => applyLineMarginOverride(line.id)}>
                      Apply
                    </button>
                    <button className="btn small" onClick={() => setEditMarginForLine(null)}>
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}

            {(isSupervisor || isFinanceManager) && line.targetPrice != null && (
              <div style={{ marginTop: 8 }}>
                <table>
                  <tbody>
                    <tr>
                      <td>Target price</td>
                      <td className="right mono">
                        {symbol}
                        {line.targetPrice.toFixed(4)}
                      </td>
                    </tr>
                    <tr>
                      <td>Difference to target</td>
                      <td className="right mono">
                        {ratePerSet != null ? `${symbol}${(ratePerSet - line.targetPrice).toFixed(4)}` : '-'}
                      </td>
                    </tr>
                    <tr>
                      <td>Margin needed to hit target</td>
                      <td className="right mono">{requiredMarginPct != null ? `${(requiredMarginPct * 100).toFixed(2)}%` : '-'}</td>
                    </tr>
                  </tbody>
                </table>
                {isSupervisor && !pricingLocked && (
                  <div className="tag-row" style={{ marginTop: 6 }}>
                    <button className="btn small" onClick={() => matchTargetPrice(line.id)}>
                      Match target price
                    </button>
                  </div>
                )}
              </div>
            )}

            {greigeOpenLineId === line.id && (isSupervisor || isFinanceManager) && (
              <GreigeScenarioPanel quoteId={quote.id} quoteNo={quote.quoteNo} line={line} canApply={isSupervisor && !pricingLocked} onClose={() => setGreigeOpenLineId(null)} onChanged={load} />
            )}

            {isExpanded && <div style={{ marginTop: 14 }}>{line.segments.map(segmentDetail)}</div>}
          </div>
        );
      })}

      {quote.lines.length === 0 && <p className="muted">No lines yet.</p>}

      {canEditLines && !showForm && (
        <div className="tag-row">
          <button className="btn primary" onClick={startNewSet}>
            + Add set
          </button>
          <button className="btn" onClick={() => setShowAiExtractForNewSet(true)}>
            ✨ AI-fill new set
          </button>
          {templateGroups.length > 0 && (
            <SearchableSelect<number>
              value={selectedGroupId === '' ? '' : Number(selectedGroupId)}
              disabled={applyingGroup}
              onChange={(v) => {
                if (v !== '') applyTemplateGroup(v);
              }}
              options={templateGroups.map((g) => ({ value: g.id, label: `${g.name} (${g.setCount} set${g.setCount === 1 ? '' : 's'})` }))}
              placeholder={applyingGroup ? 'Applying recipe...' : 'Apply saved recipe (whole quote)...'}
              style={{ minWidth: 260 }}
            />
          )}
        </div>
      )}

      {canEditLines && showForm && (
        <div className="panel" id="set-form">
          <h3 style={{ marginTop: 0 }}>{editingLineId ? 'Edit set' : newArticleFromSetNo ? 'New article' : 'New set'}</h3>
          {newArticleFromSetNo != null && (
            <Alert type="success">
              New article started from Set #{newArticleFromSetNo}: its product, yarn mix and sizes are carried over. Enter
              this article's own Article Ref#, color, quantity and target price below. It is saved as a separate set.
            </Alert>
          )}

          {aiHints && (
            <Alert type="success">
              AI pre-filled this set from your upload - please review the fields below (unmatched ones show the
              AI's raw guess) before saving.
              {aiHints.warnings.length > 0 && (
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {aiHints.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </Alert>
          )}

          {!editingLineId && templates.length > 0 && (
            <div className="field" style={{ maxWidth: 360, marginBottom: 12 }}>
              <label>Load from template (this customer's saved recipes)</label>
              <SearchableSelect<number>
                value={selectedTemplateId === '' ? '' : Number(selectedTemplateId)}
                onChange={(v) => (v !== '' ? loadTemplate(v) : setSelectedTemplateId(''))}
                options={templates.map((t) => ({ value: t.id, label: t.name }))}
                placeholder="Start from scratch..."
              />
            </div>
          )}

          <div className="tag-row" style={{ marginBottom: 10 }}>
            <button className={`btn small ${mode === 'single' ? 'primary' : ''}`} onClick={toSingleMode} disabled={!canUseSingleMode(form)}>
              Single Product
            </button>
            <button className={`btn small ${mode === 'bundle' ? 'primary' : ''}`} onClick={() => setMode('bundle')}>
              Set / Bundle
            </button>
            {!canUseSingleMode(form) && mode === 'bundle' && (
              <span className="muted" style={{ fontSize: 12 }}>
                Remove extra segments/items to switch back to Single Product.
              </span>
            )}
          </div>
          {mode === 'bundle' && (
            <p className="muted" style={{ marginTop: -6 }}>
              For a bundled gift set (e.g. a bath towel + hand towel sold together at one combined price), add more
              than one segment below - each segment is one yarn quality, and can itself include more than one sized
              item sharing that yarn.
            </p>
          )}

          <div className="form-grid">
            <div className="field">
              <label>Color</label>
              <SearchableSelect<string>
                value={form.color}
                onChange={(v) => setForm({ ...form, color: v === '' ? '' : v })}
                options={colors.map((c) => ({ value: c.color, label: c.color }))}
                allowFreeText
                placeholder="Type or pick a color..."
              />
              <FieldError show={attemptedSubmit && !form.color} message="Color is required." />
            </div>
            <div className="field">
              <label>Article Ref#</label>
              <input value={form.articleRef} onChange={(e) => setForm({ ...form, articleRef: e.target.value })} />
            </div>
            <div className="field">
              <label>{mode === 'single' ? 'Qty (pcs)' : 'Sets ordered'}</label>
              <input type="number" value={form.qtySets} onChange={(e) => setForm({ ...form, qtySets: e.target.value })} />
              <FieldError show={attemptedSubmit && !form.qtySets} message="Quantity is required." />
            </div>
            <div className="field">
              <label>Target price (optional)</label>
              <input type="number" value={form.targetPrice} onChange={(e) => setForm({ ...form, targetPrice: e.target.value })} />
            </div>
            <div className="field">
              <label>Save as template (optional)</label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 400, fontSize: 13, color: 'var(--text)' }}>
                <input
                  type="checkbox"
                  checked={alsoSaveTemplate}
                  onChange={(e) => {
                    setAlsoSaveTemplate(e.target.checked);
                    if (e.target.checked && !templateName.trim()) {
                      const firstCode = products.find((p) => p.id === form.segments[0]?.productId)?.code;
                      setTemplateName(form.articleRef.trim() || [firstCode, form.color].filter(Boolean).join(' - '));
                    }
                  }}
                />
                Also save for repeat orders
              </label>
              {alsoSaveTemplate && (
                <input placeholder="Template name" value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
              )}
              <FieldError show={attemptedSubmit && alsoSaveTemplate && !templateName.trim()} message="Enter a template name." />
            </div>
          </div>

          {form.segments.map((seg, segIdx) => (
            <div key={segIdx} className="panel" style={{ marginTop: 14, background: 'var(--bg)' }}>
              {mode === 'bundle' && (
                <div className="toolbar">
                  <h4 style={{ margin: 0 }}>
                    Segment {segIdx + 1}{' '}
                    <span className={Math.abs(segmentMixingTotal(seg) - 100) > 0.5 ? 'badge rejected' : 'badge approved'}>
                      mixing {segmentMixingTotal(seg).toFixed(1)}%
                    </span>
                  </h4>
                  <div className="tag-row">
                    <button
                      className="btn small"
                      onClick={() => duplicateSegment(segIdx)}
                      title="Add another product/size priced off this exact same yarn mix, without re-entering the recipe"
                    >
                      Duplicate (same yarn mix)
                    </button>
                    {form.segments.length > 1 && (
                      <button className="btn small danger" onClick={() => removeSegment(segIdx)}>
                        Remove segment
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="field" style={{ maxWidth: 320 }}>
                <label>Product (quality)</label>
                <SearchableSelect
                  value={seg.productId}
                  onChange={(v) => setSegmentProduct(segIdx, Number(v))}
                  options={products.map((p) => ({ value: p.id, label: p.code, sublabel: p.name ?? undefined }))}
                  recentValues={recentProducts}
                />
                {aiHint(aiHints?.segments[segIdx]?.product) && (
                  <span className="muted" style={{ fontSize: 12 }}>
                    {aiHint(aiHints?.segments[segIdx]?.product)}
                  </span>
                )}
                <FieldError show={attemptedSubmit && !seg.productId} message="Pick a product." />
                <button type="button" className="btn small" style={{ marginTop: 6, alignSelf: 'flex-start' }} onClick={() => setDesignPickerSeg(segIdx)} title="Choose a design from the product library to fill in the product, item type and size">
                  Pick from library...
                </button>
              </div>

              {mode === 'bundle' || showYarnEditorSingle ? (
                <div style={{ marginTop: 10 }}>
                  <div className="toolbar">
                    <strong style={{ fontSize: 13 }}>{productSourcing(seg.productId) === 'MANUFACTURED' ? 'Yarn recipe' : 'Purchased material'}</strong>
                    {(() => {
                      const saved = editingLineId ? quote?.lines.find((l) => l.id === editingLineId)?.segments[segIdx] : undefined;
                      return saved && (saved.greigePricePerKg != null || saved.greigeBought) ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          This product is costed as bought greige - the recipe is kept but not used until it is switched back (Buy greige? on the set).
                        </span>
                      ) : null;
                    })()}
                    <div className="tag-row">
                      <button className="btn small" onClick={() => addYarnRow(segIdx)}>
                        + Add slot
                      </button>
                      {mode === 'single' && (
                        <button className="btn small" onClick={() => setShowYarnEditorSingle(false)}>
                          Hide
                        </button>
                      )}
                    </div>
                  </div>
                  <table>
                    <thead>
                      <tr>
                        <th>Slot</th>
                        <th>Raw material</th>
                        <th className="right">Mixing %</th>
                        {products.find((p) => p.id === seg.productId)?.colorMethod === 'YARN_DYED' && (
                          <>
                            <th className="right">Dyeing cost/kg (₹)</th>
                            <th>Dye variant / shade</th>
                          </>
                        )}
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {seg.yarnComponents.map((row, rowIdx) => {
                        const isYarnDyed = products.find((p) => p.id === seg.productId)?.colorMethod === 'YARN_DYED';
                        const groupSize = yarnSlotRowCount(seg, row.slot);
                        return (
                          <tr key={rowIdx}>
                            <td>
                              <input value={row.slot} onChange={(e) => updateYarnRow(segIdx, rowIdx, { slot: e.target.value })} style={{ width: 100 }} />
                            </td>
                            <td>
                              <SearchableSelect
                                value={row.rawMaterialId}
                                onChange={(v) => updateYarnRow(segIdx, rowIdx, { rawMaterialId: v === '' ? '' : Number(v) })}
                                options={rawMaterials.map((m) => ({ value: m.id, label: m.code, sublabel: m.description ?? undefined }))}
                                recentValues={recentRawMaterials}
                                style={{ minWidth: 140 }}
                              />
                              {aiHint(aiHints?.segments[segIdx]?.yarnComponents[rowIdx]?.rawMaterial) && (
                                <div className="muted" style={{ fontSize: 11 }}>
                                  {aiHint(aiHints?.segments[segIdx]?.yarnComponents[rowIdx]?.rawMaterial)}
                                </div>
                              )}
                              <FieldError show={attemptedSubmit && !row.rawMaterialId} message="Pick a raw material." />
                            </td>
                            <td className="right">
                              <input
                                type="number"
                                step="0.1"
                                value={row.mixingPct}
                                onChange={(e) => updateYarnRow(segIdx, rowIdx, { mixingPct: Number(e.target.value) })}
                                style={{ width: 70, textAlign: 'right' }}
                              />
                              {groupSize > 1 && isLastRowOfSlot(seg, rowIdx) && (
                                <div className="muted" style={{ fontSize: 11 }}>
                                  "{row.slot}" total: {yarnSlotTotal(seg, row.slot).toFixed(1)}%
                                </div>
                              )}
                            </td>
                            {isYarnDyed && (
                              <>
                                <td className="right">
                                  <input
                                    type="number"
                                    step="0.1"
                                    value={row.dyeingCostPerKg}
                                    onChange={(e) => updateYarnRow(segIdx, rowIdx, { dyeingCostPerKg: Number(e.target.value) })}
                                    style={{ width: 90, textAlign: 'right' }}
                                  />
                                </td>
                                <td>
                                  <input
                                    value={row.dyeVariant}
                                    onChange={(e) => updateYarnRow(segIdx, rowIdx, { dyeVariant: e.target.value })}
                                    placeholder={row.dyeingCostPerKg ? 'e.g. VAT Dark' : 'White / Undyed'}
                                    style={{ width: 120 }}
                                  />
                                </td>
                              </>
                            )}
                            <td>
                              <div className="tag-row">
                                {isYarnDyed && (
                                  <button className="btn small" title="Split this slot into another dye variant" onClick={() => addYarnVariant(segIdx, rowIdx)}>
                                    + Variant
                                  </button>
                                )}
                                <button className="btn small danger" onClick={() => removeYarnRow(segIdx, rowIdx)}>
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
              ) : (
                <div style={{ marginTop: 10 }}>
                  <button className="btn small" onClick={() => setShowYarnEditorSingle(true)}>
                    {productSourcing(seg.productId) === 'MANUFACTURED' ? 'Edit yarn recipe (advanced)' : 'Edit purchased material (advanced)'}
                  </button>
                </div>
              )}

              {mode === 'bundle' && (
                <div style={{ marginTop: 14 }}>
                  <div className="toolbar">
                    <strong style={{ fontSize: 13 }}>
                      {productSourcing(seg.productId) === 'MANUFACTURED' ? "Items (from this segment's yarn)" : 'Items (from this purchased material)'}
                    </strong>
                    <button className="btn small" onClick={() => addItem(segIdx)}>
                      + Add item
                    </button>
                  </div>
                </div>
              )}
              <div style={mode === 'single' ? { marginTop: 14 } : undefined}>
                {seg.items.map((item, itemIdx) => (
                  <div key={itemIdx} className="panel" style={{ marginTop: 8 }}>
                    <div className="form-grid">
                      <div className="field">
                        <label>Item Type</label>
                        <SearchableSelect<number>
                          value={item.itemTypeId}
                          onChange={(v) => updateItem(segIdx, itemIdx, { itemTypeId: v })}
                          options={itemTypes.map((it) => ({ value: it.id, label: it.name }))}
                        />
                        {aiHint(aiHints?.segments[segIdx]?.items[itemIdx]?.itemType) && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {aiHint(aiHints?.segments[segIdx]?.items[itemIdx]?.itemType)}
                          </span>
                        )}
                        <FieldError show={attemptedSubmit && !item.itemTypeId} message="Pick an item type." />
                      </div>
                      {itemTypes.find((t) => t.id === item.itemTypeId)?.sizingMethod === 'FABRIC_CONSUMPTION' ? (
                        <div className="field">
                          <label>Fabric consumption (sqm/pc)</label>
                          <input
                            type="number"
                            value={item.fabricConsumptionSqm}
                            onChange={(e) => updateItem(segIdx, itemIdx, { fabricConsumptionSqm: e.target.value })}
                          />
                          <FieldError show={attemptedSubmit && !item.fabricConsumptionSqm} message="Fabric consumption is required." />
                        </div>
                      ) : (
                        <>
                          <div className="field">
                            <label>Width (cm)</label>
                            <input type="number" value={item.widthCm} onChange={(e) => updateItem(segIdx, itemIdx, { widthCm: e.target.value })} />
                            <FieldError show={attemptedSubmit && !item.widthCm} message="Width is required." />
                          </div>
                          <div className="field">
                            <label>Length (cm)</label>
                            <input type="number" value={item.lengthCm} onChange={(e) => updateItem(segIdx, itemIdx, { lengthCm: e.target.value })} />
                            <FieldError show={attemptedSubmit && !item.lengthCm} message="Length is required." />
                          </div>
                        </>
                      )}
                      <div className="field">
                        <label>GSM</label>
                        <input type="number" value={item.gsm} onChange={(e) => updateItem(segIdx, itemIdx, { gsm: e.target.value })} />
                        <FieldError show={attemptedSubmit && !item.gsm} message="GSM is required." />
                      </div>
                      <div className="field">
                        <label>HSN Code (Duty Drawback)</label>
                        <SearchableSelect
                          value={item.hsnCodeId}
                          onChange={(v) => updateItem(segIdx, itemIdx, { hsnCodeId: v === '' ? '' : Number(v) })}
                          options={hsnCodes.map((h) => ({ value: h.id, label: h.hsCode, sublabel: h.description }))}
                          recentValues={recentHsnCodes}
                          placeholder="None"
                        />
                        {aiHint(aiHints?.segments[segIdx]?.items[itemIdx]?.hsnCode) && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {aiHint(aiHints?.segments[segIdx]?.items[itemIdx]?.hsnCode)}
                          </span>
                        )}
                      </div>
                      {mode === 'bundle' && (
                        <div className="field">
                          <label>Qty / Set</label>
                          <input type="number" value={item.qtyPerSet} onChange={(e) => updateItem(segIdx, itemIdx, { qtyPerSet: e.target.value })} />
                          <FieldError show={attemptedSubmit && !item.qtyPerSet} message="Quantity is required." />
                        </div>
                      )}
                      {mode === 'bundle' && (
                        <div className="field" style={{ justifyContent: 'flex-end' }}>
                          <label>&nbsp;</label>
                          <div className="tag-row">
                            <button className="btn small" title="Clone this item as a new row" onClick={() => duplicateItem(segIdx, itemIdx)}>
                              Duplicate
                            </button>
                            {seg.items.length > 1 && (
                              <button className="btn small danger" onClick={() => removeItem(segIdx, itemIdx)}>
                                Remove item
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Bought packed and resold as-is: pricing drops any packaging charge for these
                        (sourcing.ts), so don't offer a field that would silently not count. */}
                    {productSourcing(seg.productId) !== 'TRADED_FINISHED' && (
                    <div style={{ marginTop: 8 }}>
                      <div className="toolbar">
                        <span className="muted" style={{ fontSize: 12 }}>
                          Additional packaging charges (₹/pc)
                        </span>
                        <button className="btn small" onClick={() => addPackagingCharge(segIdx, itemIdx)}>
                          + Add charge
                        </button>
                      </div>
                      {item.packagingCharges.map((charge, chargeIdx) => (
                        <div key={chargeIdx} className="tag-row" style={{ marginTop: 4 }}>
                          <input
                            placeholder="Description, e.g. gift box"
                            value={charge.description}
                            onChange={(e) => updatePackagingCharge(segIdx, itemIdx, chargeIdx, { description: e.target.value })}
                            style={{ flex: 1 }}
                          />
                          <input
                            type="number"
                            placeholder="Rate/pc"
                            value={charge.ratePerPiece}
                            onChange={(e) => updatePackagingCharge(segIdx, itemIdx, chargeIdx, { ratePerPiece: e.target.value })}
                            style={{ width: 90 }}
                          />
                          <button className="btn small danger" onClick={() => removePackagingCharge(segIdx, itemIdx, chargeIdx)}>
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                    )}
                  </div>
                ))}
              </div>
              {mode === 'single' && (
                <div style={{ marginTop: 10 }}>
                  <button
                    className="btn small"
                    title="Adds another item row with this same product/yarn recipe, for a second size sold alongside this one"
                    onClick={() => addSizeFromSingle(segIdx)}
                  >
                    {productSourcing(seg.productId) === 'MANUFACTURED'
                      ? '+ Add another size (same product & yarn mix)'
                      : '+ Add another size (same product)'}
                  </button>
                </div>
              )}
            </div>
          ))}

          {mode === 'bundle' && (
            <div className="tag-row" style={{ marginTop: 14 }}>
              <button className="btn" onClick={addSegment}>
                + Add segment (bundle in another item)
              </button>
            </div>
          )}

          <div className="tag-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={cancelForm}>
              Cancel
            </button>
            <button
              className="btn primary"
              onClick={() => {
                if (!formIsValid()) {
                  setAttemptedSubmit(true);
                  return;
                }
                submitSet();
              }}
            >
              {editingLineId ? 'Save set' : 'Add set'}
            </button>
          </div>
        </div>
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
