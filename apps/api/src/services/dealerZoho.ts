import type { Dealer, Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/db.js';
import { HttpError } from '../lib/errors.js';
import { ZOHO_PLACE_OF_SUPPLY } from './gstStates.js';
import { enqueueJob } from './jobs.js';
import { ZohoError, zoho, type ZohoContactInput } from './zoho/index.js';

type Tx = Prisma.TransactionClient;
type Actor = { id: string; role: Role } | null;

/** Fields Zoho cares about; a change to any of them re-syncs the contact. */
export const ZOHO_DEALER_FIELDS = ['name', 'gstin', 'emails', 'billingAddress', 'city', 'state', 'pincode'] as const;

/** Queue a Zoho contact sync with the dealer change (same transaction). */
export const enqueueDealerSync = (tx: Tx, dealerId: string) => enqueueJob(tx, 'SYNC_DEALER_ZOHO', dealerId);

/** Zoho contact data for a dealer, or a reason why it cannot be synced. */
function contactInput(d: Dealer): ZohoContactInput | string {
  const gstin = d.gstin?.trim().toUpperCase() ?? '';
  if (!gstin) return 'The dealer has no GSTIN';
  const placeOfSupply = ZOHO_PLACE_OF_SUPPLY[gstin.slice(0, 2)];
  if (!placeOfSupply) return `Unknown GST state code ${gstin.slice(0, 2)} in the GSTIN`;
  return {
    name: d.name,
    gstin,
    placeOfSupply,
    billingAddress: { address: d.billingAddress ?? undefined, city: d.city ?? undefined, state: d.state ?? undefined, zip: d.pincode ?? undefined },
    emails: d.emails,
  };
}

/**
 * Links a dealer to its Zoho contact: update the known contact, else find one by GSTIN (same name
 * preferred), else create it with GST treatment business_gst. Saves the result on the dealer and audits it.
 * Returns the outcome; throws only for errors worth retrying (Zoho down, rate limit), after saving FAILED.
 */
export async function syncDealerToZoho(dealerId: string, actor: Actor = null): Promise<{ status: 'SYNCED' | 'FAILED'; contactId: string | null; error: string | null }> {
  const d = await prisma.dealer.findUnique({ where: { id: dealerId } });
  if (!d) return { status: 'FAILED', contactId: null, error: 'Dealer not found' };
  const input = contactInput(d);
  if (typeof input === 'string') return saveResult(d, actor, { error: input, retryable: false });
  try {
    let contactId = d.zohoContactId;
    let how: 'updated' | 'found' | 'created';
    if (contactId) {
      await zoho().updateContact(contactId, input);
      how = 'updated';
    } else {
      const found = await zoho().findContactByGstin(input.gstin);
      if (found) {
        contactId = found.id;
        await zoho().updateContact(found.id, input);
        how = 'found';
      } else {
        contactId = (await zoho().createContact(input)).id;
        how = 'created';
      }
    }
    return await saveResult(d, actor, { contactId, how });
  } catch (e) {
    const retryable = e instanceof ZohoError ? e.retryable : true;
    const result = await saveResult(d, actor, { error: e instanceof Error ? e.message : String(e), retryable });
    if (retryable) throw e; // the job runner retries with backoff
    return result;
  }
}

async function saveResult(d: Dealer, actor: Actor, r: { contactId: string; how: string } | { error: string; retryable: boolean }) {
  const ok = 'contactId' in r;
  await prisma.$transaction([
    prisma.dealer.update({
      where: { id: d.id },
      data: ok
        ? { zohoContactId: r.contactId, zohoSyncStatus: 'SYNCED', zohoSyncError: null, zohoSyncedAt: new Date() }
        : { zohoSyncStatus: 'FAILED', zohoSyncError: r.error.slice(0, 500) },
    }),
    prisma.auditLog.create({
      data: {
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? null,
        action: ok ? 'DEALER_ZOHO_SYNCED' : 'DEALER_ZOHO_SYNC_FAILED',
        entityType: 'dealer',
        entityId: d.id,
        before: { zohoContactId: d.zohoContactId, zohoSyncStatus: d.zohoSyncStatus },
        after: ok ? { zohoContactId: r.contactId, how: r.how, mode: zoho().mode } : { error: r.error, retryable: r.retryable, mode: zoho().mode },
      },
    }),
  ]);
  return ok ? { status: 'SYNCED' as const, contactId: r.contactId, error: null } : { status: 'FAILED' as const, contactId: d.zohoContactId, error: r.error };
}

/** Job SYNC_DEALER_ZOHO (ref = dealer id). */
export async function syncDealerJob(dealerId: string) {
  await syncDealerToZoho(dealerId);
}

/** Payment requests are billed through Zoho, so the dealer must be linked to its Zoho contact first. */
export function assertDealerSynced(dealer: { name: string; zohoContactId: string | null }) {
  if (!dealer.zohoContactId) throw new HttpError(409, 'DEALER_NOT_SYNCED', `Dealer not synced with Zoho: ${dealer.name}. Use "Sync with Zoho" in OEM settings → Dealers.`);
}
