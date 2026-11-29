import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { prisma } from '../../lib/db.js';
import type { GatewayPayment, GatewayRefund, GatewaySettlement, RazorpayClient } from './types.js';

const rid = (prefix: string) => `${prefix}_${randomBytes(7).toString('base64url').replace(/[-_]/g, 'x').slice(0, 14)}`;
const QR_LIFETIME_MS = 45 * 24 * 60 * 60 * 1000;

/** Never calls Razorpay. Returns realistic IDs, short URLs and a real (scannable, fake VPA) QR PNG. */
export class MockRazorpayClient implements RazorpayClient {
  readonly mode = 'mock' as const;

  async createPaymentLink() {
    const id = rid('plink');
    return { id, shortUrl: `https://rzp.io/i/${id.slice(6, 14)}` };
  }

  async cancelPaymentLink() {}

  async createUpiQr(input: { amountPaise: number; name: string; description: string }) {
    const id = rid('qr');
    const upi = `upi://pay?pa=brightblu.mock@razorpay&pn=${encodeURIComponent(input.name)}&am=${(input.amountPaise / 100).toFixed(2)}&cu=INR&tr=${id}`;
    const image = await QRCode.toBuffer(upi, { type: 'png', width: 480, margin: 2 });
    return { id, image, closeBy: new Date(Date.now() + QR_LIFETIME_MS) };
  }

  async closeQr() {}

  async createRefund() {
    return { id: rid('rfnd'), status: 'pending' };
  }

  /** Mock links and QRs are only "paid" through the simulator, so the poller finds nothing new. */
  async fetchLink(_id: string): Promise<{ status: string; payments: GatewayPayment[] }> {
    return { status: 'created', payments: [] };
  }

  /**
   * Sample data for reconciliation: mirrors what our DB already knows (so a clean system shows
   * no mismatches), and settles captured payments older than 2 days in one daily batch (T+2).
   */
  async listPayments(from: Date, to: Date): Promise<(GatewayPayment & { notes?: Record<string, string> | unknown[] | null })[]> {
    const rows = await prisma.payment.findMany({ where: { createdAt: { gte: from, lt: to } } });
    return rows.map((p) => ({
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

  async listSettlements(from: Date, to: Date) {
    const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const rows = await prisma.payment.findMany({ where: { status: { not: 'FAILED' }, capturedAt: { gte: from, lt: to < cutoff ? to : cutoff } } });
    const byDay = new Map<string, typeof rows>();
    for (const p of rows) {
      const day = p.capturedAt!.toISOString().slice(0, 10);
      byDay.set(day, [...(byDay.get(day) ?? []), p]);
    }
    const settlements: GatewaySettlement[] = [];
    const paymentSettlement: Record<string, string> = {};
    for (const [day, ps] of byDay) {
      const id = `setl_mock${day.replace(/-/g, '')}`;
      const gross = ps.reduce((n, p) => n + Number(p.amountPaise), 0);
      const fees = Math.round(gross * 0.02);
      settlements.push({ id, amount: gross - fees, fees, tax: Math.round(fees * 0.18), utr: `MOCKUTR${day.replace(/-/g, '')}`, status: 'processed', created_at: Math.floor(Date.parse(`${day}T12:00:00Z`) / 1000) + 2 * 86400 });
      for (const p of ps) paymentSettlement[p.razorpayPaymentId] = id;
    }
    return { settlements, paymentSettlement };
  }

  async fetchQr(_id: string): Promise<{ status: string; closeReason: string | null; payments: GatewayPayment[] }> {
    return { status: 'active', closeReason: null, payments: [] };
  }
}

export const mockPaymentId = () => rid('pay');
