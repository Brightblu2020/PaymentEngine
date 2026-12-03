import Razorpay from 'razorpay';
import type { GatewayPayment, GatewayRefund, GatewaySettlement, GatewaySettlementItem, RazorpayClient } from './types.js';

/** Narrow view of the SDK methods we use, so SDK type changes stay contained here. */
type Sdk = {
  paymentLink: {
    create(body: object): Promise<{ id: string; short_url: string }>;
    cancel(id: string): Promise<unknown>;
    fetch(id: string): Promise<{ status: string; payments?: { payment_id: string; status: string }[] | null }>;
  };
  orders: {
    create(body: object): Promise<{ id: string }>;
    fetchPayments(orderId: string): Promise<{ items: GatewayPayment[] }>;
  };
  payments: {
    refund(paymentId: string, body: object): Promise<{ id: string; status: string }>;
    fetch(id: string): Promise<GatewayPayment>;
    all(query: object): Promise<{ items: GatewayPayment[] }>;
  };
  refunds: { all(query: object): Promise<{ items: GatewayRefund[] }> };
  settlements: {
    all(query: object): Promise<{ items: GatewaySettlement[] }>;
    reports(query: object): Promise<{ items: { entity_id: string; type: string; settlement_id: string | null; credit?: number; debit?: number; amount?: number; fee?: number; tax?: number }[] }>;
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

  async createOrder(input: Parameters<RazorpayClient['createOrder']>[0]) {
    const r = await this.sdk.orders.create({ amount: input.amountPaise, currency: 'INR', receipt: input.receipt, notes: input.notes });
    return { id: r.id };
  }

  async fetchOrderPayments(orderId: string) {
    return (await this.sdk.orders.fetchPayments(orderId)).items ?? [];
  }

  async cancelPaymentLink(id: string) {
    await this.sdk.paymentLink.cancel(id);
  }

  async fetchLink(id: string) {
    const link = await this.sdk.paymentLink.fetch(id);
    // The link only lists payment IDs; fetch each for amount, method, fee and time.
    const payments = await Promise.all((link.payments ?? []).map((p) => this.sdk.payments.fetch(p.payment_id)));
    return { status: link.status, payments };
  }

  async listPayments(from: Date, to: Date) {
    return all((q) => this.sdk.payments.all({ ...q, from: unix(from), to: unix(to) }));
  }

  async listRefunds(from: Date, to: Date) {
    return all((q) => this.sdk.refunds.all({ ...q, from: unix(from), to: unix(to) }));
  }

  async listSettlements(from: Date, to: Date) {
    const settlements = await all((q) => this.sdk.settlements.all({ ...q, from: unix(from), to: unix(to) }));
    // The settlement recon report lists every line of each settlement (with its fee and tax), one day at a time.
    const paymentSettlement: Record<string, string> = {};
    const items: GatewaySettlementItem[] = [];
    for (let d = new Date(from); d < to; d = new Date(d.getTime() + 86_400_000)) {
      const rows = await all((q) => this.sdk.settlements.reports({ ...q, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }));
      for (const it of rows) {
        if (!it.settlement_id) continue;
        const type = it.type === 'payment' || it.type === 'refund' ? it.type : 'adjustment';
        items.push({ settlement_id: it.settlement_id, entity_id: it.entity_id, type, amount: (it.credit ?? 0) - (it.debit ?? 0) || (it.amount ?? 0), fee: it.fee ?? 0, tax: it.tax ?? 0 });
        if (type === 'payment') paymentSettlement[it.entity_id] = it.settlement_id;
      }
    }
    return { settlements, items, paymentSettlement };
  }

  async createRefund(input: Parameters<RazorpayClient['createRefund']>[0]) {
    const r = await this.sdk.payments.refund(input.paymentId, { amount: input.amountPaise, speed: 'normal', notes: input.notes });
    return { id: r.id, status: r.status };
  }
}
