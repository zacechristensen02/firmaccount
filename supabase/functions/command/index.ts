// Supabase Edge Function: POST /functions/v1/command  { "name": "bill.approve", "input": { "billId": "BILL-00012" } }
//
// STATUS: written, NOT yet deployed or run against Supabase. The logic it calls (server/execute.ts) is covered by
// tests/server.test.ts on a local Postgres. Deploy steps are in README.md.
//
// Secrets (set with `supabase secrets set`, never in client code):
//   SUPABASE_DB_URL      direct Postgres connection string (provided automatically to Edge Functions)
//   SUPABASE_URL / SUPABASE_ANON_KEY   used only to verify the caller's JWT
import { createClient } from 'npm:@supabase/supabase-js@2';
import postgres from 'npm:postgres@3';
// engine.js is the engine + command layer bundled into one file by `npm run build:function` (Deno cannot resolve the
// app's extension-less imports directly). It is generated, not committed.
import { executeCommand } from './engine.js';

interface Tx { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> }
interface Db { transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 4 });
const db: Db = {
  // SERIALIZABLE plus the per-organization row lock in executeCommand: concurrent commands cannot interleave.
  transaction: (fn) => sql.begin('isolation level serializable', (t) => fn({ query: async (text, params = []) => ({ rows: await t.unsafe(text, params as never[]) }) })) as never,
};
const cors = { 'Access-Control-Allow-Origin': Deno.env.get('APP_ORIGIN') ?? '', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, code: 'method', message: 'POST only' }, 405);
  // Identity comes from the verified JWT only. Nothing in the request body can change who the caller is.
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return json({ ok: false, code: 'unauthenticated', message: 'Sign in first' }, 401);
  let body: { name?: unknown; input?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, code: 'bad_input', message: 'Body must be JSON' }, 400); }
  if (typeof body.name !== 'string') return json({ ok: false, code: 'bad_input', message: 'Missing command name' }, 400);
  const result = await executeCommand(db, { authUserId: data.user.id }, body.name, body.input ?? {});
  return json(result, result.ok ? 200 : result.code === 'unauthenticated' ? 401 : 422);
});
