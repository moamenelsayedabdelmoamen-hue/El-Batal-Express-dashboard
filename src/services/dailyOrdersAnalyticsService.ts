import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase/config';

export interface DailyOrdersDryRunResult {
  mode: 'dry_run';
  date: string;
  timezone: 'Africa/Cairo';
  firestoreDocumentsRead: number;
  uniqueOrdersRead: number;
  merchantDayRows: number;
  ordersIncluded: number;
  ordersSkipped: number;
  supabaseWrites: 0;
}

export async function previewDailyOrdersAnalytics(
  date?: string
): Promise<DailyOrdersDryRunResult> {
  const callable = httpsCallable<
    { date?: string },
    DailyOrdersDryRunResult
  >(functions, 'previewDailyOrdersAnalytics');

  const response = await callable(date ? { date } : {});
  return response.data;
}
