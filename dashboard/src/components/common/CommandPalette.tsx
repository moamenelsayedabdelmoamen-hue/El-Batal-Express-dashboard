import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  X,
  ArrowLeft,
  LayoutDashboard,
  Compass,
  Send,
  ShoppingBag,
  Bike,
  CalendarClock,
  UserCheck,
  BellRing,
  UtensilsCrossed,
  Package,
  ClipboardCheck,
  CreditCard,
  Wallet,
  Receipt,
  FileSpreadsheet,
  UserRound,
  Settings,
} from 'lucide-react';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

interface CommandItem {
  to: string;
  label: string;
  group: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
}

const COMMAND_ITEMS: CommandItem[] = [
  { to: '/dashboard', label: 'لوحة التحكم الرئيسية', group: 'التشغيل المباشر', keywords: 'dashboard home main رئيسية مؤشرات', icon: LayoutDashboard },
  { to: '/live-map', label: 'الخريطة المباشرة', group: 'التشغيل المباشر', keywords: 'map live gps خريطة مواقع تتبع', icon: Compass },
  { to: '/send-order', label: 'إرسال طلب لكابتن', group: 'التشغيل المباشر', keywords: 'send order dispatch ارسال طلب تعيين', icon: Send },
  { to: '/orders', label: 'الطلبات', group: 'التشغيل المباشر', keywords: 'orders طلبات توصيل', icon: ShoppingBag },
  { to: '/captains', label: 'الكباتن', group: 'إدارة الأسطول', keywords: 'captains drivers كباتن مناديب', icon: Bike },
  { to: '/shifts', label: 'شفتات العمل', group: 'إدارة الأسطول', keywords: 'shifts schedule شفتات ورديات مواعيد', icon: CalendarClock },
  { to: '/captain-registrations', label: 'طلبات تسجيل الكباتن', group: 'إدارة الأسطول', keywords: 'registrations approval تسجيل كباتن موافقة', icon: UserCheck },
  { to: '/captain-notifications', label: 'إشعارات الكباتن', group: 'إدارة الأسطول', keywords: 'notifications push اشعارات تنبيهات', icon: BellRing },
  { to: '/merchants', label: 'التجار', group: 'التجار والاشتراكات', keywords: 'merchants restaurants تجار مطاعم متاجر', icon: UtensilsCrossed },
  { to: '/packages', label: 'الباقات', group: 'التجار والاشتراكات', keywords: 'packages plans باقات خطط اسعار', icon: Package },
  { to: '/subscription-requests', label: 'طلبات فودافون كاش', group: 'التجار والاشتراكات', keywords: 'vodafone cash requests فودافون كاش طلبات اشتراك', icon: ClipboardCheck },
  { to: '/subscriptions', label: 'الاشتراكات', group: 'التجار والاشتراكات', keywords: 'subscriptions اشتراكات باقات', icon: CreditCard },
  { to: '/wallet', label: 'المحفظة', group: 'المالية والتقارير', keywords: 'wallet balance محفظة رصيد ارباح', icon: Wallet },
  { to: '/payments', label: 'المدفوعات', group: 'المالية والتقارير', keywords: 'payments transactions مدفوعات معاملات', icon: Receipt },
  { to: '/sheets', label: 'تصدير وجداول Google Sheets', group: 'المالية والتقارير', keywords: 'sheets excel csv export جداول تصدير', icon: FileSpreadsheet },
  { to: '/admins', label: 'إدارة المسؤولين', group: 'النظام', keywords: 'admins users مسؤولين صلاحيات', icon: UserRound },
  { to: '/settings', label: 'الإعدادات', group: 'النظام', keywords: 'settings config اعدادات نظام', icon: Settings },
];

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COMMAND_ITEMS;
    return COMMAND_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        item.to.toLowerCase().includes(q)
    );
  }, [query]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        navigate(filtered[activeIndex].to);
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, filtered, activeIndex, navigate, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 sm:pt-28 px-4 bg-black/75 backdrop-blur-xs"
      onClick={onClose}
      dir="rtl"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="البحث السريع في لوحة التحكم"
        className="w-full max-w-xl bg-[#0f131b] border border-[#1f2633] rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[#1f2633]">
          <Search className="w-4 h-4 text-amber-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="انتقل سريعاً إلى صفحة... (مثل: طلبات، خريطة، كباتن، محفظة)"
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-zinc-100 rounded-lg hover:bg-zinc-800/70 transition-colors cursor-pointer"
            aria-label="إغلاق البحث"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              لا توجد نتائج مطابقة لـ «{query}»
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={item.to}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    navigate(item.to);
                    onClose();
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-right transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/25'
                      : 'text-zinc-300 hover:bg-zinc-800/50 border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-amber-500/20 text-amber-400'
                          : 'bg-[#141923] text-zinc-400 border border-[#1f2633]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold truncate">{item.label}</div>
                      <div className="text-[10px] text-zinc-500">{item.group}</div>
                    </div>
                  </div>
                  <ArrowLeft className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-amber-400' : 'text-zinc-600'}`} />
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[#1f2633] bg-[#0d1017] flex items-center justify-between text-[10px] text-zinc-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-[#141923] border border-[#1f2633] font-mono text-zinc-400">↑↓</kbd> للتنقل
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-[#141923] border border-[#1f2633] font-mono text-zinc-400">Enter</kbd> للفتح
            </span>
          </div>
          <span>
            <kbd className="px-1.5 py-0.5 rounded bg-[#141923] border border-[#1f2633] font-mono text-zinc-400">Esc</kbd> إغلاق
          </span>
        </div>
      </div>
    </div>
  );
};
