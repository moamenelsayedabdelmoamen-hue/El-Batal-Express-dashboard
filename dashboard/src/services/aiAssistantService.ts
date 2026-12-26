import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase/config';

type AskBatalAIResponse = {
  answer: string;
  model: string;
};

const askBatalAI = httpsCallable<
  { message: string },
  AskBatalAIResponse
>(functions, 'askBatalAI');

/**
 * Sends an administrator's prompt to the protected Cloud Function.
 * The Alibaba API key remains in Secret Manager and is never exposed to the browser.
 */
export async function sendAssistantMessage(message: string): Promise<string> {
  const cleanMessage = message.trim();
  if (!cleanMessage) throw new Error('اكتب سؤالك أولاً.');
  if (cleanMessage.length > 4000) {
    throw new Error('السؤال طويل جدًا. اختصره إلى 4000 حرف كحد أقصى.');
  }

  const result = await askBatalAI({ message: cleanMessage });
  const answer = result.data?.answer;
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new Error('لم يصل رد صالح من المساعد الذكي. حاول مرة أخرى.');
  }
  return answer.trim();
}
