import React, { useState, useEffect } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { Sidebar } from '../components/common/Sidebar';
import { Header } from '../components/common/Header';
import { CommandPalette } from '../components/common/CommandPalette';
import { InDashboardAlertBanner } from '../components/common/NotificationCenter';
import { NotificationProvider } from '../contexts/NotificationContext';
import { BatalAiAssistant } from '../components/common/BatalAiAssistant';

function getPageTitle(pathname: string): string {
  if (pathname.includes('/reports')) return 'مركز التقارير والتحليلات';
  if (pathname.includes('/ai-assistant')) return 'مساعد البطل الذكي';
  if (pathname.includes('/live-map')) return 'الخريطة المباشرة والمواقع الحية';
  if (pathname.includes('/send-order')) return 'إرسال طلب إلى كابتن التوصيل';
  if (pathname.includes('/shifts')) return 'إدارة شفتات وساعات عمل الكباتن';
  if (pathname.includes('/merchants') || pathname.includes('/restaurants')) return 'إدارة التجار';
  if (pathname.includes('/captain-registrations')) return 'طلبات تسجيل الكباتن';
  if (pathname.includes('/captain-notifications')) return 'إشعارات الكباتن';
  if (pathname.includes('/merchant-notifications')) return 'إشعارات التجار';
  if (pathname.includes('/captains')) return 'إدارة الكباتن';
  if (pathname.includes('/wallet')) return 'محفظة الكباتن والأرصدة';
  if (pathname.includes('/orders')) return 'إدارة الطلبات';
  if (pathname.includes('/packages')) return 'إدارة الباقات وإعدادات فودافون كاش';
  if (pathname.includes('/subscription-requests')) return 'طلبات فودافون كاش';
  if (pathname.includes('/subscriptions')) return 'إدارة الاشتراكات';
  if (pathname.includes('/payments')) return 'المدفوعات والمعاملات';
  if (pathname.includes('/sheets')) return 'تكامل وجداول Google Sheets';
  if (pathname.includes('/admins/new')) return 'تسجيل مسؤول جديد';
  if (pathname.includes('/admins')) return 'إضافة وإدارة المسؤولين';
  if (pathname.includes('/settings')) return 'إعدادات النظام والشركة';
  return 'لوحة التحكم الرئيسية';
}

export const DashboardLayout: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('elbatal-dashboard-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const location = useLocation();
  const pageTitle = getPageTitle(location.pathname);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('elbatal-dashboard-theme', theme);
    } catch {
      // Theme remains available for the current session if storage is unavailable.
    }
  }, [theme]);
  const isHomeDashboard = location.pathname === '/dashboard' || location.pathname === '/';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <NotificationProvider>
      <div className="min-h-screen bg-[#090b10] text-zinc-100 flex flex-row-reverse" dir="rtl">
      {/* Sidebar on right in RTL */}
      <Sidebar isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />

      {/* Main content area */}
      <div className="flex-1 min-w-0 flex flex-col lg:mr-72 transition-all duration-300">
        <Header
          title={pageTitle}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}
        />

        {/* Real-Time In-Dashboard Alert Banner for New Orders & Captain Assignment Failures */}
        <InDashboardAlertBanner />

        <main className="flex-1 p-4 sm:p-6 lg:p-7 w-full max-w-[1680px] mx-auto">
          {!isHomeDashboard && (
            <nav aria-label="مسار التنقل" className="mb-4 flex items-center gap-2 text-[11px] text-zinc-500">
              <Link to="/dashboard" className="hover:text-amber-400 transition-colors">
                الرئيسية
              </Link>
              <span>/</span>
              <span className="text-zinc-300 font-semibold">{pageTitle}</span>
            </nav>
          )}
          <Outlet />
        </main>
      </div>

      <CommandPalette isOpen={searchOpen} onClose={() => setSearchOpen(false)} />
      <BatalAiAssistant />
      </div>
    </NotificationProvider>
  );
};
