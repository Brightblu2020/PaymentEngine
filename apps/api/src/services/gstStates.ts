/** GST state codes (first two digits of a GSTIN). */
export const GST_STATE_CODES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

const ALIASES: Record<string, string> = {
  'delhi ncr': 'Delhi',
  'new delhi': 'Delhi',
  'nct of delhi': 'Delhi',
  orissa: 'Odisha',
  pondicherry: 'Puducherry',
  'j&k': 'Jammu and Kashmir',
  'jammu & kashmir': 'Jammu and Kashmir',
  uttaranchal: 'Uttarakhand',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Accepts a state name (any case, common aliases) or its 2-digit code. Returns { code, name } or null. */
export function resolveState(input: string): { code: string; name: string } | null {
  const v = input.trim();
  if (/^\d{1,2}$/.test(v)) {
    const code = v.padStart(2, '0');
    return GST_STATE_CODES[code] ? { code, name: GST_STATE_CODES[code]! } : null;
  }
  const name = ALIASES[norm(v)] ?? Object.values(GST_STATE_CODES).find((n) => norm(n) === norm(v));
  if (!name) return null;
  const code = Object.keys(GST_STATE_CODES).find((c) => GST_STATE_CODES[c] === name)!;
  return { code, name };
}

export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
