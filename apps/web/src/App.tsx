import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { RequireAuth, useAuth } from './lib/auth';
import { BOOKING_ROLES, BOOKING_VIEW_ROLES, NAV_ITEMS } from './lib/nav';
import { BookingDetail } from './pages/BookingDetail';
import { BookingForm } from './pages/BookingForm';
import { Bookings } from './pages/Bookings';
import { DealerDues, DealerDuesDetail } from './pages/DealerDues';
import { Invoices } from './pages/Invoices';
import { AuditLog } from './pages/AuditLog';
import { Reconciliation } from './pages/Reconciliation';
import { Refunds } from './pages/Refunds';
import { Reports } from './pages/Reports';
import { SearchResults } from './pages/SearchResults';
import { Settings } from './pages/Settings';
import { OemSettings } from './pages/Oems';
import { PaymentBatches } from './pages/PaymentBatches';
import { DealerBookingDetail, DealerBookings, DealerDashboard, DealerInvoices, DealerPayments, DealerPending, DealerRefunds, DealerReports } from './pages/dealer/DealerPortal';
import type { Role } from './lib/api';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { Placeholder } from './pages/Placeholder';

/** Dealer portal screens: dealer users only. */
const DEALER: Role[] = ['DEALER_USER'];

/** Staff and OEM users start on the Dashboard; dealer users on the dealer portal. */
function Home() {
  const { user } = useAuth();
  return user?.orgType === 'DEALER' ? <Navigate to="/dealer" replace /> : <Dashboard />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route path="/dashboard" element={<Home />} />
        <Route path="/bookings" element={<RequireAuth roles={BOOKING_VIEW_ROLES}><Bookings /></RequireAuth>} />
        <Route path="/bookings/new" element={<RequireAuth roles={BOOKING_ROLES}><BookingForm key="create" mode="create" /></RequireAuth>} />
        <Route path="/bookings/:id" element={<RequireAuth roles={BOOKING_VIEW_ROLES}><BookingDetail /></RequireAuth>} />
        <Route path="/bookings/:id/edit" element={<RequireAuth roles={BOOKING_ROLES}><BookingForm key="edit" mode="edit" /></RequireAuth>} />
        <Route path="/invoices" element={<Invoices />} />
        <Route path="/dealer-dues" element={<RequireAuth roles={BOOKING_ROLES}><DealerDues /></RequireAuth>} />
        <Route path="/dealer-dues/:id" element={<RequireAuth roles={BOOKING_ROLES}><DealerDuesDetail /></RequireAuth>} />
        <Route path="/refunds" element={<RequireAuth roles={BOOKING_VIEW_ROLES}><Refunds /></RequireAuth>} />
        <Route path="/reconciliation" element={<RequireAuth roles={['ADMIN', 'MANAGER']}><Reconciliation /></RequireAuth>} />
        <Route path="/audit-log" element={<RequireAuth roles={['ADMIN', 'MANAGER']}><AuditLog /></RequireAuth>} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/search" element={<SearchResults />} />
        <Route path="/settings" element={<RequireAuth roles={['ADMIN']}><Settings /></RequireAuth>} />
        <Route path="/settings/oems/:id" element={<RequireAuth roles={['ADMIN']}><OemSettings /></RequireAuth>} />
        <Route path="/payment-batches" element={<RequireAuth roles={['ADMIN', 'MANAGER', 'ACCOUNTANT']}><PaymentBatches /></RequireAuth>} />
        <Route path="/dealer" element={<RequireAuth roles={DEALER}><DealerDashboard /></RequireAuth>} />
        <Route path="/dealer/bookings" element={<RequireAuth roles={DEALER}><DealerBookings /></RequireAuth>} />
        <Route path="/dealer/bookings/:ref" element={<RequireAuth roles={DEALER}><DealerBookingDetail /></RequireAuth>} />
        <Route path="/dealer/pending" element={<RequireAuth roles={DEALER}><DealerPending /></RequireAuth>} />
        <Route path="/dealer/payments" element={<RequireAuth roles={DEALER}><DealerPayments /></RequireAuth>} />
        <Route path="/dealer/invoices" element={<RequireAuth roles={DEALER}><DealerInvoices /></RequireAuth>} />
        <Route path="/dealer/refunds" element={<RequireAuth roles={DEALER}><DealerRefunds /></RequireAuth>} />
        <Route path="/dealer/reports" element={<RequireAuth roles={DEALER}><DealerReports /></RequireAuth>} />
        {NAV_ITEMS.filter((i) => !['/dashboard', '/bookings', '/dealer-dues', '/invoices', '/refunds', '/reconciliation', '/audit-log', '/reports', '/settings', '/payment-batches'].includes(i.path) && !i.path.startsWith('/dealer')).map((i) => (
          <Route
            key={i.path}
            path={i.path}
            element={
              <RequireAuth roles={i.roles}>
                <Placeholder title={i.label} icon={i.icon} />
              </RequireAuth>
            }
          />
        ))}
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
