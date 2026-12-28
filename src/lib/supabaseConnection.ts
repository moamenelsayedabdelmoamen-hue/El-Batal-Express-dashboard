/**
 * Minimal, read-only Supabase connectivity check for the isolated POC.
 * This deliberately does not create tables, write records, or replace Firebase.
 */
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\\/+$/, '');
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

export const isSupabaseConfigured = Boolean(supabaseUrl && publishableKey);

export type SupabaseConnectionResult =
  | { ok: true; status: number; message: string }
  | { ok: false; status?: number; message: string };

/**
 * Checks that the Supabase Data API responds.
 * It does not read or modify application data.
 */
export async function checkSupabaseConnection(): Promise<SupabaseConnectionResult> {
  if (!supabaseUrl || !publishableKey) {
    return {
      ok: false,
      message: 'Supabase environment variables are not configured.',
    };
  }

  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${publishableKey}`,
      },
    });

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: `Supabase Data API responded with HTTP ${response.status}.`,
      };
    }

    return {
      ok: true,
      status: response.status,
      message: 'Supabase Data API is reachable.',
    };
  } catch {
    return {
      ok: false,
      message: 'Could not reach the Supabase Data API. Check network and project URL.',
    };
  }
}
