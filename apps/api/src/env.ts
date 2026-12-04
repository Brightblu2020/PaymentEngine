import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  // password: email + password against users.password_hash (normal). test: same login, and the seed may give
  // users TEST_USER_PASSWORD; refused in production.
  AUTH_MODE: z.enum(['password', 'test']).default('password'),
  // Public address of the web app, used in invite and reset links (no trailing slash).
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  // Sender of account emails (invite, reset, password changed). Default: the accounts address.
  AUTH_EMAIL_FROM: z.string().optional().default(''),
  CORS_ORIGIN: z.string().min(1),

  // Razorpay. "mock" never calls Razorpay; "test"/"live" need the three keys below.
  RAZORPAY_MODE: z.enum(['mock', 'test', 'live']).default('mock'),
  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),

  // Files (invoice PDFs, commissioning photos and reports). /var/lib/brightblu-payments on the server.
  STORAGE_ROOT: z.string().min(1).default('./storage'),

  // Email. "json" builds messages without sending (tests).
  EMAIL_TRANSPORT: z.enum(['smtp', 'json']).default('smtp'),
  // Dealer emails come from the accounts address, and replies go back to it (Step 6a).
  ACCOUNTS_FROM: z.string().min(3).default('BRIGHTBLU Accounts <accounts.receivable@brightblu.com>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),


  // Background job runner inside the API process.
  JOBS_ENABLED: z.enum(['true', 'false']).default('true'),
  RECON_CRON: z.string().default('0 2 * * *'),

  // Zoho Books (Step 6a). mock = in-memory, test = Zoho test org, live = production org.
  ZOHO_MODE: z.enum(['mock', 'test', 'live']).default('mock'),
  ZOHO_CLIENT_ID: z.string().optional().default(''),
  ZOHO_CLIENT_SECRET: z.string().optional().default(''),
  ZOHO_REFRESH_TOKEN: z.string().optional().default(''),
  ZOHO_ORG_ID: z.string().optional().default(''),
  ZOHO_DC: z.string().default('in'),

  // Commissioning mobile app (Jolt Install Partner). Sent by the app in the X-App-Key header.
  // Required (>= 32 characters) in production. Firebase App Check is added in step 7.
  MOBILE_APP_KEY: z.string().optional().default(''),
});

const parsed = EnvSchema.superRefine((v, ctx) => {
  if (v.ZOHO_MODE !== 'mock') {
    for (const k of ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_REFRESH_TOKEN', 'ZOHO_ORG_ID'] as const) {
      if (!v[k]) ctx.addIssue({ code: 'custom', path: [k], message: `${k} is required when ZOHO_MODE=${v.ZOHO_MODE}` });
    }
  }
  if (v.NODE_ENV === 'production' && v.AUTH_MODE === 'test') {
    ctx.addIssue({ code: 'custom', path: ['AUTH_MODE'], message: 'AUTH_MODE=test is not allowed when NODE_ENV=production; use AUTH_MODE=password' });
  }
  if (v.NODE_ENV === 'production' && v.MOBILE_APP_KEY.length < 32) {
    ctx.addIssue({ code: 'custom', path: ['MOBILE_APP_KEY'], message: 'MOBILE_APP_KEY is required in production and must be at least 32 characters' });
  }
  if (v.RAZORPAY_MODE !== 'mock') {
    for (const k of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const) {
      if (!v[k]) ctx.addIssue({ code: 'custom', path: [k], message: `${k} is required when RAZORPAY_MODE=${v.RAZORPAY_MODE}` });
    }
  }
}).safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment variables. See .env.example.');
}

export const env = {
  ...parsed.data,
  corsOrigins: parsed.data.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  isProd: parsed.data.NODE_ENV === 'production',
  /** Mock mode signs and checks webhooks with a fixed dev secret when none is set. */
  webhookSecret: parsed.data.RAZORPAY_WEBHOOK_SECRET || (parsed.data.RAZORPAY_MODE === 'mock' ? 'mock_webhook_secret' : ''),
  /** Dev-only tools (webhook simulator) are on only in mock mode outside production. */
  devToolsEnabled: parsed.data.NODE_ENV !== 'production' && parsed.data.RAZORPAY_MODE === 'mock',
};
