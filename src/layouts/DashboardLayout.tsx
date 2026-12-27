import React, { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from '../components/common/Sidebar';
import { Header } from '../components/common/Header';
import { InDashboardAlertBanner } from '../components/common/NotificationCenter';
import { BatalAiAssistant } from '../components/common/BatalAiAssistant';
import { NotificationProvider } from '../contexts/NotificationContext';

export const DashboardLayout: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('elbatal-dashboard-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const location = useLocation();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('elbatal-dashboard-theme', theme);
    } catch {
      // The theme still works for this session when storage is unavailable.
    }
  }, [theme]);

  const getPageTitle = (pathname: string): string => {
    if (pathname.includes('/live-map')) return 'الخريطة المباشرة والمواقع الحية';
    if (pathname.includes('/send-order')) return 'إرسال طلب إلى كابتن التوصيل';
    if (pathname.includes('/captain-notifications')) return 'إرسال إشعارات للكباتن';
    if (pathname.includes('/shifts')) return 'إدارة شفتات وساعات عمل الكباتن';
    if (pathname.includes('/merchants') || pathname.includes('/restaurants')) return 'إدارة التجار';
    if (pathname.includes('/wallet')) return 'محافظ الكباتن';
    if (pathname.includes('/captains')) return 'إدارة الكباتن';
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
  };

  return (
    <NotificationProvider>
      <div className="min-h-screen bg-[#090b10] text-zinc-100 flex flex-row-reverse" dir="rtl">
      <Sidebar isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />
      <div className="flex-1 min-w-0 flex flex-col lg:mr-72 transition-all duration-300">
        <Header
          title={getPageTitle(location.pathname)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}
        />
        <InDashboardAlertBanner />
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
        <BatalAiAssistant />
      </div>
      </div>
    </NotificationProvider>
  );
};
