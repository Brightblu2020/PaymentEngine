# Task: Step 6a – Zoho Books foundation for the new accounting flow

IMPORTANT: I have limited tokens. Use them efficiently: read CLAUDE.md once, open only the files you need, reuse the existing ZohoClient adapter, job runner, email threading and settings code, use grep instead of reading many files, don't print whole files, batch related changes, keep the final summary short.

## Context: the new accounting flow (replaces the earlier invoice plan)
- Payment request → Zoho **Quote** (Zoho API name: Estimate) + Razorpay link, emailed together.
- Payment received → Zoho **Tax Invoice** from that quote + payment recorded in Zoho.
- Refund approved and initiated → Zoho **Sales Return** + **Credit Note**, refund recorded in Zoho.
- All numbers come from **Zoho Books auto-numbering**. Our custom series (BB/HD/26-27/0001) is retired.
- Batch payments: one Razorpay payment, a separate quote and tax invoice per booking, and **one Zoho customer payment entry per invoice**.
- Dealer emails are sent from **accounts.receivable@brightblu.com** (no longer no-reply).
First, rewrite the accounting rules in CLAUDE.md to say this, removing the old custom-numbering and no-reply rules.

## 1. Real ZohoClient (keep MockZohoClient for ZOHO_MODE=mock)
- OAuth refresh-token flow for the India data center (accounts.zoho.in, API base https://www.zohoapis.in/books/v3), with an access token cached until expiry and refreshed on 401. Every call sends organization_id = ZOHO_ORG_ID.
- Methods used by later steps: contacts (find by GSTIN, create, update), items (get), estimates (create, get, mark sent/declined, download PDF), invoices (create from estimate data, get, download PDF, find by reference_number), customer payments (create, find by reference), sales returns (create), credit notes (create, refund, download PDF).
- Rate limits and errors: retry 429/5xx with backoff, map Zoho error codes to clear app errors, log request IDs (never log tokens). Use a timeout on every call.
- Env: ZOHO_MODE (mock|test|live), ZOHO_DC=in, ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_ORG_ID.
- Health check: GET /api/v1/admin/zoho/health (Admin) calls GET /organizations and shows connected/not connected in Settings → System.

## 2. Zoho document model
- New table `zoho_documents`: id, public_id, type (QUOTE / INVOICE / CUSTOMER_PAYMENT / SALES_RETURN / CREDIT_NOTE / CREDIT_NOTE_REFUND), zoho_id, zoho_number, status, document_date, amount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, pdf_path, sha256, oem_id, dealer_id, booking_id, booking_stage_id, payment_request_id, payment_allocation_id, refund_id, parent_document_id (e.g. invoice → quote, credit note → invoice), reference_number, raw_response (jsonb), created_at, updated_at. Unique (type, zoho_id).
- Retire the custom numbering: remove invoice number generation, invoice_counters and the per-OEM invoice numbering settings UI. Migrate the existing `invoices` rows into zoho_documents (type INVOICE, zoho_number null for mock data) or drop them, since this is still test data. Update every screen, report and search to use zoho_number.
- PDFs saved at /var/lib/brightblu-payments/zoho/<type>/<FY>/<zoho_number>.pdf (dev: ./storage/zoho/...), downloaded only through the API.

## 3. Dealers → Zoho contacts
- dealers gets zoho_contact_id. Sync job: find the Zoho contact by GSTIN (and dealer name), or create it with GST treatment "business_gst", the GSTIN, place of supply (state code from GSTIN), billing address and email contacts. Store the id.
- Sync runs on dealer create/update/upload, plus a "Sync with Zoho" button in OEM settings → Dealers (shows status per dealer: synced / failed + reason).
- Requests are blocked for a dealer without a zoho_contact_id ("Dealer not synced with Zoho").

## 4. Items per stage
- Settings → OEM → Pricing gets a Zoho item for each stage (Survey, Installation Kit): a dropdown loaded from Zoho items, storing zoho_item_id. The SAC/HSN, tax and description shown come from Zoho. The kit line description adds the charger SKU (modelName + modelCode).
- Tax: CGST+SGST (same state) or IGST per the existing rule, using Zoho's GST tax/tax group IDs. Load them once from Zoho and map them in Settings → Company & GST.

## 5. Email sender
- From: "BrightBlu Accounts <accounts.receivable@brightblu.com>" (env ACCOUNTS_FROM, display name per OEM as today). Remove the no-reply wording from templates and footers. Replies are allowed now, so set Reply-To to the same address. Keep one thread per booking.

## 6. Settings for open accounting questions (Admin, versioned + audited)
Add to Settings → Company & GST → "Accounting rules":
- quote_validity_days (empty = no expiry date)
- invoice_date_rule: PAYMENT_DATE_IST (default)
- per OEM + stage: create_sales_return_on_refund (default ON)
- post_razorpay_fees_to_zoho (default OFF)
(Settlement settings come in Step 6e.)

## 7. Tests
Token refresh and retry on 401, 429 backoff, contact sync (found by GSTIN vs created), a request blocked when the dealer is not synced, mock mode works end to end without credentials, and no custom invoice numbering is left (grep test for BB/{CLIENT} pattern code).

## Done when
In ZOHO_MODE=test with my test org, Settings → System shows Zoho connected, dealers sync to Zoho contacts, and items/taxes are mapped. In mock mode everything still runs. CLAUDE.md is updated. Finish with a SHORT summary, including anything I must set up in the Zoho test org (items, taxes, custom fields).
