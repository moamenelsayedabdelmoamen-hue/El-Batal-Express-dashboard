import React, { useEffect, useMemo, useState } from 'react';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { AlertCircle, BellRing, CheckCircle2, History, Image as ImageIcon, Loader2, Send, Store, Users } from 'lucide-react';
import { db, functions, isFirebaseConfigured, storage } from '../firebase/config';

type Audience = 'all' | 'single';
interface MerchantOption { id: string; name: string; phone: string; }
interface SendResult {
  success: boolean; notificationId: string; recipientCount: number; inboxRecipientCount: number;
  successCount: number; failureCount: number; skippedNoTokenCount: number;
}
interface NotificationLog {
  id: string; title: string; body: string; imageUrl?: string | null; audience: Audience;
  merchantId?: string | null; eligibleMerchantCount: number; inboxRecipientCount: number;
  successCount: number; failureCount: number; skippedNoTokenCount: number;
  status: string; createdAt?: { toDate: () => Date } | Date | null;
}

async function isSupportedImage(file: File): Promise<boolean> {
  try {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    return (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
      (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
        bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) ||
      (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
        String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP');
  } catch { return false; }
}

export const MerchantNotificationsPage: React.FC = () => {
  const [audience, setAudience] = useState<Audience>('all');
  const [merchantId, setMerchantId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [merchants, setMerchants] = useState<MerchantOption[]>([]);
  const [loadingMerchants, setLoadingMerchants] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SendResult | null>(null);
  const [history, setHistory] = useState<NotificationLog[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);

  useEffect(() => {
    let active = true;
    getDocs(collection(db, 'merchants')).then((snapshot) => {
      if (!active) return;
      setMerchants(snapshot.docs.map((item) => {
        const data = item.data();
        return {
          id: item.id,
          name: String(data.restaurantName || data.businessName || data.merchantName || data.name || data.fullName || 'تاجر بدون اسم'),
          phone: String(data.phone || data.phoneNumber || ''),
        };
      }).sort((a, b) => a.name.localeCompare(b.name, 'ar')));
    }).catch((loadError) => {
      console.error('Failed to load merchants for notifications:', loadError);
      if (active) setError('تعذر تحميل قائمة التجار. تحقق من صلاحيات حساب الإدارة.');
    }).finally(() => { if (active) setLoadingMerchants(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const loadHistory = async () => {
      setHistoryLoading(true);
      try {
        const snapshot = await getDocs(query(collection(db, 'merchant_notification_logs'), orderBy('createdAt', 'desc'), limit(100)));
        if (active) setHistory(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as NotificationLog)));
      } catch (loadError) {
        console.error('Failed to load merchant notification history:', loadError);
        if (active) setError('تعذر تحميل سجل الإشعارات السابقة.');
      } finally { if (active) setHistoryLoading(false); }
    };
    loadHistory();
    return () => { active = false; };
  }, [result?.notificationId]);

  const selectedMerchant = useMemo(() => merchants.find((item) => item.id === merchantId), [merchants, merchantId]);
  const canSend = isFirebaseConfigured && title.trim().length >= 2 && title.trim().length <= 80 &&
    body.trim().length >= 2 && body.trim().length <= 500 && (audience !== 'single' || Boolean(merchantId));

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSend || sending) return;
    setSending(true); setError(''); setResult(null);
    try {
      let imageUrl: string | undefined;
      if (imageFile) {
        const extension = imageFile.type === 'image/png' ? 'png' : imageFile.type === 'image/webp' ? 'webp' : 'jpg';
        const path = `merchant_notifications/${Date.now()}-${crypto.randomUUID()}.${extension}`;
        const uploaded = await uploadBytes(storageRef(storage, path), imageFile, { contentType: imageFile.type });
        imageUrl = await getDownloadURL(uploaded.ref);
      }
      const send = httpsCallable<
        { audience: Audience; merchantId?: string; title: string; body: string; imageUrl?: string },
        SendResult
      >(functions, 'sendMerchantPushNotification');
      const response = await send({
        audience, ...(audience === 'single' ? { merchantId } : {}),
        title: title.trim(), body: body.trim(), ...(imageUrl ? { imageUrl } : {}),
      });
      setResult(response.data);
      setImageFile(null);
      const input = document.getElementById('merchant-notification-image') as HTMLInputElement | null;
      if (input) input.value = '';
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : 'حدث خطأ غير متوقع.';
      setError(message.replace(/^FirebaseError:\\s*/i, ''));
    } finally { setSending(false); }
  };

  const formatDate = (value: NotificationLog['createdAt']) => {
    if (!value) return '—';
    const date = value instanceof Date ? value : typeof value === 'object' && 'toDate' in value ? value.toDate() : null;
    return date ? new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—';
  };

  return (
    <div className="space-y-6" dir="rtl">
      <header>
        <div className="mb-2 flex items-center gap-2 text-amber-400"><BellRing className="h-5 w-5" /><span className="text-sm font-bold">التواصل مع التجار</span></div>
        <h1 className="text-2xl font-black text-zinc-100">إرسال إشعار للتجار</h1>
        <p className="mt-2 text-sm text-zinc-400">أرسل رسالة إدارية بصورة اختيارية، وستصل إلى الهاتف وتُحفظ في البريد الوارد داخل تطبيق التاجر.</p>
      </header>

      <form onSubmit={handleSend} className="space-y-6 rounded-2xl border border-zinc-800 bg-[#0d1017] p-4 sm:p-6">
        <section className="space-y-3">
          <h2 className="font-bold text-zinc-100">1. تحديد المستلمين</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={() => setAudience('all')} aria-pressed={audience === 'all'}
              className={`rounded-xl border p-4 text-right ${audience === 'all' ? 'border-amber-500 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <Users className="mb-2 h-5 w-5 text-amber-400" /><strong className="block text-sm text-zinc-100">جميع التجار</strong>
              <span className="mt-1 block text-xs text-zinc-400">إرسال لكل حسابات التجار الصالحة.</span>
            </button>
            <button type="button" onClick={() => setAudience('single')} aria-pressed={audience === 'single'}
              className={`rounded-xl border p-4 text-right ${audience === 'single' ? 'border-amber-500 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40'}`}>
              <Store className="mb-2 h-5 w-5 text-amber-400" /><strong className="block text-sm text-zinc-100">تاجر محدد</strong>
              <span className="mt-1 block text-xs text-zinc-400">اختيار متجر واحد من القائمة.</span>
            </button>
          </div>
          {audience === 'single' && (
            <label className="block space-y-2 text-sm font-semibold text-zinc-300">
              اختر التاجر
              <select value={merchantId} onChange={(event) => setMerchantId(event.target.value)} disabled={loadingMerchants}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100">
                <option value="">{loadingMerchants ? 'جاري تحميل التجار...' : 'اختر التاجر'}</option>
                {merchants.map((merchant) => <option key={merchant.id} value={merchant.id}>{merchant.name}{merchant.phone ? ` — ${merchant.phone}` : ''}</option>)}
              </select>
              {selectedMerchant && <span className="block text-xs text-zinc-500">سيصل الإشعار إلى: {selectedMerchant.name}</span>}
            </label>
          )}
        </section>

        <div className="border-t border-zinc-800" />
        <section className="space-y-4">
          <h2 className="font-bold text-zinc-100">2. محتوى الإشعار</h2>
          <label className="block space-y-2 text-sm font-semibold text-zinc-300">عنوان الإشعار
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} placeholder="مثال: تنبيه مهم من إدارة البطل إكسبريس"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100" />
            <span className="block text-left text-xs text-zinc-500">{title.length}/80</span>
          </label>
          <label className="block space-y-2 text-sm font-semibold text-zinc-300">نص الرسالة
            <textarea value={body} onChange={(event) => setBody(event.target.value)} maxLength={500} rows={4} placeholder="اكتب تفاصيل الرسالة التي ستظهر للتاجر..."
              className="w-full resize-y rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100" />
            <span className="block text-left text-xs text-zinc-500">{body.length}/500</span>
          </label>
          <div className="space-y-2">
            <label htmlFor="merchant-notification-image" className="block text-sm font-semibold text-zinc-300">إرفاق صورة (اختياري)</label>
            <input id="merchant-notification-image" type="file" accept="image/jpeg,image/png,image/webp"
              onChange={async (event) => {
                const input = event.currentTarget; const file = input.files?.[0] ?? null;
                if (!file) { setImageFile(null); return; }
                if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024 || !(await isSupportedImage(file))) {
                  setError('اختر صورة JPG أو PNG أو WEBP صالحة، بحجم لا يتجاوز 5 ميجابايت.');
                  input.value = ''; setImageFile(null); return;
                }
                setError(''); setImageFile(file);
              }}
              className="block w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-300 file:ml-3 file:rounded-lg file:border-0 file:bg-amber-500 file:px-3 file:py-2 file:font-bold file:text-zinc-950" />
            {imageFile && <div className="flex items-center gap-3 rounded-xl border border-zinc-800 p-3"><ImageIcon className="h-6 w-6 text-amber-400" /><span className="min-w-0 flex-1 break-all text-xs text-zinc-300">{imageFile.name}</span><button type="button" onClick={() => { setImageFile(null); const input = document.getElementById('merchant-notification-image') as HTMLInputElement | null; if (input) input.value = ''; }} className="text-xs font-bold text-rose-400">إزالة</button></div>}
            <p className="text-xs text-zinc-500">JPG أو PNG أو WEBP — بحد أقصى 5 ميجابايت.</p>
          </div>
        </section>

        {error && <div role="alert" className="flex gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300"><AlertCircle className="h-5 w-5 shrink-0" />{error}</div>}
        {result && <div role="status" className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <div className="flex items-center gap-2 font-bold text-emerald-300"><CheckCircle2 className="h-5 w-5" />تم حفظ الرسالة في بريد المستلمين</div>
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><span className="block text-xs text-zinc-400">المستهدفون</span><strong>{result.inboxRecipientCount}</strong></div>
            <div><span className="block text-xs text-zinc-400">وصل للهاتف</span><strong className="text-emerald-300">{result.successCount}</strong></div>
            <div><span className="block text-xs text-zinc-400">فشل Push</span><strong className="text-rose-300">{result.failureCount}</strong></div>
            <div><span className="block text-xs text-zinc-400">بدون رمز</span><strong>{result.skippedNoTokenCount}</strong></div>
          </div>
          <p className="text-xs text-zinc-500">رقم العملية: {result.notificationId}</p>
        </div>}
        <div className="flex flex-col gap-3 border-t border-zinc-800 pt-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-zinc-500">الإرسال محمي بصلاحيات الإدارة ويتم من Cloud Functions، ولا يستطيع التطبيق إرسال إشعارات إدارية بنفسه.</p>
          <button type="submit" disabled={!canSend || sending}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-6 py-3 font-bold text-zinc-950 hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40">
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}{sending ? 'جاري الإرسال...' : 'إرسال الإشعار الآن'}
          </button>
        </div>
      </form>

      <section className="space-y-3 rounded-2xl border border-zinc-800 bg-[#0d1017] p-4 sm:p-6">
        <div className="flex items-center gap-2 text-amber-400"><History className="h-5 w-5" /><h2 className="text-xl font-black text-zinc-100">سجل الإشعارات المرسلة</h2></div>
        {historyLoading ? <p className="text-sm text-zinc-400">جاري تحميل السجل...</p> : history.length === 0 ? <p className="text-sm text-zinc-500">لا توجد إشعارات مرسلة حتى الآن.</p> : (
          <div className="space-y-2">{history.map((log) => <article key={log.id} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3">
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="font-bold text-zinc-100">{log.title}</h3><p className="mt-1 whitespace-pre-wrap text-sm text-zinc-400">{log.body}</p></div><span className="shrink-0 rounded-lg bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300">{log.status === 'sent' ? 'تم الإرسال' : log.status === 'partially_sent' ? 'إرسال جزئي' : 'تم الحفظ'}</span></div>
            {log.imageUrl && <img src={log.imageUrl} alt="صورة الإشعار" className="mt-3 max-h-48 rounded-lg object-contain" />}
            <p className="mt-2 text-xs text-zinc-500">{log.audience === 'all' ? 'جميع التجار' : 'تاجر محدد'} • {log.inboxRecipientCount} مستلم • {formatDate(log.createdAt)}</p>
          </article>)}</div>
        )}
      </section>
    </div>
  );
};
