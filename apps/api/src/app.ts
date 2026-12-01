import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { requireAuth, requireRole } from './auth/middleware.js';
import { authRouter } from './auth/routes.js';
import { env } from './env.js';
import { errorHandler, notFound } from './lib/errors.js';
import { none, validate } from './lib/validate.js';
import { auditLogRouter } from './routes/auditLogs.js';
import { bookingRouter } from './routes/bookings.js';
import { dealerDuesRouter, followUpRouter } from './routes/dealerDues.js';
import { dealerMasterRouter } from './routes/dealerMaster.js';
import { dealerRouter } from './routes/dealers.js';
import { searchRouter } from './routes/search.js';
import { devRouter } from './routes/dev.js';
import { invoiceRouter } from './routes/invoices.js';
import { paymentRequestRouter, stageRequestRouter } from './routes/paymentRequests.js';
import { paymentRefundRouter, refundRouter } from './routes/refunds.js';
import { webhookRouter } from './routes/webhooks.js';
import { razorpayAdminRouter } from './routes/razorpayAdmin.js';
import { reconciliationRouter } from './routes/reconciliation.js';
import { reportRouter } from './routes/reports.js';
import { settingsRouter } from './routes/settings.js';
import { dashboardRouter } from './routes/dashboard.js';
import { createMobileCommissioningRouter } from './routes/mobileCommissioning.js';
import { commissioningRouter } from './routes/commissionings.js';
import { chargerSkuRouter } from './routes/chargerSkus.js';
import { oemRouter } from './routes/oems.js';
import { meRouter, userRouter } from './routes/users.js';
import { dealerPortalRouter } from './routes/dealerPortal.js';
import { paymentBatchRouter } from './routes/paymentBatches.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env.corsOrigins, credentials: true }));
  app.use(cookieParser());
  // Webhooks need the raw body for the signature check, so they mount before the JSON parser.
  app.use('/api/v1/webhooks', webhookRouter);
  // Dealer master uploads send the file as base64 JSON, so this route gets a bigger body limit.
  app.use('/api/v1/dealer-master', requireAuth, requireRole('ADMIN'), express.json({ limit: '8mb' }), dealerMasterRouter);
  // OEM logo uploads come as base64 JSON (up to 300 KB), so this router gets a larger body limit.
  app.use('/api/v1/oems', requireAuth, express.json({ limit: '1mb' }), oemRouter);
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/v1/health', validate({ query: none }), (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/dashboard', requireAuth, dashboardRouter);
  app.use('/api/v1/audit-logs', requireAuth, auditLogRouter);
  // Bookings and dealers: everyone except ACCOUNTANT.
  const bookingRoles = requireRole('ADMIN', 'MANAGER', 'OPERATIONS');
  // OEM users can read their OEM's bookings (requireAuth makes them read-only and OEM-scoped).
  const bookingReadRoles = requireRole('ADMIN', 'MANAGER', 'OPERATIONS', 'OEM_USER');
  app.use('/api/v1/bookings/:id/stages/:stage/requests', requireAuth, bookingRoles, stageRequestRouter);
  app.use('/api/v1/bookings', requireAuth, bookingReadRoles, bookingRouter);
  app.use('/api/v1/payment-requests', requireAuth, paymentRequestRouter);
  app.use('/api/v1/payments', requireAuth, paymentRefundRouter);
  app.use('/api/v1/refunds', requireAuth, refundRouter);
  app.use('/api/v1/invoices', requireAuth, invoiceRouter);
  app.use('/api/v1/razorpay', requireAuth, razorpayAdminRouter);
  app.use('/api/v1/reconciliation', requireAuth, requireRole('ADMIN', 'MANAGER'), reconciliationRouter);
  app.use('/api/v1/reports', requireAuth, reportRouter);
  app.use('/api/v1/search', requireAuth, searchRouter);
  app.use('/api/v1/dealer-dues', requireAuth, dealerDuesRouter);
  app.use('/api/v1/follow-ups', requireAuth, followUpRouter);
  app.use('/api/v1/settings', requireAuth, settingsRouter);
  if (env.devToolsEnabled) app.use('/api/v1/dev', requireAuth, devRouter);
  app.use('/api/v1/dealers', requireAuth, bookingReadRoles, dealerRouter);
  // Dealer portal (Step 5i): dealer users only, scoped to their dealer.
  app.use('/api/v1/dealer', requireAuth, requireRole('DEALER_USER'), dealerPortalRouter);
  app.use('/api/v1/payment-batches', requireAuth, requireRole('ADMIN', 'MANAGER', 'ACCOUNTANT'), paymentBatchRouter);
  app.use('/api/v1/charger-skus', requireAuth, chargerSkuRouter);
  app.use('/api/v1/me', requireAuth, meRouter);
  app.use('/api/v1/users', requireAuth, userRouter);
  app.use('/api/v1/commissionings', requireAuth, bookingReadRoles, commissioningRouter);
  // Commissioning mobile app: no user session. mobileAppAuth (app key + device headers) runs inside.
  app.use('/api/v1/mobile/commissioning', createMobileCommissioningRouter());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
