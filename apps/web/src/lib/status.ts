import type { ChipTone } from '../components/ui';
import type { StageStatus } from './api';

export const STAGE_STATUS: Record<StageStatus, { label: string; tone: ChipTone; icon: string }> = {
  PAUSE: { label: 'Pause', tone: 'danger', icon: 'pause_circle' },
  INITIATE_SURVEY: { label: 'Initiate Survey', tone: 'success', icon: 'check_circle' },
  LOCKED: { label: 'Locked', tone: 'muted', icon: 'lock' },
  KIT_PAYMENT_PENDING: { label: 'Kit Payment Pending', tone: 'warning', icon: 'pending' },
  INITIATE_INSTALLATION: { label: 'Initiate Installation', tone: 'success', icon: 'local_shipping' },
};

export const SURVEY_STATUSES: StageStatus[] = ['PAUSE', 'INITIATE_SURVEY'];
export const KIT_STATUSES: StageStatus[] = ['LOCKED', 'KIT_PAYMENT_PENDING', 'INITIATE_INSTALLATION'];

/** Plain-language names for timeline events. */
export const EVENT_LABEL: Record<string, { title: string; tone: ChipTone; dot: string }> = {
  BOOKING_CREATED: { title: 'Booking created', tone: 'muted', dot: 'bg-surface-container-highest' },
  STAGE_CREATED: { title: 'Stage created', tone: 'muted', dot: 'bg-surface-container-high' },
  BOOKING_UPDATED: { title: 'Booking details edited', tone: 'primary', dot: 'bg-primary-container' },
  REQUEST_CREATED: { title: 'Payment request created', tone: 'muted', dot: 'bg-surface-container-high' },
  REQUEST_SENT: { title: 'Payment request sent', tone: 'info', dot: 'bg-bb-status-charging' },
  PAYMENT_RECEIVED: { title: 'Payment received', tone: 'success', dot: 'bg-bb-status-available' },
  REQUEST_CANCELLED: { title: 'Payment request cancelled', tone: 'danger', dot: 'bg-bb-status-faulted' },
  PAYMENT_REQUEST_CREATED: { title: 'Payment request created', tone: 'muted', dot: 'bg-surface-container-high' },
  PAYMENT_REQUEST_SENT: { title: 'Payment request emailed', tone: 'info', dot: 'bg-bb-status-charging' },
  PAYMENT_REQUEST_RESENT: { title: 'Payment request re-sent', tone: 'info', dot: 'bg-bb-status-charging' },
  PAYMENT_REQUEST_CANCELLED: { title: 'Payment request cancelled', tone: 'danger', dot: 'bg-bb-status-faulted' },
  PAYMENT_CAPTURED: { title: 'Payment received', tone: 'success', dot: 'bg-bb-status-available' },
  PAYMENT_FAILED: { title: 'Payment attempt failed', tone: 'danger', dot: 'bg-bb-status-faulted' },
  STAGE_PAID: { title: 'Stage paid', tone: 'success', dot: 'bg-bb-status-available' },
  KIT_UNLOCKED: { title: 'Installation kit unlocked', tone: 'success', dot: 'bg-bb-status-available' },
  KIT_RELOCKED: { title: 'Installation kit locked again', tone: 'warning', dot: 'bg-bb-status-preparing' },
  STAGE_UNPAID: { title: 'Stage back to unpaid', tone: 'warning', dot: 'bg-bb-status-preparing' },
  QR_CLOSED: { title: 'QR closed by Razorpay', tone: 'warning', dot: 'bg-bb-status-preparing' },
  QR_REISSUED: { title: 'New QR issued', tone: 'info', dot: 'bg-bb-status-charging' },
  DUPLICATE_PAYMENT: { title: 'Duplicate payment (needs refund)', tone: 'danger', dot: 'bg-bb-status-faulted' },
  AMOUNT_MISMATCH: { title: 'Amount mismatch', tone: 'danger', dot: 'bg-bb-status-faulted' },
  INVOICE_CREATED: { title: 'Invoice number reserved', tone: 'primary', dot: 'bg-primary-container' },
  EMAIL_SENT: { title: 'Email to dealer', tone: 'info', dot: 'bg-secondary-container' },
  EMAIL_FAILED: { title: 'Email to dealer failed', tone: 'danger', dot: 'bg-bb-status-faulted' },
  INVOICE_RETRY: { title: 'Invoice retried', tone: 'warning', dot: 'bg-bb-status-preparing' },
  REFUND_REQUESTED: { title: 'Refund requested', tone: 'warning', dot: 'bg-bb-status-finishing' },
  REFUND_APPROVED: { title: 'Refund approved', tone: 'primary', dot: 'bg-primary-container' },
  REFUND_REJECTED: { title: 'Refund rejected', tone: 'muted', dot: 'bg-surface-container-high' },
  REFUND_SUBMITTED: { title: 'Refund sent to Razorpay', tone: 'info', dot: 'bg-bb-status-charging' },
  REFUND_PROCESSED: { title: 'Refund processed', tone: 'success', dot: 'bg-bb-status-finishing' },
  REFUND_FAILED: { title: 'Refund failed', tone: 'danger', dot: 'bg-bb-status-faulted' },
};

export const REQUEST_STATUS: Record<string, { label: string; tone: ChipTone }> = {
  CREATED: { label: 'Not emailed', tone: 'warning' },
  SENT: { label: 'Sent', tone: 'info' },
  PAID: { label: 'Paid', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};

/** Invoice status = Zoho Books sync status. The payment is already received for every invoice. */
export const INVOICE_STATUS: Record<string, { label: string; tone: ChipTone; icon: string; hint: string }> = {
  CREATED: { label: 'In Zoho', tone: 'success', icon: 'check_circle', hint: 'Payment received. Invoice created in Zoho Books.' },
  PENDING: { label: 'Zoho pending', tone: 'warning', icon: 'schedule', hint: 'Payment received. Invoice not yet created in Zoho Books.' },
  FAILED: { label: 'Zoho failed', tone: 'danger', icon: 'error', hint: 'Payment received. Creating the invoice in Zoho Books failed. Use Retry.' },
};

export const REFUND_STATUS: Record<string, { label: string; tone: ChipTone; icon: string }> = {
  REQUESTED: { label: 'Requested', tone: 'info', icon: 'hourglass_top' },
  APPROVED: { label: 'Approved', tone: 'primary', icon: 'task_alt' },
  REJECTED: { label: 'Rejected', tone: 'muted', icon: 'close' },
  PROCESSING: { label: 'Processing', tone: 'info', icon: 'sync' },
  PROCESSED: { label: 'Processed', tone: 'success', icon: 'check_circle' },
  FAILED: { label: 'Failed', tone: 'danger', icon: 'warning' },
};

export const CHANNEL_LABEL = { RAZORPAY_LINK: 'Razorpay link', RAZORPAY_QR: 'UPI QR' } as const;

export const STAGE_NAME = { SURVEY: 'Survey', INSTALLATION_KIT: 'Installation Kit' } as const;

export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];

export const CAR_MODELS = ['Honda Elevate EV', 'Honda e:Ny1'];
