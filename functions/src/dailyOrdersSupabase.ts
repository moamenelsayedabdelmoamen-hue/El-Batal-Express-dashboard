import type {DailyOrderAggregate} from "./dailyOrdersAnalytics.js";

export interface SupabaseAnalyticsConfig {
  url: string;
  serviceRoleKey: string;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

const TABLE_PATH = "/rest/v1/daily_orders";
const UPSERT_BATCH_SIZE = 500;

/**
 * Server-only REST upsert for daily analytics. This function must only be
 * called from trusted Firebase server code; never expose serviceRoleKey to
 * browser or Android clients.
 */
export async function upsertDailyOrderAggregates(
  rows: DailyOrderAggregate[],
  config: SupabaseAnalyticsConfig,
  fetchImpl: FetchLike = fetch
): Promise<number> {
  if (rows.length === 0) return 0;
  const baseUrl = config.url.trim().replace(/\/+$/, "");
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error("Supabase URL is invalid");
  }
  if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname.endsWith(".supabase.co")) {
    throw new Error("Supabase URL must be an HTTPS Supabase project URL");
  }
  if (!config.serviceRoleKey.trim()) {
    throw new Error("Supabase server key is missing");
  }

  let written = 0;
  for (let offset = 0; offset < rows.length; offset += UPSERT_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + UPSERT_BATCH_SIZE);
    const endpoint = new URL(TABLE_PATH, baseUrl);
    endpoint.searchParams.set("on_conflict", "merchant_ref,order_date");
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "apikey": config.serviceRoleKey,
        "Authorization": `Bearer ${config.serviceRoleKey}`,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(batch),
    });
    if (!response.ok) {
      // Do not include response body or credentials in thrown errors/logs.
      throw new Error(`Supabase daily_orders upsert failed with HTTP ${response.status}`);
    }
    written += batch.length;
  }
  return written;
}
