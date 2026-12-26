export type Role = 'PURCHASE' | 'SUPERVISOR' | 'MERCHANDISER' | 'SENIOR_MERCHANDISER' | 'DESIGNER' | 'ADMIN' | 'FINANCE_MANAGER';

// One line for every place a role is shown to a person (the raw value is for code, not people).
export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  SUPERVISOR: 'Supervisor',
  PURCHASE: 'Purchase',
  MERCHANDISER: 'Merchandiser',
  SENIOR_MERCHANDISER: 'Senior Merchandiser',
  DESIGNER: 'Designer',
  FINANCE_MANAGER: 'Finance Manager',
};

// What a person may do. The server works these out for each person and checks them on every request (see
// backend/src/lib/rights.ts); here they only decide what is shown. Ask with useCan(), never by role.
export type Action = 'view' | 'add' | 'edit' | 'delete';
type FullModule = 'quotes' | 'proformas' | 'templates' | 'library' | 'catalogues' | 'rawMaterials' | 'products' | 'customers' | 'itemTypes' | 'processingCharges' | 'scenarioRules' | 'accessoryTypes' | 'hsnCodes' | 'exchangeRates';
export type Right =
  | `${FullModule}.${Action}`
  | 'reports.view'
  | `generalSettings.${'view' | 'edit'}`
  | `quotes.${'costs' | 'pricing' | 'others' | 'approve' | 'return' | 'lock' | 'assign'}`
  | `rawMaterials.${'enterRates' | 'approveRates'}`;
// "yes" or "no" - but for quotes.view, whose quotes: their own, their team's as well, or everybody's.
export type Level = 'no' | 'yes' | 'own' | 'team' | 'all';
export type Rights = Record<Right, Level>;

export interface User {
  id: number;
  username: string;
  name: string;
  role: Role;
  rights: Rights;
  email?: string | null;
}

export interface RawMaterial {
  id: number;
  code: string;
  description?: string | null;
  active: boolean;
  currentRate: { pricePerKg: number; rateId: number; isStale: boolean; validFrom: string; validTo: string | null } | null;
}

export interface RawMaterialRate {
  id: number;
  rawMaterialId: number;
  pricePerKg: number;
  validFrom: string;
  validTo: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  rawMaterial?: { code: string; description: string | null };
  enteredBy?: { name: string };
  approvedBy?: { name: string } | null;
  rejectReason?: string | null;
  createdAt: string;
}

export type SizingMethod = 'DIMENSIONS' | 'FABRIC_CONSUMPTION';

export interface ItemType {
  id: number;
  name: string;
  stitchingCostPerKg: number;
  packingCostPerKg: number;
  // How items of this type are sized: DIMENSIONS (default, towels) or FABRIC_CONSUMPTION
  // (garments, e.g. bathrobes) - see schema.prisma.
  sizingMethod: SizingMethod;
  // Alternative to stitchingCostPerKg for garments - a flat per-piece labor cost.
  stitchingCostPerPiece: number;
  active: boolean;
}

export interface ProcessingCharge {
  id: number;
  active: boolean;
  color: string;
  ratePerKg: number;
}

export type ScenarioRuleScopeType = 'ALL' | 'COLOR_METHOD_YARN_DYED' | 'PRODUCT';
export type ScenarioRuleConditionField = 'ORDER_QTY_KG' | 'GSM';
export type ScenarioRuleConditionOperator = '<' | '<=' | '>' | '>=' | '==';
export type ScenarioRuleActionField = 'REJECTION_PCT' | 'WEAVING_SIZING_COST_PER_KG';

export interface ScenarioRule {
  id: number;
  name: string;
  active: boolean;
  scopeType: ScenarioRuleScopeType;
  scopeProductId?: number | null;
  scopeProduct?: { code: string; name: string | null } | null;
  conditionField: ScenarioRuleConditionField;
  conditionOperator: ScenarioRuleConditionOperator;
  conditionValue: number;
  actionField: ScenarioRuleActionField;
  actionValue: number;
  createdBy?: { name: string };
  createdAt: string;
}

export interface AccessoryType {
  id: number;
  active: boolean;
  name: string;
}

export interface HsnCode {
  id: number;
  description: string;
  hsCode: string;
  uom: string;
  dbkPct: number;
  rosctlRodepPct: number;
  active: boolean;
}

export interface ProductYarnComponent {
  id?: number;
  slot: string;
  rawMaterialId: number;
  rawMaterial?: RawMaterial;
  mixingPct: number;
  // Yarn-dyed only: cost/kg to dye this slot.
  dyeingCostPerKg?: number;
  // Yarn-dyed only: dye batch/shade label when this slot has multiple rows.
  dyeVariant?: string | null;
}

export interface ProductAccessory {
  id?: number;
  accessoryTypeId: number;
  accessoryType?: AccessoryType;
  costPerPiece: number;
}

export type ColorMethod = 'PIECE_DYED' | 'YARN_DYED';

// See backend/src/costing/sourcing.ts for which cost stages each one skips.
export type SourcingType = 'MANUFACTURED' | 'TRADED_SEMI_FINISHED' | 'TRADED_FINISHED';
export const SOURCING_LABELS: Record<SourcingType, string> = {
  MANUFACTURED: 'Manufactured',
  TRADED_SEMI_FINISHED: 'Traded - semi-finished',
  TRADED_FINISHED: 'Traded - finished',
};

export interface Product {
  id: number;
  code: string;
  name?: string | null;
  weavingWastagePct: number;
  weavingSizingCostPerKg: number;
  firstVelourCharges: number;
  firstVelourLossPct: number;
  secondVelourCharges: number;
  secondVelourLossPct: number;
  weightLossPct: number;
  transportLocalPerKg: number;
  rejectionPct: number;
  // Optional second, sequential rejection stage (garment items, e.g. bathrobes).
  secondRejectionPct: number;
  // Color method: PIECE_DYED (default, flat Processing Charge after weaving) or
  // YARN_DYED (yarn dyed per-slot before weaving, washed after weaving instead).
  colorMethod: ColorMethod;
  sourcingType: SourcingType;
  // YARN_DYED only: per-product override of the general "yarn-dyed MOQ (Kg)" setting.
  yarnDyedMoqKgOverride?: number | null;
  yarnDyeingProcessLossPct: number;
  washingCostPerKg: number;
  washingLossPct: number;
  active: boolean;
  yarnComponents: ProductYarnComponent[];
  accessories: ProductAccessory[];
}

export type Region = 'Asia' | 'Europe' | 'UK' | 'US' | 'Oceania' | 'Far East' | 'Domestic (India)';
export type Currency = 'INR' | 'USD' | 'GBP' | 'EUR';

export interface Customer {
  id: number;
  name: string;
  region: Region;
  countries: string; // comma-separated
  currency: Currency;
  paymentTerms?: string | null;
  freightTerms?: string | null;
  wcInterestPct: number;
  lcInterestPct: number;
  marginPct: number;
  commissionPct: number;
  active: boolean;
}

export interface ExchangeRate {
  id: number;
  currency: string;
  ratePerInr: number;
  validFrom: string;
  createdAt: string;
}

export type QuoteStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'RETURNED'
  | 'APPROVED'
  | 'REJECTED'
  | 'SENT'
  | 'CONVERTED_TO_ORDER'
  | 'LOST_PRICE'
  | 'LOST_MOQ'
  | 'LOST_LEAD_TIME';

export interface CostingBreakup {
  bomMultiplier: number;
  yarnCostPerKg: number;
  weavingSizingCostPerKg: number;
  firstVelourChargesPerKg: number;
  subtotalAfterWeaving: number;
  processingChargesPerKg: number;
  subtotalAfterProcessing: number;
  secondVelourChargesPerKg: number;
  subtotalAfterSecondVelour: number;
  transportLocalPerKg: number;
  accessoriesPerKg: number;
  stitchingPackingPerKg: number;
  subtotalAfterStitching: number;
  wcInterestPerKg: number;
  freightExportPerKg: number;
  subtotalAfterFreight: number;
  lcInterestPerKg: number;
  subtotalBeforeMargin: number;
  marginPerKg: number;
  subtotalAfterMargin: number;
  commissionPerKg: number;
  finalPricePerKgInr: number;
  pieceWeightGrams: number;
  qtyKg: number;
  ratePerKg: Record<string, number>;
  ratePerPiece: Record<string, number>;

  hsnCode?: string | null;
  totalIncentivePct?: number;
  dbkProfitPerKgInr?: number;
  marginPct?: number;
  effectiveMarginPctInclDbk?: number;
}

export interface QuoteLineSegmentYarn {
  id?: number;
  slot: string;
  rawMaterialId: number;
  rawMaterial?: RawMaterial;
  mixingPct: number;
  dyeingCostPerKg?: number;
  // Yarn-dyed only: dye batch/shade label when this slot has multiple rows.
  dyeVariant?: string | null;
}

export interface QuoteLineSegmentItemAccessory {
  id?: number;
  accessoryTypeId: number;
  accessoryType?: AccessoryType;
  costPerPiece: number;
}

export interface QuoteLineSegmentItemPackaging {
  id?: number;
  description: string;
  ratePerPiece: number;
}

export interface QuoteLineSegmentItem {
  id?: number;
  itemTypeId: number;
  itemType?: ItemType;
  lengthCm: number;
  widthCm: number;
  // Garment items only (Item Type sizingMethod = FABRIC_CONSUMPTION, e.g. bathrobes) -
  // fabric required per piece in sq.m, used instead of lengthCm x widthCm.
  fabricConsumptionSqm?: number | null;
  gsm: number;
  qtyPerSet: number;
  hsnCodeId?: number | null;
  hsnCode?: HsnCode | null;
  pieceWeightGrams?: number | null;
  qtyKg?: number | null;
  costBreakupJson?: string | null;
  accessoryOverrides: QuoteLineSegmentItemAccessory[];
  packagingCharges: QuoteLineSegmentItemPackaging[];
}

export interface QuoteLineSegment {
  id?: number;
  productId: number;
  product?: Product;
  sortOrder?: number;
  yarnComponents: QuoteLineSegmentYarn[];
  items: QuoteLineSegmentItem[];
  // "Buy the greige instead" decision for this segment (see backend schema). The price is cost data:
  // only Supervisor/Admin/Finance get it, everyone else just gets greigeBought.
  greigePricePerKg?: number | null;
  greigeBought?: boolean;
  materialOverrides?: { id: number; rawMaterialId: number; rawMaterial: RawMaterial; overridePricePerKg: number; reason?: string | null }[];
}

// Cost-revision drift (see GET/POST /quotes/:id/cost-check, /apply-revised-costs) -
// Supervisor/Admin/Finance Manager only, same as the itemized cost breakup itself.
export interface CostCheckComponent {
  key: string;
  label: string;
  unit: string;
  oldValue: number;
  newValue: number;
}
export interface CostCheckSegment {
  segmentId: number;
  productCode: string;
  components: CostCheckComponent[];
}
export interface CostCheckLine {
  lineId: number;
  color: string;
  oldRate: number;
  newRate: number;
  segments: CostCheckSegment[];
}
export interface CostCheckResult {
  hasChanged: boolean;
  currency: Currency | '';
  oldTotal: number;
  newTotal: number;
  deltaAbs: number;
  deltaPct: number;
  lines: CostCheckLine[];
}

export interface CustomerPricingHistoryRow {
  date: string;
  quoteNo: string;
  articleRef: string | null;
  productCode: string;
  itemType: string;
  size: string;
  color: string;
  currency: Currency;
  ratePerKg: number | null;
  ratePerPiece: number | null;
}

export interface QuoteLine {
  id: number;
  quoteId: number;
  color: string;
  articleRef?: string | null;
  qtySets: number;
  targetPrice?: number | null;
  marginPctOverride?: number | null;
  costBreakupJson?: string | null; // { ratePerSet: Record<currency, number> }
  segments: QuoteLineSegment[];
}

export type Incoterm = 'FOB' | 'CFR' | 'CIF' | 'DOOR_DELIVERY';

export interface QuoteReturn {
  id: number;
  remarks: string;
  returnedAt: string;
  resubmittedAt: string | null;
  returnedBy: { name: string };
}

/** A file of the customer's purchase order, without its contents. */
export interface PurchaseOrder {
  id: number;
  fileName: string;
  uploadedAt: string;
  uploadedBy?: { name: string } | null;
}

export interface Quote {
  id: number;
  quoteNo: string;
  customerEnquiryNo?: string | null;
  customerId: number;
  customer: Customer;
  status: QuoteStatus;
  createdById: number;
  createdBy?: { name: string };
  // Whose quote it is: whoever created it, until a Supervisor assigns it to someone else. This, not the
  // creator, decides who may edit and submit it.
  owner: { id: number; name: string; managerId: number | null };
  approvedBy?: { name: string } | null;
  // Every time a reviewer sent this quote back for correction, newest first.
  returns?: QuoteReturn[];
  remarks?: string | null;
  validityDate?: string | null;
  paymentTerms?: string | null;
  freightTerms?: string | null;
  // FOB / CFR / CIF / DOOR_DELIVERY - null behaves like the historical FOB-only default
  // (plain freightTerms text, no container-cost allocation). See lib/freightAllocation.ts.
  incoterm?: Incoterm | null;
  // Total shipping/container cost for the whole quote, in this quote's own currency - only
  // meaningful when incoterm is CFR/CIF/DOOR_DELIVERY.
  containerCostTotal?: number | null;
  currency: Currency;
  marginPctOverride?: number | null;
  commissionPctOverride?: number | null;
  wcInterestPctOverride?: number | null;
  lcInterestPctOverride?: number | null;
  locked: boolean;
  lockedAt?: string | null;
  lockedBy?: { name: string } | null;
  finalReferenceNo?: string | null;
  purchaseOrders: PurchaseOrder[];
  version: number;
  submittedAt?: string | null;
  approvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  lines: QuoteLine[];
}

export interface QuoteRevisionSnapshotLine {
  lineId: number;
  color: string;
  qtySets: number;
  targetPrice: number | null;
  marginPctOverride: number | null;
  ratePerSet: Record<string, number> | null;
}
export interface QuoteRevisionSnapshot {
  quote: {
    marginPctOverride: number | null;
    commissionPctOverride: number | null;
    wcInterestPctOverride: number | null;
    lcInterestPctOverride: number | null;
    currency: string;
  };
  lines: QuoteRevisionSnapshotLine[];
}
export interface QuoteRevision {
  id: number;
  quoteId: number;
  revisionNo: number;
  snapshot: QuoteRevisionSnapshot;
  createdBy?: { name: string };
  createdAt: string;
}

export interface QuoteTemplateSummary {
  id: number;
  name: string;
  color: string;
  articleRef?: string | null;
  qtySets: number;
  createdAt: string;
  createdBy?: { name: string };
}

export interface QuoteTemplate extends QuoteTemplateSummary {
  segments: QuoteLineSegment[];
}

export interface QuoteTemplateGroupSummary {
  id: number;
  name: string;
  createdAt: string;
  createdBy?: { name: string };
  setCount: number;
}

export interface QuoteTemplateGroup {
  id: number;
  name: string;
  templates: QuoteTemplate[];
}

export interface Notification {
  id: number;
  type: string;
  message: string;
  read: boolean;
  emailSent: boolean;
  createdAt: string;
}

// AI-assisted quote extraction (screenshot/Excel/pasted email -> best-effort quote draft).
// matchedId is set only when the AI is confident it's an existing master-data record;
// otherwise it's null and guessedText carries the raw reading for the merchandiser to review.
export type AiConfidence = 'high' | 'low' | 'none';
export interface AiMatchRef {
  matchedId: number | null;
  guessedText: string;
  confidence: AiConfidence;
}
export interface ExtractionResult {
  customer: AiMatchRef | null;
  color: string | null;
  qtySets: number | null;
  targetPrice: number | null;
  segments: {
    product: AiMatchRef;
    yarnComponents: { slot: string; rawMaterial: AiMatchRef; mixingPct: number | null }[];
    items: {
      itemType: AiMatchRef;
      lengthCm: number | null;
      widthCm: number | null;
      gsm: number | null;
      qtyPerSet: number | null;
      hsnCode: AiMatchRef;
    }[];
  }[];
  warnings: string[];
}

// --- Product library & catalogues (mirrors backend/src/lib/designSpec.ts) ---------------------
export type DesignStatus = 'DRAFT' | 'PUBLISHED';
export interface Colorway {
  name: string;
  hex?: string;
}
// One size a design is made in: a flat item (towel) is widthCm x lengthCm; a garment (bathrobe)
// has no length or width and is a `label` (S, M, L...) instead. GSM applies to either.
export interface DesignSize {
  label?: string | null;
  widthCm: number | null;
  lengthCm: number | null;
  gsm: number | null;
}
export interface Design {
  id: number;
  code: string;
  name: string;
  category: string | null;
  collection: string | null;
  construction: string | null;
  composition: string | null;
  finish: string | null;
  packing: string | null;
  care: string | null;
  certifications: string | null;
  tags: string | null;
  moqPcs: number | null;
  leadTimeDays: number | null;
  colorways: Colorway[];
  status: DesignStatus;
  productId: number | null;
  itemTypeId: number | null;
  sizes: DesignSize[];
  // Cover first. Fetch a picture with <DesignImage designId photoId size>.
  photoIds: number[];
  createdAt: string;
  updatedAt: string;
}
export interface DesignLookups {
  products: { id: number; code: string; name: string | null; active: boolean }[];
  itemTypes: { id: number; name: string; sizingMethod: SizingMethod; active: boolean }[];
  categories: string[];
  collections: string[];
}

export type CatalogueLayout = 'TWO_UP' | 'FOUR_UP' | 'SIX_UP';
export const CATALOGUE_LAYOUT_LABELS: Record<CatalogueLayout, string> = {
  TWO_UP: '2 per page - large photos',
  FOUR_UP: '4 per page',
  SIX_UP: '6 per page - compact',
};
export const CATALOGUE_FIELD_OPTIONS: { key: string; label: string }[] = [
  { key: 'photo', label: 'Photo' },
  { key: 'category', label: 'Category' },
  { key: 'sizes', label: 'Sizes' },
  { key: 'gsm', label: 'GSM' },
  { key: 'composition', label: 'Composition' },
  { key: 'construction', label: 'Construction' },
  { key: 'finish', label: 'Finish' },
  { key: 'colorways', label: 'Colourways' },
  { key: 'packing', label: 'Packing' },
  { key: 'moq', label: 'MOQ' },
  { key: 'leadTime', label: 'Lead time' },
  { key: 'certifications', label: 'Certifications' },
  { key: 'care', label: 'Care' },
];
export const DEFAULT_CATALOGUE_FIELDS = ['photo', 'sizes', 'gsm', 'composition', 'colorways'];
// Mirrors MAX_DETAILS_SIX_UP in the backend: the compact layout only has room for this many details.
export const MAX_DETAILS_SIX_UP = 8;
export interface Catalogue {
  id: number;
  name: string;
  customerId: number | null;
  customer: { id: number; name: string } | null;
  layout: CatalogueLayout;
  fields: string[];
  designIds: number[];
  createdById: number;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export const isGarmentSize = (s: Pick<DesignSize, 'label'>) => !!s.label?.trim();
// "70 x 140 cm / 500 GSM" for a flat item, "M / 400 GSM" for a garment.
export const sizeLabel2 = (s: DesignSize) => `${isGarmentSize(s) ? s.label!.trim() : `${s.widthCm} x ${s.lengthCm} cm`}${s.gsm ? ` / ${s.gsm} GSM` : ''}`;
// Mirrors backend/src/lib/designSpec.ts: a design is a garment (sized by name + GSM, no length or
// width) when its linked Item Type is "fabric consumption" (Bathrobe); only with no Item Type
// linked does a "robe" Category decide.
const ROBE_CATEGORY_RE = /\b(?:bath|beach|spa|kimono|hooded|dressing)?\s*robes?\b/i;
export function isGarmentDesign(itemTypeSizing: SizingMethod | null | undefined, category: string | null | undefined): boolean {
  if (itemTypeSizing) return itemTypeSizing === 'FABRIC_CONSUMPTION';
  return ROBE_CATEGORY_RE.test(category ?? '');
}
export const distinctGsm = (d: Pick<Design, 'sizes'>) => [...new Set(d.sizes.map((s) => s.gsm).filter((g): g is number => !!g))].sort((a, b) => a - b);

// --- "Buy greige outside?" what-if on a quote set (mirrors backend/src/costing/greigeScenario.ts) ---
export interface GreigeCostLines {
  fabric: number;
  weaving: number;
  otherProcessing: number;
  transport: number;
  stitchingPackingAccessories: number;
  wcInterest: number;
  freight: number;
  lcInterest: number;
}
// Everything per kg of finished product, INR, at the quoted (fixed) selling price.
export interface GreigeRouteFigures {
  lines: GreigeCostLines;
  cost: number;
  price: number;
  commission: number;
  margin: number;
  marginPct: number;
  incentive: number;
  marginInclIncentive: number;
  marginInclIncentivePct: number;
}
export type GreigeScenarioItem =
  | { itemId: number; available: false; itemTypeName: string; reason: string }
  | {
      itemId: number;
      available: true;
      itemTypeName: string;
      widthCm: number;
      lengthCm: number;
      gsm: number;
      qtyPerSet: number;
      pieceWeightGrams: number;
      orderKg: number;
      quotedRatePerPiece: number | null;
      termsChangedSincePriced: boolean;
      internal: GreigeRouteFigures;
      outside: GreigeRouteFigures | null;
      sameMarginPricePerKg: number | null;
      sameMarginRatePerPiece: number | null;
    };
export interface GreigeScenarioSegment {
  segmentId: number;
  productCode: string;
  productName: string | null;
  fabricLabel: string;
  applicable: boolean;
  reason: string | null;
  // The price being compared (typed in, else the one the set is already buying at).
  greigePricePerKg: number | null;
  // Set only when the segment has already been switched to bought greige (Apply).
  appliedGreigePricePerKg: number | null;
  breakEvenGreigePricePerKg: number | null;
  items: GreigeScenarioItem[];
}
export interface GreigeTotals {
  revenue: number;
  cost: number;
  commission: number;
  margin: number;
  incentive: number;
  marginPct: number;
  marginInclIncentive: number;
  marginInclIncentivePct: number;
}
export interface GreigeScenario {
  lineId: number;
  color: string;
  articleRef: string | null;
  currency: string;
  qtySets: number;
  terms: { marginPct: number; commissionPct: number; wcInterestPct: number; lcInterestPct: number };
  anyOutsidePrice: boolean;
  segments: GreigeScenarioSegment[];
  totals: { orderKg: number; internal: GreigeTotals; outside: GreigeTotals } | null;
}
// Response of applying / reverting the greige decision on a segment.
export interface GreigeApplyResult {
  line: QuoteLine;
  warnings?: string[];
  ratePerSetBefore: Record<string, number>;
  ratePerSetAfter: Record<string, number>;
  currency: string;
}

// --- Proforma invoices ---

/** An item of the quote that can go on a proforma. */
export interface QuotedItem {
  quoteLineId: number;
  itemIndex: number;
  setNo: number;
  itemName: string;
  quality: string;
  pileYarn: string;
  size: string;
  gsm: number;
  color: string;
  articleRef: string | null;
  unitPrice: number | null; // null until the quote has a price for it
  quotedQty: number;
  onOthers: number; // pieces already on the quote's other proformas
}

export interface ProformaItem extends Pick<QuotedItem, 'itemIndex' | 'itemName' | 'quality' | 'pileYarn' | 'size' | 'gsm' | 'color' | 'articleRef'> {
  id?: number; // once saved
  quoteLineId: number | null; // null when its set has since been removed from the quote
  delivery: string | null;
  qty: number;
  unitPrice: number;
}

export interface ProformaTerms {
  buyerName: string;
  buyerAddress: string | null;
  consignee: string | null;
  buyerOrderNo: string | null;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  shipment: string | null;
  portOfLoading: string | null;
  portOfDischarge: string | null;
  otherTerms: string | null;
  bankDetails: string | null;
}

export interface Proforma extends ProformaTerms {
  id: number;
  piNo: string;
  number: string; // with its revision: "PI-2026-0001 Rev 1"
  revision: number;
  status: 'ACTIVE' | 'CANCELLED';
  issuedAt: string | null; // when the PDF of this version was first taken
  piDate: string;
  validUntil: string | null;
  currency: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { name: string };
  updatedBy: { name: string };
  total: number;
}

/** What the proforma page loads, for a new one (nothing saved yet) and an existing one alike. */
export interface ProformaForm {
  proforma: Partial<Proforma> & Partial<ProformaTerms> & { currency: string; buyerName: string; items: ProformaItem[] };
  quote: { id: number; quoteNo: string; customerName: string };
  quotedItems: QuotedItem[];
  mayChange: boolean;
  mayCancel: boolean;
}

export interface ProformaList {
  proformas: (Proforma & { qty: number })[];
  quotedQty: number;
  leftQty: number;
  mayCreate: boolean;
}
