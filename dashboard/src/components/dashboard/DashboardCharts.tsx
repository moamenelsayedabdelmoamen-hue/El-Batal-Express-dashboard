import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { Order, Payment } from '../../types';

interface DashboardChartsProps {
  orders: Order[];
  payments: Payment[];
  monthlyTarget?: number;
}

function parseDateMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'object' && value !== null) {
    const obj = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number };
    if (typeof obj.toMillis === 'function') {
      try {
        return obj.toMillis();
      } catch {
        return null;
      }
    }
    if (typeof obj.toDate === 'function') {
      try {
        return obj.toDate().getTime();
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000;
    }
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function toDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const DashboardCharts: React.FC<DashboardChartsProps> = ({
  orders,
  payments,
  monthlyTarget = 25000,
}) => {
  const [rangeDays, setRangeDays] = useState<14 | 30>(14);

  const dailyOrdersData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const order of orders) {
      const ms = parseDateMs(order.createdAt);
      if (!ms) continue;
      const key = toDayKey(ms);
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    const result: Array<{ key: string; label: string; orders: number }> = [];
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    for (let i = rangeDays - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const key = toDayKey(d.getTime());
      const label = d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' });
      result.push({ key, label, orders: counts.get(key) || 0 });
    }
    return result;
  }, [orders, rangeDays]);

  const weeklyRevenueData = useMemo(() => {
    const now = Date.now();
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    const buckets = [
      { label: 'الأسبوع 4', revenue: 0 },
      { label: 'الأسبوع 3', revenue: 0 },
      { label: 'الأسبوع 2', revenue: 0 },
      { label: 'هذا الأسبوع', revenue: 0 },
    ];

    for (const payment of payments) {
      if (payment.status !== 'success') continue;
      const ms =
        payment.createdAtMs ||
        parseDateMs(payment.createdAt) ||
        parseDateMs(payment.date);
      if (!ms) continue;
      const age = now - ms;
      if (age < 0 || age >= weekMs * 4) continue;
      const weekFromNow = Math.floor(age / weekMs); // 0 = this week, 3 = oldest
      const index = 3 - weekFromNow;
      if (index >= 0 && index < 4) {
        buckets[index].revenue += Number(payment.amount) || 0;
      }
    }

    return buckets.map((b) => ({ ...b, revenue: Math.round(b.revenue) }));
  }, [payments]);

  const weeklyTarget = Math.round(monthlyTarget / 4);
  const totalInRange = dailyOrdersData.reduce((sum, item) => sum + item.orders, 0);
  const total4WeeksRevenue = weeklyRevenueData.reduce((sum, item) => sum + item.revenue, 0);

  return (
    <section
      aria-label="الرسوم البيانية للطلبات والإيرادات"
      className="grid grid-cols-1 lg:grid-cols-12 gap-5"
    >
      {/* Daily Orders Area Chart (Right wider card in RTL) */}
      <div className="lg:col-span-8 bg-[#0f131b] border border-[#1f2633] rounded-2xl p-5 sm:p-6 shadow-xl flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h3 className="text-base font-black text-white">
              حجم الطلبات اليومية (آخر {rangeDays.toLocaleString('ar-EG')} يوم)
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5 tabular-nums">
              إجمالي الفترة: <span className="text-amber-400 font-bold">{totalInRange.toLocaleString('ar-EG')}</span> طلب
            </p>
          </div>

          <div className="inline-flex items-center p-1 rounded-xl bg-[#090b10] border border-[#1f2633]">
            {([14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setRangeDays(days)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  rangeDays === days
                    ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                {days.toLocaleString('ar-EG')} يوم
              </button>
            ))}
          </div>
        </div>

        <div className="h-64 w-full" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={dailyOrdersData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="elbatalOrdersGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2633" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#52525b"
                tick={{ fill: '#71717a', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                interval={rangeDays === 30 ? 4 : 1}
              />
              <YAxis
                stroke="#52525b"
                tick={{ fill: '#71717a', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#141923',
                  borderColor: '#2d3748',
                  borderRadius: '12px',
                  fontSize: '12px',
                  color: '#f4f4f5',
                  direction: 'rtl',
                }}
                formatter={(value: unknown) => [`${Number(value || 0).toLocaleString('ar-EG')} طلب`, 'الطلبات']}
              />
              <Area
                type="monotone"
                dataKey="orders"
                stroke="#f59e0b"
                strokeWidth={2.5}
                fillOpacity={1}
                fill="url(#elbatalOrdersGradient)"
                activeDot={{ r: 5, fill: '#f59e0b', stroke: '#090b10', strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Weekly Revenue Bar Chart (Left card in RTL) */}
      <div className="lg:col-span-4 bg-[#0f131b] border border-[#1f2633] rounded-2xl p-5 sm:p-6 shadow-xl flex flex-col">
        <div className="mb-5">
          <h3 className="text-base font-black text-white">الإيرادات الأسبوعية (ج.م)</h3>
          <p className="text-xs text-zinc-400 mt-0.5 tabular-nums">
            آخر 4 أسابيع:{' '}
            <span className="text-emerald-400 font-bold">
              {total4WeeksRevenue.toLocaleString('ar-EG')} ج.م
            </span>
          </p>
        </div>

        <div className="h-64 w-full" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={weeklyRevenueData} margin={{ top: 8, right: 6, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2633" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#52525b"
                tick={{ fill: '#71717a', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                stroke="#52525b"
                tick={{ fill: '#71717a', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))}
              />
              <Tooltip
                cursor={{ fill: 'rgba(255,255,255,0.03)' }}
                contentStyle={{
                  backgroundColor: '#141923',
                  borderColor: '#2d3748',
                  borderRadius: '12px',
                  fontSize: '12px',
                  color: '#f4f4f5',
                  direction: 'rtl',
                }}
                formatter={(value: unknown) => [
                  `${Number(value || 0).toLocaleString('ar-EG')} ج.م`,
                  'الإيرادات',
                ]}
              />
              <ReferenceLine
                y={weeklyTarget}
                stroke="#f59e0b"
                strokeDasharray="4 4"
                strokeOpacity={0.65}
              />
              <Bar dataKey="revenue" fill="#10b981" radius={[8, 8, 2, 2]} maxBarSize={38} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="mt-3 pt-3 border-t border-[#1f2633] flex items-center justify-between text-[11px] text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
            المدفوعات الناجحة
          </span>
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="w-3 border-t border-dashed border-amber-400" />
            هدف أسبوعي: {weeklyTarget.toLocaleString('ar-EG')} ج.م
          </span>
        </div>
      </div>
    </section>
  );
};
