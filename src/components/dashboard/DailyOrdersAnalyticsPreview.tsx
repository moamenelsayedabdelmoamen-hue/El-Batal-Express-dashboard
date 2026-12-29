import React, { useState } from 'react';
import {
  Activity,
  CalendarDays,
  CheckCircle2,
  Database,
  Eye,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  DailyOrdersDryRunResult,
  previewDailyOrdersAnalytics,
} from '../../services/dailyOrdersAnalyticsService';

function getErrorMessage(error: unknown): string {
  const candidate = error as { code?: string; message?: string };

  if (candidate?.code === 'functions/unauthenticated') {
    return 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.';
  }

  if (candidate?.code === 'functions/permission-denied') {
    return 'حسابك غير مصرح له بتنفيذ معاينة التحليلات.';
  }

  if (candidate?.code === 'functions/failed-precondition') {
    return 'إعداد سر التحليلات غير مكتمل على الخادم.';
  }

  return candidate?.message || 'تعذر تنفيذ المعاينة. حاول مرة أخرى.';
}

const metrics = (result: DailyOrdersDryRunResult) => [
  {
    label: 'مستندات Firestore المقروءة',
    value: result.firestoreDocumentsRead,
    icon: Database,
  },
  {
    label: 'الطلبات الفريدة',
    value: result.uniqueOrdersRead,
    icon: Activity,
  },
  {
    label: 'سجلات التاجر واليوم',
    value: result.merchantDayRows,
    icon: CalendarDays,
  },
  {
    label: 'الطلبات المحتسبة',
    value: result.ordersIncluded,
    icon: CheckCircle2,
  },
  {
    label: 'الطلبات المستبعدة',
    value: result.ordersSkipped,
    icon: Eye,
  },
  {
    label: 'كتابات Supabase',
    value: result.supabaseWrites,
    icon: ShieldCheck,
  },
];

export const DailyOrdersAnalyticsPreview: React.FC = () => {
  const [date, setDate] = useState('');
  const [result, setResult] = useState<DailyOrdersDryRunResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handlePreview = async () => {
    setLoading(true);
    setError('');
    setResult(null);

    try {
      const data = await previewDailyOrdersAnalytics(date || undefined);
      setResult(data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section
      dir="rtl"
      className="rounded-3xl border border-cyan-500/20 bg-[#11141c] p-5 sm:p-6 shadow-xl space-y-5"
      aria-labelledby="daily-analytics-title"
    >
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-cyan-400 mb-2">
            <Activity className="w-4 h-4" />
            <span className="text-xs font-bold">تحليلات البيانات التجريبية</span>
          </div>
          <h3 id="daily-analytics-title" className="text-lg font-black text-white">
            معاينة تحليلات الطلبات اليومية
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            قراءة الطلبات وتجميعها حسب التاجر واليوم بتوقيت القاهرة، دون إرسال بيانات إلى Supabase.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-2">
          <label className="flex flex-col gap-1.5 text-xs text-zinc-400">
            تاريخ التقرير
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              className="min-h-10 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-sm text-white outline-none focus:border-cyan-500"
            />
          </label>

          <button
            type="button"
            onClick={handlePreview}
            disabled={loading}
            className="min-h-10 flex items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-2.5 text-xs font-black text-zinc-950 transition-colors hover:bg-cyan-300 disabled:opacity-50"
          >
            {loading ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Eye className="w-4 h-4" />
            )}
            {loading ? 'جاري الفحص...' : 'تشغيل المعاينة'}
          </button>
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-emerald-300">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
        <p>
          وضع القراءة فقط. عند ترك التاريخ فارغًا تتم معاينة يوم العمل السابق حسب توقيت القاهرة.
          لن يتم تعديل الطلبات أو الكتابة إلى Supabase.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300"
        >
          {error}
        </div>
      )}

      {result && (
        <div aria-live="polite" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-white">
              نتيجة المعاينة: {result.date}
            </div>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-300">
              اكتملت بنجاح — Dry Run
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {metrics(result).map((metric) => {
              const Icon = metric.icon;
              return (
                <div
                  key={metric.label}
                  className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3 min-w-0"
                >
                  <div className="flex items-center gap-1.5 text-zinc-400 mb-3">
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="text-[10px] leading-4">{metric.label}</span>
                  </div>
                  <div className="text-xl font-black text-white tabular-nums">
                    {metric.value.toLocaleString('en-US')}
                  </div>
                </div>
              );
            })}
          </div>

          <p className="text-[11px] text-zinc-500">
            المنطقة الزمنية: {result.timezone} — عدد عمليات الكتابة إلى Supabase: {result.supabaseWrites}.
          </p>
        </div>
      )}
    </section>
  );
};

export default DailyOrdersAnalyticsPreview;
