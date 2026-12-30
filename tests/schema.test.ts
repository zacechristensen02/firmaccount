// Runs the Postgres migration against PGlite (real Postgres compiled to WASM) and checks the database-level
// integrity rules hold even if application code is bypassed.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

let db: PGlite;
const ids: Record<string, string> = {};
const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0].id;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync(new URL('../db/migrations/0001_core_ledger.sql', import.meta.url), 'utf8'));
  ids.org = await one(`insert into organizations (name) values ('Demo') returning id`);
  ids.a = await one(`insert into entities (org_id, name, kind) values ($1, 'Entity A', 'spe') returning id`, [ids.org]);
  ids.b = await one(`insert into entities (org_id, name, kind) values ($1, 'Entity B', 'spe') returning id`, [ids.org]);
  ids.u1 = '00000000-0000-0000-0000-000000000001'; ids.u2 = '00000000-0000-0000-0000-000000000002';
  await db.query(`insert into app_users (id, org_id, full_name) values ($1, $3, 'Clerk'), ($2, $3, 'Controller')`, [ids.u1, ids.u2, ids.org]);
  ids.cashA = await one(`insert into accounts (entity_id, number, name, type) values ($1, '1000', 'Cash', 'asset') returning id`, [ids.a]);
  ids.expA = await one(`insert into accounts (entity_id, number, name, type) values ($1, '6000', 'Expense', 'expense') returning id`, [ids.a]);
  ids.cashB = await one(`insert into accounts (entity_id, number, name, type) values ($1, '1000', 'Cash', 'asset') returning id`, [ids.b]);
}, 60000);

async function draft(entity: string, date: string, lines: [string, number, number][], key?: string): Promise<string> {
  const id = await one(`insert into journal_entries (entity_id, entry_date, memo, idempotency_key) values ($1, $2, 'test', $3) returning id`, [entity, date, key ?? null]);
  for (const [acct, d, c] of lines) await db.query(`insert into journal_lines (entry_id, entity_id, account_id, debit_cents, credit_cents) values ($1, $2, $3, $4, $5)`, [id, entity, acct, d, c]);
  return id;
}
const post = (id: string) => db.query(`update journal_entries set status = 'posted' where id = $1`, [id]);

describe('postgres schema integrity', () => {
  it('posts a balanced entry and exposes it in the trial balance view', async () => {
    await post(await draft(ids.a, '2026-12-01', [[ids.expA, 5000, 0], [ids.cashA, 0, 5000]]));
    const tb = await db.query<{ d: string; c: string }>(`select sum(debit_cents) d, sum(credit_cents) c from trial_balance where entity_id = $1`, [ids.a]);
    expect(tb.rows[0].d).toBe(tb.rows[0].c);
  });
  it('refuses to post an unbalanced entry', async () => {
    await expect(post(await draft(ids.a, '2026-12-01', [[ids.expA, 5000, 0], [ids.cashA, 0, 4999]]))).rejects.toThrow(/does not balance/);
  });
  it('makes posted entries and their lines immutable', async () => {
    const id = await draft(ids.a, '2026-12-02', [[ids.expA, 100, 0], [ids.cashA, 0, 100]]);
    await post(id);
    await expect(db.query(`update journal_entries set memo = 'changed' where id = $1`, [id])).rejects.toThrow(/immutable/);
    await expect(db.query(`delete from journal_entries where id = $1`, [id])).rejects.toThrow();
    await expect(db.query(`update journal_lines set debit_cents = 1 where entry_id = $1 and debit_cents > 0`, [id])).rejects.toThrow(/posted/);
    await expect(db.query(`insert into journal_lines (entry_id, entity_id, account_id, debit_cents) values ($1, $2, $3, 5)`, [id, ids.a, ids.expA])).rejects.toThrow(/posted/);
  });
  it('rejects a line that uses another entity\'s account', async () => {
    await expect(draft(ids.a, '2026-12-03', [[ids.cashB, 100, 0], [ids.cashA, 0, 100]])).rejects.toThrow(/foreign key/);
  });
  it('rejects two-sided and negative lines', async () => {
    await expect(draft(ids.a, '2026-12-03', [[ids.expA, 100, 100]])).rejects.toThrow(/check/);
    await expect(draft(ids.a, '2026-12-03', [[ids.expA, -100, 0]])).rejects.toThrow(/check/);
  });
  it('blocks posting into a closed period', async () => {
    await db.query(`update entities set closed_through = '2026-10-31' where id = $1`, [ids.a]);
    await expect(post(await draft(ids.a, '2026-10-15', [[ids.expA, 100, 0], [ids.cashA, 0, 100]]))).rejects.toThrow(/closed/);
  });
  it('prevents duplicate posting through the idempotency key', async () => {
    await draft(ids.a, '2026-12-04', [[ids.expA, 100, 0], [ids.cashA, 0, 100]], 'bill:123');
    await expect(draft(ids.a, '2026-12-04', [[ids.expA, 100, 0], [ids.cashA, 0, 100]], 'bill:123')).rejects.toThrow(/unique/);
  });
  it('prevents duplicate vendor invoices, self-approval, and overpayment', async () => {
    const v = await one(`insert into vendors (org_id, name) values ($1, 'Ridgeline') returning id`, [ids.org]);
    const ins = (n: string) => one(`insert into bills (entity_id, vendor_id, invoice_number, invoice_date, due_date, total_cents, status, created_by) values ($1, $2, $3, '2026-12-01', '2026-12-31', 10000, 'needs_review', $4) returning id`, [ids.a, v, n, ids.u1]);
    const bill = await ins('RB-PAYAPP-04');
    await expect(ins('rb payapp 004')).resolves.toBeTruthy(); // different number after normalisation (…004 vs …04)
    await expect(ins('rb-payapp 04')).rejects.toThrow(/unique/);
    await expect(db.query(`insert into bill_approvals (bill_id, role, user_id) values ($1, 'accounting', $2)`, [bill, ids.u1])).rejects.toThrow(/Separation of duties/);
    await db.query(`insert into bill_approvals (bill_id, role, user_id) values ($1, 'pm', $2)`, [bill, ids.u2]);
    await expect(db.query(`insert into bill_approvals (bill_id, role, user_id) values ($1, 'controller', $2)`, [bill, ids.u2])).rejects.toThrow(/unique/);
    await expect(db.query(`update bills set paid_cents = 10001 where id = $1`, [bill])).rejects.toThrow(/check/);
  });
  it('keeps the audit log append-only', async () => {
    await db.query(`insert into audit_log (action, detail, prev_hash, hash) values ('x', 'y', 'GENESIS', 'h1')`);
    await expect(db.query(`update audit_log set detail = 'z'`)).rejects.toThrow(/append-only/);
    await expect(db.query(`delete from audit_log`)).rejects.toThrow(/append-only/);
  });
});
