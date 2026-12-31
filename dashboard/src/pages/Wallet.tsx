import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, doc, getDocs, getDoc, query, where } from 'firebase/firestore';
import { CalendarDays, RefreshCw, Search, Wallet, Bike, PackageCheck, ArrowDownCircle } from 'lucide-react';
import { db, isFirebaseConfigured } from '../firebase/config';
import { Captain } from '../types';
import { CaptainService } from '../services/captainService';
import { CaptainDailyActivityModal } from '../components/captains/CaptainDailyActivityModal';

type WalletRow = { captain: Captain; earnings: number; orders: number; additions: number; monthEarnings: number; monthOrders: number };

function cairoDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

const money = (value: number) => `${value.toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;

export const WalletPage: React.FC = () => {
  const [date, setDate] = useState(cairoDateKey());
  const [month, setMonth] = useState(cairoDateKey().slice(0, 7));
  const [rows, setRows] = useState<WalletRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedCaptain, setSelectedCaptain] = useState<Captain | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (!isFirebaseConfigured) throw new Error('Firebase غير مهيأ');
      const result = await CaptainService.getAll();
      if (!result.isLive) throw new Error('تعذر قراءة قائمة الكباتن من Firestore');
      const nextRows = await Promise.all(result.data.map(async (captain) => {
        const monthStart = `${month}-01`;
        const monthEnd = `${month}-31`;
        const [walletSnap, txSnap, monthTxSnap] = await Promise.all([
          getDoc(doc(db, 'captains', captain.id, 'daily_wallets', date)),
          getDocs(query(collection(db, 'captains', captain.id, 'transactions'), where('dayKey', '==', date))),
          getDocs(query(collection(db, 'captains', captain.id, 'transactions'), where('dayKey', '>=', monthStart), where('dayKey', '<=', monthEnd))),
        ]);
        const wallet = walletSnap.exists() ? walletSnap.data() : {};
        const additions = txSnap.docs.filter((item) => {
          const type = String(item.data().type || '').toLowerCase();
          return type.includes('add') || type.includes('topup') || type.includes('deposit') || type.includes('manual');
        }).length;
        const monthEarnings = monthTxSnap.docs.reduce((sum, item) => {
          const data = item.data();
          return String(data.type || '').toLowerCase() === 'delivery_earning' ? sum + (Number(data.amount ?? data.grossDeliveryFee ?? 0) || 0) : sum;
        }, 0);
        const monthOrders = monthTxSnap.docs.filter((item) => String(item.data().type || '').toLowerCase() === 'delivery_earning').length;
        return {
          captain,
          earnings: Number(wallet.totalEarnings ?? 0) || 0,
          orders: Number(wallet.deliveredOrdersCount ?? wallet.totalOrdersCount ?? 0) || 0,
          additions,
          monthEarnings,
          monthOrders,
        };
      }));
      nextRows.sort((a, b) => b.earnings - a.earnings || a.captain.name.localeCompare(b.captain.name, 'ar'));
      setRows(nextRows);
    } catch (err) {
      console.error('Wallet page load failed:', err);
      setError('تعذر تحميل بيانات المحافظ. تأكد من صلاحيات قراءة بيانات الكباتن والمحافظ في Firestore.');
    } finally {
      setLoading(false);
    }
  }, [date, month]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => rows.filter(({ captain }) =>
    captain.name.toLowerCase().includes(search.toLowerCase()) || captain.phone.includes(search)
  ), [rows, search]);
  const total = rows.reduce((sum, row) => sum + row.earnings, 0);
  const active = rows.filter((row) => row.earnings > 0 || row.orders > 0).length;
  const orders = rows.reduce((sum, row) => sum + row.orders, 0);
  const additions = rows.reduce((sum, row) => sum + row.additions, 0);
  const monthTotal = rows.reduce((sum, row) => sum + row.monthEarnings, 0);
  const monthOrdersTotal = rows.reduce((sum, row) => sum + row.monthOrders, 0);

  return (
    <div className="space-y-6" dir="rtl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-white">محافظ الكباتن</h2>
          <p className="text-sm text-zinc-400 mt-1">إجمالي أرباح التوصيل اليومية والشهرية — بتوقيت القاهرة، دون سحوبات أو خصومات</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-[#11141c] px-3 py-2.5 text-sm text-zinc-200">
            <CalendarDays className="w-4 h-4 text-amber-400" />
            <input type="date" value={date} max={cairoDateKey()} onChange={(event) => setDate(event.target.value)} className="bg-transparent outline-none [color-scheme:dark]" />
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-zinc-700 bg-[#11141c] px-3 py-2.5 text-sm text-zinc-200">
            <CalendarDays className="w-4 h-4 text-emerald-400" />
            <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="bg-transparent outline-none [color-scheme:dark]" />
          </label>
          <button onClick={() => void load()} className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-700 text-zinc-300 hover:text-white" title="تحديث">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-5 gap-3">
        <div className="rounded-2xl border border-amber-500/20 bg-[#11141c] p-4">
          <Wallet className="w-5 h-5 text-amber-400 mb-3" />
          <p className="text-xs text-zinc-400">إجمالي مستحقات اليوم</p>
          <p className="text-xl font-black text-amber-300 mt-1">{money(total)}</p>
        </div>
        <div className="rounded-2xl border border-emerald-500/20 bg-[#11141c] p-4">
          <Wallet className="w-5 h-5 text-emerald-400 mb-3" />
          <p className="text-xs text-zinc-400">إجمالي أرباح الشهر ({month})</p>
          <p className="text-xl font-black text-emerald-300 mt-1">{money(monthTotal)}</p>
          <p className="text-xs text-zinc-500 mt-1">{monthOrdersTotal.toLocaleString('ar-EG')} طلب مكتمل</p>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-[#11141c] p-4">
          <Bike className="w-5 h-5 text-sky-400 mb-3" />
          <p className="text-xs text-zinc-400">كباتن لديهم حركة مالية</p>
          <p className="text-xl font-black text-white mt-1">{active.toLocaleString('ar-EG')}</p>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-[#11141c] p-4">
          <PackageCheck className="w-5 h-5 text-emerald-400 mb-3" />
          <p className="text-xs text-zinc-400">الطلبات المكتملة</p>
          <p className="text-xl font-black text-white mt-1">{orders.toLocaleString('ar-EG')}</p>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-[#11141c] p-4">
          <ArrowDownCircle className="w-5 h-5 text-violet-400 mb-3" />
          <p className="text-xs text-zinc-400">عمليات الإضافة المسجلة</p>
          <p className="text-xl font-black text-white mt-1">{additions.toLocaleString('ar-EG')}</p>
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-800 bg-[#11141c] p-3">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-zinc-500 absolute right-3 top-3" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث باسم الكابتن أو رقم الهاتف..." className="w-full rounded-xl bg-[#090b10] border border-zinc-800 py-2.5 pr-9 pl-3 text-sm text-white outline-none focus:border-amber-500" />
        </div>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">{error}</div>}

      <div className="rounded-3xl border border-zinc-800 bg-[#11141c] overflow-hidden">
        {loading ? <div className="p-12 text-center text-zinc-400">جاري تحميل المحافظ...</div> :
          filtered.length === 0 ? <div className="p-12 text-center text-zinc-400">لا يوجد كباتن مطابقون لعملية البحث.</div> :
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right min-w-[650px]">
              <thead className="bg-zinc-900/80 text-zinc-400">
                <tr><th className="p-4">الكابتن</th><th className="p-4">رقم الهاتف</th><th className="p-4">طلبات اليوم</th><th className="p-4">أرباح اليوم</th><th className="p-4">طلبات الشهر</th><th className="p-4">أرباح الشهر</th><th className="p-4">التفاصيل</th></tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {filtered.map(({ captain, earnings, orders: captainOrders, monthEarnings: captainMonthEarnings, monthOrders: captainMonthOrders }) => (
                  <tr key={captain.id} className="hover:bg-zinc-900/50">
                    <td className="p-4 font-bold text-white">{captain.name}</td>
                    <td className="p-4 text-zinc-400" dir="ltr">{captain.phone}</td>
                    <td className="p-4 text-zinc-200">{captainOrders.toLocaleString('ar-EG')}</td>
                    <td className="p-4 font-black text-emerald-400">{money(earnings)}</td>
                    <td className="p-4 text-zinc-200">{captainMonthOrders.toLocaleString('ar-EG')}</td>
                    <td className="p-4 font-black text-sky-300">{money(captainMonthEarnings)}</td>
                    <td className="p-4"><button onClick={() => setSelectedCaptain(captain)} className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/20">عرض المحفظة</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
      </div>
      {selectedCaptain && <CaptainDailyActivityModal captain={selectedCaptain} initialTab="wallet" onClose={() => setSelectedCaptain(null)} />}
    </div>
  );
};
