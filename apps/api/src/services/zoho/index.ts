/** Data Zoho needs to create a B2B tax invoice for one paid stage. */
export type ZohoInvoiceInput = {
  invoiceNumber: string;
  date: Date;
  /** The booking's OEM; invoice series and line text name it. */
  oem: { name: string; code: string; invoiceClientCode: string };
  dealer: { name: string; gstin: string | null; state: string | null; emails: string[] };
  lineDescription: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  /**
   * The customer payment to record against this invoice (Step 5i). A bulk payment covers several invoices,
   * so the amount is this invoice's allocation, not the whole Razorpay payment.
   */
  payment: { razorpayPaymentId: string; amountPaise: number; date: Date };
};

/**
 * Zoho Books adapter (Step 4 is parked until credentials arrive).
 * The live client will: create the invoice with auto-numbering off, return its ID, and give us
 * the PDF; create credit notes for refunds.
 */
export interface ZohoClient {
  readonly mode: 'mock' | 'live';
  /** Returns Zoho's invoice ID, or null when nothing is created (mock). */
  createInvoice(input: ZohoInvoiceInput): Promise<{ zohoInvoiceId: string | null }>;
  /** Zoho's PDF for an invoice, or null so the caller uses the local placeholder PDF. */
  fetchInvoicePdf(zohoInvoiceId: string | null): Promise<Buffer | null>;
  createCreditNote(input: { invoiceNumber: string; zohoInvoiceId: string | null; amountPaise: number; reason: string }): Promise<{ zohoCreditNoteId: string | null }>;
}

/** Keeps everything local: no Zoho IDs, placeholder PDF, no credit notes. */
export class MockZohoClient implements ZohoClient {
  readonly mode = 'mock' as const;
  async createInvoice() {
    return { zohoInvoiceId: null };
  }
  async fetchInvoicePdf() {
    return null;
  }
  async createCreditNote() {
    return { zohoCreditNoteId: null };
  }
}

// TODO(Step 4, Zoho): add LiveZohoClient (OAuth refresh token -> access token, https://www.zohoapis.<ZOHO_DC>/books/v3, organization_id = ZOHO_ORG_ID) and pick it when ZOHO_MODE=live.
let client: ZohoClient = new MockZohoClient();
export const zoho = () => client;
export const setZohoClient = (c: ZohoClient) => {
  client = c;
};
