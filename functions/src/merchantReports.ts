import type {DailyOrdersReadResult} from "./dailyOrdersSync.js";

export type MerchantOperationalStatus = "active" | "inactive" | "pending" | "unknown";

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
  mode: "read_only";
  date: string;
  timezone: "Africa/Cairo";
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

type Data = Record<string, unknown>;

function firstString(data: Data, keys: string[]): string {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function merchantStatus(data: Data): MerchantOperationalStatus {
  if (data.isActive === true || data.active === true || data.isApproved === true) return "active";
  if (data.isActive === false || data.active === false) return "inactive";
  const raw = firstString(data, ["status", "accountStatus"]).toLowerCase();
  if (["active", "approved", "enabled", "open"].includes(raw)) return "active";
  if (["inactive", "disabled", "blocked", "suspended", "rejected"].includes(raw)) return "inactive";
  if (["pending", "pending_review", "under_review"].includes(raw)) return "pending";
  return "unknown";
}

function orderMerchantId(data: Data): string {
  return firstString(data, [
    "merchantId", "restaurantId", "storeId", "vendorId", "ownerId", "userId",
  ]);
}

function orderStatus(data: Data): "completed" | "cancelled" | "pending" {
  const status = firstString(data, ["status", "order_status", "orderStatus", "state"])
    .toLowerCase()
    .replace(/[\\s-]+/g, "_");
  if ([
    "delivered", "completed", "complete", "done",
    "تم_التسليم", "تم_التوصيل", "مكتمل", "مكتملة",
  ].includes(status)) return "completed";
  if ([
    "cancelled", "canceled", "rejected", "declined", "expired", "failed",
    "merchant_cancelled", "admin_cancelled",
    "ملغي", "ملغى", "مرفوض", "تم_الإلغاء", "تم_الالغاء",
  ].includes(status)) return "cancelled";
  return "pending";
}

/** Builds an admin-only, PII-minimized merchant report from bounded source documents. */
export function buildMerchantReport(
  date: string,
  merchantDocuments: Array<{id: string; data: Data}>,
  orderRead: DailyOrdersReadResult
): MerchantReportResult {
  const byId = new Map<string, MerchantReportRow>();
  for (const document of merchantDocuments) {
    if (byId.has(document.id)) continue;
    const data = document.data;
    byId.set(document.id, {
      id: document.id,
      name: firstString(data, [
        "name", "nameAr", "merchantName", "storeName", "shopName",
        "restaurantName", "businessName", "displayName", "fullName",
      ]) || "تاجر بدون اسم",
      status: merchantStatus(data),
      totalOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      pendingOrders: 0,
    });
  }

  let ordersMatchedToMerchant = 0;
  for (const order of orderRead.orders) {
    const merchantId = orderMerchantId(order.data);
    const merchant = merchantId ? byId.get(merchantId) : undefined;
    if (!merchant) continue;
    ordersMatchedToMerchant += 1;
    merchant.totalOrders += 1;
    const status = orderStatus(order.data);
    if (status === "completed") merchant.completedOrders += 1;
    else if (status === "cancelled") merchant.cancelledOrders += 1;
    else merchant.pendingOrders += 1;
  }

  const merchants = Array.from(byId.values()).sort((a, b) =>
    b.totalOrders - a.totalOrders || a.name.localeCompare(b.name, "ar")
  );
  const countStatus = (status: MerchantOperationalStatus) =>
    merchants.filter((merchant) => merchant.status === status).length;

  return {
    mode: "read_only",
    date,
    timezone: "Africa/Cairo",
    merchantsTotal: merchants.length,
    merchantsActive: countStatus("active"),
    merchantsInactive: countStatus("inactive"),
    merchantsPending: countStatus("pending"),
    merchantsUnknown: countStatus("unknown"),
    ordersTotal: orderRead.uniqueOrderCount,
    ordersMatchedToMerchant,
    ordersWithoutKnownMerchant: orderRead.uniqueOrderCount - ordersMatchedToMerchant,
    merchants: merchants.slice(0, 100),
  };
}
