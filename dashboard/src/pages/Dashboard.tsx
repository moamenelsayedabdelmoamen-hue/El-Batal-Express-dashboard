import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  UtensilsCrossed,
  ShoppingBag,
  CheckCircle2,
  XCircle,
  ArrowUpLeft,
  RefreshCw,
  Send,
  Compass,
  Download,
  Search,
  Bike,
} from 'lucide-react';
import { Captain, CaptainSchedule, DashboardStats, Order, Payment } from '../types';
import { DashboardService, EMPTY_STATS } from '../services/dashboardService';
import { PaymentService, computePaymentRevenueMetrics } from '../services/paymentService';
import { StatusBadge } from '../components/common/StatusBadge';
import { EmptyState } from '../components/common/EmptyState';
import { MetricsSummary } from '../components/dashboard/MetricsSummary';
import { DashboardCharts } from '../components/dashboard/DashboardCharts';
import { exportOrders } from '../utils/exportUtils';
import { CaptainService } from '../services/captainService';
import { ShiftService } from '../services/shiftService';
import { computeCaptainShiftStatus } from '../utils/shiftUtils';

type OrderFilterTab = 'all' | 'new' | 'in_progress' | 'delivered' | 'cancelled';

export const DashboardPage: React.FC = () => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [allPayments, setAllPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeCaptainsWithinShift, setActiveCaptainsWithinShift] = useState<number | null>(null);
  const [totalCaptainsLive, setTotalCaptainsLive] = useState<number | null>(null);

  const [statusTab, setStatusTab] = useState<OrderFilterTab>('all');
  const [orderSearch, setOrderSearch] = useState('');

  const fetchDashboard = async () => {
    try {
      const res = await DashboardService.getDashboardData();
      setStats(res.stats);
      setRecentOrders(res.recentOrders);
      setAllOrders(res.allOrders);
      setAllPayments(res.allPayments);
    } catch (err) {
      console.error('Error fetching dashboard:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchDashboard();

    // Live listener on `payments` so newly approved merchant subscriptions immediately
    // update monthlyRevenue, totalRevenue, and the weekly revenue chart.
    const unsubPayments = PaymentService.subscribe((livePayments) => {
      setAllPayments(livePayments);
      const { totalRevenue, monthlyRevenue } = computePaymentRevenueMetrics(livePayments);
      setStats((prev) =>
        prev
          ? {
              ...prev,
              totalRevenue,
              monthlyRevenue,
            }
          : {
              ...EMPTY_STATS,
              totalRevenue,
              monthlyRevenue,
            }
      );
    });

    return () => unsubPayments();
  }, []);

  useEffect(() => {
    let liveCaptains: Captain[] = [];
    let liveSchedules = new Map<string, CaptainSchedule>();
    let captainsLoaded = false;
    let schedulesLoaded = false;

    const updateActiveCaptainCount = () => {
      if (!captainsLoaded || !schedulesLoaded) return;
      const count = liveCaptains.filter((captain) => {
        const connected =
          captain.isOnline === true ||
          captain.status === 'online' ||
          captain.status === 'busy';
        return connected && computeCaptainShiftStatus(liveSchedules.get(captain.id)).status === 'active';
      }).length;
      setTotalCaptainsLive(liveCaptains.length);
      setActiveCaptainsWithinShift(count);
    };

    const unsubscribeCaptains = CaptainService.subscribeAll(
      (captains) => {
        liveCaptains = captains;
        captainsLoaded = true;
        updateActiveCaptainCount();
      },
      async (error) => {
        console.warn('Captain realtime subscription failed; using one-time fallback:', error);
        if (captainsLoaded) return;
        const fallback = await CaptainService.getAll();
        liveCaptains = fallback.data;
        captainsLoaded = true;
        setTotalCaptainsLive(fallback.data.length);
        updateActiveCaptainCount();
      }
    );
    const unsubscribeSchedules = ShiftService.subscribeAllSchedules((schedules) => {
      liveSchedules = schedules;
      schedulesLoaded = true;
      updateActiveCaptainCount();
    });
    const shiftClock = window.setInterval(updateActiveCaptainCount, 60_000);

    return () => {
      unsubscribeCaptains();
      unsubscribeSchedules();
      window.clearInterval(shiftClock);
    };
  }, []);

  const displayStats = stats
    ? {
        ...stats,
        totalCaptains: totalCaptainsLive ?? stats.totalCaptains,
        activeCaptains: activeCaptainsWithinShift ?? stats.activeCaptains,
      }
    : {
        ...EMPTY_STATS,
        totalCaptains: totalCaptainsLive ?? EMPTY_STATS.totalCaptains,
        activeCaptains: activeCaptainsWithinShift ?? EMPTY_STATS.activeCaptains,
      };

  const handleRefresh = () => {
    setRefreshing(true);
    fetchDashboard();
  };

  const tabCounts = useMemo(() => {
    let isNew = 0;
    let inProgress = 0;
    let delivered = 0;
    let cancelled = 0;

    for (const o of recentOrders) {
      if (o.status === 'New') isNew++;
      else if (o.status === 'Delivered') delivered++;
      else if (o.status === 'Cancelled') cancelled++;
      else inProgress++;
    }

    return {
      all: recentOrders.length,
      new: isNew,
      in_progress: inProgress,
      delivered,
      cancelled,
    };
  }, [recentOrders]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return recentOrders.filter((order) => {
      const matchesTab =
        statusTab === 'all' ||
        (statusTab === 'new' && order.status === 'New') ||
        (statusTab === 'delivered' && order.status === 'Delivered') ||
        (statusTab === 'cancelled' && order.status === 'Cancelled') ||
        (statusTab === 'in_progress' &&
          order.status !== 'New' &&
          order.status !== 'Delivered' &&
          order.status !== 'Cancelled');

      if (!matchesTab) return false;
      if (!q) return true;

      return (
        String(order.orderNumber || '').toLowerCase().includes(q) ||
        String(order.restaurantName || '').toLowerCase().includes(q) ||
        String(order.captainName || '').toLowerCase().includes(q) ||
        String(order.customerName || '').toLowerCase().includes(q) ||
        String(order.customerPhone || '').toLowerCase().includes(q)
      );
    });
  }, [recentOrders, statusTab, orderSearch]);

  if (loading) {
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-32 bg-[#0f131b] border border-[#1f2633] rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 h-80 bg-[#0f131b] border border-[#1f2633] rounded-2xl animate-pulse" />
          <div className="lg:col-span-4 h-80 bg-[#0f131b] border border-[#1f2633] rounded-2xl animate-pulse" />
        </div>
        <div className="h-72 bg-[#0f131b] border border-[#1f2633] rounded-2xl animate-pulse" />
      </div>
    );
  }

  const secondaryStats = [
    {
      title: 'التجار النشطون',
      value: `${(stats?.activeRestaurants ?? 0).toLocaleString('ar-EG')} / ${(stats?.totalRestaurants ?? 0).toLocaleString('ar-EG')}`,
      icon: UtensilsCrossed,
      color: 'text-amber-400',
      link: '/merchants',
    },
    {
      title: 'إجمالي الطلبات',
      value: (stats?.totalOrders ?? 0).toLocaleString('ar-EG'),
      icon: ShoppingBag,
      color: 'text-sky-400',
      link: '/orders',
    },
    {
      title: 'الطلبات المكتملة',
      value: (stats?.completedOrders ?? 0).toLocaleString('ar-EG'),
      icon: CheckCircle2,
      color: 'text-emerald-400',
      link: '/orders',
    },
    {
      title: 'الطلبات الملغاة',
      value: (stats?.cancelledOrders ?? 0).toLocaleString('ar-EG'),
      icon: XCircle,
      color: 'text-rose-400',
      link: '/orders',
    },
    {
      title: 'إجمالي الكباتن',
      value: (stats?.totalCaptains ?? 0).toLocaleString('ar-EG'),
      icon: Bike,
      color: 'text-violet-400',
      link: '/captains',
    },
  ];

  const filterTabs: Array<{ key: OrderFilterTab; label: string; count: number }> = [
    { key: 'all', label: 'الكل', count: tabCounts.all },
    { key: 'new', label: 'جديد', count: tabCounts.new },
    { key: 'in_progress', label: 'قيد التوصيل', count: tabCounts.in_progress },
    { key: 'delivered', label: 'مكتمل', count: tabCounts.delivered },
    { key: 'cancelled', label: 'ملغي', count: tabCounts.cancelled },
  ];

  return (
    <div className="space-y-5">
      {/* Compact top actions bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span className="text-zinc-500">الرئيسية</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-200 font-semibold">لوحة التحكم</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/live-map"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-xs transition-colors"
          >
            <Compass className="w-3.5 h-3.5" />
            <span>الخريطة المباشرة</span>
          </Link>

          <Link
            to="/send-order"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-black text-xs shadow-lg shadow-amber-500/15 transition-colors"
          >
            <Send className="w-3.5 h-3.5 -rotate-45" />
            <span>إرسال طلب لكابتن</span>
          </Link>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0f131b] hover:bg-[#141923] border border-[#1f2633] text-zinc-200 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${refreshing ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* 4 Core KPI Spotlight Cards */}
      <MetricsSummary stats={displayStats} orders={allOrders} />

      {/* Recharts Interactive Charts Row */}
      <DashboardCharts orders={allOrders} payments={allPayments} />

      {/* Secondary Compact Operational Stats Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {secondaryStats.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.title}
              to={item.link}
              className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0f131b] hover:bg-[#141923] border border-[#1f2633] hover:border-amber-500/30 transition-all group"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon className={`w-4 h-4 shrink-0 ${item.color}`} />
                <div className="min-w-0">
                  <span className="text-[11px] text-zinc-500 block truncate">{item.title}</span>
                  <span className="text-sm font-black text-zinc-100 font-['Outfit',sans-serif] tabular-nums">
                    {item.value}
                  </span>
                </div>
              </div>
              <ArrowUpLeft className="w-3.5 h-3.5 text-zinc-600 group-hover:text-amber-400 transition-colors shrink-0" />
            </Link>
          );
        })}
      </div>

      {/* Recent Orders Full-Width Table */}
      <section className="bg-[#0f131b] border border-[#1f2633] rounded-2xl shadow-xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[#1f2633] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base sm:text-lg font-black text-white">أحدث الطلبات</h3>
              <p className="text-xs text-zinc-400 mt-0.5">متابعة سريعة لتدفق الطلبات وتصدير البيانات</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="بحث برقم الطلب أو التاجر..."
                  className="w-52 sm:w-64 pr-8 pl-3 py-1.5 rounded-xl bg-[#090b10] border border-[#1f2633] focus:border-amber-500/50 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none transition-colors"
                />
              </div>

              <button
                type="button"
                onClick={() => exportOrders(filteredOrders, 'csv')}
                disabled={filteredOrders.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141923] hover:bg-zinc-800 border border-[#1f2633] text-xs font-bold text-zinc-200 transition-colors disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                <span>تصدير CSV</span>
              </button>

              <Link
                to="/orders"
                className="inline-flex items-center gap-1 text-xs font-bold text-amber-400 hover:text-amber-300 px-2 py-1.5 transition-colors"
              >
                <span>عرض الكل</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {/* Pill Status Filter Tabs */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {filterTabs.map((tab) => {
              const active = statusTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusTab(tab.key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all cursor-pointer border ${
                    active
                      ? 'bg-amber-500/15 text-amber-400 border-amber-500/35'
                      : 'bg-[#090b10] text-zinc-400 border-[#1f2633] hover:text-zinc-200 hover:border-zinc-700'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums ${
                      active ? 'bg-amber-500/20 text-amber-300' : 'bg-[#141923] text-zinc-500'
                    }`}
                  >
                    {tab.count.toLocaleString('ar-EG')}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={recentOrders.length === 0 ? 'لا توجد طلبات مسجلة حتى الآن' : 'لا توجد طلبات مطابقة للفلتر'}
              description={
                recentOrders.length === 0
                  ? 'عندما تبدأ المطاعم والعملاء بإنشاء طلبات، ستظهر هنا فوراً بتحديث لحظي.'
                  : 'جرّب تغيير حالة الفلتر أو مسح نص البحث لعرض الطلبات.'
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse text-sm">
              <thead>
                <tr className="bg-[#0d1017] border-b border-[#1f2633] text-[11px] font-bold text-zinc-400">
                  <th className="py-3 px-4 whitespace-nowrap">رقم الطلب</th>
                  <th className="py-3 px-4 whitespace-nowrap">التاجر</th>
                  <th className="py-3 px-4 whitespace-nowrap">العميل</th>
                  <th className="py-3 px-4 whitespace-nowrap">الكابتن</th>
                  <th className="py-3 px-4 whitespace-nowrap">رسوم التوصيل</th>
                  <th className="py-3 px-4 whitespace-nowrap">الحالة</th>
                  <th className="py-3 px-4 whitespace-nowrap">الوقت</th>
                  <th className="py-3 px-4 whitespace-nowrap text-left">الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f2633]/70">
                {filteredOrders.map((order) => (
                  <tr key={order.id} className="hover:bg-[#141923]/80 transition-colors">
                    <td className="py-3.5 px-4 font-mono font-bold text-amber-400 text-xs whitespace-nowrap">
                      {order.orderNumber || '—'}
                    </td>
                    <td className="py-3.5 px-4 font-bold text-zinc-100 text-xs sm:text-sm whitespace-nowrap">
                      {order.restaurantName}
                    </td>
                    <td className="py-3.5 px-4 text-zinc-300 text-xs whitespace-nowrap">
                      <div className="font-semibold">{order.customerName || '—'}</div>
                      {order.customerPhone && (
                        <div className="text-[11px] text-sky-400/90 font-mono" dir="ltr">
                          {order.customerPhone}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-zinc-300 text-xs whitespace-nowrap">
                      {order.captainName || '—'}
                    </td>
                    <td className="py-3.5 px-4 font-black text-white font-['Outfit',sans-serif] tabular-nums text-xs whitespace-nowrap">
                      {Number(order.deliveryFee || 0).toLocaleString('ar-EG')} ج.م
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <StatusBadge status={order.status} type="order" />
                    </td>
                    <td className="py-3.5 px-4 text-xs text-zinc-400 tabular-nums whitespace-nowrap">
                      {order.createdAt
                        ? new Date(order.createdAt).toLocaleTimeString('ar-EG', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-left whitespace-nowrap">
                      <Link
                        to="/orders"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#090b10] hover:bg-amber-500/15 border border-[#1f2633] hover:border-amber-500/35 text-[11px] font-bold text-zinc-300 hover:text-amber-300 transition-colors"
                      >
                        تفاصيل
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
