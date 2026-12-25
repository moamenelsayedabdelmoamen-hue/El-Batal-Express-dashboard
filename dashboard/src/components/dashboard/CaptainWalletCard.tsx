import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, getDocs, orderBy, query, where } from 'firebase/firestore';
import { ResponsiveContainer, AreaChart, Area, Tooltip, XAxis } from 'recharts';
import { Wallet } from 'lucide-react';
import { Captain } from '../../types';
import { CaptainService } from '../../services/captainService';
import { db, isFirebaseConfigured } from '../../firebase/config';

interface WalletTrendPoint {
  monthKey: string;
  balance: number | null;
}

function getCairoDayKey(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getRecentCairoMonthKeys(months: number): string[] {
  const [year, month] = getCairoDayKey(new Date()).split('-').map(Number);
  return Array.from({ length: months }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (months - index - 1), 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

function formatMonth(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('ar-EG', {
    month: 'short',
    timeZone: 'UTC',
  });
}

function formatMoney(value: number): string {
  return value.toLocaleString('ar-EG', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

export const CaptainWalletCard: React.FC = () => {
  const [captains, setCaptains] = useState<Captain[]>([]);
  const [walletTrend, setWalletTrend] = useState<WalletTrendPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);

  const monthKeys = useMemo(() => getRecentCairoMonthKeys(6), []);
  const firstDayKey = `${monthKeys[0]}-01`;
  const lastDayKey = getCairoDayKey(new Date());
  const captainIdsKey = useMemo(
    () => captains.map((captain) => captain.id).filter(Boolean).sort().join('|'),
    [captains]
  );
  const captainIds = useMemo(
    () => (captainIdsKey ? captainIdsKey.split('|') : []),
    [captainIdsKey]
  );

  useEffect(() => {
    const unsubscribe = CaptainService.subscribeAll(
      (items) => setCaptains(items),
      (error) => console.error('Failed to subscribe to captain wallet balances:', error)
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    let isMounted = true;

    const loadWalletHistory = async () => {
      if (!isFirebaseConfigured || captainIds.length === 0) {
        setWalletTrend([]);
        setHistoryLoading(false);
        return;
      }

      setHistoryLoading(true);
      try {
        const latestByCaptainAndMonth = new Map<string, Map<string, { dayKey: string; balance: number }>>();

        // Read the six-month history per captain using the existing per-captain rules.
        // The newest snapshot in each month represents that captain's monthly closing balance.
        for (let offset = 0; offset < captainIds.length; offset += 10) {
          const batchIds = captainIds.slice(offset, offset + 10);
          const snapshots = await Promise.all(batchIds.map((captainId) =>
            getDocs(query(
              collection(db, 'captains', captainId, 'daily_wallets'),
              where('dayKey', '>=', firstDayKey),
              where('dayKey', '<=', lastDayKey),
              orderBy('dayKey', 'desc'),
            ))
          ));

          if (!isMounted) return;
          snapshots.forEach((snapshot) => {
            snapshot.forEach((walletDoc) => {
              const data = walletDoc.data();
              const dayKey = typeof data.dayKey === 'string' ? data.dayKey : walletDoc.id;
              const monthKey = dayKey.slice(0, 7);
              const rawBalance = data.balanceAtClose ?? data.closingBalance;
              const balance = Number(rawBalance);
              if (!monthKeys.includes(monthKey) || !/^\\d{4}-\\d{2}-\\d{2}$/.test(dayKey) || !Number.isFinite(balance)) return;

              // Results are ordered newest first, so the first snapshot for a
              // captain in each month is that month's latest available closing balance.
              let captainMonths = latestByCaptainAndMonth.get(captainId);
              if (!captainMonths) {
                captainMonths = new Map();
                latestByCaptainAndMonth.set(captainId, captainMonths);
              }
              if (!captainMonths.has(monthKey)) captainMonths.set(monthKey, { dayKey, balance });
            });
          });
        }

        if (isMounted) {
          const totalsByMonth = new Map<string, number>();
          latestByCaptainAndMonth.forEach((captainMonths) => {
            captainMonths.forEach(({ balance }, monthKey) => {
              totalsByMonth.set(monthKey, (totalsByMonth.get(monthKey) || 0) + balance);
            });
          });
          setWalletTrend(monthKeys.map((monthKey) => ({
            monthKey,
            balance: totalsByMonth.has(monthKey) ? totalsByMonth.get(monthKey)! : null,
          })));
        }
      } catch (error) {
        console.error('Failed to load daily captain wallet snapshots:', error);
        if (isMounted) setWalletTrend([]);
      } finally {
        if (isMounted) setHistoryLoading(false);
      }
    };

    void loadWalletHistory();
    return () => {
      isMounted = false;
    };
  }, [captainIds, monthKeys, firstDayKey, lastDayKey]);

  const walletSummary = useMemo(() => {
    const availableBalances = captains
      .map((captain) => captain.walletBalance)
      .filter((balance): balance is number => typeof balance === 'number' && Number.isFinite(balance));

    return {
      total: availableBalances.reduce((sum, balance) => sum + balance, 0),
      availableCount: availableBalances.length,
      captainCount: captains.length,
    };
  }, [captains]);

  const hasWalletData = walletSummary.availableCount > 0;
  const hasTrendData = walletTrend.some((point) => point.balance !== null);

  return (
    <Link
      to="/captains"
      aria-label="فتح صفحة الكباتن وتفاصيل المحافظ"
      className="block min-w-0 rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
    >
      <div
        id="metric-captain-wallets"
        className="h-full min-h-[132px] bg-[#0f131b] border border-[#1f2633] hover:border-amber-500/35 rounded-2xl p-5 shadow-lg transition-all flex flex-col justify-between relative overflow-hidden"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold text-zinc-400">
              <Wallet className="w-4 h-4 text-amber-400" />
              <span>محافظ الكباتن</span>
            </div>
            <div className="mt-2 text-2xl sm:text-3xl font-black text-white font-['Outfit',sans-serif] tabular-nums">
              {hasWalletData ? formatMoney(walletSummary.total) : 'غير متاح'}
              {hasWalletData && <span className="text-xs font-bold text-zinc-400 mr-1">ج.م</span>}
            </div>
            <p className="text-[11px] text-zinc-500 mt-1 tabular-nums">
              {walletSummary.captainCount.toLocaleString('ar-EG')} كابتن
              {walletSummary.availableCount < walletSummary.captainCount &&
                ` • أرصدة متاحة لـ ${walletSummary.availableCount.toLocaleString('ar-EG')}`}
            </p>
          </div>

          <div className="w-24 h-14 shrink-0" dir="ltr" aria-label="اتجاه إجمالي أرصدة المحافظ خلال آخر 6 أشهر">
            {hasTrendData ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={walletTrend} margin={{ top: 3, right: 0, left: 0, bottom: 0 }}>
                  <XAxis dataKey="monthKey" hide />
                  <defs>
                    <linearGradient id="captainWalletSparkAmber" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#141923',
                      borderColor: '#2d3748',
                      borderRadius: '10px',
                      fontSize: '11px',
                      color: '#f4f4f5',
                    }}
                    labelFormatter={(label) => formatMonth(String(label))}
                    formatter={(value: unknown) => [
                      `${formatMoney(Number(value || 0))} ج.م`,
                      'إجمالي الأرصدة',
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="balance"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    fill="url(#captainWalletSparkAmber)"
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-[10px] text-zinc-600 text-center">
                {historyLoading ? 'تحميل...' : 'سيظهر الاتجاه بعد توفر إغلاقات شهرية'}
              </div>
            )}
          </div>
        </div>
      </div>
    </Link>
  );
};
