import { useState } from 'react';
import {
  checkSupabaseConnection,
  isSupabaseConfigured,
  type SupabaseConnectionResult,
} from '../lib/supabaseConnection';

export function SupabaseConnectionTestPage() {
  const [result, setResult] = useState<SupabaseConnectionResult | null>(null);
  const [checking, setChecking] = useState(false);

  const runCheck = async () => {
    setChecking(true);
    setResult(null);
    try {
      setResult(await checkSupabaseConnection());
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#090b10] px-4 py-8 text-zinc-100 sm:px-8">
      <section className="mx-auto max-w-2xl rounded-2xl border border-zinc-800 bg-[#11141c] p-6 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-red-400">
          Experimental · Read-only
        </p>
        <h1 className="mt-3 text-2xl font-bold">Supabase connection test</h1>
        <p className="mt-2 text-sm leading-6 text-zinc-400">
          This test only checks whether the Supabase Data API responds. It does
          not create, read, update, or delete business records and does not
          change the Firebase connection.
        </p>

        <div className="mt-6 rounded-xl border border-zinc-800 bg-black/20 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-zinc-300">Environment variables</span>
            <span className={isSupabaseConfigured ? 'text-sm font-semibold text-emerald-400' : 'text-sm font-semibold text-amber-400'}>
              {isSupabaseConfigured ? 'Configured' : 'Not configured'}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={runCheck}
          disabled={checking || !isSupabaseConfigured}
          className="mt-5 w-full rounded-xl bg-red-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {checking ? 'Checking connection…' : 'Test Supabase connection'}
        </button>

        {result && (
          <div
            role="status"
            className={`mt-5 rounded-xl border p-4 ${result.ok ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-amber-500/30 bg-amber-500/10'}`}
          >
            <p className={`font-semibold ${result.ok ? 'text-emerald-400' : 'text-amber-400'}`}>
              {result.ok ? 'Connection successful' : 'Connection not confirmed'}
            </p>
            <p className="mt-1 text-sm text-zinc-300">{result.message}</p>
            {result.status && (
              <p className="mt-2 text-xs text-zinc-500">HTTP status: {result.status}</p>
            )}
          </div>
        )}

        <p className="mt-6 text-xs leading-5 text-zinc-500">
          The publishable key is designed for browser use. Never place a
          Supabase secret key or service_role key in frontend code or GitHub.
        </p>
      </section>
    </main>
  );
}
