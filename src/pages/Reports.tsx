import React from 'react';
import { DailyOrdersAnalyticsPreview } from '../components/dashboard/DailyOrdersAnalyticsPreview';
import { Link, useLocation } from 'react-router-dom';
import {
  Activity, ArrowRight, ArrowUpLeft, Bike, CalendarDays, Clock3,
  CreditCard, Download, Filter, Package, Receipt, RefreshCw, ShieldAlert, Store,
} from 'lucide-react';

const reportSections = [
  { title: 'تقارير التجار', description: 'متابعة الطلبات ومعدلات القبول والإلغاء ومتوسط وقت التجهيز لكل تاجر.', path: '/reports/merchants', icon: Store, tone: 'amber' },
  { title: 'تقارير الكباتن', description: 'قياس الطلبات المسندة والمكتملة ومتوسط زمن التوصيل وأداء كل كابتن.', path: '/reports/captains', icon: Bike, tone: 'blue' },
  { title: 'تقارير الطلبات', description: 'تحليل حجم الطلبات وحالاتها واتجاهات النشاط حسب اليوم والفترة.', path: '/reports/orders', icon: Package, tone: 'violet' },
  { title: 'التقارير المالية', description: 'متابعة المدفوعات والإيرادات وحركة المحافظ والتحصيل.', path: '/reports/finance', icon: Receipt, tone: 'emerald' },
  { title: 'تقارير الاشتراكات', description: 'متابعة الاشتراكات والباقات والتجديدات وطلبات الدفع.', path: '/reports/subscriptions', icon: CreditCard, tone: 'amber' },
  { title: 'أداء المنظومة', description: 'مؤشرات الاستقرار والأخطاء وأزمنة استجابة خدمات التشغيل.', path: '/reports/system', icon: Activity, tone: 'emerald' },
];

const toneClasses: Record<string, string> = {
  amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  blue: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  violet: 'bg-violet-500/10 text-violet-400 border-violet-500/20',
  emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
};

const reportDetails: Record<string, { title: string; intro: string; metrics: string[]; source: string }> = {
  '/reports/merchants': {
    title: 'تقارير التجار',
    intro: 'تحليل نشاط كل تاجر وجودة تنفيذ الطلبات خلال الفترة المحددة.',
    metrics: ['إجمالي الطلبات', 'معدل قبول الطلبات', 'معدل الإلغاء', 'متوسط وقت التجهيز'],
    source: 'merchant_analytics + daily_orders',
  },
  '/reports/captains': {
    title: 'تقارير الكباتن',
    intro: 'قياس إنتاجية الكباتن وجودة التوصيل ومعدلات إتمام المهام.',
    metrics: ['الطلبات المسندة', 'الطلبات المكتملة', 'معدل الإتمام', 'متوسط زمن التوصيل'],
    source: 'captain_performance',
  },
  '/reports/orders': {
    title: 'تقارير الطلبات',
    intro: 'متابعة أحجام الطلبات وتوزيع الحالات والاتجاهات اليومية حسب توقيت القاهرة.',
    metrics: ['إجمالي الطلبات', 'المكتملة', 'الملغاة', 'المعلقة'],
    source: 'daily_orders + delivery_analytics',
  },
  '/reports/finance': {
    title: 'التقارير المالية',
    intro: 'متابعة الإيرادات والمدفوعات والمحافظ وحركة التحصيل خلال الفترة المحددة.',
    metrics: ['إجمالي المدفوعات', 'الإيرادات المحصلة', 'حركة المحافظ', 'المبالغ المعلقة'],
    source: 'payments + captain_wallets',
  },
  '/reports/subscriptions': {
    title: 'تقارير الاشتراكات',
    intro: 'تحليل الباقات والاشتراكات النشطة والمنتهية وطلبات الدفع والتجديد.',
    metrics: ['الاشتراكات النشطة', 'الاشتراكات المنتهية', 'طلبات الدفع', 'قيمة الاشتراكات'],
    source: 'subscriptions + subscription_requests',
  },
  '/reports/system': {
    title: 'أداء المنظومة',
    intro: 'متابعة مؤشرات التشغيل والأخطاء وأزمنة الاستجابة من مصادر المراقبة.',
    metrics: ['زمن الاستجابة', 'معدل الأخطاء', 'حالة الخدمات', 'حجم العمليات'],
    source: 'system_metrics + Google Cloud Monitoring',
  },
};

const MetricPlaceholder: React.FC<{ label: string }> = ({ label }) => (
  <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
    <p className="text-xs text-zinc-400">{label}</p>
    <p className="mt-3 text-2xl font-black text-zinc-500">—</p>
    <p className="mt-1 text-[11px] text-zinc-600">بانتظار ربط مصدر البيانات</p>
  </div>
);

export const ReportsPage: React.FC = () => {
  const { pathname } = useLocation();
  const detail = reportDetails[pathname];

  if (detail) {
    return (
      <div className="space-y-6" dir="rtl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link to="/reports" className="mb-2 inline-flex items-center gap-2 text-xs font-semibold text-amber-400 hover:text-amber-300">
              <ArrowRight className="h-4 w-4" /> كل التقارير
            </Link>
            <h1 className="text-2xl font-black text-white">{detail.title}</h1>
            <p className="mt-2 text-sm text-zinc-400">{detail.intro}</p>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
            <CalendarDays className="h-4 w-4 text-amber-400" /> توقيت Africa/Cairo
          </div>
        </div>

        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {detail.metrics.map((metric) => <MetricPlaceholder key={metric} label={metric} />)}
        </section>

        {pathname === '/reports/orders' && <DailyOrdersAnalyticsPreview />}

        <section className="rounded-2xl border border-zinc-800 bg-[#11141c] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold text-zinc-100">تصفية التقرير</h2>
              <p className="mt-1 text-xs text-zinc-500">سيتم تفعيل الفلاتر عند توصيل واجهة التقارير.</p>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled className="inline-flex cursor-not-allowed items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-500 opacity-60">
                <Filter className="h-4 w-4" /> تصفية
              </button>
              <button type="button" disabled className="inline-flex cursor-not-allowed items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-500 opacity-60">
                <Download className="h-4 w-4" /> تصدير
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-xs text-zinc-400">من تاريخ<input type="date" disabled className="mt-2 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-zinc-500" /></label>
            <label className="text-xs text-zinc-400">إلى تاريخ<input type="date" disabled className="mt-2 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-zinc-500" /></label>
          </div>
        </section>

        <section className="overflow-hidden rounded-2xl border border-zinc-800 bg-[#11141c]">
          <div className="border-b border-zinc-800 p-4">
            <h2 className="font-bold text-zinc-100">تفاصيل التقرير</h2>
          </div>
          <div className="flex flex-col items-center px-5 py-12 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-400">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h3 className="font-bold text-zinc-200">مصدر البيانات غير متصل بعد</h3>
            <p className="mt-2 max-w-lg text-sm leading-6 text-zinc-500">
              لن نعرض أرقامًا تجريبية على أنها نتائج حقيقية. سيتم تحميل هذا التقرير من {detail.source} عبر Backend آمن بعد تنفيذ التكامل والتحقق من تطابق النتائج مع Firebase.
            </p>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6" dir="rtl">
      <section className="rounded-3xl border border-zinc-800 bg-gradient-to-l from-[#171c29] to-[#11141c] p-6 shadow-xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-bold text-amber-400"><Activity className="h-4 w-4" /> مركز التقارير والتحليلات</div>
            <h1 className="text-2xl font-black text-white">تقارير البطل إكسبريس</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">مكان موحد لمتابعة أداء التجار والكباتن والطلبات وصحة المنظومة، مع إمكانية تحديد الفترة الزمنية ومقارنة النتائج.</p>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300"><CalendarDays className="h-4 w-4 text-amber-400" /> توقيت التقارير: القاهرة</div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {reportSections.map((section) => {
          const Icon = section.icon;
          return (
            <Link key={section.path} to={section.path} className="group rounded-2xl border border-zinc-800 bg-[#11141c] p-5 transition-all hover:-translate-y-0.5 hover:border-amber-500/30 hover:bg-[#151a24]">
              <div className="mb-4 flex items-start justify-between">
                <div className={`flex h-12 w-12 items-center justify-center rounded-xl border ${toneClasses[section.tone]}`}><Icon className="h-6 w-6" /></div>
                <ArrowUpLeft className="h-5 w-5 text-zinc-600 transition group-hover:-translate-x-1 group-hover:text-amber-400" />
              </div>
              <h2 className="text-base font-extrabold text-zinc-100">{section.title}</h2>
              <p className="mt-2 min-h-12 text-sm leading-6 text-zinc-400">{section.description}</p>
              <div className="mt-4 flex items-center gap-2 border-t border-zinc-800 pt-3 text-xs font-semibold text-amber-400"><Clock3 className="h-3.5 w-3.5" /> فتح التقرير</div>
            </Link>
          );
        })}
      </section>
      <section className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-4">
        <div className="flex items-center gap-2 text-sm font-bold text-amber-300"><RefreshCw className="h-4 w-4" /> حالة الربط</div>
        <p className="mt-1 text-sm leading-6 text-zinc-400">الواجهة تجريبية ولم يتم توصيلها ببيانات Supabase بعد. لن تظهر أرقام افتراضية أو نتائج قد تُفهم على أنها بيانات حقيقية.</p>
      </section>
    </div>
  );
};
