import type {Firestore, Query} from "firebase-admin/firestore";
import {getCairoTimeContext} from "./shifts.js";
import {
  readNormalizedOrderStatus,
  resolveEffectiveOrderStatus,
} from "./validators.js";

const CACHE_TTL_MS = 30_000;
const ORDER_SAMPLE_SIZE = 50;

export interface AiOperationalScope {
  orders: boolean;
  captains: boolean;
}

interface CachedContext {
  expiresAt: number;
  value: string;
}

const contextCache = new Map<string, CachedContext>();

/**
 * Select only the operational collections relevant to the administrator's question.
 * General operational summaries request both datasets; unrelated questions do not read Firestore.
 */
export function detectAiOperationalScope(message: string): AiOperationalScope {
  const normalized = message.trim().toLowerCase();
  const overview =
    /تشغيل|تقرير|تقارير|ملخص|إحص|احص|مؤشرات|الأداء|الاداء|لوحة التحكم|dashboard|overview/u.test(normalized);
  const orders = overview ||
    /طلب|طلبات|أوردر|اوردر|شحنة|شحنات|توصيل|تأخير|ملغي|إلغاء|مرتجع|dispatch|order|shipment/u.test(normalized);
  const captains = overview ||
    /كابتن|كباتن|مندوب|مندوبين|سائق|سائقين|متصل|جاهز|شفت|كابتن|captain|driver/u.test(normalized);
  return {orders, captains};
}

export type AiOrderStatus =
  | "new"
  | "accepted"
  | "preparing"
  | "ready"
  | "in_delivery"
  | "delivered"
  | "cancelled"
  | "unknown";

/** Maps persisted status aliases to the dashboard's operational status groups. */
export function normalizeAiOrderStatus(rawStatus: string): AiOrderStatus {
  const status = rawStatus.trim().toLowerCase();
  if ([
    "new", "pending", "searching", "offered", "waiting_driver", "available",
    "جديد", "طلب جديد",
  ].includes(status)) return "new";
  if (["accepted", "assigned", "مقبول", "تم القبول"].includes(status)) return "accepted";
  if (["preparing", "قيد التحضير", "جاري التجهيز"].includes(status)) return "preparing";
  if ([
    "ready", "ready_for_pickup", "arrived_at_merchant", "arrived_at_restaurant",
    "at_store", "جاهز", "جاهز للتوصيل",
  ].includes(status)) return "ready";
  if ([
    "picked up", "picked_up", "en_route", "out_for_delivery", "on_way",
    "on_the_way", "delivering", "awaiting_merchant_confirmation",
    "order_data_entered", "merchant_rejected", "تم الاستلام", "في الطريق",
  ].includes(status)) return "in_delivery";
  if (["delivered", "completed", "complete", "done", "تم التوصيل", "مكتمل"].includes(status)) {
    return "delivered";
  }
  if ([
    "cancelled", "canceled", "rejected", "declined", "expired", "ملغي",
    "ملغى", "مرفوض",
  ].includes(status)) return "cancelled";
  return "unknown";
}

const ORDER_STATUS_LABELS: Record<AiOrderStatus, string> = {
  new: "جديدة / بانتظار كابتن",
  accepted: "مقبولة / تم تعيين كابتن",
  preparing: "قيد التحضير",
  ready: "جاهزة",
  in_delivery: "في مرحلة التوصيل",
  delivered: "تم توصيلها",
  cancelled: "ملغاة أو مرفوضة",
  unknown: "حالتها غير محددة أو غير معروفة",
};

interface OrderRecord {
  data(): Record<string, unknown>;
}

/**
 * Summarizes only counts from the bounded recent-order sample.
 * Does not return document IDs, customer data, merchant data, addresses, or phone numbers.
 */
export function summarizeRecentOrders(
  records: OrderRecord[],
  totalOrders: number
): string {
  const counts: Record<AiOrderStatus, number> = {
    new: 0,
    accepted: 0,
    preparing: 0,
    ready: 0,
    in_delivery: 0,
    delivered: 0,
    cancelled: 0,
    unknown: 0,
  };

  for (const record of records) {
    const data = record.data();
    const rawStatus = readNormalizedOrderStatus(data);
    const effectiveStatus = rawStatus ? resolveEffectiveOrderStatus(data) : "";
    counts[normalizeAiOrderStatus(effectiveStatus || rawStatus)] += 1;
  }

  const breakdown = (Object.keys(ORDER_STATUS_LABELS) as AiOrderStatus[])
    .filter((status) => counts[status] > 0)
    .map((status) => `  - ${ORDER_STATUS_LABELS[status]}: ${counts[status]}`)
    .join("\n");

  return [
    "[ملخص الطلبات من Firestore]",
    `- إجمالي مستندات مجموعة orders: ${totalOrders} (عدد تجميعي على المجموعة كلها).`,
    `- حجم العينة المفحوصة: ${records.length} طلبًا من المستندات التي تحتوي على createdAt، بترتيب الحقل تنازليًا، وبحد أقصى ${ORDER_SAMPLE_SIZE}.`,
    "- التوزيع التالي يخص العينة فقط، ولا يجوز اعتباره توزيعًا لكل الطلبات:",
    breakdown || "  - لا توجد طلبات في العينة.",
  ].join("\n");
}

async function countDocuments(query: Query): Promise<number> {
  const snapshot = await query.count().get();
  return Number(snapshot.data().count ?? 0);
}

async function loadOrdersContext(firestore: Firestore): Promise<string> {
  const orders = firestore.collection("orders");
  const [totalOrders, recentSnapshot] = await Promise.all([
    countDocuments(orders),
    orders.orderBy("createdAt", "desc").limit(ORDER_SAMPLE_SIZE).get(),
  ]);
  return summarizeRecentOrders(recentSnapshot.docs, totalOrders);
}

async function loadCaptainsContext(firestore: Firestore): Promise<string> {
  const captains = firestore.collection("captains");
  const [
    totalCaptains,
    dashboardActiveCaptains,
    onlineFlagCaptains,
    workingCaptains,
    readyCaptains,
  ] = await Promise.all([
    countDocuments(captains),
    countDocuments(captains.where("status", "in", ["online", "busy"])),
    countDocuments(captains.where("isOnline", "==", true)),
    countDocuments(captains.where("workStatus", "==", "working")),
    countDocuments(captains.where("workStatus", "==", "ready")),
  ]);

  return [
    "[ملخص الكباتن من Firestore]",
    `- إجمالي مستندات مجموعة captains: ${totalCaptains} (عدد تجميعي على المجموعة كلها).`,
    `- الكباتن بحالة status تساوي online أو busy، وفق تصنيف لوحة التحكم: ${dashboardActiveCaptains}.`,
    `- الكباتن الذين لديهم isOnline=true: ${onlineFlagCaptains}.`,
    `- الكباتن الذين لديهم workStatus=working: ${workingCaptains}.`,
    `- الكباتن الذين لديهم workStatus=ready: ${readyCaptains}.`,
    "- هذه أعداد مستقلة حسب حقول Firestore وقد تتداخل؛ لا تجمعها للحصول على إجمالي جديد.",
  ].join("\n");
}

/**
 * Loads a short-lived, read-only, PII-free operational snapshot for an authenticated admin.
 * Counts use Firestore aggregation; order status distribution is explicitly limited to
 * the latest 50 documents having createdAt. No Firestore writes are performed.
 */
export async function getBatalAiOperationalContext(
  firestore: Firestore,
  message: string
): Promise<string> {
  const scope = detectAiOperationalScope(message);
  if (!scope.orders && !scope.captains) return "";

  const cacheKey = `${scope.orders ? "orders" : ""}:${scope.captains ? "captains" : ""}`;
  const nowMs = Date.now();
  const cached = contextCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) return cached.value;

  const sections: string[] = [
    `وقت جمع البيانات: ${new Date(nowMs).toISOString()}.`,
    `تاريخ القاهرة المحلي: ${getCairoTimeContext(nowMs).dayKey}.`,
    "المصدر: بيانات تشغيل مباشرة من Firestore. لا يحتوي هذا السياق على أسماء أو أرقام هواتف أو عناوين أو مواقع GPS أو أرصدة أو معرفات مستندات.",
  ];

  const [ordersContext, captainsContext] = await Promise.all([
    scope.orders ? loadOrdersContext(firestore) : Promise.resolve(""),
    scope.captains ? loadCaptainsContext(firestore) : Promise.resolve(""),
  ]);
  if (ordersContext) sections.push(ordersContext);
  if (captainsContext) sections.push(captainsContext);

  const value = sections.join("\n\n");
  contextCache.set(cacheKey, {expiresAt: nowMs + CACHE_TTL_MS, value});
  return value;
}
