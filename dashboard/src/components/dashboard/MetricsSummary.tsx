import React, { useMemo } from 'react';
import { ShoppingBag, Bike, Coins, Timer } from 'lucide-react';
import { ResponsiveContainer, AreaChart, Area } from 'recharts';
import { DashboardStats, Order } from '../../types';
import { CaptainWalletCard } from './CaptainWalletCard';

interface MetricsSummaryProps {
  stats: DashboardStats;
  orders?: Order[];
  monthlyTarget?: number;
}

export const MetricsSummary: React.FC<MetricsSummaryProps> = ({
  stats,
  orders = [],
  monthlyTarget = 25000,
}) => {
  const dailyOrders = stats.todayOrders ?? 0;
  const activeCaptains = stats.activeCaptains ?? 0;
  const totalCaptains = stats.totalCaptains ?? 0;
  const monthlyRevenue = stats.monthlyRevenue ?? 0;
  const deliveryTime = stats.avgDeliveryTimeMinutes ?? 0;
  const successRate = stats.orderSuccessRate ?? 0;

  const captainReadinessRate =
    totalCaptains > 0 ? Math.round((activeCaptains / totalCaptains) * 100) : 0;
  const monthlyTargetPercent =
    monthlyTarget > 0 ? Math.min(100, Math.round((monthlyRevenue / monthlyTarget) * 100)) : 0;

  const sparkData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const order of orders) {
      if (!order.createdAt) continue;
      const ms = Date.parse(String(order.createdAt));
      if (!Number.isFinite(ms)) continue;
      const d = new Date(ms);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const out: Array<{ v: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      out.push({ v: counts.get(key) || 0 });
    }
    return out;
  }, [orders]);

  const offlineCaptains = Math.max(0, totalCaptains - activeCaptains);
  const ringRadius = 22;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - captainReadinessRate / 100);

  return (
    <section id="metrics-summary-section" aria-label="ملخص المؤشرات الرئيسية">
      <div
        id="metrics-cards-grid"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4"
      >
        {/* 1. Daily Orders with Sparkline */}
        <div
          id="metric-daily-order-volume"
          className="bg-[#0f131b] border border-[#1f2633] hover:border-amber-500/35 rounded-2xl p-5 shadow-lg transition-all flex flex-col justify-between relative overflow-hidden"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-zinc-400">
                <ShoppingBag className="w-4 h-4 text-amber-400" />
                <span>طلبات اليوم</span>
              </div>
              <div
                id="daily-order-count-value"
                className="text-3xl font-black text-white font-['Outfit',sans-serif] tabular-nums mt-2"
              >
                {dailyOrders.toLocaleString('ar-EG')}
              </div>
              <p className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                قيمة اليوم: {(stats.dailyOrderVolume ?? 0).toLocaleString('ar-EG')} ج.م
              </p>
            </div>

            <div className="w-24 h-14 shrink-0" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={sparkData}>
                  <defs>
                    <linearGradient id="kpiSparkAmber" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area
                    type="monotone"
                    dataKey="v"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    fill="url(#kpiSparkAmber)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* 2. Monthly Revenue with Target Bar */}
        <div
          id="metric-monthly-revenue"
          className="bg-[#0f131b] border border-[#1f2633] hover:border-emerald-500/35 rounded-2xl p-5 shadow-lg transition-all flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-zinc-400">
              <Coins className="w-4 h-4 text-emerald-400" />
              <span>الإيرادات الشهرية</span>
            </div>
            <span className="text-[11px] font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full tabular-nums">
              %{monthlyTargetPercent.toLocaleString('ar-EG')} من الهدف
            </span>
          </div>

          <div className="flex items-baseline gap-1.5 mt-2">
            <span className="text-3xl font-black text-white font-['Outfit',sans-serif] tabular-nums">
              {monthlyRevenue.toLocaleString('ar-EG')}
            </span>
            <span className="text-xs font-bold text-zinc-400">ج.م</span>
          </div>

          <div className="mt-3 space-y-1.5">
            <div className="h-1.5 w-full rounded-full bg-[#1f2633] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-l from-amber-400 to-amber-500 transition-all duration-500"
                style={{ width: `${monthlyTargetPercent}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
              <span>المستهدف: {monthlyTarget.toLocaleString('ar-EG')} ج.م</span>
              <span>التراكمي: {(stats.totalRevenue ?? 0).toLocaleString('ar-EG')} ج.م</span>
            </div>
          </div>
        </div>

        {/* 3. Active Captains with Readiness Ring */}
        <div
          id="metric-active-captains"
          className="bg-[#0f131b] border border-[#1f2633] hover:border-sky-500/35 rounded-2xl p-5 shadow-lg transition-all flex items-center justify-between gap-3"
        >
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-zinc-400">
              <Bike className="w-4 h-4 text-sky-400" />
              <span>الكباتن النشطون</span>
            </div>
            <div className="text-3xl font-black text-white font-['Outfit',sans-serif] tabular-nums mt-2">
              {activeCaptains.toLocaleString('ar-EG')}
              <span className="text-base font-bold text-zinc-500 mr-1">
                / {totalCaptains.toLocaleString('ar-EG')}
              </span>
            </div>
            <p className="text-[11px] text-zinc-500 mt-1 tabular-nums">
              {offlineCaptains.toLocaleString('ar-EG')} غير متصل حالياً
            </p>
          </div>

          <div className="relative w-14 h-14 shrink-0 flex items-center justify-center">
            <svg className="w-14 h-14 -rotate-90" viewBox="0 0 56 56" aria-hidden="true">
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke="#1f2633"
                strokeWidth="5"
              />
              <circle
                cx="28"
                cy="28"
                r={ringRadius}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
              />
            </svg>
            <span className="absolute text-xs font-black text-amber-400 font-['Outfit',sans-serif] tabular-nums">
              {captainReadinessRate}%
            </span>
          </div>
        </div>

        {/* 4. Captain Wallets with daily balance sparkline */}
        <CaptainWalletCard />

        {/* 5. Average Delivery Time */}
        <div
          id="metric-delivery-time"
          className="bg-[#0f131b] border border-[#1f2633] hover:border-violet-500/35 rounded-2xl p-5 shadow-lg transition-all flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-zinc-400">
              <Timer className="w-4 h-4 text-violet-400" />
              <span>متوسط وقت التوصيل</span>
            </div>
            <span className="text-[11px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full tabular-nums">
              نجاح {successRate.toLocaleString('ar-EG')}%
            </span>
          </div>

          <div className="flex items-baseline gap-1.5 mt-2">
            <span className="text-3xl font-black text-white font-['Outfit',sans-serif] tabular-nums">
              {deliveryTime.toLocaleString('ar-EG')}
            </span>
            <span className="text-sm font-bold text-zinc-400">دقيقة</span>
          </div>

          <p className="text-[11px] text-zinc-500 mt-2 tabular-nums">
            متوسط قيمة الطلب: {(stats.avgOrderValue ?? 0).toLocaleString('ar-EG')} ج.م
          </p>
        </div>
      </div>
    </section>
  );
};
