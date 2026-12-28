import React from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowUpLeft,
  Bike,
  CalendarDays,
  Clock3,
  Package,
  Store,
} from 'lucide-react';

const reportSections = [
  {
    title: 'تقارير التجار',
    description: 'متابعة الطلبات ومعدلات القبول والإلغاء ومتوسط وقت التجهيز لكل تاجر.',
    path: '/reports/merchants',
    icon: Store,
    tone: 'amber',
  },
  {
    title: 'تقارير الكباتن',
    description: 'قياس الطلبات المسندة والمكتملة ومتوسط زمن التوصيل وأداء كل كابتن.',
    path: '/reports/captains',
    icon: Bike,
    tone: 'blue',
  },
  {
    title: 'تقارير الطلبات',
    description: 'تحليل حجم الطلبات وحالاتها واتجاهات النشاط حسب اليوم والفترة.',
    path: '/reports/orders',
    icon: Package,
    tone: 'violet',
  },
  {
    title: 'أداء المنظومة',
    description: 'مؤشرات الاستقرار والأخطاء وأزمنة استجابة خدمات التشغيل.',
    path: '/reports/system',
    icon: Activity,
    tone: 'emerald',
  },
];

const toneClasses: Record<string, string> = {
  amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  blue: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  violet: 'bg-violet-500/10 text-violet-400 border-violet-500/20',
  emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
};

export const ReportsPage: React.FC = () => {
  return (
    <div className="space-y-6" dir="rtl">
      <section className="rounded-3xl border border-zinc-800 bg-gradient-to-l from-[#171c29] to-[#11141c] p-6 shadow-xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-bold text-amber-400">
              <Activity className="h-4 w-4" />
              مركز التقارير والتحليلات
            </div>
            <h1 className="text-2xl font-black text-white">تقارير البطل إكسبريس</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
              مكان موحد لمتابعة أداء التجار والكباتن والطلبات وصحة المنظومة، مع إمكانية تحديد الفترة الزمنية ومقارنة النتائج.
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300">
            <CalendarDays className="h-4 w-4 text-amber-400" />
            توقيت التقارير: القاهرة
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {reportSections.map((section) => {
          const Icon = section.icon;
          return (
            <Link
              key={section.path}
              to={section.path}
              className="group rounded-2xl border border-zinc-800 bg-[#11141c] p-5 transition-all hover:-translate-y-0.5 hover:border-amber-500/30 hover:bg-[#151a24]"
            >
              <div className="mb-4 flex items-start justify-between">
                <div className={`flex h-12 w-12 items-center justify-center rounded-xl border ${toneClasses[section.tone]}`}>
                  <Icon className="h-6 w-6" />
                </div>
                <ArrowUpLeft className="h-5 w-5 text-zinc-600 transition group-hover:-translate-x-1 group-hover:text-amber-400" />
              </div>
              <h2 className="text-base font-extrabold text-zinc-100">{section.title}</h2>
              <p className="mt-2 min-h-12 text-sm leading-6 text-zinc-400">{section.description}</p>
              <div className="mt-4 flex items-center gap-2 border-t border-zinc-800 pt-3 text-xs font-semibold text-amber-400">
                <Clock3 className="h-3.5 w-3.5" />
                جاهز لربط مصدر البيانات
              </div>
            </Link>
          );
        })}
      </section>

      <section className="rounded-2xl border border-amber-500/20 bg-amber-500/5 p-4">
        <h2 className="text-sm font-bold text-amber-300">حالة الربط</h2>
        <p className="mt-1 text-sm leading-6 text-zinc-400">
          الواجهة الحالية تجريبية. لم يتم توصيلها ببيانات Supabase بعد، لذلك لن تعرض أرقامًا افتراضية أو نتائج قد تُفهم على أنها بيانات حقيقية. ستظهر المؤشرات بعد إكمال واجهة الخادم واختبار تطابقها مع Firebase.
        </p>
      </section>
    </div>
  );
};
