/**
 * Zoho Books adapter types (Step 6a). Amounts cross this boundary in paise; the real client converts to
 * rupees for Zoho and back. Zoho's own names are kept where they help (estimate = our "quote").
 */

export type ZohoMode = 'mock' | 'test' | 'live';

/** A line on an estimate, invoice or credit note. `rate` is per unit, in paise. */
export type ZohoLine = {
  itemId: string;
  description: string;
  quantity: number;
  ratePaise: number;
  /** Zoho tax or tax group ID (CGST+SGST group, or IGST). */
  taxId: string;
  hsnOrSac?: string;
};

/** Common fields of a sales document we create (estimate, invoice, credit note). */
export type ZohoSalesDocInput = {
  customerId: string;
  date: Date;
  referenceNumber: string;
  /** Two-letter GST state code of the place of supply, e.g. "MH". */
  placeOfSupply: string;
  /** true = the rate already includes GST (our INCLUSIVE mode). */
  isInclusiveTax: boolean;
  lines: ZohoLine[];
  notes?: string;
};

/** What Zoho returns for any document; totals converted to paise. */
export type ZohoDoc = {
  id: string;
  number: string;
  status: string;
  date: string;
  referenceNumber: string | null;
  totalPaise: number;
  subTotalPaise: number;
  taxTotalPaise: number;
  raw: unknown;
};

export type ZohoContactInput = {
  name: string;
  gstin: string;
  placeOfSupply: string;
  billingAddress?: { address?: string; city?: string; state?: string; zip?: string };
  emails: string[];
};
export type ZohoContact = { id: string; name: string; gstin: string | null; raw: unknown };
export type ZohoItem = { id: string; name: string; ratePaise: number; hsnOrSac: string | null; taxId: string | null; description: string | null; status: string };
export type ZohoTax = { id: string; name: string; percentage: number; type: string; isGroup: boolean };
export type ZohoOrganization = { id: string; name: string; gstin: string | null; currency: string };

/** Data the legacy (Step 4 placeholder) invoice flow passes. Replaced in Step 6c. */
export type ZohoInvoiceInput = {
  invoiceNumber: string;
  date: Date;
  oem: { name: string; code: string; invoiceClientCode: string };
  dealer: { name: string; gstin: string | null; state: string | null; emails: string[] };
  lineDescription: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  payment: { razorpayPaymentId: string; amountPaise: number; date: Date };
};

export interface ZohoClient {
  readonly mode: ZohoMode;

  getOrganization(): Promise<ZohoOrganization>;

  // Contacts (dealers)
  findContactByGstin(gstin: string): Promise<ZohoContact | null>;
  createContact(input: ZohoContactInput): Promise<ZohoContact>;
  updateContact(id: string, input: ZohoContactInput): Promise<ZohoContact>;

  // Items and taxes (Settings)
  listItems(): Promise<ZohoItem[]>;
  getItem(id: string): Promise<ZohoItem>;
  listTaxes(): Promise<ZohoTax[]>;

  // Estimates (our quotes)
  createEstimate(input: ZohoSalesDocInput & { expiryDate?: Date | null }): Promise<ZohoDoc>;
  getEstimate(id: string): Promise<ZohoDoc>;
  findEstimateByReference(ref: string): Promise<ZohoDoc | null>;
  markEstimate(id: string, status: 'sent' | 'declined' | 'accepted'): Promise<void>;
  getEstimatePdf(id: string): Promise<Buffer>;

  // Tax invoices
  createInvoiceFromEstimate(input: ZohoSalesDocInput & { estimateId: string }): Promise<ZohoDoc>;
  getInvoice(id: string): Promise<ZohoDoc>;
  findInvoiceByReference(ref: string): Promise<ZohoDoc | null>;
  getInvoicePdf(id: string): Promise<Buffer>;

  // Customer payments (one per invoice)
  createCustomerPayment(input: { customerId: string; invoiceId: string; amountPaise: number; date: Date; paymentMode: string; accountId?: string | null; referenceNumber: string; description?: string }): Promise<ZohoDoc>;
  findCustomerPayment(ref: string, invoiceId: string): Promise<ZohoDoc | null>;

  // Refund side
  createSalesReturn(input: { invoiceId: string; date: Date; referenceNumber: string; lines: ZohoLine[] }): Promise<ZohoDoc>;
  createCreditNoteForInvoice(input: ZohoSalesDocInput & { invoiceId: string }): Promise<ZohoDoc>;
  refundCreditNote(id: string, input: { amountPaise: number; date: Date; paymentMode: string; accountId?: string | null; referenceNumber: string }): Promise<ZohoDoc>;
  getCreditNotePdf(id: string): Promise<Buffer>;

  /** @deprecated Step 4 placeholder flow, removed in Step 6c. */
  createInvoice(input: ZohoInvoiceInput): Promise<{ zohoInvoiceId: string | null }>;
  /** @deprecated Step 4 placeholder flow, removed in Step 6c. */
  fetchInvoicePdf(zohoInvoiceId: string | null): Promise<Buffer | null>;
  /** @deprecated Step 4 placeholder flow, removed in Step 6d. */
  createCreditNote(input: { invoiceNumber: string; zohoInvoiceId: string | null; amountPaise: number; reason: string }): Promise<{ zohoCreditNoteId: string | null }>;
}

/** A Zoho call that failed after retries, mapped to something readable. Never contains tokens. */
export class ZohoError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly zohoCode: number | null,
    readonly requestId: string | null,
    /** true when a later retry may succeed (timeouts, 429, 5xx). */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ZohoError';
  }
}
