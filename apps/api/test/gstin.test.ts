/**
 * GSTIN check digit (Zoho Books refuses a GSTIN whose last character is wrong): the shared check, dealer rows and
 * the company GSTIN.
 */
import { describe, expect, it } from 'vitest';
import { gstinCheckDigit, gstinProblem, isValidGstin } from '../src/lib/gstin.js';
import { deriveFromGstin } from '../src/services/company.js';
import { validateRow } from '../src/services/dealerImport.js';

const row = (gstin: string) => ({ dealer_code: 'D-1', dealer_name: 'Pune Motors', gstin, emails: 'acc@pune.example', phone: '', billing_address: '1 Road', city: 'Pune', state: 'Maharashtra', pincode: '' });

describe('GSTIN check digit', () => {
  it('matches known GSTINs and rejects a wrong last character', () => {
    expect(gstinCheckDigit('27AAPFU0939F1Z')).toBe('V'); // the GST sandbox sample 27AAPFU0939F1ZV
    expect(isValidGstin('27AAPFU0939F1ZV')).toBe(true);
    expect(isValidGstin('27aapfu0939f1zv')).toBe(true);
    expect(isValidGstin('27AAPFU0939F1Z5')).toBe(false);
    expect(gstinProblem('27AAPFU0939F1Z5')).toBe('GSTIN check digit is wrong: the last character should be V');
    expect(gstinProblem('27AAPFU0939F1')).toBe('GSTIN must be a valid 15-character GSTIN');
  });

  it('dealer rows and the company GSTIN use it', () => {
    expect(validateRow(row('27AABCP1234F1ZU')).errors).toEqual([]);
    expect(validateRow(row('27AABCP1234F1Z5')).errors).toEqual(['GSTIN check digit is wrong: the last character should be U']);
    expect(deriveFromGstin('27AABCP1234F1ZU')).toMatchObject({ stateCode: '27', pan: 'AABCP1234F' });
    expect(deriveFromGstin('27AABCP1234F1Z5')).toBeNull();
  });
});
