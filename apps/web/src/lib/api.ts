export type Role = 'ADMIN' | 'MANAGER' | 'OPERATIONS' | 'ACCOUNTANT' | 'OEM_USER' | 'DEALER_USER';
export type OrgType = 'BRIGHTBLU' | 'OEM' | 'DEALER';
/** BrightBlu staff (org BRIGHTBLU), an OEM's read-only user (org OEM, tied to `oemId`) or a dealer user (org DEALER, tied to `dealerId`). */
export type User = { id: string; email: string; name: string; role: Role; orgType: OrgType; oemId: string | null; dealerId: string | null };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? 'UNKNOWN', body?.error?.message ?? 'Request failed', body?.error?.details);
  }
  return body as T;
}

export type Metric = { count: number; amountPaise: number };
export type PeriodBlock = {
  requestsSent: { count: number };
  paymentsReceived: Metric;
  collected: { amountPaise: number };
  refunds: Metric;
  newBookings: { count: number };
};
export type PaymentRow = {
  id: string;
  /** OEM booking ID (shown); `publicId` is used in links. */
  bookingId: string;
  publicId: string;
  oemName: string;
  customerName: string;
  carModel: string | null;
  dealerName: string;
  dealerCode: string;
  city: string | null;
  stage: 'SURVEY' | 'INSTALLATION_KIT';
  stageStatus: 'PAUSE' | 'INITIATE_SURVEY' | 'LOCKED' | 'KIT_PAYMENT_PENDING' | 'INITIATE_INSTALLATION';
  channel: Channel;
  status: 'CREATED' | 'SENT' | 'PAID' | 'CANCELLED' | 'FAILED_QUOTE' | 'FAILED_LINK';
  amountPaise: number;
  lastSentAt: string | null;
  paidAt: string | null;
  createdBy: string | null;
};
export type Dashboard = {
  generatedAt: string;
  today: PeriodBlock;
  thisMonth: PeriodBlock;
  now: {
    pending: Metric;
    pendingOver7Days: Metric;
    openMismatches: { count: number };
    /** Dealer bulk payments with money for already-paid items not yet refunded (Step 5i). */
    bulkExcessNotRefunded?: { count: number; amountPaise: number };
    refundsAwaitingApproval: Metric;
  };
  followUpsDue: { id: string; dealerId: string; dealerName: string; bookingId: string | null; publicId: string | null; type: string; note: string | null; dueDate: string; createdBy: string | null }[];
  pipeline: {
    awaitingSurvey: number;
    surveyPaid: number;
    kitLocked: number;
    kitUnlocked: number;
    kitPaid: number;
    overdue: number;
  };
  pendingFollowUps: PaymentRow[];
  recentPayments: PaymentRow[];
};

/* ---------- Bookings ---------- */

export type StageStatus = 'PAUSE' | 'INITIATE_SURVEY' | 'LOCKED' | 'KIT_PAYMENT_PENDING' | 'INITIATE_INSTALLATION';
export type StageType = 'SURVEY' | 'INSTALLATION_KIT';
export type Gst = { mode: 'INCLUSIVE' | 'EXCLUSIVE'; ratePercent: number; totalPaise: number; taxablePaise: number; gstPaise: number };
export type DealerOption = { id: string; name: string; dealerCode: string; state: string | null };

export type BookingListItem = {
  id: string;
  /** BK-YY-NNNNNN, used in URLs. */
  publicId: string;
  /** The OEM's booking ID (shown to users). */
  oemBookingId: string;
  caseId: string | null;
  expectedDeliveryDate: string | null;
  status: BookingStatus;
  siteReadinessStatus: 'OK' | 'NG' | null;
  oem: { id: string; name: string; code: string };
  customerName: string | null;
  phone: string | null;
  carModel: string | null;
  chargerSku: { id: string; modelCode: string; modelName: string };
  city: string | null;
  dealer: { id: string; name: string; dealerCode: string };
  surveyStatus: StageStatus | null;
  surveyAmountPaise: number;
  surveyPaidAt: string | null;
  kitStatus: StageStatus | null;
  kitAmountPaise: number;
  kitPaidAt: string | null;
  detailsComplete: boolean;
  createdAt: string;
  updatedAt: string;
};

export type BookingList = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: { totalBookings: number; surveyPending: number; kitLocked: number; kitPaymentPending: number; readyForInstallation: number };
  items: BookingListItem[];
};

/** bookingId, dealerId and chargerSku are required; the rest can be added later. */
export type BookingInput = {
  bookingId: string;
  customerName: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  carModel: string;
  /** Charger SKU id (or sku_code). */
  chargerSku: string;
  dealerId: string;
  remarks?: string | null;
  /** Partner case ID (Tata Power), unique per OEM. */
  caseId?: string | null;
  /** YYYY-MM-DD */
  expectedDeliveryDate?: string | null;
};

export type BookingStatus = 'ACTIVE' | 'CANCELLED';
export type SiteReadiness = { status: 'OK' | 'NG'; at: string | null; comments: string | null; receivedAt: string | null };

export type Connector = { standard: string; type: string };
/** Admin view of a SKU (charger_skus columns). */
export type ChargerSku = {
  id: string;
  skuCode: string;
  modelName: string;
  chargerType: string;
  warrantyPeriodDays: number;
  connectors: Connector[];
  warrantyInclusions: string[];
  warrantyExclusions: string[];
  firestoreDocId: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  bookingCount?: number;
};
/** SKU on a booking, with the Firestore charger_master_data field names. */
export type BookingSku = {
  id: string;
  active: boolean;
  modelCode: string;
  modelName: string;
  chargerType: string;
  warrantyPeriodInDays: number;
  connectors: Connector[];
  warrantyDetails: { inclusions: string[]; exclusions: string[] };
};
/** "365 days · 1 year" */
export const warrantyLabel = (days: number) => {
  const years = Math.round((days / 365) * 10) / 10;
  return `${days} days · ${years} ${years === 1 ? 'year' : 'years'}`;
};
export const connectorsLabel = (c: Connector[]) => c.map((x) => `${x.standard} · ${x.type}`).join(', ');
type Nullable<T> = { [K in keyof T]: T[K] | null };

export type TimelineEvent = {
  id: string;
  at: string;
  kind: 'audit' | 'payment';
  type: string;
  title: string;
  detail?: Record<string, unknown> | null;
  actor?: string | null;
};

export type StageDetail = {
  id: string;
  stage: StageType;
  status: StageStatus;
  amountPaise: number;
  gst: Gst;
  unlockedAt: string | null;
  paidAt: string | null;
  canRequest: { allowed: boolean; reason: string | null; message: string | null };
  paymentRequests: PaymentRequestView[];
  payments: PaymentView[];
  lastFailure: { at: string; reason: string | null } | null;
};

/** Razorpay payment link only (UPI QR was removed). */
/** RAZORPAY_ORDER = a dealer's bulk payment (Step 5i); requests are always RAZORPAY_LINK. */
export type Channel = 'RAZORPAY_LINK' | 'RAZORPAY_ORDER';
export type PaymentRequestView = {
  id: string;
  channel: Channel;
  status: PaymentRow['status'];
  amountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstMode: 'INCLUSIVE' | 'EXCLUSIVE' | null;
  referenceId: string | null;
  shortUrl: string | null;
  sendCount: number;
  cancelReason: string | null;
  /** Why the quote or link step failed (Step 6b). */
  lastError: string | null;
  createdAt: string;
  lastSentAt: string | null;
  createdBy: string | null;
  /** Zoho document chain of the request: quote now; tax invoice and credit notes later. */
  documents: ZohoDocView[];
};
export type ZohoDocView = {
  id: string;
  type: 'QUOTE' | 'INVOICE' | 'CUSTOMER_PAYMENT' | 'SALES_RETURN' | 'CREDIT_NOTE' | 'CREDIT_NOTE_REFUND';
  number: string | null;
  status: 'PENDING' | 'CREATED' | 'FAILED' | 'SKIPPED';
  zohoStatus: string | null;
  date: string | null;
  amountPaise: number;
  hasPdf: boolean;
};
export type PaymentView = {
  id: string;
  status: 'FAILED' | 'CAPTURED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
  channel: Channel;
  amountPaise: number;
  amountRefundedPaise: number;
  refundablePaise: number;
  /** This stage's part of the payment (Step 5i); refunds on a bulk payment name it. */
  allocationId: string | null;
  /** The whole Razorpay payment (bigger than amountPaise for a bulk payment). */
  paymentTotalPaise: number;
  /** Set when the stage was paid in a dealer's bulk payment. */
  batch: { id: string; publicId: string } | null;
  /** Razorpay settlement against the T+2 expected date (Step 6e). */
  settlement: SettlementStatus;
  razorpayPaymentId: string;
  method: string | null;
  vpa: string | null;
  errorReason: string | null;
  capturedAt: string | null;
  createdAt: string;
  invoice: { id: string; invoiceNumber: string; status: InvoiceStatus; hasPdf: boolean } | null;
  refunds: BookingRefund[];
};
export type BookingRefund = {
  id: string;
  status: RefundStatus;
  amountPaise: number;
  reason: string;
  kitAlreadyPaid: boolean;
  selfApproved: boolean;
  failureReason: string | null;
  decisionNote: string | null;
  createdAt: string;
  requestedBy: string;
  requestedById: string;
  approvedBy: string | null;
  canDecide: boolean;
};

export type RequestPreview = { allowed: boolean; reason: string | null; defaultGstMode: 'INCLUSIVE' | 'EXCLUSIVE'; gst: Gst; to: string[]; subject: string; html: string };

/* ---------- Invoices ---------- */

export type InvoiceStatus = 'PENDING' | 'CREATED' | 'FAILED';
export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  /** Zoho's number (null until the tax invoice is created in Zoho) and the invoice date (= payment date, IST). */
  zohoNumber: string | null;
  documentDate: string | null;
  referenceNumber: string | null;
  bookingId: string;
  publicId: string;
  oem: { id: string; name: string; code: string };
  stage: StageType;
  dealer: { name: string; state: string | null; gstin: string | null };
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  status: InvoiceStatus;
  hasPdf: boolean;
  lastError: string | null;
  createdAt: string;
};
export type InvoiceList = { page: number; pageSize: number; total: number; totalPages: number; summary: { count: number; totalPaise: number; taxPaise: number; failed: number }; items: InvoiceRow[] };

/* ---------- Refunds ---------- */

export type RefundStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PROCESSING' | 'PROCESSED' | 'FAILED';
/** One Zoho refund document (Step 6d). */
export type RefundZohoDoc = { id: string; number: string | null; status: 'PENDING' | 'CREATED' | 'FAILED' | 'SKIPPED'; hasPdf: boolean; error: string | null; date: string | null } | null;
export type RefundRow = {
  id: string;
  status: RefundStatus;
  /** Sales return, credit note and refund entry in Zoho Books. */
  zoho: { salesReturn: RefundZohoDoc; creditNote: RefundZohoDoc; refundEntry: RefundZohoDoc };
  amountPaise: number;
  reason: string;
  kitAlreadyPaid: boolean;
  razorpayRefundId: string | null;
  failureReason: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  processedAt: string | null;
  requestedBy: { id: string; name: string; role: Role };
  approvedBy: string | null;
  razorpayPaymentId: string;
  paymentAmountPaise: number;
  stage: StageType;
  bookingId: string;
  publicId: string;
  oemName: string;
  customerName: string;
  dealerName: string;
  selfApproved: boolean;
  canDecide: boolean;
};
export type RefundList = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: { all: number; awaitingMine: number; closed: number; requestedPaise: number; requestedCount: number; processedPaise: number; processedCount: number };
  items: RefundRow[];
};

/* ---------- App config ---------- */

export type AppConfig = { mode: string; razorpayMode: 'mock' | 'test' | 'live'; devTools: boolean };
let configPromise: Promise<AppConfig> | null = null;
/** Cached /auth/config (auth mode, Razorpay mode, dev tools flag). */
export const getConfig = () => (configPromise ??= api<AppConfig>('/auth/config'));

export type BookingDetail = {
  booking: Nullable<Omit<BookingInput, 'dealerId' | 'bookingId' | 'chargerSku'>> & {
    id: string;
    publicId: string;
    oemBookingId: string;
    chargerSku: BookingSku; detailsComplete: boolean; source: 'MANUAL' | 'API'; createdAt: string; updatedAt: string; createdBy: string | null;
    status: BookingStatus; cancelledAt: string | null; cancelReason: string | null; cancelledBy: string | null;
    siteReadiness: SiteReadiness | null; apiClient: string | null };
  dealer: { id: string; name: string; dealerCode: string; state: string | null; gstin: string | null; active: boolean };
  oem: { id: string; publicId: string; name: string; code: string; status: 'DRAFT' | 'ACTIVE' | 'SUSPENDED' };
  stages: StageDetail[];
  timeline: TimelineEvent[];
  /** Step 7b: commissioned charger ID and warranty; null without warranty.view. */
  warranty: import('../components/warranty').BookingWarranty | null;
};

export type CommissioningStatus = 'DRAFT' | 'SUBMITTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type CommissioningCheck = { key: string; label: string; result: 'PASS' | 'WARNING' | 'NOT_MET' | 'INFO'; value?: string | number | null; detail?: string };
export type CommissioningView = {
  kitStatus: StageStatus;
  refundedAfterCommissioning: boolean;
  current: null | {
    id: string;
    status: CommissioningStatus;
    failureReason: string | null;
    reportNumber: string | null;
    hasReport: boolean;
    engineerName: string;
    engineerMobile: string;
    engineerCompany: string | null;
    engineerEmployeeId: string | null;
    /** Typed by the engineer when the booking had no customer details. Address and pincode are masked without customer_pii.view. */
    customerEntered: null | { name: string | null; address: string | null; city: string | null; state: string | null; pincode: string | null; piiHidden?: boolean };
    /** lat, lng and mapsUrl are null (and the address masked) without customer_pii.view. */
    siteLocation: null | { lat: number | null; lng: number | null; mapsUrl: string | null; accuracyM: number | null; capturedAt: string | null; lowAccuracy: boolean; address: string | null; piiHidden?: boolean };
    deviceId: string;
    appVersion: string;
    chargerId: string | null;
    chargerSerial: string | null;
    serialSource: 'BLE' | 'MANUAL' | 'BARCODE' | null;
    model: string | null;
    phase: string | null;
    sku: string | null;
    firmwareVersion: string | null;
    chargeBoxFirmware: string | null;
    readings: {
      voltage: (number | null)[];
      current: (number | null)[];
      chargerState: string | null;
      errorCode: string | null;
      wifiEnabled: boolean | null;
      wifiSsid: string | null;
      networkType: string | null;
      rfidCards: string[];
      neVoltage: number | null;
    };
    warrantyStartDate: string | null;
    gps: { lat: number; lng: number } | null;
    checks: { items: CommissioningCheck[]; warnings: number } | null;
    startedAt: string | null;
    submittedAt: string | null;
    completedAt: string | null;
    photos: { id: string; type: string; capturedAt: string | null; sizeBytes: number }[];
  };
  history: { id: string; status: CommissioningStatus; failureReason: string | null; engineerName: string; createdAt: string }[];
};

/** A payment's Razorpay settlement (Step 6e): SETTLED, LATE (past the expected date) or PENDING. */
export type SettlementStatus = { status: 'SETTLED' | 'LATE' | 'PENDING'; expectedDate: string | null; settlementId: string | null; settledAt: string | null; utr: string | null };
