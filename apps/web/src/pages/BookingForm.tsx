import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DealerPicker } from '../components/booking';
import { Button, Card, EmptyState, Icon, Input, PageHeader, Select, TextArea, cx } from '../components/ui';
import { api, ApiError, type BookingDetail, type BookingInput, type BookingSku, type ChargerSku, type Gst } from '../lib/api';
import { formatINR } from '../lib/format';
import { INDIAN_STATES } from '../lib/status';
import { useOem } from '../lib/oem';

type Errors = Partial<Record<keyof BookingInput, string>>;

const EMPTY: BookingInput = {
  bookingId: '',
  customerName: '',
  phone: '',
  email: '',
  address: '',
  city: '',
  state: '',
  pincode: '',
  carModel: '',
  chargerSku: '',
  dealerId: '',
  remarks: '',
  caseId: '',
  expectedDeliveryDate: '',
};

/** Same rules as the API zod schema: Booking ID, dealer and charger SKU are required; filled optional fields must be valid. */
function validate(v: BookingInput, isEdit: boolean): Errors {
  const e: Errors = {};
  if (!isEdit) {
    if (!v.bookingId.trim()) e.bookingId = 'Required';
    else if (!/^[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(v.bookingId.trim())) e.bookingId = 'Use letters, numbers, - / _ only';
  }
  if (!v.dealerId) e.dealerId = 'Select a dealer';
  if (!v.chargerSku) e.chargerSku = 'Select a charger model (SKU)';
  const phone = (v.phone ?? '').trim();
  const digits = phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (phone && !/^[6-9]\d{9}$/.test(digits)) e.phone = 'Enter a valid 10-digit Indian mobile number';
  const email = (v.email ?? '').trim();
  if (email && !/^\S+@\S+\.\S+$/.test(email)) e.email = 'Enter a valid email';
  const pin = (v.pincode ?? '').trim();
  if (pin && !/^[1-9]\d{5}$/.test(pin)) e.pincode = 'Pincode must be 6 digits';
  const caseId = (v.caseId ?? '').trim();
  if (caseId && !/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,39}$/.test(caseId)) e.caseId = 'Use letters, numbers, - / _ . only (max 40)';
  return e;
}

function StagePreview({ title, eyebrow, gst, locked }: { title: string; eyebrow: string; gst?: Gst; locked?: boolean }) {
  return (
    <div className={cx('rounded-xl p-space-md flex flex-col gap-2', locked ? 'bg-surface-container-lowest/80' : 'bg-surface-container border-t-2 border-bb-blue-bright')}>
      <div className="flex items-center justify-between">
        <span className={cx('font-label-caps text-label-caps', locked ? 'text-outline' : 'text-secondary-container')}>{eyebrow}</span>
        {locked ? (
          <span className="bg-surface-container-high text-on-surface-variant font-label-caps text-label-caps px-2 py-0.5 rounded-full flex items-center gap-1">
            <Icon name="lock" className="text-xs" /> LOCKED
          </span>
        ) : (
          <span className="bg-bb-status-preparing/20 text-bb-status-preparing font-label-caps text-label-caps px-2 py-0.5 rounded-full">PAUSE</span>
        )}
      </div>
      <h4 className="font-headline-sm text-headline-sm text-on-surface">{title}</h4>
      <div className="pt-2 border-t border-surface-container-high flex items-baseline justify-between">
        <span className="font-body-sm text-body-sm text-on-surface-variant">Incl. GST</span>
        <div className="text-right">
          <span className={cx('font-headline-md text-headline-md font-bold', locked ? 'text-outline' : 'text-on-surface')}>{gst ? formatINR(gst.totalPaise) : '—'}</span>
          {gst && (
            <span className="font-data-mono text-data-mono text-outline block">
              ({formatINR(gst.taxablePaise)} + {formatINR(gst.gstPaise)} GST)
            </span>
          )}
        </div>
      </div>
      {locked && (
        <span className="font-data-mono text-data-mono text-bb-status-preparing flex items-center gap-1">
          <Icon name="hourglass_empty" className="text-xs" /> Unlocks when Survey is paid
        </span>
      )}
    </div>
  );
}

export function BookingForm({ mode }: { mode: 'create' | 'edit' }) {
  const isEdit = mode === 'edit';
  const { id } = useParams();
  const navigate = useNavigate();
  const [values, setValues] = useState<BookingInput>(EMPTY);
  const [dealerLabel, setDealerLabel] = useState<string>();
  const [errors, setErrors] = useState<Errors>({});
  const [touched, setTouched] = useState<Partial<Record<keyof BookingInput, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /** Without customer_pii.view the API sends masked phone/email/address/pincode: never shown in inputs, never sent back. */
  const [piiHidden, setPiiHidden] = useState(false);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [pricing, setPricing] = useState<{ survey: Gst; kit: Gst } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(true);
  const [skus, setSkus] = useState<ChargerSku[]>([]);
  /** The booking's current SKU on edit; kept in the list even if it was deactivated since. */
  const [currentSku, setCurrentSku] = useState<BookingSku | null>(null);
  // OEM first: it decides the dealers, SKUs, prices and the booking-ID uniqueness.
  const { oems, selectedOem } = useOem();
  const activeOems = oems.filter((o) => o.status === 'ACTIVE');
  const [oemId, setOemId] = useState('');
  const [oemError, setOemError] = useState<string | null>(null);
  const [carModels, setCarModels] = useState<string[]>([]);
  const oemName = oems.find((o) => o.id === oemId)?.name ?? '';

  // Default for a new booking: the OEM picked in the top bar, or the only ACTIVE one.
  useEffect(() => {
    if (isEdit || oemId) return;
    if (selectedOem?.status === 'ACTIVE') setOemId(selectedOem.id);
    else if (activeOems.length === 1) setOemId(activeOems[0]!.id);
  }, [isEdit, oemId, selectedOem, activeOems]);

  useEffect(() => {
    if (!oemId) {
      setSkus([]);
      setCarModels([]);
      return;
    }
    api<{ items: ChargerSku[] }>(`/charger-skus?active=true&oemId=${oemId}`)
      .then((r) => setSkus(r.items))
      .catch(() => setSkus([]));
    api<{ items: string[] }>(`/bookings/meta/car-models?oemId=${oemId}`)
      .then((r) => setCarModels(r.items))
      .catch(() => setCarModels([]));
    if (!isEdit) {
      api<{ survey: Gst; kit: Gst }>(`/bookings/pricing?oemId=${oemId}`)
        .then(setPricing)
        .catch(() => setPricing(null));
    }
  }, [oemId, isEdit]);

  useEffect(() => {
    if (!isEdit) return;
    api<BookingDetail>(`/bookings/${encodeURIComponent(id!)}`)
      .then((d) => {
        const b = d.booking as typeof d.booking & { piiHidden?: boolean };
        const hide = !!b.piiHidden;
        setPiiHidden(hide);
        setValues({
          bookingId: b.oemBookingId,
          dealerId: d.dealer.id,
          customerName: b.customerName ?? '',
          phone: hide ? '' : (b.phone ?? ''),
          email: hide ? '' : (b.email ?? ''),
          address: hide ? '' : (b.address ?? ''),
          city: b.city ?? '',
          state: b.state ?? '',
          pincode: hide ? '' : (b.pincode ?? ''),
          carModel: b.carModel ?? '',
          chargerSku: b.chargerSku.id,
          remarks: b.remarks ?? '',
          caseId: b.caseId ?? '',
          expectedDeliveryDate: b.expectedDeliveryDate ?? '',
        });
        setCurrentSku(b.chargerSku);
        setOemId(d.oem.id);
        setDealerLabel(`${d.dealer.name} (${d.dealer.dealerCode})`);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [isEdit, id]);

  const set = (k: keyof BookingInput) => (val: string) => {
    const next = { ...values, [k]: val };
    setValues(next);
    if (k === 'bookingId') setDuplicateId(null);
    if (submitted || touched[k]) setErrors(validate(next, isEdit));
  };
  const blur = (k: keyof BookingInput) => () => {
    setTouched((t) => ({ ...t, [k]: true }));
    setErrors(validate(values, isEdit));
  };
  const err = (k: keyof BookingInput) => (submitted || touched[k] ? errors[k] : undefined);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    setFormError(null);
    const v = validate(values, isEdit);
    setErrors(v);
    setOemError(!isEdit && !oemId ? 'Select the OEM first' : null);
    if (v.phone || v.email || v.pincode) setShowDetails(true);
    if (Object.keys(v).length || (!isEdit && !oemId)) return;

    setBusy(true);
    try {
      // Send only editable fields; the API rejects unknown keys.
      const { bookingId, customerName, phone, email, address, city, state, pincode, carModel, chargerSku, dealerId, remarks, caseId, expectedDeliveryDate } = values;
      const blank = (x: string | null | undefined) => (x && x.trim() ? x.trim() : null);
      const payload = {
        customerName: blank(customerName),
        ...(piiHidden ? {} : { phone: blank(phone), email: blank(email), address: blank(address), pincode: blank(pincode) }),
        city: blank(city),
        state: blank(state),

        carModel: blank(carModel),
        chargerSku,
        dealerId,
        remarks: blank(remarks),
        caseId: blank(caseId),
        expectedDeliveryDate: blank(expectedDeliveryDate),
      };
      if (isEdit) {
        await api(`/bookings/${encodeURIComponent(id!)}`, { method: 'PATCH', body: JSON.stringify(payload) });
        navigate(`/bookings/${encodeURIComponent(id!)}`);
      } else {
        const r = await api<{ publicId: string }>('/bookings', { method: 'POST', body: JSON.stringify({ bookingId, oemId, ...payload }) });
        navigate(`/bookings/${encodeURIComponent(r.publicId)}`);
      }
    } catch (ex) {
      if (ex instanceof ApiError && ex.code === 'DUPLICATE_BOOKING') {
        setDuplicateId(String(ex.details?.existingPublicId ?? ex.details?.existingBookingId ?? values.bookingId.toUpperCase()));
      } else if (ex instanceof ApiError && ex.code === 'VALIDATION_ERROR' && ex.details) {
        const fe: Errors = {};
        for (const [k, msgs] of Object.entries(ex.details)) fe[k as keyof BookingInput] = (msgs as string[])[0];
        setErrors(fe);
      } else if (ex instanceof ApiError && (ex.code === 'OEM_NOT_ACTIVE' || ex.code === 'OEM_REQUIRED' || ex.code === 'OEM_FORBIDDEN')) {
        setOemError(ex.message);
      } else if (ex instanceof ApiError && (ex.code === 'UNKNOWN_SKU' || ex.code === 'INACTIVE_SKU' || ex.code === 'SKU_NOT_FOR_OEM')) {
        setErrors((x) => ({ ...x, chargerSku: ex.message }));
      } else if (ex instanceof ApiError && ex.code === 'DUPLICATE_CASE_ID') {
        setErrors((x) => ({ ...x, caseId: `${ex.message}${ex.details?.existingPublicId ? ` (${String(ex.details.existingPublicId)})` : ''}` }));
      } else if (ex instanceof ApiError && ex.code === 'INVALID_DEALER') {
        setErrors((x) => ({ ...x, dealerId: ex.message }));
      } else {
        setFormError(ex instanceof Error ? ex.message : 'Something went wrong');
      }
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="p-space-lg">
        <Card>
          <EmptyState icon="error" title="Could not load this booking">
            {loadError}
          </EmptyState>
        </Card>
      </div>
    );
  }

  const cancelTo = isEdit ? `/bookings/${encodeURIComponent(id!)}` : '/bookings';
  const submitLabel = isEdit ? 'Save changes' : 'Create booking';

  return (
    <form className="flex flex-col p-space-lg gap-space-lg" onSubmit={onSubmit} noValidate>
      <PageHeader
        eyebrow={
          <>
            <Link to="/bookings" className="hover:text-primary">
              BOOKINGS
            </Link>
            <Icon name="chevron_right" className="text-xs" />
            <span className="text-secondary font-semibold">{isEdit ? `EDIT ${id}` : 'NEW BOOKING'}</span>
          </>
        }
        title={isEdit ? 'Edit Booking' : `Create New ${oemName ? `${oemName} ` : ''}EV Booking`}
        subtitle={
          isEdit ? (
            'Booking ID and stage statuses cannot be changed. Every change is saved in the audit log.'
          ) : (
            <>
              Creates the booking with <span className="text-secondary font-medium">Stage 1: Survey (PAUSE)</span> and{' '}
              <span className="text-secondary font-medium">Stage 2: Installation Kit (LOCKED)</span>.
            </>
          )
        }
        actions={
          <>
            <Link to={cancelTo}>
              <Button type="button">Cancel</Button>
            </Link>
            <Button type="submit" variant="primary" icon={isEdit ? 'save' : 'add_circle'} disabled={busy}>
              {busy ? 'Saving…' : submitLabel}
            </Button>
          </>
        }
      />

      {duplicateId && (
        <div role="alert" className="rounded-xl bg-gradient-to-r from-error-container via-surface-container-high to-surface-container-high p-space-md shadow-card border-l-4 border-bb-status-faulted flex flex-wrap items-center justify-between gap-space-md">
          <div className="flex items-start gap-space-sm">
            <div className="p-2 bg-bb-status-faulted/20 rounded-lg text-bb-status-faulted">
              <Icon name="gpp_maybe" className="text-xl" />
            </div>
            <div>
              <p className="font-label-ui text-label-ui text-on-surface uppercase tracking-wider">Booking already exists</p>
              <p className="font-body-sm text-body-sm text-on-surface-variant mt-0.5">
                {oemName || 'This OEM'} already has a booking with this ID (<span className="font-data-mono text-data-mono text-on-surface bg-surface-container-lowest px-1.5 py-0.5 rounded">{duplicateId}</span>).
                Duplicate bookings are blocked to prevent double invoicing. The same ID is allowed for a different OEM.
              </p>
            </div>
          </div>
          <Link
            to={`/bookings/${encodeURIComponent(duplicateId)}`}
            className="px-space-md py-1.5 rounded-lg bg-bb-status-faulted/20 text-error hover:bg-bb-status-faulted/30 font-label-ui text-label-ui flex items-center gap-1"
          >
            View booking {duplicateId}
            <Icon name="arrow_forward" className="text-sm" />
          </Link>
        </div>
      )}
      {formError && (
        <div role="alert" className="rounded-lg bg-bb-status-faulted/15 text-error px-space-md py-2 font-body-sm text-body-sm flex items-center gap-2">
          <Icon name="error" className="text-base" />
          {formError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-space-lg">
        {/* Vehicle & dealer */}
        <Card className="lg:col-span-5 p-space-lg flex flex-col gap-space-md overflow-visible">
          <SectionTitle icon="directions_car" title="Vehicle & Dealer" step="STEP 01" />
          {isEdit ? (
            <Input id="oemId" label="OEM" value={oemName} readOnly />
          ) : activeOems.length > 1 ? (
            <Select
              id="oemId"
              label="OEM"
              required
              value={oemId}
              onChange={(e) => {
                // A different OEM has its own dealers and SKUs: clear those choices.
                setOemId(e.target.value);
                setOemError(null);
                setDealerLabel(undefined);
                setValues((v) => ({ ...v, dealerId: '', chargerSku: '' }));
              }}
              error={oemError ?? undefined}
            >
              <option value="">Select the OEM</option>
              {activeOems.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          ) : (
            <>
              <Input id="oemId" label="OEM" value={oemName || 'No active OEM'} readOnly error={oemError ?? undefined} />
            </>
          )}
          <Input
            id="bookingId"
            label={`${oemName || 'OEM'} booking ID`}
            required
            value={values.bookingId}
            onChange={(e) => set('bookingId')(e.target.value)}
            onBlur={blur('bookingId')}
            disabled={isEdit}
            className="font-data-mono uppercase"
            placeholder="e.g. HND-2026-0001"
            error={duplicateId ? 'Booking already exists' : err('bookingId')}
          />
          <DealerPicker
            id="dealerId"
            oemId={oemId || undefined}
            value={values.dealerId}
            initialLabel={dealerLabel}
            onChange={(d) => {
              set('dealerId')(d.id);
              setTouched((t) => ({ ...t, dealerId: true }));
            }}
            error={err('dealerId')}
          />
          <Input
            id="caseId"
            label="Case ID (Tata Power)"
            value={values.caseId ?? ''}
            onChange={(e) => set('caseId')(e.target.value)}
            onBlur={blur('caseId')}
            className="font-data-mono"
            placeholder="Optional, e.g. TP-CASE-778812"
            error={err('caseId')}
          />
          <Input
            id="expectedDeliveryDate"
            type="date"
            label="Expected delivery date"
            value={values.expectedDeliveryDate ?? ''}
            onChange={(e) => set('expectedDeliveryDate')(e.target.value)}
            error={err('expectedDeliveryDate')}
          />
          <Input id="carModel" label="Car model" list="car-models" value={values.carModel} onChange={(e) => set('carModel')(e.target.value)} onBlur={blur('carModel')} error={err('carModel')} placeholder="Type or pick a model" />
          <datalist id="car-models">
            {carModels.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <Select
            id="chargerSku"
            label="Charger model (SKU)"
            required
            value={values.chargerSku}
            onChange={(e) => set('chargerSku')(e.target.value)}
            onBlur={blur('chargerSku')}
            error={err('chargerSku')}
          >
            <option value="">{!oemId ? 'Select the OEM first' : skus.length || currentSku ? 'Select a charger model' : `No SKUs enabled for ${oemName}. Ask an Admin.`}</option>
            {currentSku && !currentSku.active && (
              <option value={currentSku.id}>
                {currentSku.modelCode} – {currentSku.modelName} • inactive
              </option>
            )}
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.skuCode} – {s.modelName}
              </option>
            ))}
          </Select>
        </Card>

        {/* Customer & site */}
        <Card className="lg:col-span-7 p-space-lg flex flex-col gap-space-md">
          <button type="button" onClick={() => setShowDetails((x) => !x)} aria-expanded={showDetails} className="text-left">
            <SectionTitle icon="person_pin_circle" title="Customer & site details (optional)" step={showDetails ? 'HIDE' : 'SHOW'} />
          </button>
          {!showDetails && <p className="font-body-sm text-body-sm text-on-surface-variant">You can add these later from the booking page. The invoice is billed to the dealer.</p>}
          <div className={cx('flex flex-col gap-space-md', !showDetails && 'hidden')}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-md">
            <Input id="customerName" label="Customer full name" icon="person" value={values.customerName} onChange={(e) => set('customerName')(e.target.value)} onBlur={blur('customerName')} error={err('customerName')} />
            <Input
              id="phone"
              label="Mobile number"
              icon="call"
              inputMode="tel"
              disabled={piiHidden}
              placeholder={piiHidden ? 'Hidden for your account' : '98450 12345'}
              value={values.phone}
              onChange={(e) => set('phone')(e.target.value)}
              onBlur={blur('phone')}
              error={err('phone')}
            />
          </div>
          {piiHidden && <p className="font-body-sm text-body-sm text-on-surface-variant">Customer phone, email, address and pincode are hidden for your account and stay as they are.</p>}
          <Input id="email" label="Customer email" icon="mail" type="email" disabled={piiHidden} placeholder={piiHidden ? 'Hidden for your account' : undefined} value={values.email} onChange={(e) => set('email')(e.target.value)} onBlur={blur('email')} error={err('email')} />
          <TextArea id="address" label="Installation address" rows={2} disabled={piiHidden} placeholder={piiHidden ? 'Hidden for your account' : undefined} value={values.address} onChange={(e) => set('address')(e.target.value)} onBlur={blur('address')} error={err('address')} />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-md">
            <Input id="city" label="City" value={values.city} onChange={(e) => set('city')(e.target.value)} onBlur={blur('city')} error={err('city')} />
            <Select id="state" label="State" value={values.state} onChange={(e) => set('state')(e.target.value)} onBlur={blur('state')} error={err('state')}>
              <option value="">Select</option>
              {[...new Set([...INDIAN_STATES, values.state].filter(Boolean))].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Input
              id="pincode"
              label="Pincode"
              disabled={piiHidden}
              inputMode="numeric"
              maxLength={6}
              className="font-data-mono"
              value={values.pincode}
              onChange={(e) => set('pincode')(e.target.value.replace(/\D/g, ''))}
              onBlur={blur('pincode')}
              error={err('pincode')}
            />
          </div>
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-space-lg">
        <Card className="lg:col-span-5 p-space-lg flex flex-col gap-space-sm">
          <SectionTitle icon="notes" title="Remarks" />
          <TextArea
            id="remarks"
            label="Notes for the team (optional)"
            rows={4}
            maxLength={1000}
            placeholder="e.g. Customer prefers a survey visit after 4 PM; parking in basement 2."
            value={values.remarks ?? ''}
            onChange={(e) => set('remarks')(e.target.value)}
          />
        </Card>
        {!isEdit && (
          <Card className="lg:col-span-7 p-space-lg flex flex-col gap-space-md">
            <SectionTitle icon="payments" title="Two-Stage Payment" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-md">
              <StagePreview eyebrow="STAGE 01 • FIRST" title="Site Survey" gst={pricing?.survey} />
              <StagePreview eyebrow="STAGE 02 • AFTER SURVEY" title="Installation Kit" gst={pricing?.kit} locked />
            </div>
            <p className="font-body-sm text-body-sm text-on-surface-variant">Amounts come from Settings and are saved on the booking when it is created.</p>
          </Card>
        )}
      </div>

      <div className="bg-surface-container-low rounded-xl px-space-xl py-space-md flex flex-wrap items-center justify-end gap-space-md shadow-card">
        <Link to={cancelTo}>
          <Button type="button">{isEdit ? 'Discard changes' : 'Cancel'}</Button>
        </Link>
        <Button type="submit" variant="primary" icon={isEdit ? 'save' : 'add_circle'} disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}

function SectionTitle({ icon, title, step }: { icon: string; title: string; step?: string }) {
  return (
    <div className="flex items-center justify-between pb-space-sm border-b border-surface-container-high/60">
      <div className="flex items-center gap-2">
        <Icon name={icon} className="text-bb-blue-bright text-lg" />
        <h2 className="font-headline-sm text-headline-sm text-on-surface">{title}</h2>
      </div>
      {step && <span className="font-label-caps text-label-caps text-secondary bg-surface-container px-2 py-0.5 rounded">{step}</span>}
    </div>
  );
}
