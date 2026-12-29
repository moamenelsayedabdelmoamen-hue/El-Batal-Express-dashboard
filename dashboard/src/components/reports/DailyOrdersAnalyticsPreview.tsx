import React, { useState } from 'react';
import { Activity, CalendarDays, CheckCircle2, Database, Eye, RefreshCw, ShieldCheck } from 'lucide-react';
import { DailyOrdersDryRunResult, previewDailyOrdersAnalytics } from '../../services/dailyOrdersAnalyticsService';

function errorMessage(error: unknown): string {
  const value = error as { code?: string; message?: string };
  if (value?.code === 'functions/unauthenticated') return 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.';
  if (value?.code === 'functions/permission-denied') return 'حسابك غير مصرح له بتنفيذ معاينة التحليلات.';
  if (value?.code === 'functions/failed-precondition') return 'إعداد سر التحليلات غير مكتمل على الخادم.';
  return value?.message || 'تعذر تنفيذ المعاينة. حاول مرة أخرى.';
}

export const DailyOrdersAnalyticsPreview: React.FC = () => {
  const [date, setDate] = useState('');
  const [result, setResult] = useState<DailyOrdersDryRunResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const metrics = result ? [
    { label: 'مستندات Firestore المقروءة', value: result.firestoreDocumentsRead, icon: Database },
    { label: 'الطلبات الفريدة', value: result.uniqueOrdersRead, icon: Activity },
    { label: 'سجلات التاجر واليوم', value: result.merchantDayRows, icon: CalendarDays },
    { label: 'الطلبات المحتسبة', value: result.ordersIncluded, icon: CheckCircle2 },
    { label: 'الطلبات المستبعدة', value: result.ordersSkipped, icon: Eye },
    { label: 'كتابات Supabase', value: result.supabaseWrites, icon: ShieldCheck },
  ] : [];

  const runPreview = async () => {
    setLoading(true); setError(''); setResult(null);
    try { setResult(await previewDailyOrdersAnalytics(date || undefined)); }
    catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  };

  return <section dir="rtl" className="space-y-5 rounded-3xl border border-cyan-500/20 bg-[#11141c] p-5 shadow-xl sm:p-6">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div><div className="mb-2 flex items-center gap-2 text-xs font-bold text-cyan-400"><Activity className="h-4 w-4" /> معاينة آمنة</div><h2 className="text-lg font-black text-white">معاينة تحليلات الطلبات اليومية</h2><p className="mt-1 text-xs leading-6 text-zinc-400">قراءة وتجميع بيانات الطلبات حسب التاجر واليوم بتوقيت القاهرة، دون كتابة إلى Supabase.</p></div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end"><label className="flex flex-col gap-1.5 text-xs text-zinc-400">تاريخ التقرير<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="min-h-10 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-sm text-white outline-none focus:border-cyan-500" /></label><button type="button" onClick={runPreview} disabled={loading} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-2.5 text-xs font-black text-zinc-950 hover:bg-cyan-300 disabled:opacity-50">{loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}{loading ? 'جاري الفحص...' : 'تشغيل المعاينة'}</button></div>
    </div>
    <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs leading-6 text-emerald-300"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" /><p>وضع القراءة فقط. عند ترك التاريخ فارغًا تتم معاينة يوم العمل السابق بتوقيت القاهرة. لا يتم تعديل الطلبات أو الكتابة إلى Supabase.</p></div>
    {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}
    {result && <div aria-live="polite" className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm text-white">نتيجة المعاينة: {result.date}</strong><span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-300">اكتملت بنجاح — Dry Run</span></div><div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{metrics.map((metric) => { const Icon = metric.icon; return <div key={metric.label} className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3"><div className="mb-3 flex items-center gap-1.5 text-zinc-400"><Icon className="h-3.5 w-3.5 shrink-0" /><span className="text-[10px] leading-4">{metric.label}</span></div><div className="text-xl font-black tabular-nums text-white">{metric.value.toLocaleString('en-US')}</div></div>; })}</div><p className="text-[11px] text-zinc-500">المنطقة الزمنية: {result.timezone} — عمليات الكتابة إلى Supabase: {result.supabaseWrites}.</p></div>}
  </section>;
};
