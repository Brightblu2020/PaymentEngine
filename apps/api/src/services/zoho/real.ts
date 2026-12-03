import {
  ZohoError,
  type ZohoClient,
  type ZohoContact,
  type ZohoContactInput,
  type ZohoDoc,
  type ZohoItem,
  type ZohoLine,
  type ZohoSalesDocInput,
  type ZohoTax,
} from './types.js';

/** Settings the real client needs; secrets stay inside this object and are never logged. */
export type ZohoConfig = {
  mode: 'test' | 'live';
  dc: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  orgId: string;
  /** Per-call timeout (ms). */
  timeoutMs?: number;
  /** Retries for timeouts, 429 and 5xx. */
  maxRetries?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

type Json = Record<string, unknown>;
type CallOpts = { query?: Record<string, string | number | undefined>; body?: Json; pdf?: boolean };

const toRupees = (paise: number) => Math.round(paise) / 100;
const toPaise = (rupees: unknown) => Math.round(Number(rupees ?? 0) * 100);
/** Zoho wants dates as YYYY-MM-DD; ours are IST business dates. */
const ymd = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const REQUEST_ID_HEADERS = ['x-request-id', 'x-zoho-request-id', 'x-zcsrf-request-id'];

/**
 * Zoho Books v3 over HTTPS (India data center by default: accounts.zoho.in, www.zohoapis.in).
 * OAuth refresh-token flow; the access token is cached until shortly before expiry and refreshed once on 401.
 * Timeouts, 429 and 5xx are retried with exponential backoff (Retry-After respected).
 */
export class RealZohoClient implements ZohoClient {
  readonly mode: 'test' | 'live';
  private token: { value: string; expiresAt: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (line: string) => void;
  private readonly apiBase: string;
  private readonly accountsBase: string;

  constructor(private readonly cfg: ZohoConfig) {
    this.mode = cfg.mode;
    this.fetch = cfg.fetchImpl ?? fetch;
    this.sleep = cfg.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = cfg.log ?? ((line) => console.log(line));
    this.apiBase = `https://www.zohoapis.${cfg.dc}/books/v3`;
    this.accountsBase = `https://accounts.zoho.${cfg.dc}`;
  }

  /* ------------------------------------------------------------ transport */

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    // One refresh at a time; parallel callers share it.
    this.refreshing ??= (async () => {
      try {
        const form = new URLSearchParams({ refresh_token: this.cfg.refreshToken, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, grant_type: 'refresh_token' });
        const res = await this.fetch(`${this.accountsBase}/oauth/v2/token`, { method: 'POST', body: form, signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000) });
        const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
        if (!res.ok || !body.access_token) throw new ZohoError(`Zoho sign-in failed: ${body.error ?? `HTTP ${res.status}`}`, res.status || 401, null, null, res.status >= 500);
        this.token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
        return body.access_token;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private async call<T = Json>(method: 'GET' | 'POST' | 'PUT', path: string, opts: CallOpts = {}): Promise<T> {
    const url = new URL(this.apiBase + path);
    url.searchParams.set('organization_id', this.cfg.orgId);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    if (opts.pdf) url.searchParams.set('accept', 'pdf');
    const maxRetries = this.cfg.maxRetries ?? 3;
    let refreshed = false;

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        const token = await this.accessToken();
        res = await this.fetch(url, {
          method,
          headers: { Authorization: `Zoho-oauthtoken ${token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
        });
      } catch (e) {
        if (e instanceof ZohoError && !e.retryable) throw e;
        const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
        if (attempt < maxRetries) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw e instanceof ZohoError ? e : new ZohoError(`Zoho ${method} ${path}: ${timeout ? 'timed out' : 'network error'}`, 0, null, null, true);
      }

      const requestId = REQUEST_ID_HEADERS.map((h) => res.headers.get(h)).find(Boolean) ?? null;
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await this.accessToken(true);
        attempt--; // a token refresh is not a retry
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const after = Number(res.headers.get('retry-after'));
        this.log(`[zoho] ${method} ${path} → ${res.status}, retry ${attempt + 1}/${maxRetries}${requestId ? ` (request ${requestId})` : ''}`);
        await this.sleep(Number.isFinite(after) && after > 0 ? after * 1000 : this.backoff(attempt));
        continue;
      }

      if (opts.pdf && res.ok) return Buffer.from(await res.arrayBuffer()) as T;
      const body = (await res.json().catch(() => ({}))) as Json & { code?: number; message?: string };
      if (!res.ok || (typeof body.code === 'number' && body.code !== 0)) {
        this.log(`[zoho] ${method} ${path} failed: HTTP ${res.status} code ${body.code ?? '-'}${requestId ? ` (request ${requestId})` : ''}`);
        throw new ZohoError(mapMessage(res.status, body.code, body.message, `${method} ${path}`), res.status, body.code ?? null, requestId, res.status === 429 || res.status >= 500);
      }
      return body as T;
    }
  }

  private backoff(attempt: number) {
    return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
  }

  /* ------------------------------------------------------------ mapping */

  private line(l: ZohoLine) {
    return { item_id: l.itemId, description: l.description, quantity: l.quantity, rate: toRupees(l.ratePaise), tax_id: l.taxId, ...(l.hsnOrSac ? { hsn_or_sac: l.hsnOrSac } : {}) };
  }

  private salesDoc(i: ZohoSalesDocInput) {
    return { customer_id: i.customerId, date: ymd(i.date), reference_number: i.referenceNumber, place_of_supply: i.placeOfSupply, is_inclusive_tax: i.isInclusiveTax, line_items: i.lines.map((l) => this.line(l)), ...(i.notes ? { notes: i.notes } : {}) };
  }

  private contactBody(c: ZohoContactInput) {
    return {
      contact_name: c.name,
      company_name: c.name,
      contact_type: 'customer',
      gst_treatment: 'business_gst',
      gst_no: c.gstin,
      place_of_contact: c.placeOfSupply,
      ...(c.billingAddress ? { billing_address: { ...c.billingAddress, country: 'India' } } : {}),
      contact_persons: c.emails.map((email, i) => ({ email, is_primary_contact: i === 0 })),
    };
  }

  /* ------------------------------------------------------------ API */

  async getOrganization() {
    const r = await this.call<{ organizations?: Json[] }>('GET', '/organizations');
    const o = (r.organizations ?? []).find((x) => String(x.organization_id) === this.cfg.orgId);
    if (!o) throw new ZohoError(`Organization ${this.cfg.orgId} is not available to this Zoho login`, 404, null, null, false);
    return { id: String(o.organization_id), name: String(o.name ?? ''), gstin: (o.gst_no as string) || null, currency: String(o.currency_code ?? '') };
  }

  async findContactByGstin(gstin: string) {
    const r = await this.call<{ contacts?: Json[] }>('GET', '/contacts', { query: { search_text: gstin, contact_type: 'customer' } });
    const c = (r.contacts ?? []).find((x) => String(x.gst_no ?? '').toUpperCase() === gstin.toUpperCase());
    return c ? contact(c) : null;
  }
  async createContact(input: ZohoContactInput) {
    return contact((await this.call<{ contact: Json }>('POST', '/contacts', { body: this.contactBody(input) })).contact);
  }
  async updateContact(id: string, input: ZohoContactInput) {
    return contact((await this.call<{ contact: Json }>('PUT', `/contacts/${enc(id)}`, { body: this.contactBody(input) })).contact);
  }

  async listItems() {
    const out: ZohoItem[] = [];
    for (let page = 1; page <= 20; page++) {
      const r = await this.call<{ items?: Json[]; page_context?: { has_more_page?: boolean } }>('GET', '/items', { query: { page, per_page: 200 } });
      out.push(...(r.items ?? []).map(item));
      if (!r.page_context?.has_more_page) break;
    }
    return out;
  }
  async getItem(id: string) {
    return item((await this.call<{ item: Json }>('GET', `/items/${enc(id)}`)).item);
  }
  async listTaxes() {
    const r = await this.call<{ taxes?: Json[] }>('GET', '/settings/taxes');
    return (r.taxes ?? []).map(
      (t): ZohoTax => ({ id: String(t.tax_id), name: String(t.tax_name ?? ''), percentage: Number(t.tax_percentage ?? 0), type: String(t.tax_specific_type ?? t.tax_type ?? ''), isGroup: t.tax_type === 'tax_group' }),
    );
  }

  async listBankAccounts() {
    const r = await this.call<{ bankaccounts?: Json[] }>('GET', '/bankaccounts');
    return (r.bankaccounts ?? []).map((a) => ({ id: String(a.account_id), name: String(a.account_name ?? ''), type: String(a.account_type ?? ''), active: a.is_active !== false }));
  }

  async createEstimate(input: ZohoSalesDocInput & { expiryDate?: Date | null }) {
    const body = { ...this.salesDoc(input), ...(input.expiryDate ? { expiry_date: ymd(input.expiryDate) } : {}) };
    return doc((await this.call<{ estimate: Json }>('POST', '/estimates', { body })).estimate, 'estimate');
  }
  async getEstimate(id: string) {
    return doc((await this.call<{ estimate: Json }>('GET', `/estimates/${enc(id)}`)).estimate, 'estimate');
  }
  async findEstimateByReference(ref: string) {
    const r = await this.call<{ estimates?: Json[] }>('GET', '/estimates', { query: { reference_number: ref } });
    const e = (r.estimates ?? []).find((x) => x.reference_number === ref);
    return e ? doc(e, 'estimate') : null;
  }
  async markEstimate(id: string, status: 'sent' | 'declined' | 'accepted') {
    await this.call('POST', `/estimates/${enc(id)}/status/${status}`);
  }
  async getEstimatePdf(id: string) {
    return this.call<Buffer>('GET', `/estimates/${enc(id)}`, { pdf: true });
  }

  async createInvoiceFromEstimate(input: ZohoSalesDocInput & { estimateId?: string | null }) {
    // The estimate link is kept in our zoho_documents (parent); Step 6c verifies Zoho's own conversion with the test org.
    return doc((await this.call<{ invoice: Json }>('POST', '/invoices', { body: this.salesDoc(input) })).invoice, 'invoice');
  }
  async getInvoice(id: string) {
    return doc((await this.call<{ invoice: Json }>('GET', `/invoices/${enc(id)}`)).invoice, 'invoice');
  }
  async findInvoiceByReference(ref: string) {
    const r = await this.call<{ invoices?: Json[] }>('GET', '/invoices', { query: { reference_number: ref } });
    const i = (r.invoices ?? []).find((x) => x.reference_number === ref);
    return i ? doc(i, 'invoice') : null;
  }
  async getInvoicePdf(id: string) {
    return this.call<Buffer>('GET', `/invoices/${enc(id)}`, { pdf: true });
  }

  async createCustomerPayment(input: Parameters<ZohoClient['createCustomerPayment']>[0]) {
    const body = {
      customer_id: input.customerId,
      payment_mode: input.paymentMode,
      amount: toRupees(input.amountPaise),
      date: ymd(input.date),
      reference_number: input.referenceNumber,
      ...(input.description ? { description: input.description } : {}),
      ...(input.accountId ? { account_id: input.accountId } : {}),
      invoices: [{ invoice_id: input.invoiceId, amount_applied: toRupees(input.amountPaise) }],
    };
    return doc((await this.call<{ payment: Json }>('POST', '/customerpayments', { body })).payment, 'payment');
  }
  async findCustomerPayment(ref: string, invoiceId: string) {
    const r = await this.call<{ customerpayments?: Json[] }>('GET', '/customerpayments', { query: { reference_number: ref } });
    for (const p of (r.customerpayments ?? []).filter((x) => x.reference_number === ref)) {
      const full = (await this.call<{ payment: Json }>('GET', `/customerpayments/${enc(String(p.payment_id))}`)).payment;
      if (((full.invoices as Json[] | undefined) ?? []).some((i) => String(i.invoice_id) === invoiceId)) return doc(full, 'payment');
    }
    return null;
  }

  async createSalesReturn(input: Parameters<ZohoClient['createSalesReturn']>[0]) {
    const body = { date: ymd(input.date), reference_number: input.referenceNumber, invoice_id: input.invoiceId, line_items: input.lines.map((l) => this.line(l)) };
    return doc((await this.call<{ salesreturn: Json }>('POST', '/salesreturns', { body })).salesreturn, 'salesreturn');
  }
  async createCreditNoteForInvoice(input: ZohoSalesDocInput & { invoiceId: string }) {
    const body = { ...this.salesDoc(input), invoice_id: input.invoiceId };
    return doc((await this.call<{ creditnote: Json }>('POST', '/creditnotes', { body })).creditnote, 'creditnote');
  }
  async refundCreditNote(id: string, input: Parameters<ZohoClient['refundCreditNote']>[1]) {
    const body = { date: ymd(input.date), refund_mode: input.paymentMode, amount: toRupees(input.amountPaise), reference_number: input.referenceNumber, ...(input.accountId ? { from_account_id: input.accountId } : {}) };
    return doc((await this.call<{ creditnote_refund: Json }>('POST', `/creditnotes/${enc(id)}/refunds`, { body })).creditnote_refund, 'creditnote_refund');
  }
  async getCreditNotePdf(id: string) {
    return this.call<Buffer>('GET', `/creditnotes/${enc(id)}`, { pdf: true });
  }

  async findSalesReturnByReference(ref: string) {
    const r = await this.call<{ salesreturns?: Json[] }>('GET', '/salesreturns', { query: { reference_number: ref } });
    const x = (r.salesreturns ?? []).find((d) => d.reference_number === ref);
    return x ? doc(x, 'salesreturn') : null;
  }
  async findCreditNoteByReference(ref: string) {
    const r = await this.call<{ creditnotes?: Json[] }>('GET', '/creditnotes', { query: { reference_number: ref } });
    const x = (r.creditnotes ?? []).find((d) => d.reference_number === ref);
    return x ? doc(x, 'creditnote') : null;
  }
  async createExpense(input: Parameters<ZohoClient['createExpense']>[0]) {
    const body = { account_id: input.accountId, paid_through_account_id: input.paidThroughAccountId, date: ymd(input.date), amount: toRupees(input.amountPaise), reference_number: input.referenceNumber, description: input.description };
    return doc((await this.call<{ expense: Json }>('POST', '/expenses', { body })).expense, 'expense');
  }
  async findExpenseByReference(ref: string) {
    const r = await this.call<{ expenses?: Json[] }>('GET', '/expenses', { query: { reference_number: ref } });
    const x = (r.expenses ?? []).find((d) => d.reference_number === ref);
    return x ? doc(x, 'expense') : null;
  }
  async findCreditNoteRefund(creditNoteId: string, ref: string) {
    const r = await this.call<{ creditnote_refunds?: Json[] }>('GET', `/creditnotes/${enc(creditNoteId)}/refunds`);
    const x = (r.creditnote_refunds ?? []).find((d) => d.reference_number === ref);
    return x ? doc(x, 'creditnote_refund') : null;
  }
}

const enc = encodeURIComponent;

function contact(c: Json): ZohoContact {
  return { id: String(c.contact_id), name: String(c.contact_name ?? ''), gstin: (c.gst_no as string) || null, raw: c };
}

function item(i: Json): ZohoItem {
  return { id: String(i.item_id), name: String(i.name ?? ''), ratePaise: toPaise(i.rate), hsnOrSac: (i.hsn_or_sac as string) || null, taxId: (i.tax_id as string) || null, description: (i.description as string) || null, status: String(i.status ?? 'active') };
}

/** Zoho names each document's id/number fields after its entity (estimate_id, invoice_number, …). */
function doc(d: Json, entity: 'estimate' | 'invoice' | 'payment' | 'salesreturn' | 'creditnote' | 'creditnote_refund' | 'expense'): ZohoDoc {
  const total = d.total ?? d.amount;
  return {
    id: String(d[`${entity}_id`] ?? ''),
    number: String(d[`${entity}_number`] ?? ''),
    status: String(d.status ?? ''),
    date: String(d.date ?? ''),
    referenceNumber: (d.reference_number as string) || null,
    totalPaise: toPaise(total),
    subTotalPaise: toPaise(d.sub_total ?? total),
    taxTotalPaise: toPaise(d.tax_total ?? 0),
    raw: d,
  };
}

/** Short, readable messages for the Zoho errors we expect; anything else keeps Zoho's own text. */
function mapMessage(status: number, code: number | undefined, message: string | undefined, what: string) {
  if (status === 401 || code === 57) return `Zoho rejected the login (${what}). Check the refresh token and its scopes.`;
  if (status === 429) return `Zoho rate limit reached (${what}). Try again in a minute.`;
  if (code === 1002 || status === 404) return `Zoho: record not found (${what})`;
  if (status >= 500) return `Zoho is not responding (${what}, HTTP ${status})`;
  return `Zoho: ${message ?? `HTTP ${status}`} (${what}${code ? `, code ${code}` : ''})`;
}
