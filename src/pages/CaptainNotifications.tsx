import React, { useEffect, useMemo, useState } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { BellRing, Send, Users, UserCheck, Wifi, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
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

export const CaptainNotificationsPage: React.FC = () => {
  const [audience, setAudience] = useState<Audience>('all');
  const [captainId, setCaptainId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState('');
  const [captains, setCaptains] = useState<CaptainOption[]>([]);
  const [loadingCaptains, setLoadingCaptains] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SendResult | null>(null);

  useEffect(() => {
    if (!imagePreview) return;
    return () => URL.revokeObjectURL(imagePreview);
  }, [imagePreview]);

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
        const imagePath = `captain_notifications/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;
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
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                if (!file) {
                  setImageFile(null);
                  setImagePreview('');
                  return;
                }
                if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
                  setError('اختر صورة بصيغة JPG أو PNG أو WEBP فقط.');
                  event.target.value = '';
                  return;
                }
                if (file.size > 5 * 1024 * 1024) {
                  setError('حجم صورة الإشعار يجب ألا يتجاوز 5 ميجابايت.');
                  event.target.value = '';
                  return;
                }
                setError('');
                setImageFile(file);
                setImagePreview(URL.createObjectURL(file));
                setResult(null);
              }}
              className="block w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-3 text-sm text-zinc-300 file:ml-3 file:rounded-lg file:border-0 file:bg-amber-500 file:px-3 file:py-2 file:font-bold file:text-zinc-950"
            />
            <p className="text-xs text-zinc-500">JPG أو PNG أو WEBP — بحد أقصى 5 ميجابايت.</p>
            {imagePreview && (
              <div className="flex items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                <img src={imagePreview} alt="معاينة صورة الإشعار" className="h-28 w-28 rounded-lg object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="break-all text-xs text-zinc-300">{imageFile?.name}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setImageFile(null);
                      setImagePreview('');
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
    </div>
  );
};
