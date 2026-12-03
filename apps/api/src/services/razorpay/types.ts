/** The payment fields we read (same names as Razorpay's payment entity). */
export type GatewayPayment = {
  id: string;
  amount: number;
  status: string;
  method?: string | null;
  vpa?: string | null;
  fee?: number | null;
  tax?: number | null;
  created_at?: number | null;
  error_code?: string | null;
  error_description?: string | null;
  /** Set for payments made against an Order (dealer bulk payments, Step 5i; links also use orders internally). */
  order_id?: string | null;
};

export type GatewayRefund = { id: string; payment_id: string; amount: number; status: string; created_at?: number | null };
export type GatewaySettlement = { id: string; amount: number; fees: number; tax: number; utr: string | null; status: string; created_at: number };
/** One line of a settlement (Razorpay settlement recon report): amount is signed (credit +, debit −). */
export type GatewaySettlementItem = { settlement_id: string; entity_id: string; type: 'payment' | 'refund' | 'adjustment'; amount: number; fee: number; tax: number };

/** Everything the app needs from Razorpay. Mock and real clients implement this. */
export interface RazorpayClient {
  readonly mode: 'mock' | 'test' | 'live';
  createPaymentLink(input: {
    amountPaise: number;
    referenceId: string;
    description: string;
    customer: { name: string; email?: string; contact?: string };
    notes: Record<string, string>;
  }): Promise<{ id: string; shortUrl: string }>;
  cancelPaymentLink(id: string): Promise<void>;
  /** Order for a dealer's bulk payment, paid in Standard Checkout (Step 5i). receipt = batch public id. */
  createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<{ id: string }>;
  /** Poller / reconciliation: payments made against an order. */
  fetchOrderPayments(orderId: string): Promise<GatewayPayment[]>;
  createRefund(input: { paymentId: string; amountPaise: number; notes: Record<string, string> }): Promise<{ id: string; status: string }>;
  /** Poller: current link status and its payments. */
  fetchLink(id: string): Promise<{ status: string; payments: GatewayPayment[] }>;
  /** Reconciliation: payments created in [from, to). Includes notes when Razorpay has them. */
  listPayments(from: Date, to: Date): Promise<(GatewayPayment & { notes?: Record<string, string> | unknown[] | null })[]>;
  listRefunds(from: Date, to: Date): Promise<GatewayRefund[]>;
  /** Settlements in [from, to), their lines (payments, refunds, adjustments with fees), and payment → settlement. */
  listSettlements(from: Date, to: Date): Promise<{ settlements: GatewaySettlement[]; items: GatewaySettlementItem[]; paymentSettlement: Record<string, string> }>;
}
