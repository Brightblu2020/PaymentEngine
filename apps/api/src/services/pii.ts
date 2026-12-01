import type { Request } from 'express';

/**
 * Customer PII (phone, email, address, pincode) is shown only with the customer_pii.view permission
 * (Step 5i). Without it the API sends masked values, so nothing leaks even if the UI shows the field.
 */
export const PII_FIELDS = ['phone', 'email', 'address', 'pincode'] as const;
export const canSeePii = (req: Request) => !!req.permissions?.has('customer_pii.view');

const maskPhone = (v: string) => (v.length > 2 ? `${'•'.repeat(v.length - 2)}${v.slice(-2)}` : '••');
const maskEmail = (v: string) => {
  const [user = '', domain = ''] = v.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
};

/** Returns the object with PII fields masked when the user may not see them (null stays null). */
export function maskPii<T extends Partial<Record<(typeof PII_FIELDS)[number], string | null>>>(req: Request, o: T): T & { piiHidden?: boolean } {
  if (canSeePii(req)) return o;
  return {
    ...o,
    ...(o.phone != null ? { phone: maskPhone(o.phone) } : {}),
    ...(o.email != null ? { email: maskEmail(o.email) } : {}),
    ...(o.address != null ? { address: '••• hidden •••' } : {}),
    ...(o.pincode != null ? { pincode: '••••••' } : {}),
    piiHidden: true,
  };
}
