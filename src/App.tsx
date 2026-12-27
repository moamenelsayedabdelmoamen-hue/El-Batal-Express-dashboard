import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import { ProtectedRoute } from './routes/ProtectedRoute';
// Keep route components out of the initial entry bundle; load each screen when visited.
const DashboardLayout = lazy(() => import('./layouts/DashboardLayout').then((m) => ({ default: m.DashboardLayout })));
const LoginPage = lazy(() => import('./pages/Login').then((m) => ({ default: m.LoginPage })));
const RegisterAdminPage = lazy(() => import('./pages/RegisterAdmin').then((m) => ({ default: m.RegisterAdminPage })));
const LandingPage = lazy(() => import('./pages/Landing').then((m) => ({ default: m.LandingPage })));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicy').then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsOfServicePage = lazy(() => import('./pages/TermsOfService').then((m) => ({ default: m.TermsOfServicePage })));

// Keep public entry pages in the initial bundle; load admin-only screens on demand.
const DashboardPage = lazy(() => import('./pages/Dashboard').then((m) => ({ default: m.DashboardPage })));
const RestaurantsPage = lazy(() => import('./pages/Restaurants').then((m) => ({ default: m.RestaurantsPage })));
const WalletPage = lazy(() => import('./pages/Wallet').then((m) => ({ default: m.WalletPage })));
const CaptainsPage = lazy(() => import('./pages/Captains').then((m) => ({ default: m.CaptainsPage })));
const OrdersPage = lazy(() => import('./pages/Orders').then((m) => ({ default: m.OrdersPage })));
const SubscriptionsPage = lazy(() => import('./pages/Subscriptions').then((m) => ({ default: m.SubscriptionsPage })));
const SubscriptionRequestsPage = lazy(() => import('./pages/SubscriptionRequests').then((m) => ({ default: m.SubscriptionRequestsPage })));
const PackagesPage = lazy(() => import('./pages/Packages').then((m) => ({ default: m.PackagesPage })));
const PaymentsPage = lazy(() => import('./pages/Payments').then((m) => ({ default: m.PaymentsPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
const SendOrderPage = lazy(() => import('./pages/SendOrder').then((m) => ({ default: m.SendOrderPage })));
const AdminsPage = lazy(() => import('./pages/Admins').then((m) => ({ default: m.AdminsPage })));
const GoogleSheetsPage = lazy(() => import('./pages/GoogleSheets').then((m) => ({ default: m.GoogleSheetsPage })));
const LiveMapPage = lazy(() => import('./pages/LiveMap').then((m) => ({ default: m.LiveMapPage })));
const CaptainShiftsPage = lazy(() => import('./pages/CaptainShifts').then((m) => ({ default: m.CaptainShiftsPage })));
const CaptainRegistrationsPage = lazy(() => import('./pages/CaptainRegistrations').then((m) => ({ default: m.CaptainRegistrationsPage })));
const CaptainNotificationsPage = lazy(() => import('./pages/CaptainNotifications').then((m) => ({ default: m.CaptainNotificationsPage })));

function AdminRouteFallback() {
  return (
    <div role="status" aria-live="polite" className="min-h-[40vh] flex items-center justify-center text-sm text-zinc-400">
      جاري تحميل الصفحة...
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Suspense fallback={<AdminRouteFallback />}>
              <Routes>
                {/* Public Brand & Verification Routes (No Authentication Required) */}
                <Route path="/" element={<Navigate to="/home" replace />} />
                <Route path="/home" element={<LandingPage />} />
                <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
                <Route path="/terms-of-service" element={<TermsOfServicePage />} />

                {/* Public authentication routes */}
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register-admin" element={<RegisterAdminPage />} />

                {/* Protected Admin Routes */}
                <Route element={<ProtectedRoute />}>
                  <Route element={<DashboardLayout />}>
                    <Route path="/dashboard" element={<DashboardPage />} />
                    <Route path="/live-map" element={<LiveMapPage />} />
                    <Route path="/send-order" element={<SendOrderPage />} />
                    <Route path="/shifts" element={<CaptainShiftsPage />} />
                    <Route path="/merchants" element={<RestaurantsPage />} />
                    <Route path="/merchants/:restaurantId/orders" element={<OrdersPage />} />
                    <Route path="/restaurants" element={<Navigate to="/merchants" replace />} />
                    <Route path="/restaurants/:restaurantId/orders" element={<OrdersPage />} />
                    <Route path="/captains" element={<CaptainsPage />} />
                    <Route path="/wallet" element={<WalletPage />} />
                    <Route path="/captain-registrations" element={<CaptainRegistrationsPage />} />
                    <Route path="/captain-notifications" element={<CaptainNotificationsPage />} />
                    <Route path="/orders" element={<OrdersPage />} />
                    <Route path="/packages" element={<PackagesPage />} />
                    <Route path="/subscription-requests" element={<SubscriptionRequestsPage />} />
                    <Route path="/subscriptions" element={<SubscriptionsPage />} />
                    <Route path="/payments" element={<PaymentsPage />} />
                    <Route path="/sheets" element={<GoogleSheetsPage />} />
                    <Route path="/admins" element={<AdminsPage />} />
                    <Route path="/admins/new" element={<RegisterAdminPage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                  </Route>
                </Route>

                {/* Fallback redirects to public landing page */}
                <Route path="*" element={<Navigate to="/home" replace />} />
              </Routes>
          </Suspense>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
