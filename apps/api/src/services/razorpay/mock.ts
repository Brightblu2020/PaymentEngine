import { randomBytes } from 'node:crypto';
import { prisma } from '../../lib/db.js';
import type { GatewayPayment, GatewayRefund, GatewaySettlement, GatewaySettlementItem, RazorpayClient } from './types.js';

const rid = (prefix: string) => `${prefix}_${randomBytes(7).toString('base64url').replace(/[-_]/g, 'x').slice(0, 14)}`;

/** Never calls Razorpay. Returns realistic IDs and short URLs. */
export class MockRazorpayClient implements RazorpayClient {
  readonly mode = 'mock' as const;

  async createPaymentLink() {
    const id = rid('plink');
    return { id, shortUrl: `https://rzp.io/i/${id.slice(6, 14)}` };
  }

  async cancelPaymentLink() {}

  async createOrder() {
    return { id: rid('order') };
  }

  /** Mock orders are only "paid" through the simulator. */
  async fetchOrderPayments(_orderId: string): Promise<GatewayPayment[]> {
    return [];
  }

  async createRefund() {
    return { id: rid('rfnd'), status: 'pending' };
  }

  /** Mock links are only "paid" through the simulator, so the poller finds nothing new. */
  async fetchLink(_id: string): Promise<{ status: string; payments: GatewayPayment[] }> {
    return { status: 'created', payments: [] };
  }

  /**
   * Sample data for reconciliation: mirrors what our DB already knows (so a clean system shows
   * no mismatches), and settles captured payments older than 2 days in one daily batch (T+2).
   */
  async listPayments(from: Date, to: Date): Promise<(GatewayPayment & { notes?: Record<string, string> | unknown[] | null })[]> {
    const rows = await prisma.payment.findMany({ where: { createdAt: { gte: from, lt: to } }, include: { batch: { select: { razorpayOrderId: true } } } });
    return rows.map((p) => ({
      order_id: p.batch?.razorpayOrderId ?? null,
      id: p.razorpayPaymentId,
      amount: Number(p.amountPaise),
      status: p.status === 'FAILED' ? 'failed' : p.status === 'CAPTURED' ? 'captured' : 'refunded',
      method: p.method,
      created_at: Math.floor((p.capturedAt ?? p.createdAt).getTime() / 1000),
      notes: p.paymentRequestId ? { payment_request_id: p.paymentRequestId } : null,
    }));
  }

  async listRefunds(from: Date, to: Date): Promise<GatewayRefund[]> {
    const rows = await prisma.refund.findMany({ where: { createdAt: { gte: from, lt: to }, razorpayRefundId: { not: null } }, include: { payment: true } });
    return rows.map((r) => ({
      id: r.razorpayRefundId!,
      payment_id: r.payment.razorpayPaymentId,
      amount: Number(r.amountPaise),
      status: r.status === 'PROCESSED' ? 'processed' : r.status === 'FAILED' ? 'failed' : 'pending',
    }));
  }

  /**
   * Settlements built from our own payments and refunds with the T+2 rule (Step 6e): one settlement per
   * expected date, paid out at 20:00 IST once that time has passed. Fee 2% per payment + 18% GST on the fee.
   */
  async listSettlements(from: Date, to: Date) {
    const { expectedSettlementDateFor } = await import('../settlementDates.js');
    const now = Date.now();
    const paidOut = (d: Date) => d.getTime() + (20 * 60 - 330) * 60_000 <= now; // 20:00 IST on that date
    const payments = await prisma.payment.findMany({ where: { status: { not: 'FAILED' }, capturedAt: { gte: from, lt: to } } });
    const refunds = await prisma.refund.findMany({ where: { status: 'PROCESSED', processedAt: { gte: from, lt: to }, razorpayRefundId: { not: null } } });
    const byDay = new Map<string, GatewaySettlementItem[]>();
    const add = (day: Date, it: Omit<GatewaySettlementItem, 'settlement_id'>) => {
      if (!paidOut(day)) return;
      const key = day.toISOString().slice(0, 10);
      byDay.set(key, [...(byDay.get(key) ?? []), { ...it, settlement_id: `setl_mock${key.replace(/-/g, '')}` }]);
    };
    for (const p of payments) {
      const day = p.expectedSettlementDate ?? (await expectedSettlementDateFor(p.capturedAt!));
      const fee = Math.round(Number(p.amountPaise) * 0.02);
      add(day, { entity_id: p.razorpayPaymentId, type: 'payment', amount: Number(p.amountPaise), fee, tax: Math.round(fee * 0.18) });
    }
    for (const r of refunds) add(await expectedSettlementDateFor(r.processedAt!), { entity_id: r.razorpayRefundId!, type: 'refund', amount: -Number(r.amountPaise), fee: 0, tax: 0 });
    const settlements: GatewaySettlement[] = [];
    const items: GatewaySettlementItem[] = [];
    const paymentSettlement: Record<string, string> = {};
    for (const [day, lines] of byDay) {
      const fees = lines.reduce((n, l) => n + l.fee, 0);
      const tax = lines.reduce((n, l) => n + l.tax, 0);
      const net = lines.reduce((n, l) => n + l.amount, 0) - fees - tax;
      const id = lines[0]!.settlement_id;
      settlements.push({ id, amount: net, fees, tax, utr: `MOCKUTR${day.replace(/-/g, '')}`, status: 'processed', created_at: Math.floor((Date.parse(`${day}T00:00:00Z`) + (20 * 60 - 330) * 60_000) / 1000) });
      items.push(...lines);
      for (const l of lines) if (l.type === 'payment') paymentSettlement[l.entity_id] = id;
    }
    return { settlements, items, paymentSettlement };
  }
}

export const mockPaymentId = () => rid('pay');
