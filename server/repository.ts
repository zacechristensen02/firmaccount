// Maps the engine's in-memory State to Postgres rows and back.
//   loadState()      reads one organization's rows into a State object
//   persistChanges() compares the State before and after a command and writes only what changed
// Column names are the snake_case of the TypeScript field names, so the mapping below only has to list each
// collection's table, its child tables, and the few fields that are stored differently.
import { emptyState, SCHEMA_VERSION } from '../src/domain/store';
import type { State } from '../src/domain/types';

export interface Tx { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }
export interface Db { transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Child { field: string; table: string; fk: string; /** replace: delete + reinsert when the parent changes. append: only new rows are ever written. */ mode: 'replace' | 'append'; hasId?: boolean }
interface Collection {
  key: keyof State; table: string; idField?: string; children?: Child[];
  /** append-only at the application layer: a change to an existing row is refused before it reaches the database */
  frozen?: boolean;
  toRow?(o: Obj, s: State): Obj; fromRow?(o: Obj, s: State): Obj;
}

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const KEEP_NULL = new Set(['upTo']);
function toDb(o: Obj): Obj { const r: Obj = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined) r[snake(k)] = v; return r; }
function fromDb(r: Obj): Obj {
  const o: Obj = {};
  for (const [k, v] of Object.entries(r)) { const key = camel(k); if (k === 'org_id' || k === 'ord' || k === 'position') continue; if (v !== null || KEEP_NULL.has(key)) o[key] = v; }
  return o;
}

// Order matters: a collection may only reference collections listed before it (foreign keys).
export const COLLECTIONS: Collection[] = [
  { key: 'users', table: 'app_users' }, // auth_user_id is managed outside the engine and never overwritten here
  { key: 'entities', table: 'entities', children: [{ field: 'owners', table: 'entity_ownership', fk: 'entity_id', mode: 'replace' }],
    toRow: (o, s) => ({ ...o, closedThrough: s.closedThrough[o.id] ?? null }),
    fromRow: (o, s) => { if (o.closedThrough) s.closedThrough[o.id] = o.closedThrough; delete o.closedThrough; return o; } },
  { key: 'accounts', table: 'accounts' },
  { key: 'vendors', table: 'vendors' },
  { key: 'properties', table: 'properties' },
  { key: 'customers', table: 'customers' },
  { key: 'loans', table: 'loans' },
  { key: 'costCodes', table: 'cost_codes' },
  { key: 'projects', table: 'projects' },
  { key: 'budgetLines', table: 'budget_lines', children: [{ field: 'revisions', table: 'budget_revisions', fk: 'budget_line_id', mode: 'append', hasId: true }] },
  { key: 'contracts', table: 'contracts', children: [{ field: 'lines', table: 'contract_lines', fk: 'contract_id', mode: 'replace' }] },
  { key: 'changeOrders', table: 'change_orders' },
  { key: 'journal', table: 'journal_entries', frozen: true, children: [{ field: 'lines', table: 'journal_lines', fk: 'entry_id', mode: 'append', hasId: true }],
    // `reversedById` is derived from the reversing entry's reverses_id, so the original row is never touched.
    toRow: (o) => { const { source, reversedById: _derived, ...rest } = o; return { ...rest, sourceType: source.type, sourceId: source.id ?? null }; },
    fromRow: (o) => { const { sourceType, sourceId, status: _status, ...rest } = o; return { ...rest, source: sourceId ? { type: sourceType, id: sourceId } : { type: sourceType } }; } },
  { key: 'bills', table: 'bills', children: [{ field: 'lines', table: 'bill_lines', fk: 'bill_id', mode: 'append', hasId: true }, { field: 'approvals', table: 'bill_approvals', fk: 'bill_id', mode: 'replace' }] },
  { key: 'bankAccounts', table: 'bank_accounts' },
  { key: 'payments', table: 'payments' },
  { key: 'arInvoices', table: 'ar_invoices', children: [{ field: 'lines', table: 'ar_invoice_lines', fk: 'invoice_id', mode: 'append' }] },
  { key: 'receipts', table: 'receipts', children: [{ field: 'applications', table: 'receipt_applications', fk: 'receipt_id', mode: 'append' }] },
  { key: 'bankTxns', table: 'bank_transactions' },
  { key: 'audit', table: 'audit_log', idField: 'seq', frozen: true },
  { key: 'aiLog', table: 'ai_recommendations' },
];

const split = (c: Collection, o: Obj, s: State): { row: Obj; kids: Record<string, Obj[]> } => {
  const kids: Record<string, Obj[]> = {}; const flat: Obj = { ...(c.toRow ? c.toRow(o, s) : o) };
  for (const ch of c.children ?? []) { kids[ch.field] = flat[ch.field] ?? []; delete flat[ch.field]; }
  return { row: toDb(flat), kids };
};

export async function loadState(tx: Tx, orgId: string): Promise<State> {
  const s = emptyState(); s.version = SCHEMA_VERSION;
  const rows = async (table: string, order: string) => (await tx.query<{ r: Obj }>(`select to_jsonb(t) as r from ${table} t where org_id = $1 order by ${order}`, [orgId])).rows.map((x) => x.r);
  for (const c of COLLECTIONS) {
    const id = snake(c.idField ?? 'id');
    const parents = await rows(c.table, c.idField === 'seq' ? 'seq' : 'ord');
    const kidRows: Record<string, Map<string, Obj[]>> = {};
    for (const ch of c.children ?? []) {
      const m = new Map<string, Obj[]>();
      for (const r of await rows(ch.table, `${ch.fk}, position`)) { const k = r[ch.fk]; delete r[ch.fk]; if (ch.table === 'journal_lines') delete r.entity_id; (m.get(k) ?? m.set(k, []).get(k)!).push(fromDb(r)); }
      kidRows[ch.field] = m;
    }
    (s[c.key] as unknown as Obj[]) = parents.map((r) => {
      if (c.table === 'app_users') delete r.auth_user_id;
      let o = fromDb(r);
      for (const ch of c.children ?? []) o[ch.field] = kidRows[ch.field].get(r[id]) ?? [];
      if (c.fromRow) o = c.fromRow(o, s);
      return o;
    });
  }
  // Derived fields
  for (const je of s.journal) { if (je.reversesId) { const orig = s.journal.find((j) => j.id === je.reversesId); if (orig) orig.reversedById = je.id; } if (je.idempotencyKey) s.idempotency[je.idempotencyKey] = je.id; }
  for (const r of (await tx.query<{ prefix: string; value: number | string }>('select prefix, value from id_sequences where org_id = $1', [orgId])).rows) s.seq[r.prefix] = Number(r.value);
  s.approvalTiers = (await rows('approval_tiers', 'position')).map((r) => fromDb(r)) as State['approvalTiers'];
  return s;
}

async function insert(tx: Tx, table: string, row: Obj): Promise<void> {
  const cols = Object.keys(row).join(', ');
  await tx.query(`insert into ${table} (${cols}) select ${cols} from jsonb_populate_record(null::${table}, $1::jsonb)`, [JSON.stringify(row)]);
}
async function update(tx: Tx, table: string, orgId: string, idCol: string, id: unknown, row: Obj): Promise<void> {
  const cols = Object.keys(row).filter((k) => k !== idCol).join(', ');
  if (!cols) return;
  await tx.query(`update ${table} set (${cols}) = (select ${cols} from jsonb_populate_record(null::${table}, $1::jsonb)) where org_id = $2 and ${idCol}::text = $3`, [JSON.stringify(row), orgId, String(id)]);
}

export interface PersistSummary { inserted: number; updated: number }
export async function persistChanges(tx: Tx, orgId: string, before: State, after: State): Promise<PersistSummary> {
  const sum: PersistSummary = { inserted: 0, updated: 0 };
  for (const c of COLLECTIONS) {
    const idF = c.idField ?? 'id', idCol = snake(idF);
    const old = new Map((before[c.key] as unknown as Obj[]).map((o) => [o[idF], o]));
    const kidInserts: (() => Promise<void>)[] = [], posted: string[] = [];
    for (const o of after[c.key] as unknown as Obj[]) {
      const now = split(c, o, after), prev = old.get(o[idF]);
      const kidRow = (ch: Child, k: Obj, i: number) => ({ org_id: orgId, [ch.fk]: o[idF], position: i, ...(ch.table === 'journal_lines' ? { entity_id: o.entityId } : {}), ...toDb(k) });
      if (!prev) {
        await insert(tx, c.table, { org_id: orgId, ...now.row, ...(c.table === 'journal_entries' ? { status: 'draft' } : {}) }); sum.inserted++;
        for (const ch of c.children ?? []) now.kids[ch.field].forEach((k, i) => kidInserts.push(() => insert(tx, ch.table, kidRow(ch, k, i))));
        if (c.table === 'journal_entries') posted.push(o.id);
        continue;
      }
      const was = split(c, prev, before);
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      if (c.frozen) throw new Error(`Refusing to modify immutable ${c.table} row ${o[idF]}`);
      if (JSON.stringify(was.row) !== JSON.stringify(now.row)) { await update(tx, c.table, orgId, idCol, o[idF], now.row); sum.updated++; }
      for (const ch of c.children ?? []) {
        const a = was.kids[ch.field], b = now.kids[ch.field];
        if (JSON.stringify(a) === JSON.stringify(b)) continue;
        if (ch.mode === 'append') {
          if (b.length < a.length || JSON.stringify(b.slice(0, a.length)) !== JSON.stringify(a)) throw new Error(`Refusing to rewrite existing ${ch.table} rows of ${o[idF]}`);
          b.slice(a.length).forEach((k, i) => kidInserts.push(() => insert(tx, ch.table, kidRow(ch, k, a.length + i))));
        } else {
          await tx.query(`delete from ${ch.table} where org_id = $1 and ${ch.fk} = $2`, [orgId, o[idF]]);
          b.forEach((k, i) => kidInserts.push(() => insert(tx, ch.table, kidRow(ch, k, i))));
        }
      }
    }
    for (const run of kidInserts) await run();
    // Posting is a separate UPDATE so the database trigger re-checks balance, line count and period lock.
    for (const id of posted) await tx.query(`update journal_entries set status = 'posted' where org_id = $1 and id = $2`, [orgId, id]);
  }
  for (const [prefix, value] of Object.entries(after.seq)) if (before.seq[prefix] !== value)
    await tx.query('insert into id_sequences (org_id, prefix, value) values ($1, $2, $3) on conflict (org_id, prefix) do update set value = excluded.value', [orgId, prefix, value]);
  if (JSON.stringify(before.approvalTiers) !== JSON.stringify(after.approvalTiers)) {
    await tx.query('delete from approval_tiers where org_id = $1', [orgId]);
    for (const [i, t] of after.approvalTiers.entries()) await insert(tx, 'approval_tiers', { org_id: orgId, position: i, up_to: t.upTo, roles: t.roles, label: t.label });
  }
  return sum;
}
