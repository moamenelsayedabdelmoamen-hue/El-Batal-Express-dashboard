import React, { useEffect, useRef, useState } from 'react';
import { Bot, Send, Sparkles, Plus, ShieldCheck, AlertCircle, Loader2, UserRound } from 'lucide-react';
import { createAssistantChat, sendAssistantMessage } from '../services/aiAssistantService';

type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
};

const suggestions = [
  'اقترح لي مؤشرات أداء مهمة لمتابعة شركة توصيل.',
  'كيف أحسّن توزيع الطلبات على الكباتن؟',
  'ما أفضل طريقة لتحليل أسباب إلغاء الطلبات؟',
  'ساعدني في وضع تقرير تشغيلي أسبوعي.',
];

export const AIAssistantPage: React.FC = () => {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 1,
      role: 'assistant',
      text: 'أهلاً بك! أنا مساعد البطل الذكي. أقدر أساعدك في فهم عمليات التوصيل، وتحليل الأفكار، وتجهيز التقارير وخطط تحسين التشغيل.\n\nتنبيه: في المرحلة الحالية لا أقرأ بيانات المشروع المباشرة؛ سأوضح لك ذلك إذا سألت عن أرقام فعلية.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const chatRef = useRef<ReturnType<typeof createAssistantChat> | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  const resetChat = () => {
    try {
      chatRef.current = createAssistantChat();
      setMessages([{
        id: Date.now(),
        role: 'assistant',
        text: 'بدأنا محادثة جديدة. اسألني عن التشغيل أو التوصيل أو التقارير.',
      }]);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تهيئة المساعد.');
    }
  };

  const send = async (value = input) => {
    const question = value.trim();
    if (!question || loading) return;
    setError('');
    setInput('');
    setMessages((current) => [...current, { id: Date.now(), role: 'user', text: question }]);
    setLoading(true);

    try {
      if (!chatRef.current) chatRef.current = createAssistantChat();
      const answer = await sendAssistantMessage(chatRef.current, question);
      setMessages((current) => [...current, { id: Date.now() + 1, role: 'assistant', text: answer }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء الاتصال بالمساعد.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 flex items-center gap-2 text-amber-400">
            <Sparkles className="h-5 w-5" />
            <span className="text-xs font-bold tracking-wide">EL BATAL EXPRESS AI</span>
          </div>
          <h1 className="text-2xl font-black text-white sm:text-3xl">مساعد البطل الذكي</h1>
          <p className="mt-1 text-sm text-zinc-400">مساعدك لفهم التشغيل والتوصيل والتخطيط والتقارير.</p>
        </div>
        <button
          type="button"
          onClick={resetChat}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-bold text-zinc-200 transition hover:border-amber-500/50 hover:text-amber-300"
        >
          <Plus className="h-4 w-4" /> محادثة جديدة
        </button>
      </div>

      <div className="flex items-start gap-3 rounded-2xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-zinc-300">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
        <p>المحادثة متاحة للمسؤولين المسجلين فقط. هذه النسخة لا تملك وصولاً إلى بيانات Firestore المباشرة ولا تنفذ تغييرات على الطلبات أو المحافظ.</p>
      </div>

      <section className="flex min-h-[560px] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#0d1119] shadow-2xl shadow-black/20">
        <div className="flex items-center gap-3 border-b border-zinc-800 px-4 py-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
            <Bot className="h-6 w-6" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-bold text-zinc-100">مساعد البطل</p>
            <p className="text-xs text-zinc-500">Gemini عبر Firebase AI Logic</p>
          </div>
          <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-400">تجريبي</span>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {messages.map((message) => (
            <div key={message.id} className={`flex items-start gap-3 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${message.role === 'user' ? 'bg-zinc-700 text-white' : 'bg-amber-500/10 text-amber-400'}`}>
                {message.role === 'user' ? <UserRound className="h-5 w-5" /> : <Bot className="h-5 w-5" />}
              </div>
              <div className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-7 ${message.role === 'user' ? 'bg-amber-500/10 text-amber-50' : 'border border-zinc-800 bg-[#121824] text-zinc-200'}`}>
                <p className="whitespace-pre-wrap">{message.text}</p>
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex items-center gap-3 text-sm text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
              المساعد يجهّز الرد...
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {messages.length === 1 && (
          <div className="grid gap-2 px-4 pb-4 sm:grid-cols-2 sm:px-6">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => send(suggestion)}
                disabled={loading}
                className="rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 py-2.5 text-right text-xs leading-5 text-zinc-300 transition hover:border-amber-500/40 hover:text-amber-200 disabled:opacity-50"
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div role="alert" className="mx-4 mb-3 flex items-start gap-2 rounded-xl border border-rose-500/20 bg-rose-500/5 p-3 text-xs leading-5 text-rose-300 sm:mx-6">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
          className="border-t border-zinc-800 bg-[#0a0e15] p-3 sm:p-4"
        >
          <div className="flex items-end gap-2 rounded-2xl border border-zinc-700 bg-[#111722] p-2 focus-within:border-amber-500/50">
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              rows={1}
              maxLength={4000}
              placeholder="اكتب سؤالك هنا..."
              className="max-h-36 min-h-11 flex-1 resize-y bg-transparent px-2 py-2 text-sm text-white outline-none placeholder:text-zinc-500"
              disabled={loading}
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="إرسال السؤال"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
            </button>
          </div>
          <p className="mt-2 text-center text-[10px] text-zinc-600">قد تكون إجابات الذكاء الاصطناعي غير دقيقة؛ راجع المعلومات المهمة قبل اتخاذ القرار.</p>
        </form>
      </section>
    </div>
  );
};
