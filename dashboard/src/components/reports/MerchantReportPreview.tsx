import React, {useState} from 'react';
import {Activity, CalendarDays, CheckCircle2, CircleHelp, Clock3, RefreshCw, ShieldCheck, Store, XCircle} from 'lucide-react';
import {MerchantReportResult, previewMerchantReport} from '../../services/merchantReportsService';

function getErrorMessage(error: unknown): string {
  const value = error as {code?: string; message?: string};
  if (value?.code === 'functions/unauthenticated') return 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.';
  if (value?.code === 'functions/permission-denied') return 'حسابك غير مصرح له بعرض تقرير التجار.';
  if (value?.code === 'functions/resource-exhausted') return 'عدد سجلات التجار أكبر من الحد الآمن للتقرير. يلزم تقسيم القراءة إلى صفحات.';
  return value?.message || 'تعذر تحميل تقرير التجار. حاول مرة أخرى.';
}

const statusLabels = {
  active: 'نشط',
  inactive: 'غير نشط',
  pending: 'قيد المراجعة',
  unknown: 'غير محدد',
} as const;

export const MerchantReportPreview: React.FC = () => {
  const [date, setDate] = useState('');
  const [result, setResult] = useState<MerchantReportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const runReport = async () => {
    setLoading(true);
    setError('');
    setResult(null);
    try {
      setResult(await previewMerchantReport(date || undefined));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const metrics = result ? [
    {label: 'إجمالي التجار', value: result.merchantsTotal, icon: Store},
    {label: 'التجار النشطون', value: result.merchantsActive, icon: CheckCircle2},
    {label: 'غير النشطين', value: result.merchantsInactive, icon: XCircle},
    {label: 'قيد المراجعة', value: result.merchantsPending, icon: Clock3},
    {label: 'إجمالي الطلبات', value: result.ordersTotal, icon: Activity},
    {label: 'طلبات مرتبطة بتاجر', value: result.ordersMatchedToMerchant, icon: CheckCircle2},
  ] : [];

  return <section dir="rtl" className="space-y-5 rounded-3xl border border-amber-500/20 bg-[#11141c] p-5 shadow-xl sm:p-6">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <div className="mb-2 flex items-center gap-2 text-xs font-bold text-amber-400"><ShieldCheck className="h-4 w-4"/> تقرير قراءة فقط</div>
        <h2 className="text-lg font-black text-white">تحليل نشاط التجار</h2>
        <p className="mt-1 text-xs leading-6 text-zinc-400">حالة حسابات التجار وعدد الطلبات المكتملة والملغاة والمعلقة لكل تاجر في اليوم المحدد.</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex flex-col gap-1.5 text-xs text-zinc-400">تاريخ التقرير
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="min-h-10 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-sm text-white outline-none focus:border-amber-500"/>
        </label>
        <button type="button" onClick={runReport} disabled={loading} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-black text-zinc-950 hover:bg-amber-300 disabled:opacity-50">
          {loading ? <RefreshCw className="h-4 w-4 animate-spin"/> : <Activity className="h-4 w-4"/>}
          {loading ? 'جاري تحميل التقرير...' : 'تشغيل التقرير'}
        </button>
      </div>
    </div>
    <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs leading-6 text-emerald-300">
      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0"/>
      <p>قراءة مباشرة من مجموعتي merchants وrestaurants والطلبات في Firestore. لا يتم تعديل أي مستند أو إرسال بيانات إلى Supabase. عند ترك التاريخ فارغًا يتم اختيار يوم العمل السابق بتوقيت القاهرة.</p>
    </div>
    {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}
    {result && <div aria-live="polite" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm text-white">نتيجة التقرير: {result.date}</strong>
        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-300">اكتمل — قراءة فقط</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {metrics.map((metric) => {const Icon = metric.icon; return <div key={metric.label} className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3">
          <div className="mb-3 flex items-center gap-1.5 text-zinc-400"><Icon className="h-3.5 w-3.5 shrink-0"/><span className="text-[10px] leading-4">{metric.label}</span></div>
          <div className="text-xl font-black tabular-nums text-white">{metric.value.toLocaleString('en-US')}</div>
        </div>;})}
      </div>
      <div className="overflow-x-auto rounded-2xl border border-zinc-800">
        <table className="w-full min-w-[620px] text-right text-xs">
          <thead className="bg-zinc-900 text-zinc-400"><tr>
            <th className="px-4 py-3 font-bold">التاجر</th><th className="px-3 py-3">الحالة</th><th className="px-3 py-3">الطلبات</th><th className="px-3 py-3">مكتملة</th><th className="px-3 py-3">ملغاة</th><th className="px-3 py-3">معلقة</th>
          </tr></thead>
          <tbody>{result.merchants.map((merchant) => <tr key={merchant.id} className="border-t border-zinc-800 text-zinc-200">
            <td className="px-4 py-3 font-bold">{merchant.name}</td>
            <td className="px-3 py-3">{statusLabels[merchant.status]}</td>
            <td className="px-3 py-3 font-bold tabular-nums">{merchant.totalOrders}</td>
            <td className="px-3 py-3 tabular-nums text-emerald-300">{merchant.completedOrders}</td>
            <td className="px-3 py-3 tabular-nums text-rose-300">{merchant.cancelledOrders}</td>
            <td className="px-3 py-3 tabular-nums text-amber-300">{merchant.pendingOrders}</td>
          </tr>)}
          {result.merchants.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-zinc-500">لا توجد سجلات تجار في المصدر المحدد.</td></tr>}</tbody>
        </table>
      </div>
      {result.ordersWithoutKnownMerchant > 0 && <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-6 text-amber-300"><CircleHelp className="mt-0.5 h-4 w-4 shrink-0"/><p>هناك {result.ordersWithoutKnownMerchant} طلبًا لا يرتبط بمعرف تاجر موجود ضمن سجلات merchants أو restaurants. لم يتم نسبتها لأي تاجر.</p></div>}
      <p className="text-[11px] text-zinc-500"><CalendarDays className="mr-1 inline h-3 w-3"/> المنطقة الزمنية: {result.timezone}. يتم عرض أول 100 تاجر حسب عدد الطلبات.</p>
    </div>}
  </section>;
};
