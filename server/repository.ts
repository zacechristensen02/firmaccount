// Server-side persistence.
//   loadState()      reads one organization's rows into an engine State
//   persistChanges() compares the State before and after a command and writes only what changed
import { assembleState, COLLECTIONS, snake, splitRow, TABLE_ORDER, toDb, type Child, type Obj, type RawRows } from '../src/data/mapping';
import type { State } from '../src/domain/types';

export interface Tx { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }
export interface Db { transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }

export async function loadState(tx: Tx, orgId: string): Promise<State> {
  const raw: RawRows = {};
  for (const [table, order] of TABLE_ORDER)
    raw[table] = (await tx.query<{ r: Obj }>(`select to_jsonb(t) as r from ${table} t where org_id = $1 order by ${order}`, [orgId])).rows.map((x) => x.r);
  return assembleState(raw);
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
      const now = splitRow(c, o, after), prev = old.get(o[idF]);
      const kidRow = (ch: Child, k: Obj, i: number) => ({ org_id: orgId, [ch.fk]: o[idF], position: i, ...(ch.table === 'journal_lines' ? { entity_id: o.entityId } : {}), ...toDb(k) });
      if (!prev) {
        await insert(tx, c.table, { org_id: orgId, ...now.row, ...(c.table === 'journal_entries' ? { status: 'draft' } : {}) }); sum.inserted++;
        for (const ch of c.children ?? []) now.kids[ch.field].forEach((k, i) => kidInserts.push(() => insert(tx, ch.table, kidRow(ch, k, i))));
        if (c.table === 'journal_entries') posted.push(o.id);
        continue;
      }
      const was = splitRow(c, prev, before);
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      if (c.frozen) throw new Error(`Refusing to modify immutable ${c.table} row ${o[idF]}`);
      if (JSON.stringify(was.row) !== JSON.stringify(now.row)) {
        // A field that was set and is now absent (a cleared match, a removed override) must become NULL, not be left as it was.
        const cleared = Object.fromEntries(Object.keys(was.row).filter((k) => !(k in now.row)).map((k) => [k, null]));
        await update(tx, c.table, orgId, idCol, o[idF], { ...now.row, ...cleared }); sum.updated++;
      }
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
