import { randomUUID } from 'node:crypto';
import type { ZohoClient, ZohoContact, ZohoContactInput, ZohoDoc, ZohoItem, ZohoLine, ZohoSalesDocInput, ZohoTax } from './types.js';

/** Fixed mock master data, so Settings can map items and taxes without a Zoho org. */
export const MOCK_ZOHO_ITEMS: ZohoItem[] = [
  { id: 'mock-item-survey', name: 'Site survey', ratePaise: 0, hsnOrSac: '998739', taxId: 'mock-tax-gst18', description: 'EV charger site survey', status: 'active' },
  { id: 'mock-item-kit', name: 'Installation kit', ratePaise: 0, hsnOrSac: '85044090', taxId: 'mock-tax-gst18', description: 'EV charger installation kit', status: 'active' },
];
export const MOCK_ZOHO_TAXES: ZohoTax[] = [
  { id: 'mock-tax-gst18', name: 'GST18 (CGST 9% + SGST 9%)', percentage: 18, type: 'intra', isGroup: true },
  { id: 'mock-tax-igst18', name: 'IGST18', percentage: 18, type: 'igst', isGroup: false },
];

type Kind = 'estimate' | 'invoice' | 'payment' | 'salesreturn' | 'creditnote' | 'creditnote_refund' | 'expense';
const PREFIX: Record<Kind, string> = { estimate: 'QT', invoice: 'INV', payment: 'PAY', salesreturn: 'SR', creditnote: 'CN', creditnote_refund: 'CNR', expense: 'EXP' };

const ymd = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Totals the way Zoho does them: per line, tax rounded to the paisa. */
function totals(lines: ZohoLine[], inclusive: boolean) {
  let sub = 0;
  let tax = 0;
  for (const l of lines) {
    const pct = MOCK_ZOHO_TAXES.find((t) => t.id === l.taxId)?.percentage ?? 18;
    const gross = l.ratePaise * l.quantity;
    const taxable = inclusive ? Math.round((gross * 100) / (100 + pct)) : gross;
    sub += taxable;
    tax += inclusive ? gross - taxable : Math.round((gross * pct) / 100);
  }
  return { subTotalPaise: sub, taxTotalPaise: tax, totalPaise: sub + tax };
}

/** A small valid PDF so downloads and attachments work in mock mode. */
export function mockPdf(title: string): Buffer {
  const text = title.replace(/[()\\]/g, '');
  const stream = `BT /F1 14 Tf 72 760 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * In-memory Zoho Books (ZOHO_MODE=mock). Behaves like Zoho for our flows: auto-numbering per document
 * type, lookups by reference number, totals computed per line. State lives only in this process; the app
 * keeps the IDs and numbers it was given in its own tables.
 */
export class MockZohoClient implements ZohoClient {
  readonly mode = 'mock' as const;
  private seq: Record<Kind, number> = { estimate: 0, invoice: 0, payment: 0, salesreturn: 0, creditnote: 0, creditnote_refund: 0, expense: 0 };
  private docs = new Map<string, ZohoDoc & { kind: Kind; invoiceId?: string }>();
  private contacts = new Map<string, ZohoContact>();

  private make(kind: Kind, t: { subTotalPaise: number; taxTotalPaise: number; totalPaise: number }, date: Date, ref: string | null, status: string, extra: { invoiceId?: string } = {}) {
    const n = ++this.seq[kind];
    const d = { id: `mock-${kind}-${n}`, number: `${PREFIX[kind]}-${String(n).padStart(5, '0')}`, status, date: ymd(date), referenceNumber: ref, ...t, raw: { mock: true }, kind, ...extra };
    this.docs.set(d.id, d);
    return d;
  }
  private get(id: string, kind: Kind) {
    const d = this.docs.get(id);
    if (!d || d.kind !== kind) throw new Error(`Mock Zoho: ${kind} ${id} not found`);
    return d;
  }
  private byRef(ref: string, kind: Kind) {
    return [...this.docs.values()].find((d) => d.kind === kind && d.referenceNumber === ref) ?? null;
  }

  async getOrganization() {
    return { id: 'mock-org', name: 'BRIGHTBLU (mock Zoho)', gstin: null, currency: 'INR' };
  }

  async findContactByGstin(gstin: string) {
    return [...this.contacts.values()].find((c) => c.gstin?.toUpperCase() === gstin.toUpperCase()) ?? null;
  }
  async createContact(input: ZohoContactInput) {
    const c = { id: `mock-contact-${randomUUID().slice(0, 8)}`, name: input.name, gstin: input.gstin, raw: { mock: true } };
    this.contacts.set(c.id, c);
    return c;
  }
  async updateContact(id: string, input: ZohoContactInput) {
    const c = { id, name: input.name, gstin: input.gstin, raw: { mock: true } };
    this.contacts.set(id, c);
    return c;
  }

  async listItems() {
    return MOCK_ZOHO_ITEMS;
  }
  async getItem(id: string) {
    const i = MOCK_ZOHO_ITEMS.find((x) => x.id === id);
    if (!i) throw new Error(`Mock Zoho: item ${id} not found`);
    return i;
  }
  async listTaxes() {
    return MOCK_ZOHO_TAXES;
  }

  async listBankAccounts() {
    return [
      { id: 'mock-account-clearing', name: 'Razorpay Clearing', type: 'payment_clearing', active: true },
      { id: 'mock-account-cash', name: 'Undeposited Funds', type: 'cash', active: true },
    ];
  }

  async createEstimate(input: ZohoSalesDocInput) {
    return this.make('estimate', totals(input.lines, input.isInclusiveTax), input.date, input.referenceNumber, 'draft');
  }
  async getEstimate(id: string) {
    return this.get(id, 'estimate');
  }
  async findEstimateByReference(ref: string) {
    return this.byRef(ref, 'estimate');
  }
  async markEstimate(id: string, status: 'sent' | 'declined' | 'accepted') {
    this.get(id, 'estimate').status = status;
  }
  async getEstimatePdf(id: string) {
    return mockPdf(`Quote ${this.get(id, 'estimate').number} (mock Zoho)`);
  }

  async createInvoiceFromEstimate(input: ZohoSalesDocInput & { estimateId?: string | null }) {
    const inv = this.make('invoice', totals(input.lines, input.isInclusiveTax), input.date, input.referenceNumber, 'sent');
    const est = input.estimateId ? this.docs.get(input.estimateId) : undefined;
    if (est) est.status = 'invoiced';
    return inv;
  }
  async getInvoice(id: string) {
    return this.get(id, 'invoice');
  }
  async findInvoiceByReference(ref: string) {
    return this.byRef(ref, 'invoice');
  }
  async getInvoicePdf(id: string) {
    return mockPdf(`Tax invoice ${this.get(id, 'invoice').number} (mock Zoho)`);
  }

  async createCustomerPayment(input: Parameters<ZohoClient['createCustomerPayment']>[0]) {
    const inv = this.get(input.invoiceId, 'invoice');
    inv.status = 'paid';
    const a = input.amountPaise;
    return this.make('payment', { subTotalPaise: a, taxTotalPaise: 0, totalPaise: a }, input.date, input.referenceNumber, 'paid', { invoiceId: input.invoiceId });
  }
  async findCustomerPayment(ref: string, invoiceId: string) {
    return [...this.docs.values()].find((d) => d.kind === 'payment' && d.referenceNumber === ref && d.invoiceId === invoiceId) ?? null;
  }

  async createSalesReturn(input: Parameters<ZohoClient['createSalesReturn']>[0]) {
    return this.make('salesreturn', totals(input.lines, true), input.date, input.referenceNumber, 'open', { invoiceId: input.invoiceId });
  }
  async createCreditNoteForInvoice(input: ZohoSalesDocInput & { invoiceId: string }) {
    return this.make('creditnote', totals(input.lines, input.isInclusiveTax), input.date, input.referenceNumber, 'open', { invoiceId: input.invoiceId });
  }
  async refundCreditNote(id: string, input: Parameters<ZohoClient['refundCreditNote']>[1]) {
    this.get(id, 'creditnote').status = 'closed';
    const a = input.amountPaise;
    // invoiceId holds the credit note's id here, for findCreditNoteRefund.
    return this.make('creditnote_refund', { subTotalPaise: a, taxTotalPaise: 0, totalPaise: a }, input.date, input.referenceNumber, 'refunded', { invoiceId: id });
  }
  async getCreditNotePdf(id: string) {
    return mockPdf(`Credit note ${this.get(id, 'creditnote').number} (mock Zoho)`);
  }

  async findSalesReturnByReference(ref: string) {
    return this.byRef(ref, 'salesreturn');
  }
  async findCreditNoteByReference(ref: string) {
    return this.byRef(ref, 'creditnote');
  }
  async createExpense(input: Parameters<ZohoClient['createExpense']>[0]) {
    const a = input.amountPaise;
    return this.make('expense', { subTotalPaise: a, taxTotalPaise: 0, totalPaise: a }, input.date, input.referenceNumber, 'recorded');
  }
  async findExpenseByReference(ref: string) {
    return this.byRef(ref, 'expense');
  }
  async findCreditNoteRefund(creditNoteId: string, ref: string) {
    return [...this.docs.values()].find((d) => d.kind === 'creditnote_refund' && d.referenceNumber === ref && d.invoiceId === creditNoteId) ?? null;
  }
}
