import { accountsRouter } from './routes/accounts.js';
import { settlementRouter } from './routes/settlements.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { anySignedIn, requireAuth, requirePermission, requireRole } from './auth/middleware.js';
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
import { zohoAdminRouter } from './routes/zohoAdmin.js';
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
import { dealerWarrantyRouter, warrantyRouter } from './routes/warranties.js';
import { paymentBatchRouter } from './routes/paymentBatches.js';
import { partnerRouter } from './routes/partner.js';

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
  app.use('/api/v1/dealer-master', requireAuth, requirePermission('settings.dealers'), express.json({ limit: '8mb' }), dealerMasterRouter);
  // OEM logo uploads come as base64 JSON (up to 300 KB), so this router gets a larger body limit.
  app.use('/api/v1/oems', requireAuth, express.json({ limit: '1mb' }), oemRouter);
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/v1/health', validate({ query: none }), (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api/v1/auth', authRouter);
  // Access (Step 5i): every route checks a permission (requirePermission) or is explicitly open to any
  // signed-in user (anySignedIn). A router with one permission for all its routes gets it here; mixed
  // routers check per route. test/step5iPermissions.test.ts fails if a route has no access check.
  app.use('/api/v1/dashboard', requireAuth, requirePermission('dashboard.view'), dashboardRouter);
  app.use('/api/v1/audit-logs', requireAuth, requirePermission('audit.view'), auditLogRouter);
  app.use('/api/v1/bookings/:id/stages/:stage/requests', requireAuth, requirePermission('requests.send'), stageRequestRouter);
  app.use('/api/v1/bookings', requireAuth, requirePermission('bookings.view'), bookingRouter);
  app.use('/api/v1/payment-requests', requireAuth, paymentRequestRouter);
  app.use('/api/v1/payments', requireAuth, requirePermission('refunds.request'), paymentRefundRouter);
  app.use('/api/v1/refunds', requireAuth, refundRouter);
  app.use('/api/v1/invoices', requireAuth, invoiceRouter);
  app.use('/api/v1/razorpay', requireAuth, requirePermission('reconciliation.run'), razorpayAdminRouter);
  app.use('/api/v1/admin/zoho', requireAuth, zohoAdminRouter);
  app.use('/api/v1/accounts', requireAuth, accountsRouter); // accounts.view / accounts.export per route
  app.use('/api/v1/settlements', requireAuth, settlementRouter); // settlements.view / settlements.fetch per route // each route checks its own settings permission
  app.use('/api/v1/reconciliation', requireAuth, reconciliationRouter);
  app.use('/api/v1/reports', requireAuth, reportRouter);
  app.use('/api/v1/search', requireAuth, anySignedIn, searchRouter);
  app.use('/api/v1/dealer-dues', requireAuth, requirePermission('dealer_dues.view'), dealerDuesRouter);
  app.use('/api/v1/follow-ups', requireAuth, requirePermission('followups.create'), followUpRouter);
  app.use('/api/v1/settings', requireAuth, settingsRouter);
  if (env.devToolsEnabled) app.use('/api/v1/dev', requireAuth, devRouter);
  app.use('/api/v1/dealers', requireAuth, dealerRouter);
  // Dealer portal: dealer users only (an org-type rule), scoped to their dealer; per-route permissions inside.
  app.use('/api/v1/dealer', requireAuth, requireRole('DEALER_USER'), dealerPortalRouter);
  app.use('/api/v1/dealer', requireAuth, requireRole('DEALER_USER'), dealerWarrantyRouter); // Step 7b: view only
  app.use('/api/v1/warranties', requireAuth, warrantyRouter); // warranty.view / .edit / .export per route
  app.use('/api/v1/payment-batches', requireAuth, requirePermission('batches.view'), paymentBatchRouter);
  app.use('/api/v1/charger-skus', requireAuth, chargerSkuRouter);
  app.use('/api/v1/me', requireAuth, anySignedIn, meRouter);
  app.use('/api/v1/users', requireAuth, requirePermission('settings.users'), userRouter);
  app.use('/api/v1/commissionings', requireAuth, requirePermission('bookings.view'), commissioningRouter);
  // Commissioning mobile app: no user session. mobileAppAuth (app key + device headers) runs inside.
  app.use('/api/v1/mobile/commissioning', createMobileCommissioningRouter());
  // Partner API (Tata Power): X-API-Key, not a staff session.
  app.use('/api/partner/v1', partnerRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
