import { getAI, getGenerativeModel, GoogleAIBackend } from 'firebase/ai';
import { app, appCheck } from '../firebase/config';

const SYSTEM_INSTRUCTION = `
أنت مساعد البطل إكسبريس الذكي داخل لوحة تحكم الإدارة.
أجب باللغة العربية الواضحة والمختصرة ما لم يطلب المسؤول لغة أخرى.
ساعد في فهم التشغيل والتوصيل وإدارة التجار والكباتن والاشتراكات والتقارير.
لا تدّعِ أنك اطلعت على بيانات مباشرة أو أرقام فعلية من قاعدة البيانات؛ في هذه المرحلة أنت مساعد عام ولا تملك وصولاً إلى سجلات المشروع.
إذا سُئلت عن رقم أو حالة فعلية، وضّح أنك تحتاج ربط مصادر البيانات المصرّح بها قبل إعطاء إجابة.
لا تطلب كلمات مرور أو مفاتيح API أو رموز تحقق أو بيانات دفع حساسة.
لا تنفذ أي إجراء إداري أو مالي؛ أنت مساعد للشرح والتحليل فقط.
`.trim();

const ai = getAI(app, { backend: new GoogleAIBackend() });
const model = getGenerativeModel(ai, {
  model: 'gemini-4-hydrogen',
  systemInstruction: SYSTEM_INSTRUCTION,
});

export function createAssistantChat() {
  if (!appCheck) {
    throw new Error(
      'حماية App Check غير مهيأة لهذا الإصدار. أضف متغير VITE_RECAPTCHA_ENTERPRISE_SITE_KEY إلى إعدادات بناء لوحة التحكم ثم أعد النشر.'
    );
  }
  return model.startChat();
}

export async function sendAssistantMessage(
  chat: ReturnType<typeof createAssistantChat>,
  message: string
): Promise<string> {
  const cleanMessage = message.trim();
  if (!cleanMessage) throw new Error('اكتب سؤالك أولاً.');
  if (cleanMessage.length > 4000) {
    throw new Error('السؤال طويل جدًا. اختصره إلى 4000 حرف كحد أقصى.');
  }

  const result = await chat.sendMessage(cleanMessage);
  const answer = result.response.text();
  if (!answer) throw new Error('لم يصل رد نصي من Gemini. حاول مرة أخرى.');
  return answer;
}
