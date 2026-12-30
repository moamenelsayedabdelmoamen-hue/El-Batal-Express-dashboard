import {httpsCallable} from 'firebase/functions';
import {functions} from '../firebase/config';

export type MerchantOperationalStatus = 'active' | 'inactive' | 'pending' | 'unknown';

export interface MerchantReportRow {
  id: string;
  name: string;
  status: MerchantOperationalStatus;
  totalOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  pendingOrders: number;
}

export interface MerchantReportResult {
  mode: 'read_only';
  date: string;
  timezone: 'Africa/Cairo';
  merchantsTotal: number;
  merchantsActive: number;
  merchantsInactive: number;
  merchantsPending: number;
  merchantsUnknown: number;
  ordersTotal: number;
  ordersMatchedToMerchant: number;
  ordersWithoutKnownMerchant: number;
  merchants: MerchantReportRow[];
}

export async function previewMerchantReport(date?: string): Promise<MerchantReportResult> {
  const callable = httpsCallable<{date?: string}, MerchantReportResult>(
    functions,
    'previewMerchantReport'
  );
  const response = await callable(date ? {date} : {});
  return response.data;
}
