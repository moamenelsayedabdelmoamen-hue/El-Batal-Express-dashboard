import React, { useEffect, useMemo, useState } from 'react';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { BellRing, Send, Users, UserCheck, Wifi, Loader2, CheckCircle2, AlertCircle, History, Search, Eye, RotateCcw, X, Image as ImageIcon } from 'lucide-react';
import { db, functions, isFirebaseConfigured, storage } from '../firebase/config';

type Audience = 'all' | 'online' | 'single';
interface CaptainOption {
  id: string;
  name: string;
  phone: string;
  isOnline: boolean;
}
interface SendResult {
  success: boolean;
  notificationId: string;
  recipientCount: number;
  successCount: number;
  failureCount: number;
  skippedNoTokenCount: number;
}
interface NotificationLog {
  id: string;
  title: string;
  body: string;
  imageUrl?: string | null;
  audience: Audience;
  captainId?: string | null;
  recipientCount: number;
  eligibleCaptainCount: number;
  successCount: number;
  failureCount: number;
  skippedNoTokenCount: number;
  sentBy?: string | null;
  status: 'sent' | 'partially_sent' | 'failed';
  createdAt?: { toDate: () => Date } | Date | null;
}
interface DeliveryLog {
  captainId: string;
  captainName: string;
  status: 'sent' | 'failed' | 'skipped_no_token';
  errorCode?: string | null;
}

async function isSupportedRasterImage(file: File): Promise<boolean> {
  try {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng = bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
    const isWebp = bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
    return isJpeg || isPng || isWebp;
  } catch {
    return false;
  }
}

export const CaptainNotificationsPage: React.FC = () => {
  const [audience, setAudience] = useState<Audience>('all');
  const [captainId, setCaptainId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [captains, setCaptains] = useState<CaptainOption[]>([]);
  const [loadingCaptains, setLoadingCaptains] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SendResult | null>(null);
  const [history, setHistory] = useState<NotificationLog[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatus, setHistoryStatus] = useState('all');
  const [selectedLog, setSelectedLog] = useState<NotificationLog | null>(null);
  const [deliveryLogs, setDeliveryLogs] = useState<DeliveryLog[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const loadCaptains = async () => {
      try {
        const snapshot = await getDocs(collection(db, 'captains'));
        if (!active) return;
        const options = snapshot.docs.map((item) => {
          const data = item.data();
          return {
            id: item.id,
            name: String(data.fullName || data.name || data.displayName || 'كابتن بدون اسم'),
            phone: String(data.phone || data.phoneNumber || ''),
            isOnline: data.isOnline === true,
          };
        }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
        setCaptains(options);
      } catch (loadError) {
        console.error('Failed to load captains for push notifications:', loadError);
        if (active) setError('تعذر تحميل قائمة الكباتن. تحقق من اتصال Firebase وصلاحيات حساب الإدارة.');
      } finally {
        if (active) setLoadingCaptains(false);
      }
    };
    loadCaptains();
    return () => { active = false; };
  }, []);

  const selectedCaptain = useMemo(
    () => captains.find((captain) => captain.id === captainId),
    [captains, captainId]
  );

  useEffect(() => {
    let active = true;
    const loadHistory = async () => {
      setHistoryLoading(true);
      setHistoryError('');
      try {
        const logsQuery = query(
          collection(db, 'captain_notification_logs'),
          orderBy('createdAt', 'desc'),
          limit(100)
        );
        const snapshot = await getDocs(logsQuery);
        if (!active) return;
        setHistory(snapshot.docs.map((item) => ({ id: item.id, ...item.data() } as NotificationLog)));
      } catch (loadError) {
        console.error('Failed to load captain notification history:', loadError);
        if (active) setHistoryError('تعذر تحميل سجل الإشعارات. تحقق من صلاحيات حساب الإدارة.');
      } finally {
        if (active) setHistoryLoading(false);
      }
    };
    loadHistory();
    return () => { active = false; };
  }, [result?.notificationId]);

  const openLogDetails = async (log: NotificationLog) => {
    setSelectedLog(log);
    setDeliveryLogs([]);
    setDetailsLoading(true);
    try {
      const snapshot = await getDocs(collection(db, 'captain_notification_logs', log.id, 'recipients'));
      setDeliveryLogs(snapshot.docs.map((item) => item.data() as DeliveryLog)
        .sort((a, b) => a.captainName.localeCompare(b.captainName, 'ar')));
    } catch (detailsError) {
      console.error('Failed to load notification recipient details:', detailsError);
      setHistoryError('تعذر تحميل تفاصيل المستلمين.');
    } finally {
      setDetailsLoading(false);
    }
  };

  const resendLog = (log: NotificationLog) => {
    setTitle(log.title);
    setBody(log.body);
    setAudience(log.audience);
    setCaptainId(log.captainId || '');
    setResult(null);
    setError('');
    setSelectedLog(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filteredHistory = history.filter((log) => {
    const matchesStatus = historyStatus === 'all' || log.status === historyStatus;
    const searchText = historySearch.trim().toLocaleLowerCase('ar');
    const matchesSearch = !searchText || `${log.title} ${log.body}`.toLocaleLowerCase('ar').includes(searchText);
    return matchesStatus && matchesSearch;
  });

  const formatLogDate = (value: NotificationLog['createdAt']) => {
    if (!value) return '—';
    const date = value instanceof Date ? value : typeof value === 'object' && 'toDate' in value ? value.toDate() : null;
    return date ? new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—';
  };

  const statusLabel = (status: NotificationLog['status']) => status === 'sent'
    ? 'تم الإرسال' : status === 'partially_sent' ? 'إرسال جزئي' : 'فشل الإرسال';

  const canSend = isFirebaseConfigured &&
    title.trim().length >= 2 &&
    body.trim().length >= 2 &&
    title.trim().length <= 80 &&
    body.trim().length <= 500 &&
    (audience !== 'single' || Boolean(captainId));

  const handleSend = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSend || sending) return;
    setSending(true);
    setError('');
    setResult(null);
    try {
      let imageUrl: string | undefined;
      if (imageFile) {
        const extension = imageFile.type === 'image/png' ? 'png' : imageFile.type === 'image/webp' ? 'webp' : 'jpg';
        const imagePath = `captain_notifications/${Date.now()}-${crypto.randomUUID()}.${extension}`;
        const uploadedImage = await uploadBytes(storageRef(storage, imagePath), imageFile, { contentType: imageFile.type });
        imageUrl = await getDownloadURL(uploadedImage.ref);
      }
      const sendNotification = httpsCallable<
        { audience: Audience; captainId?: string; title: string; body: string; imageUrl?: string },
        SendResult
      >(functions, 'sendCaptainPushNotification');
      const response = await sendNotification({
        audience,
        ...(audience === 'single' ? { captainId } : {}),
        title: title.trim(),
        body: body.trim(),
        ...(imageUrl ? { imageUrl } : {}),
      });
      setResult(response.data);
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : 'حدث خطأ غير متوقع.';
      setError(message.replace(/^FirebaseError:\s*/i, ''));
    } finally {
      setSending(false);
    }
  };

  const audienceOptions: Array<{ value: Audience; label: string; description: string; icon: React.ElementType }> = [
    { value: 'all', label: 'جميع الكباتن', description: 'كل الكباتن المعتمدين الذين لديهم رمز إشعارات صالح', icon: Users },
    { value: 'online', label: 'المتصلون فقط', description: 'الكباتن المعتمدون الذين حالتهم متصل الآن', icon: Wifi },
    { value: 'single', label: 'كابتن محدد', description: 'إرسال الإشعار إلى كابتن واحد تختاره', icon: UserCheck },
  ];

  return (
    <div className="space-y-6" dir="rtl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-amber-400 mb-2">
            <BellRing className="w-5 h-5" />
            <span className="text-sm font-bold">التواصل مع الكباتن</span>
          </div>
          <h1 className="text-2xl font-black text-zinc-100">إرسال إشعار للكباتن</h1>
          <p className="text-sm text-zinc-400 mt-2">أرسل تنبيهات وعروضاً فورية إلى تطبيق الكابتن.</p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-[#0d1017] px-4 py-3 text-xs text-zinc-400">
          <span className="text-emerald-400 font-bold">Firebase Cloud Messaging</span>
          <span className="block mt-1">الإرسال يتم من الخادم بصلاحيات الإدارة</span>
        </div>
      </div>

      <form onSubmit={handleSend} className="rounded-2xl border border-zinc-800 bg-[#0d1017] p-4 sm:p-6 space-y-6">
        <section className="space-y-3">
          <h2 className="font-bold text-zinc-100">1. تحديد المستلمين</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {audienceOptions.map((option) => {
              const Icon = option.icon;
              const active = audience === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => { setAudience(option.value); setError(''); setResult(null); }}
                  className={`text-right rounded-xl border p-4 transition-colors ${active ? 'border-amber-500 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-600'}`}
                  aria-pressed={active}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <Icon className={`w-5 h-5 ${active ? 'text-amber-400' : 'text-zinc-400'}`} />
                    <span className="font-bold text-sm text-zinc-100">{option.label}</span>
                  </div>
                  <p className="text-xs leading-5 text-zinc-400">{option.description}</p>
                </button>
              );
            })}
          </div>

          {audience === 'single' && (
            <div className="space-y-2">
              <label htmlFor="captain-recipient" className="block text-sm font-semibold text-zinc-300">اختر الكابتن</label>
              <select
                id="captain-recipient"
                value={captainId}
                onChange={(event) => setCaptainId(event.target.value)}
                disabled={loadingCaptains}
                className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100 outline-none focus:border-amber-500"
              >
                <option value="">{loadingCaptains ? 'جاري تحميل الكباتن...' : 'اختر كابتن من القائمة'}</option>
                {captains.map((captain) => (
                  <option key={captain.id} value={captain.id}>
                    {captain.name}{captain.phone ? ` — ${captain.phone}` : ''}{captain.isOnline ? ' (متصل)' : ''}
                  </option>
                ))}
              </select>
              {selectedCaptain && <p className="text-xs text-zinc-500">المستلم: {selectedCaptain.name}</p>}
            </div>
          )}
        </section>

        <div className="border-t border-zinc-800" />

        <section className="space-y-4">
          <h2 className="font-bold text-zinc-100">2. محتوى الإشعار</h2>
          <div className="space-y-2">
            <label htmlFor="push-title" className="block text-sm font-semibold text-zinc-300">عنوان الإشعار</label>
            <input
              id="push-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={80}
              placeholder="مثال: بونص جديد للكباتن 🎉"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100 outline-none focus:border-amber-500"
            />
            <div className="text-left text-xs text-zinc-500">{title.length}/80</div>
          </div>
          <div className="space-y-2">
            <label htmlFor="push-image" className="block text-sm font-semibold text-zinc-300">صورة الإشعار (اختياري)</label>
            <input
              id="push-image"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={async (event) => {
                const input = event.currentTarget;
                const file = input.files?.[0] ?? null;
                if (!file) {
                  setImageFile(null);
                  return;
                }
                if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
                  setError('اختر صورة بصيغة JPG أو PNG أو WEBP فقط.');
                  input.value = '';
                  return;
                }
                if (file.size > 5 * 1024 * 1024) {
                  setError('حجم صورة الإشعار يجب ألا يتجاوز 5 ميجابايت.');
                  input.value = '';
                  return;
                }
                if (!(await isSupportedRasterImage(file))) {
                  setError('محتوى الملف لا يطابق صورة JPG أو PNG أو WEBP صالحة.');
                  input.value = '';
                  setImageFile(null);
                  return;
                }
                setError('');
                setImageFile(file);
                setResult(null);
              }}
              className="block w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-300 file:ml-3 file:rounded-lg file:border-0 file:bg-amber-500 file:px-3 file:py-2 file:font-bold file:text-zinc-950"
            />
            <p className="text-xs text-zinc-500">JPG أو PNG أو WEBP — بحد أقصى 5 ميجابايت.</p>
            {imageFile && (
              <div className="flex items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                <ImageIcon className="h-8 w-8 shrink-0 text-amber-400" />
                <div className="min-w-0 flex-1">
                  <p className="break-all text-xs text-zinc-300">{imageFile.name}</p>
                  <p className="mt-1 text-xs text-zinc-500">{(imageFile.size / (1024 * 1024)).toFixed(2)} MB</p>
                  <button
                    type="button"
                    onClick={() => {
                      setImageFile(null);
                      const input = document.getElementById('push-image') as HTMLInputElement | null;
                      if (input) input.value = '';
                    }}
                    className="mt-3 text-xs font-bold text-rose-400 hover:text-rose-300"
                  >
                    إزالة الصورة
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="space-y-2">
            <label htmlFor="push-body" className="block text-sm font-semibold text-zinc-300">نص الرسالة</label>
            <textarea
              id="push-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={500}
              rows={4}
              placeholder="اكتب تفاصيل الإشعار الذي سيظهر على هاتف الكابتن..."
              className="w-full resize-y rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100 outline-none focus:border-amber-500"
            />
            <div className="text-left text-xs text-zinc-500">{body.length}/500</div>
          </div>
        </section>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {result && (
          <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-2">
            <div className={`flex items-center gap-2 font-bold ${result.success ? 'text-emerald-300' : 'text-rose-300'}`}>
              {result.success ? <CheckCircle2 className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
              {result.success ? 'تم تسليم الإشعار إلى Firebase' : 'لم ينجح إرسال الإشعار إلى أي جهاز'}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div><div className="text-zinc-400 text-xs">المستهدفون</div><strong className="text-zinc-100">{result.recipientCount}</strong></div>
              <div><div className="text-zinc-400 text-xs">نجح الإرسال</div><strong className="text-emerald-300">{result.successCount}</strong></div>
              <div><div className="text-zinc-400 text-xs">فشل الإرسال</div><strong className="text-rose-300">{result.failureCount}</strong></div>
              <div><div className="text-zinc-400 text-xs">بدون رمز</div><strong className="text-zinc-100">{result.skippedNoTokenCount}</strong></div>
            </div>
            <p className="text-xs text-zinc-500">معرّف العملية: {result.notificationId}</p>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-zinc-800 pt-5">
          <p className="text-xs leading-5 text-zinc-500">لن يتم الإرسال إلا إلى حسابات الكباتن المعتمدة، ويجري التحقق من صلاحية الأدمن على الخادم.</p>
          <button
            type="submit"
            disabled={!canSend || sending}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-6 py-3 font-bold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
            {sending ? 'جاري الإرسال...' : 'إرسال الإشعار الآن'}
          </button>
        </div>
      </form>

      <section className="space-y-4 rounded-2xl border border-zinc-800 bg-[#0d1017] p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-amber-400">
              <History className="h-5 w-5" />
              <span className="text-sm font-bold">الأرشيف الإداري</span>
            </div>
            <h2 className="text-xl font-black text-zinc-100">سجل الإشعارات المرسلة</h2>
            <p className="mt-1 text-xs text-zinc-500">آخر 100 عملية إرسال محفوظة بشكل دائم، حتى بعد حذف الإشعار من هاتف الكابتن.</p>
          </div>
          <div className="rounded-xl bg-zinc-900 px-4 py-2 text-sm text-zinc-300">
            إجمالي السجلات: <strong className="text-amber-400">{history.length}</strong>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_190px]">
          <div className="relative">
            <Search className="absolute right-3 top-3 h-4 w-4 text-zinc-500" />
            <input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)}
              placeholder="ابحث بعنوان الإشعار أو محتواه..."
              className="w-full rounded-xl border border-zinc-700 bg-zinc-900 py-3 pr-10 pl-3 text-sm text-zinc-100 outline-none focus:border-amber-500" />
          </div>
          <select value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-100 outline-none focus:border-amber-500">
            <option value="all">كل الحالات</option>
            <option value="sent">تم الإرسال</option>
            <option value="partially_sent">إرسال جزئي</option>
            <option value="failed">فشل الإرسال</option>
          </select>
        </div>

        {historyError && <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{historyError}</div>}
        {historyLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-400"><Loader2 className="h-5 w-5 animate-spin" /> جاري تحميل السجل...</div>
        ) : filteredHistory.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-700 py-10 text-center text-sm text-zinc-500">
            لا توجد إشعارات مطابقة لبحثك.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredHistory.map((log) => (
              <article key={log.id} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-bold text-zinc-100">{log.title}</h3>
                      <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${log.status === 'sent' ? 'bg-emerald-500/10 text-emerald-300' : log.status === 'failed' ? 'bg-rose-500/10 text-rose-300' : 'bg-amber-500/10 text-amber-300'}`}>{statusLabel(log.status)}</span>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-400">{log.body}</p>
                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-zinc-500">
                      <span>{formatLogDate(log.createdAt)}</span>
                      <span>المستهدفون: {log.recipientCount ?? 0}</span>
                      <span className="text-emerald-400">نجح: {log.successCount ?? 0}</span>
                      <span className="text-rose-400">فشل: {log.failureCount ?? 0}</span>
                      <span>بدون رمز: {log.skippedNoTokenCount ?? 0}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button type="button" onClick={() => openLogDetails(log)}
                      className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-zinc-200 hover:border-amber-500">
                      <Eye className="h-4 w-4" /> التفاصيل
                    </button>
                    <button type="button" onClick={() => resendLog(log)}
                      className="inline-flex items-center gap-2 rounded-lg border border-amber-500/40 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/10">
                      <RotateCcw className="h-4 w-4" /> إعادة التجهيز
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {selectedLog && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="تفاصيل الإشعار">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-zinc-700 bg-[#0d1017] shadow-2xl">
            <div className="flex items-start justify-between border-b border-zinc-800 p-4 sm:p-5">
              <div>
                <h2 className="font-black text-zinc-100">تفاصيل الإشعار</h2>
                <p className="mt-1 text-xs text-zinc-500">{formatLogDate(selectedLog.createdAt)}</p>
              </div>
              <button type="button" onClick={() => setSelectedLog(null)} aria-label="إغلاق" className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800"><X className="h-5 w-5" /></button>
            </div>
            <div className="max-h-[calc(90vh-80px)] space-y-4 overflow-y-auto p-4 sm:p-5">
              <div className="rounded-xl bg-zinc-900 p-4">
                <h3 className="font-bold text-zinc-100">{selectedLog.title}</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">{selectedLog.body}</p>
                {selectedLog.imageUrl && <a href={selectedLog.imageUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-2 text-xs text-amber-300"><ImageIcon className="h-4 w-4" /> عرض صورة الإشعار</a>}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-zinc-900 p-3"><div className="text-xs text-zinc-500">المستهدفون</div><strong>{selectedLog.recipientCount}</strong></div>
                <div className="rounded-lg bg-zinc-900 p-3"><div className="text-xs text-zinc-500">نجح</div><strong className="text-emerald-300">{selectedLog.successCount}</strong></div>
                <div className="rounded-lg bg-zinc-900 p-3"><div className="text-xs text-zinc-500">فشل</div><strong className="text-rose-300">{selectedLog.failureCount}</strong></div>
                <div className="rounded-lg bg-zinc-900 p-3"><div className="text-xs text-zinc-500">بدون رمز</div><strong>{selectedLog.skippedNoTokenCount}</strong></div>
              </div>
              <div>
                <h3 className="mb-3 font-bold text-zinc-100">نتيجة الإرسال لكل كابتن</h3>
                {detailsLoading ? <div className="py-6 text-center text-sm text-zinc-400"><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> جاري تحميل التفاصيل...</div> : deliveryLogs.length === 0 ? (
                  <p className="rounded-lg bg-zinc-900 p-4 text-sm text-zinc-500">لا تتوفر تفاصيل فردية لهذه العملية القديمة أو لم يتم تسجيل مستلمين.</p>
                ) : (
                  <div className="max-h-72 overflow-y-auto rounded-xl border border-zinc-800">
                    {deliveryLogs.map((delivery) => (
                      <div key={delivery.captainId} className="flex items-center justify-between gap-3 border-b border-zinc-800 px-3 py-3 last:border-0">
                        <div className="min-w-0"><div className="truncate text-sm font-semibold text-zinc-200">{delivery.captainName}</div><div className="text-[11px] text-zinc-500">{delivery.captainId}</div>{delivery.errorCode && <div className="mt-1 text-[11px] text-rose-400">{delivery.errorCode}</div>}</div>
                        <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-bold ${delivery.status === 'sent' ? 'bg-emerald-500/10 text-emerald-300' : delivery.status === 'failed' ? 'bg-rose-500/10 text-rose-300' : 'bg-amber-500/10 text-amber-300'}`}>{delivery.status === 'sent' ? 'نجح' : delivery.status === 'failed' ? 'فشل' : 'تم التخطي — لا يوجد رمز'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex justify-end"><button type="button" onClick={() => resendLog(selectedLog)} className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-zinc-950"><RotateCcw className="h-4 w-4" /> إعادة تجهيز الإشعار</button></div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
