/** Pure readiness rule for the commissioning mobile app (no database). */
import { describe, expect, it } from 'vitest';
import { computeReadiness, normaliseBookingId, type ReadinessInput } from '../src/services/commissioning.js';

const ME = '6f1c2a9e-1111-4a2b-8c3d-000000000001';
const OTHER = '6f1c2a9e-2222-4a2b-8c3d-000000000002';
const base: ReadinessInput = { surveyStatus: 'INITIATE_SURVEY', kitStatus: 'INITIATE_INSTALLATION', commissionings: [], deviceId: ME };

describe('computeReadiness', () => {
  it('SURVEY PAUSE -> SURVEY_PENDING', () => {
    expect(computeReadiness({ ...base, surveyStatus: 'PAUSE', kitStatus: 'LOCKED' })).toBe('SURVEY_PENDING');
  });
  it('kit LOCKED -> KIT_PENDING', () => {
    expect(computeReadiness({ ...base, kitStatus: 'LOCKED' })).toBe('KIT_PENDING');
  });
  it('kit KIT_PAYMENT_PENDING -> KIT_PENDING', () => {
    expect(computeReadiness({ ...base, kitStatus: 'KIT_PAYMENT_PENDING' })).toBe('KIT_PENDING');
  });
  it('kit paid + COMPLETED commissioning -> ALREADY_COMMISSIONED', () => {
    expect(computeReadiness({ ...base, commissionings: [{ status: 'COMPLETED', deviceId: ME }] })).toBe('ALREADY_COMMISSIONED');
  });
  it('kit paid + DRAFT from another device -> IN_PROGRESS_ELSEWHERE', () => {
    expect(computeReadiness({ ...base, commissionings: [{ status: 'DRAFT', deviceId: OTHER }] })).toBe('IN_PROGRESS_ELSEWHERE');
  });
  it('kit paid + SUBMITTED from another device -> IN_PROGRESS_ELSEWHERE', () => {
    expect(computeReadiness({ ...base, commissionings: [{ status: 'SUBMITTED', deviceId: OTHER }] })).toBe('IN_PROGRESS_ELSEWHERE');
  });
  it('kit paid, nothing else -> READY', () => {
    expect(computeReadiness(base)).toBe('READY');
  });
  it('cancelled booking -> BOOKING_CANCELLED, even with the kit paid', () => {
    expect(computeReadiness({ ...base, bookingStatus: 'CANCELLED' })).toBe('BOOKING_CANCELLED');
    expect(computeReadiness({ ...base, bookingStatus: 'CANCELLED', surveyStatus: 'PAUSE' })).toBe('BOOKING_CANCELLED');
  });
  it('site readiness NG -> SITE_NOT_READY; OK or never sent -> READY', () => {
    expect(computeReadiness({ ...base, siteReadiness: 'NG' })).toBe('SITE_NOT_READY');
    expect(computeReadiness({ ...base, siteReadiness: 'OK' })).toBe('READY');
    expect(computeReadiness({ ...base, siteReadiness: null })).toBe('READY');
  });
  it('NG does not hide unpaid stages or a finished commissioning', () => {
    expect(computeReadiness({ ...base, siteReadiness: 'NG', kitStatus: 'LOCKED' })).toBe('KIT_PENDING');
    expect(computeReadiness({ ...base, siteReadiness: 'NG', commissionings: [{ status: 'COMPLETED', deviceId: ME }] })).toBe('ALREADY_COMMISSIONED');
  });
  it('kit paid + DRAFT from the same device -> READY (resume)', () => {
    expect(computeReadiness({ ...base, commissionings: [{ status: 'DRAFT', deviceId: ME.toUpperCase() }] })).toBe('READY');
  });
  it('kit paid + only FAILED/CANCELLED attempts -> READY', () => {
    expect(computeReadiness({ ...base, commissionings: [{ status: 'FAILED', deviceId: OTHER }, { status: 'CANCELLED', deviceId: OTHER }] })).toBe('READY');
  });
  it('missing stages are treated as not ready', () => {
    expect(computeReadiness({ ...base, surveyStatus: null, kitStatus: null })).toBe('SURVEY_PENDING');
    expect(computeReadiness({ ...base, kitStatus: null })).toBe('KIT_PENDING');
  });
});

describe('normaliseBookingId', () => {
  it('uppercases valid IDs', () => {
    expect(normaliseBookingId(' hnd-2026-0001 ')).toBe('HND-2026-0001');
    expect(normaliseBookingId('a/b_c')).toBe('A/B_C');
  });
  it('rejects bad formats with INVALID_BOOKING_ID', () => {
    for (const bad of ['', 'HND 1', 'HND#1', 'X'.repeat(41), 'हिंदी']) {
      expect(() => normaliseBookingId(bad)).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_BOOKING_ID' }));
    }
  });
});
