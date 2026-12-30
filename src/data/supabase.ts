// Supabase implementation of Backend.
// STATUS: written, NOT yet run against a Supabase project. RemoteAppStore and the snapshot/command contract it relies on
// are tested locally (tests/remote.test.ts); the calls in this file are the only untested link.
//
// Only the public URL and anon key are used here. They are safe to ship: row-level security limits what the key can read,
// and it cannot write at all. The database connection string and any service key live only in the Edge Function.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Backend, RunResult } from './appStore';

export interface RemoteConfig { url: string; anonKey: string }
export function remoteConfig(): RemoteConfig | null {
  const env = import.meta.env;
  if (env.VITE_DATA_MODE !== 'supabase') return null;
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) { console.error('VITE_DATA_MODE=supabase but VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing; using demo mode.'); return null; }
  return { url: env.VITE_SUPABASE_URL, anonKey: env.VITE_SUPABASE_ANON_KEY };
}

export interface SupabaseSession { client: SupabaseClient; backend: Backend }
export async function connect(cfg: RemoteConfig): Promise<SupabaseSession> {
  // Loaded on demand so the demo build does not carry the Supabase client.
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(cfg.url, cfg.anonKey);
  const backend: Backend = {
    async snapshot() {
      const { data, error } = await client.rpc('app_snapshot');
      if (error) throw new Error(error.message);
      return data;
    },
    async command(name, input): Promise<RunResult> {
      const { data: s } = await client.auth.getSession();
      if (!s.session) return { ok: false, code: 'unauthenticated', message: 'Your session has expired. Sign in again.' };
      const res = await fetch(`${cfg.url}/functions/v1/command`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: cfg.anonKey, Authorization: `Bearer ${s.session.access_token}` }, body: JSON.stringify({ name, input }) });
      const body = await res.json().catch(() => null);
      if (!body || typeof body.ok !== 'boolean') return { ok: false, code: 'bad_response', message: `Server returned ${res.status}` };
      return body as RunResult;
    },
    async signOut() { await client.auth.signOut(); },
  };
  return { client, backend };
}
