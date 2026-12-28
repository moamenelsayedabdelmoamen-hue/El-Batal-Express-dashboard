import React, { FormEvent, useEffect, useRef, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { Bot, Loader2, MessageCircle, Send, Sparkles, X } from 'lucide-react';
import { functions } from '../../firebase/config';

type ChatMessage = {
  role: 'user' | 'assistant';
  text: string;
};

type AskBatalAIResponse = {
  answer: string;
  model: string;
};

const askBatalAI = httpsCallable<
  { message: string },
  AskBatalAIResponse
>(functions, 'askBatalAI');

export const BatalAiAssistant: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: 'أهلاً بك. أنا مساعد البطل إكسبريس الذكي. اسألني عن التشغيل أو اطلب مساعدة في فهم بيانات النظام. لن أغيّر أي بيانات داخل النظام.',
    },
  ]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages, busy, open]);

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = input.trim();
    if (!message || busy) return;

    setInput('');
    setMessages((current) => [...current, { role: 'user', text: message }]);
    setBusy(true);

    try {
      const result = await askBatalAI({ message });
      setMessages((current) => [
        ...current,
        { role: 'assistant', text: result.data.answer },
      ]);
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
      let text = 'تعذر الاتصال بالمساعد الذكي. حاول مرة أخرى بعد قليل.';
      if (code.includes('unauthenticated') || code.includes('permission-denied')) {
        text = 'يجب تسجيل الدخول بحساب مسؤول مصرح له لاستخدام المساعد.';
      } else if (code.includes('resource-exhausted')) {
        text = 'الحصة أو حد الاستخدام غير متاح حالياً. حاول لاحقاً.';
      }
      setMessages((current) => [...current, { role: 'assistant', text }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed bottom-5 left-5 z-[80]" dir="rtl">
      {open && (
        <section
          aria-label="مساعد البطل إكسبريس الذكي"
          className="mb-3 flex h-[min(620px,calc(100dvh-110px))] w-[min(390px,calc(100vw-40px))] flex-col overflow-hidden rounded-2xl border border-zinc-700 bg-[#10141d] shadow-2xl"
        >
          <header className="flex items-center justify-between border-b border-zinc-800 bg-[#171d29] px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-red-600/15 p-2 text-red-400">
                <Bot size={22} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-white">مساعد البطل الذكي</h2>
                <p className="text-xs text-zinc-400">Qwen · مساعد إداري</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="إغلاق المساعد"
              className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-800 hover:text-white"
            >
              <X size={19} />
            </button>
          </header>

          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.map((message, index) => (
              <div
                key={index}
                className={message.role === 'user' ? 'flex justify-start' : 'flex justify-end'}
              >
                <div
                  className={
                    message.role === 'user'
                      ? 'max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-red-600 px-3 py-2.5 text-sm leading-6 text-white'
                      : 'max-w-[92%] whitespace-pre-wrap rounded-2xl rounded-tr-sm border border-zinc-700 bg-[#1b2230] px-3 py-2.5 text-sm leading-6 text-zinc-100'
                  }
                >
                  {message.text}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-end">
                <div className="flex items-center gap-2 rounded-xl bg-[#1b2230] px-3 py-2 text-sm text-zinc-300">
                  <Loader2 size={16} className="animate-spin" />
                  جاري التفكير...
                </div>
              </div>
            )}
          </div>

          <form onSubmit={sendMessage} className="border-t border-zinc-800 p-3">
            <label htmlFor="batal-ai-message" className="sr-only">اكتب رسالتك</label>
            <div className="flex items-end gap-2 rounded-xl border border-zinc-700 bg-[#0b0e14] p-2 focus-within:border-red-500">
              <textarea
                id="batal-ai-message"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                maxLength={4000}
                rows={2}
                placeholder="اكتب سؤالك هنا..."
                className="max-h-28 min-h-12 flex-1 resize-y bg-transparent px-1 py-2 text-sm text-white outline-none placeholder:text-zinc-500"
                disabled={busy}
              />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                aria-label="إرسال الرسالة"
                className="rounded-lg bg-red-600 p-2.5 text-white transition hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send size={17} />
              </button>
            </div>
            <p className="mt-2 text-center text-[10px] text-zinc-500">
              لا ترسل كلمات مرور أو مفاتيح API أو بيانات دفع.
            </p>
          </form>
        </section>
      )}

      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={open ? 'إغلاق مساعد البطل' : 'فتح مساعد البطل'}
        aria-expanded={open}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-red-600 text-white shadow-lg shadow-red-950/40 transition hover:scale-105 hover:bg-red-500 focus:outline-none focus:ring-4 focus:ring-red-500/30"
      >
        {open ? <X size={23} /> : <span className="relative"><MessageCircle size={24} /><Sparkles size={12} className="absolute -right-1 -top-1" /></span>}
      </button>
    </div>
  );
};
