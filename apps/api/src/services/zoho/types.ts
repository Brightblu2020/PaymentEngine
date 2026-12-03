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
/** A Zoho bank, cash or payment-clearing account (deposit account for Razorpay money). */
export type ZohoAccount = { id: string; name: string; type: string; active: boolean };
export type ZohoOrganization = { id: string; name: string; gstin: string | null; currency: string };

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
  /** Bank, cash and payment-clearing accounts: where Razorpay payments go and refunds come from. */
  listBankAccounts(): Promise<ZohoAccount[]>;

  // Estimates (our quotes)
  createEstimate(input: ZohoSalesDocInput & { expiryDate?: Date | null }): Promise<ZohoDoc>;
  getEstimate(id: string): Promise<ZohoDoc>;
  findEstimateByReference(ref: string): Promise<ZohoDoc | null>;
  markEstimate(id: string, status: 'sent' | 'declined' | 'accepted'): Promise<void>;
  getEstimatePdf(id: string): Promise<Buffer>;

  // Tax invoices
  /** Tax invoice with the quote's lines; estimateId is null for a request sent before quotes (Step 6c fallback). */
  createInvoiceFromEstimate(input: ZohoSalesDocInput & { estimateId?: string | null }): Promise<ZohoDoc>;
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
  /** Lookups by our reference number, so a retried refund step never creates a second document. */
  findSalesReturnByReference(ref: string): Promise<ZohoDoc | null>;
  findCreditNoteByReference(ref: string): Promise<ZohoDoc | null>;
  findCreditNoteRefund(creditNoteId: string, ref: string): Promise<ZohoDoc | null>;

  // Razorpay fees per settlement (Step 6e, only when "Post Razorpay fees to Zoho" is on)
  createExpense(input: { accountId: string; paidThroughAccountId: string; date: Date; amountPaise: number; referenceNumber: string; description: string }): Promise<ZohoDoc>;
  findExpenseByReference(ref: string): Promise<ZohoDoc | null>;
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
