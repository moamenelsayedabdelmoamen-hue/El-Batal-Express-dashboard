import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Activity, ArrowUpLeft, Bike, CreditCard, Package, Receipt, Store, ShieldAlert, CalendarDays } from 'lucide-react';
import { DailyOrdersAnalyticsPreview } from '../components/reports/DailyOrdersAnalyticsPreview';
import { MerchantReportPreview } from '../components/reports/MerchantReportPreview';

const sections = [
  { title: 'تقارير الطلبات', description: 'تحليل الطلبات اليومية وحالاتها ومؤشرات النشاط.', path: '/reports/orders', icon: Package, tone: 'text-violet-400 bg-violet-500/10 border-violet-500/20' },
  { title: 'تقارير التجار', description: 'متابعة نشاط التجار ومعدلات قبول وإلغاء الطلبات.', path: '/reports/merchants', icon: Store, tone: 'text-amber-400 bg-amber-500/10 border-amber-500/20' },
  { title: 'تقارير الكباتن', description: 'متابعة إنجاز الطلبات وأداء التوصيل.', path: '/reports/captains', icon: Bike, tone: 'text-sky-400 bg-sky-500/10 border-sky-500/20' },
  { title: 'التقارير المالية', description: 'الإيرادات والمدفوعات وحركة المحافظ والتحصيل.', path: '/reports/finance', icon: Receipt, tone: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' },
  { title: 'تقارير الاشتراكات', description: 'الباقات والاشتراكات النشطة والمنتهية وطلبات الدفع.', path: '/reports/subscriptions', icon: CreditCard, tone: 'text-amber-400 bg-amber-500/10 border-amber-500/20' },
  { title: 'أداء المنظومة', description: 'مؤشرات الاستقرار والأخطاء وأزمنة الاستجابة.', path: '/reports/system', icon: Activity, tone: 'text-rose-400 bg-rose-500/10 border-rose-500/20' },
];

const detailText: Record<string, { title: string; description: string; source: string }> = {
  '/reports/merchants': { title: 'تقارير التجار', description: 'تحليل نشاط التجار وجودة تنفيذ الطلبات.', source: 'بيانات التجار والطلبات في Firebase' },
  '/reports/captains': { title: 'تقارير الكباتن', description: 'قياس إنتاجية الكباتن وجودة التوصيل.', source: 'بيانات الكباتن والطلبات في Firebase' },
  '/reports/finance': { title: 'التقارير المالية', description: 'متابعة الإيرادات والمدفوعات والمحافظ والتحصيل.', source: 'payments وبيانات المحافظ' },
  '/reports/subscriptions': { title: 'تقارير الاشتراكات', description: 'تحليل الاشتراكات والباقات وطلبات الدفع.', source: 'subscriptions وsubscription_requests' },
  '/reports/system': { title: 'أداء المنظومة', description: 'مؤشرات التشغيل والأخطاء وأزمنة الاستجابة.', source: 'Google Cloud Monitoring' },
};

export const ReportsPage: React.FC = () => {
  const { pathname } = useLocation();
  const detail = detailText[pathname];

  if (pathname === '/reports/merchants') {
    return <div dir="rtl" className="space-y-5">
      <div><Link to="/reports" className="text-xs font-bold text-amber-400 hover:text-amber-300">← كل التقارير</Link><h1 className="mt-3 text-2xl font-black text-white">تقارير التجار</h1><p className="mt-2 text-sm text-zinc-400">تحليل نشاط التجار وجودة تنفيذ الطلبات حسب اليوم.</p></div>
      <MerchantReportPreview />
    </div>;
  }

  if (pathname === '/reports/orders') {
    return <div dir="rtl" className="space-y-5">
      <div><Link to="/reports" className="text-xs font-bold text-amber-400 hover:text-amber-300">← كل التقارير</Link><h1 className="mt-3 text-2xl font-black text-white">تقارير الطلبات</h1><p className="mt-2 text-sm text-zinc-400">تحليل يومي للطلبات حسب توقيت القاهرة.</p></div>
      <DailyOrdersAnalyticsPreview />
    </div>;
  }

  if (detail) {
    return <div dir="rtl" className="space-y-5">
      <div><Link to="/reports" className="text-xs font-bold text-amber-400 hover:text-amber-300">← كل التقارير</Link><h1 className="mt-3 text-2xl font-black text-white">{detail.title}</h1><p className="mt-2 text-sm text-zinc-400">{detail.description}</p></div>
      <section className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-5">
        <div className="flex items-center gap-2 text-sm font-bold text-amber-300"><ShieldAlert className="h-4 w-4" /> مصدر البيانات غير متصل بعد</div>
        <p className="mt-2 text-sm leading-7 text-zinc-400">لن نعرض أرقامًا افتراضية على أنها نتائج حقيقية. سيتم ربط التقرير بمصدره: {detail.source}، بعد إضافة خدمة قراءة آمنة والتحقق من النتائج.</p>
      </section>
    </div>;
  }

  return <div dir="rtl" className="space-y-6">
    <section className="rounded-3xl border border-zinc-800 bg-gradient-to-l from-[#171c29] to-[#11141c] p-6 shadow-xl">
      <div className="flex items-center gap-2 text-xs font-bold text-amber-400"><Activity className="h-4 w-4" /> مركز التقارير والتحليلات</div>
      <h1 className="mt-3 text-2xl font-black text-white">تقارير البطل إكسبريس</h1>
      <p className="mt-2 max-w-2xl text-sm leading-7 text-zinc-400">مركز موحد لمتابعة أداء الطلبات والتجار والكباتن والمالية والاشتراكات وصحة المنظومة.</p>
      <div className="mt-4 inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300"><CalendarDays className="h-4 w-4 text-amber-400" /> المنطقة الزمنية: Africa/Cairo</div>
    </section>
    <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {sections.map((section) => { const Icon = section.icon; return <Link key={section.path} to={section.path} className="group rounded-2xl border border-zinc-800 bg-[#11141c] p-5 transition-all hover:-translate-y-0.5 hover:border-amber-500/30 hover:bg-[#151a24]">
        <div className="mb-4 flex items-start justify-between"><div className={`flex h-12 w-12 items-center justify-center rounded-xl border ${section.tone}`}><Icon className="h-6 w-6" /></div><ArrowUpLeft className="h-5 w-5 text-zinc-600 transition group-hover:text-amber-400" /></div>
        <h2 className="text-base font-extrabold text-zinc-100">{section.title}</h2><p className="mt-2 min-h-12 text-sm leading-6 text-zinc-400">{section.description}</p>
        <div className="mt-4 border-t border-zinc-800 pt-3 text-xs font-bold text-amber-400">فتح التقرير ←</div>
      </Link>; })}
    </section>
    <p className="text-xs text-zinc-500">ملاحظة: معاينة الطلبات تعمل بوضع القراءة فقط. باقي التقارير لن تعرض أرقامًا حتى يتم ربط مصادرها الفعلية.</p>
  </div>;
};
