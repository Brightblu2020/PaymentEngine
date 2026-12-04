import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { RequireAuth, useAuth } from './lib/auth';
import { NAV_ITEMS, SETTINGS_PERMS } from './lib/nav';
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
import { Settlements } from './pages/Settlements';
import { WarrantyTracker } from './pages/Warranty';
import { Accounts } from './pages/Accounts';
import { DealerBookingDetail, DealerBookings, DealerDashboard, DealerInvoices, DealerPayments, DealerPending, DealerRefunds, DealerReports } from './pages/dealer/DealerPortal';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { ForgotPassword, PasswordLinkPage } from './pages/AccountPages';
import { Placeholder } from './pages/Placeholder';

/** OEM settings tabs (any of them opens the page). */
const OEM_SETTINGS_PERMS = ['settings.oems', 'settings.pricing', 'settings.email_templates', 'settings.dealers', 'settings.users'];

/** Staff and OEM users start on the Dashboard; dealer users on the dealer portal. */
function Home() {
  const { user } = useAuth();
  return user?.orgType === 'DEALER' ? <Navigate to="/dealer" replace /> : <Dashboard />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/set-password" element={<PasswordLinkPage key="invite" type="invite" />} />
      <Route path="/reset-password" element={<PasswordLinkPage key="reset" type="reset" />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route path="/dashboard" element={<Home />} />
        <Route path="/bookings" element={<RequireAuth perms={['bookings.view']}><Bookings /></RequireAuth>} />
        <Route path="/bookings/new" element={<RequireAuth perms={['bookings.create']}><BookingForm key="create" mode="create" /></RequireAuth>} />
        <Route path="/bookings/:id" element={<RequireAuth perms={['bookings.view']}><BookingDetail /></RequireAuth>} />
        <Route path="/bookings/:id/edit" element={<RequireAuth perms={['bookings.edit']}><BookingForm key="edit" mode="edit" /></RequireAuth>} />
        <Route path="/invoices" element={<RequireAuth perms={['invoices.view']}><Invoices /></RequireAuth>} />
        <Route path="/dealer-dues" element={<RequireAuth perms={['dealer_dues.view']}><DealerDues /></RequireAuth>} />
        <Route path="/dealer-dues/:id" element={<RequireAuth perms={['dealer_dues.view']}><DealerDuesDetail /></RequireAuth>} />
        <Route path="/refunds" element={<RequireAuth perms={['refunds.view']}><Refunds /></RequireAuth>} />
        <Route path="/reconciliation" element={<RequireAuth perms={['reconciliation.view']}><Reconciliation /></RequireAuth>} />
        <Route path="/audit-log" element={<RequireAuth perms={['audit.view']}><AuditLog /></RequireAuth>} />
        <Route path="/reports" element={<RequireAuth perms={['reports.view']}><Reports /></RequireAuth>} />
        <Route path="/search" element={<SearchResults />} />
        <Route path="/settings" element={<RequireAuth perms={SETTINGS_PERMS}><Settings /></RequireAuth>} />
        <Route path="/settings/oems/:id" element={<RequireAuth perms={OEM_SETTINGS_PERMS}><OemSettings /></RequireAuth>} />
        <Route path="/payment-batches" element={<RequireAuth perms={['batches.view']}><PaymentBatches /></RequireAuth>} />
        <Route path="/settlements" element={<RequireAuth perms={['settlements.view']}><Settlements /></RequireAuth>} />
        <Route path="/warranty" element={<RequireAuth perms={['warranty.view']}><WarrantyTracker /></RequireAuth>} />
        <Route path="/accounts" element={<RequireAuth perms={['accounts.view']}><Accounts /></RequireAuth>} />
        <Route path="/dealer" element={<RequireAuth org="DEALER"><DealerDashboard /></RequireAuth>} />
        <Route path="/dealer/bookings" element={<RequireAuth org="DEALER"><DealerBookings /></RequireAuth>} />
        <Route path="/dealer/bookings/:ref" element={<RequireAuth org="DEALER"><DealerBookingDetail /></RequireAuth>} />
        <Route path="/dealer/pending" element={<RequireAuth org="DEALER"><DealerPending /></RequireAuth>} />
        <Route path="/dealer/payments" element={<RequireAuth org="DEALER"><DealerPayments /></RequireAuth>} />
        <Route path="/dealer/invoices" element={<RequireAuth org="DEALER"><DealerInvoices /></RequireAuth>} />
        <Route path="/dealer/refunds" element={<RequireAuth org="DEALER"><DealerRefunds /></RequireAuth>} />
        <Route path="/dealer/reports" element={<RequireAuth org="DEALER"><DealerReports /></RequireAuth>} />
        <Route path="/dealer/warranty" element={<RequireAuth org="DEALER"><WarrantyTracker dealer /></RequireAuth>} />
        {NAV_ITEMS.filter((i) => !['/dashboard', '/bookings', '/dealer-dues', '/invoices', '/refunds', '/reconciliation', '/audit-log', '/reports', '/settings', '/payment-batches'].includes(i.path) && !i.path.startsWith('/dealer')).map((i) => (
          <Route
            key={i.path}
            path={i.path}
            element={
              <RequireAuth perms={i.perms}>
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
