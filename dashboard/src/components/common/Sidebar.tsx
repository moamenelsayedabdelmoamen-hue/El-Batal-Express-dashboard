import React, { useState } from 'react';
import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  Send,
  UtensilsCrossed,
  Bike,
  ShoppingBag,
  CreditCard,
  Receipt,
  Settings,
  LogOut,
  ShieldCheck,
  X,
  UserRound,
  FileSpreadsheet,
  Compass,
  CalendarClock,
  ClipboardCheck,
  Package,
  UserCheck,
  Wallet,
  BellRing,
  Sparkles,
  ChartNoAxesCombined,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useNotifications } from '../../contexts/NotificationContext';
import appLogo from '../../assets/images/elbatal_logo_1789202744301.jpg';
import { AdminProfileModal } from './AdminProfileModal';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeCount?: number;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose }) => {
  const { user, logout } = useAuth();
  const {
    pendingSubscriptionRequestsCount,
    pendingCaptainRegistrationsCount,
  } = useNotifications();
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  const navGroups: NavGroup[] = [
    {
      title: 'التشغيل المباشر',
      items: [
        { to: '/dashboard', label: 'لوحة التحكم الرئيسية', icon: LayoutDashboard },
        { to: '/ai-assistant', label: 'مساعد البطل الذكي', icon: Sparkles },
        { to: '/live-map', label: 'الخريطة المباشرة', icon: Compass },
        { to: '/send-order', label: 'إرسال طلب لكابتن', icon: Send },
        { to: '/orders', label: 'الطلبات', icon: ShoppingBag },
        { to: '/reports', label: 'التقارير', icon: ChartNoAxesCombined },
      ],
    },
    {
      title: 'إدارة الأسطول',
      items: [
        { to: '/captains', label: 'الكباتن', icon: Bike },
        { to: '/shifts', label: 'شفتات العمل', icon: CalendarClock },
        {
          to: '/captain-registrations',
          label: 'طلبات تسجيل الكباتن',
          icon: UserCheck,
          badgeCount: pendingCaptainRegistrationsCount,
        },
        { to: '/captain-notifications', label: 'إشعارات الكباتن', icon: BellRing },
      ],
    },
    {
      title: 'التجار والاشتراكات',
      items: [
        { to: '/merchants', label: 'التجار', icon: UtensilsCrossed },
        { to: '/merchant-notifications', label: 'إشعارات التجار', icon: BellRing },
        { to: '/packages', label: 'الباقات', icon: Package },
        {
          to: '/subscription-requests',
          label: 'طلبات فودافون كاش',
          icon: ClipboardCheck,
          badgeCount: pendingSubscriptionRequestsCount,
        },
        { to: '/subscriptions', label: 'الاشتراكات', icon: CreditCard },
      ],
    },
    {
      title: 'المالية والتقارير',
      items: [
        { to: '/wallet', label: 'المحفظة', icon: Wallet },
        { to: '/payments', label: 'المدفوعات', icon: Receipt },
        { to: '/sheets', label: 'Google Sheets', icon: FileSpreadsheet },
      ],
    },
    {
      title: 'النظام',
      items: [
        { to: '/admins', label: 'المسؤولون', icon: UserRound },
        { to: '/settings', label: 'الإعدادات', icon: Settings },
      ],
    },
  ];

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-40 bg-black/75 backdrop-blur-xs lg:hidden"
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="القائمة الجانبية"
        className={`fixed top-0 bottom-0 right-0 z-50 w-72 bg-[#0d1017] border-l border-[#1f2633] flex flex-col transition-transform duration-300 ease-in-out lg:translate-x-0 ${
          isOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Brand header */}
        <div className="px-5 py-4 border-b border-[#1f2633] flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl overflow-hidden bg-black border border-amber-500/40 flex items-center justify-center shrink-0 shadow-lg shadow-amber-500/10 p-0.5">
              <img
                src={appLogo}
                alt="شعار البطل إكسبريس"
                className="w-full h-full object-contain rounded-lg"
                referrerPolicy="no-referrer"
              />
            </div>
            <div className="min-w-0">
              <span className="font-extrabold text-[15px] tracking-wide text-zinc-100 block truncate">
                البطل إكسبريس
              </span>
              <span className="text-[11px] font-semibold text-amber-400/90 font-['Outfit',sans-serif] tracking-wide">
                El Batal Express
              </span>
            </div>
          </div>

          <button
            onClick={onClose}
            className="lg:hidden p-1.5 text-zinc-400 hover:text-zinc-100 rounded-lg hover:bg-zinc-800/60 cursor-pointer"
            aria-label="إغلاق القائمة"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Grouped navigation list */}
        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
          {navGroups.map((group) => (
            <div key={group.title} className="space-y-1">
              <div className="px-3 pb-1 text-[10px] font-bold text-zinc-500 tracking-wide">
                {group.title}
              </div>

              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={onClose}
                    className={({ isActive }) =>
                      `relative flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-semibold transition-all group ${
                        isActive
                          ? 'bg-amber-500/12 text-amber-400 border border-amber-500/25 shadow-sm'
                          : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#141923] border border-transparent'
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute right-0 top-2 bottom-2 w-1 rounded-l-full bg-amber-400"
                          />
                        )}
                        <div className="flex items-center gap-3 min-w-0">
                          <Icon
                            className={`w-[18px] h-[18px] shrink-0 transition-colors ${
                              isActive
                                ? 'text-amber-400'
                                : 'text-zinc-500 group-hover:text-amber-400'
                            }`}
                          />
                          <span className="truncate">{item.label}</span>
                        </div>
                        {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                          <span
                            className={`min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-mono font-black tabular-nums flex items-center justify-center shrink-0 ${
                              isActive
                                ? 'bg-amber-500 text-zinc-950'
                                : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                            }`}
                            aria-label={`${item.badgeCount} طلب بانتظار المراجعة`}
                          >
                            {item.badgeCount > 99 ? '99+' : item.badgeCount}
                          </span>
                        )}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Bottom User info & Logout */}
        <div className="p-3.5 border-t border-[#1f2633] bg-[#090b10]/80 space-y-2">
          <button
            type="button"
            onClick={() => setIsProfileModalOpen(true)}
            className="w-full text-right p-2.5 rounded-xl bg-[#0f131b] hover:bg-[#141923] border border-[#1f2633] hover:border-amber-500/35 transition-all cursor-pointer group"
            title="الملف التعريفي لمسؤول النظام (تعديل كلمة السر)"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg overflow-hidden bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center font-black text-sm shrink-0">
                {user?.photoURL ? (
                  <img src={user.photoURL} alt="" className="w-full h-full object-cover" />
                ) : (
                  user?.displayName ? user.displayName.charAt(0) : 'م'
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-zinc-100 group-hover:text-amber-400 transition-colors truncate">
                  {user?.displayName || 'مدير النظام'}
                </p>
                <div className="flex items-center gap-1 mt-0.5">
                  <ShieldCheck className="w-3 h-3 text-amber-400 shrink-0" />
                  <span className="text-[10px] font-medium text-zinc-400 truncate">
                    {user?.email || 'مدير النظام'}
                  </span>
                </div>
              </div>
            </div>
          </button>

          <button
            onClick={() => logout()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-bold text-rose-400 hover:bg-rose-500/10 border border-rose-500/15 hover:border-rose-500/30 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      {/* Admin Profile Modal */}
      <AdminProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />
    </>
  );
};
