import Razorpay from 'razorpay';
import type { GatewayPayment, GatewayRefund, GatewaySettlement, RazorpayClient } from './types.js';

const QR_LIFETIME_DAYS = 44;

/** Narrow view of the SDK methods we use, so SDK type changes stay contained here. */
type Sdk = {
  paymentLink: {
    create(body: object): Promise<{ id: string; short_url: string }>;
    cancel(id: string): Promise<unknown>;
    fetch(id: string): Promise<{ status: string; payments?: { payment_id: string; status: string }[] | null }>;
  };
  qrCode: {
    create(body: object): Promise<{ id: string; image_url: string; close_by?: number | null }>;
    close(id: string): Promise<unknown>;
    fetch(id: string): Promise<{ status: string; close_reason?: string | null }>;
    fetchAllPayments(id: string, query?: object): Promise<{ items: GatewayPayment[] }>;
  };
  payments: {
    refund(paymentId: string, body: object): Promise<{ id: string; status: string }>;
    fetch(id: string): Promise<GatewayPayment>;
    all(query: object): Promise<{ items: GatewayPayment[] }>;
  };
  refunds: { all(query: object): Promise<{ items: GatewayRefund[] }> };
  settlements: {
    all(query: object): Promise<{ items: GatewaySettlement[] }>;
    reports(query: object): Promise<{ items: { entity_id: string; type: string; settlement_id: string | null }[] }>;
  };
};

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

/** Pages through a Razorpay list endpoint (max 100 per call). */
async function all<T>(fetchPage: (q: { count: number; skip: number }) => Promise<{ items: T[] }>, max = 5000): Promise<T[]> {
  const out: T[] = [];
  for (let skip = 0; skip < max; skip += 100) {
    const page = await fetchPage({ count: 100, skip });
    out.push(...(page.items ?? []));
    if ((page.items ?? []).length < 100) break;
  }
  return out;
}

/** Talks to the real Razorpay API (test or live keys). */
export class RealRazorpayClient implements RazorpayClient {
  private sdk: Sdk;

  constructor(
    readonly mode: 'test' | 'live',
    keyId: string,
    keySecret: string,
  ) {
    this.sdk = new Razorpay({ key_id: keyId, key_secret: keySecret }) as unknown as Sdk;
  }

  async createPaymentLink(input: Parameters<RazorpayClient['createPaymentLink']>[0]) {
    const r = await this.sdk.paymentLink.create({
      amount: input.amountPaise,
      currency: 'INR',
      accept_partial: false,
      reference_id: input.referenceId,
      description: input.description,
      customer: input.customer,
      // We send our own emails; Razorpay must not notify. No expire_by: links stay open.
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: input.notes,
    });
    return { id: r.id, shortUrl: r.short_url };
  }

  async cancelPaymentLink(id: string) {
    await this.sdk.paymentLink.cancel(id);
  }

  async createUpiQr(input: Parameters<RazorpayClient['createUpiQr']>[0]) {
    const r = await this.sdk.qrCode.create({
      type: 'upi_qr',
      name: input.name.slice(0, 40),
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: input.amountPaise,
      description: input.description,
      // Without close_by Razorpay closes test QRs within hours. Ask for the longest life we use
      // (44 days, inside Razorpay's limit); when it closes unpaid, the poller/webhook re-issues it.
      close_by: Math.floor(Date.now() / 1000) + QR_LIFETIME_DAYS * 24 * 60 * 60,
      notes: input.notes,
    });
    const res = await fetch(r.image_url);
    if (!res.ok) throw new Error(`Could not download QR image (${res.status})`);
    return { id: r.id, image: Buffer.from(await res.arrayBuffer()), closeBy: r.close_by ? new Date(r.close_by * 1000) : null };
  }

  async closeQr(id: string) {
    await this.sdk.qrCode.close(id);
  }

  async fetchLink(id: string) {
    const link = await this.sdk.paymentLink.fetch(id);
    // The link only lists payment IDs; fetch each for amount, method, fee and time.
    const payments = await Promise.all((link.payments ?? []).map((p) => this.sdk.payments.fetch(p.payment_id)));
    return { status: link.status, payments };
  }

  async fetchQr(id: string) {
    const [qr, list] = await Promise.all([this.sdk.qrCode.fetch(id), this.sdk.qrCode.fetchAllPayments(id, { count: 100 })]);
    return { status: qr.status, closeReason: qr.close_reason ?? null, payments: list.items ?? [] };
  }

  async listPayments(from: Date, to: Date) {
    return all((q) => this.sdk.payments.all({ ...q, from: unix(from), to: unix(to) }));
  }

  async listRefunds(from: Date, to: Date) {
    return all((q) => this.sdk.refunds.all({ ...q, from: unix(from), to: unix(to) }));
  }

  async listSettlements(from: Date, to: Date) {
    const settlements = await all((q) => this.sdk.settlements.all({ ...q, from: unix(from), to: unix(to) }));
    // The settlement recon report maps each payment to its settlement, one day at a time.
    const paymentSettlement: Record<string, string> = {};
    for (let d = new Date(from); d < to; d = new Date(d.getTime() + 86_400_000)) {
      const items = await all((q) => this.sdk.settlements.reports({ ...q, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }));
      for (const it of items) if (it.type === 'payment' && it.settlement_id) paymentSettlement[it.entity_id] = it.settlement_id;
    }
    return { settlements, paymentSettlement };
  }

  async createRefund(input: Parameters<RazorpayClient['createRefund']>[0]) {
    const r = await this.sdk.payments.refund(input.paymentId, { amount: input.amountPaise, speed: 'normal', notes: input.notes });
    return { id: r.id, status: r.status };
  }
}
