// Server build tests. Everything here runs against a real Postgres engine (PGlite = Postgres compiled to WebAssembly):
// the three migrations are applied, the demo company is loaded through the engine, and commands are executed as
// different signed-in people. Supabase's auth schema is replaced by a stand-in with the same auth.uid() contract.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../src/domain/core';
import { balanceSheet, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { budgetReport } from '../src/domain/projects';
import { seedState } from '../src/domain/seed';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState, type CommandResult } from '../server/execute';
import type { Db } from '../server/repository';

const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
const AUTH_STANDIN = `
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon nologin; create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant all on all tables in schema public to anon, authenticated;  -- mimic Supabase's permissive defaults before 0003 tightens them
`;
const AUTH = { avery: '00000000-0000-4000-8000-000000000001', morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003',
  jordan: '00000000-0000-4000-8000-000000000004', taylor: '00000000-0000-4000-8000-000000000005', stranger: '00000000-0000-4000-8000-000000000099', otherOrg: '00000000-0000-4000-8000-0000000000aa' };

let pg: PGlite, db: Db, org: string, org2: string;
const as = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
const okResult = <T>(r: CommandResult): T => { if (!r.ok) throw new Error(`${r.code}: ${r.message}`); return r.result as T; };
const scalar = async (sql: string, params: unknown[] = []) => Object.values((await pg.query<Record<string, unknown>>(sql, params)).rows[0])[0];
/** Runs a query the way the browser would: as the `authenticated` role with a JWT subject, subject to row-level security. */
async function asBrowser<T = Record<string, unknown>>(who: keyof typeof AUTH | null, sql: string, params: unknown[] = []): Promise<T[]> {
  return pg.transaction(async (tx) => {
    await tx.query(`set local role ${who ? 'authenticated' : 'anon'}`);
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who ? AUTH[who] : '']);
    return (await tx.query<T>(sql, params)).rows;
  });
}

beforeAll(async () => {
  pg = new PGlite();
  db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (s, p) => tx.query(s, p as unknown[]) as never })) as never };
  await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql')); await pg.exec(AUTH_STANDIN); await pg.exec(sqlFile('0003_row_level_security.sql')); await pg.exec(sqlFile('0004_snapshot.sql')); await pg.exec(sqlFile('0005_phase2_draws_retainage_waivers.sql')); await pg.exec(sqlFile('0006_forecast_overrides.sql')); await pg.exec(sqlFile('0007_phase3_interest_fixed_assets.sql')); await pg.exec(sqlFile('0008_phase3_close_recurring.sql')); await pg.exec(sqlFile('0009_ap_corrections_compliance.sql')); await pg.exec(sqlFile('0010_commitment_control.sql')); await pg.exec(sqlFile('0011_buyout_sov_override.sql')); await pg.exec(sqlFile('0012_cash_forecast.sql')); await pg.exec(sqlFile('0013_month_end_accruals.sql')); await pg.exec(sqlFile('0014_gap_closure.sql')); await pg.exec(sqlFile('0015_allocations_stored.sql')); await pg.exec(sqlFile('0016_phase4_investor_equity.sql')); await pg.exec(sqlFile('0017_phase4_debt.sql')); await pg.exec(sqlFile('0018_phase4_leases_cam.sql')); await pg.exec(sqlFile('0019_phase4_waterfall.sql')); await pg.exec(sqlFile('0020_phase4_operating_budgets.sql')); await pg.exec(sqlFile('0021_phase4_portfolio_cash.sql')); await pg.exec(sqlFile('0022_phase4_entity_transfers.sql')); await pg.exec(sqlFile('0023_phase4_saved_reports.sql'));
  org = await loadDemoOrganization(db);
  for (const [k, id] of [['avery', 'U-AVERY'], ['morgan', 'U-MORGAN'], ['riley', 'U-RILEY'], ['jordan', 'U-JORDAN'], ['taylor', 'U-TAYLOR']] as const) await linkAuthUser(db, org, id, AUTH[k]);
  org2 = await loadDemoOrganization(db, 'Second tenant');
  await linkAuthUser(db, org2, 'U-RILEY', AUTH.otherOrg);
}, 300000);

describe('demo company in the database', () => {
  it('round-trips through Postgres with every balance intact', async () => {
    const s = await readState(db, org), mem = seedState(), ids = s.entities.map((e) => e.id);
    expect(s.journal.length).toBe(mem.journal.length); expect(s.bills.length).toBe(mem.bills.length); expect(s.audit.length).toBe(mem.audit.length);
    for (const e of s.entities) expect(trialBalance(s, [e.id]).balanced, e.name).toBe(true);
    expect(balanceSheet(s, ids, '2026-12-31').totalAssets).toBe(balanceSheet(mem, ids, '2026-12-31').totalAssets);
    expect(balanceSheet(s, ids, '2026-12-31').difference).toBe(0);
    for (const c of controlChecks(s, ids)) expect(c.difference, c.label).toBe(0);
    expect(budgetReport(s, s.projects[0].id).totals.variance).toBe(-4500000);
    expect(s.closedThrough).toEqual(mem.closedThrough); expect(s.approvalTiers).toEqual(mem.approvalTiers); expect(s.seq).toEqual(mem.seq);
  });
  it('keeps the audit hash chain verifiable after the round trip', async () => { expect(verifyAuditChain(await readState(db, org))).toBeNull(); });
  it('every entry in the database is posted and balances (checked in SQL, not in the engine)', async () => {
    expect(await scalar(`select count(*)::int from journal_entries where status <> 'posted'`)).toBe(0);
    expect(await scalar(`select count(*)::int from (select entry_id from journal_lines group by org_id, entry_id having sum(debit) <> sum(credit)) x`)).toBe(0);
    expect(await scalar(`select count(*)::int from (select 1 from trial_balance group by org_id, entity_id having sum(debit) <> sum(credit)) x`)).toBe(0);
  });
  it('is flagged as demo data', async () => { expect(await scalar('select bool_and(is_demo) from organizations')).toBe(true); });
});

describe('commands run as signed-in people', () => {
  let billId = '';
  it('enters, approves, pays and reconciles a bill across four users, all persisted', async () => {
    const s0 = await readState(db, org), gc = s0.contracts.find((c) => c.number === 'PF-GC-001')!, jeBefore = s0.journal.length;
    const bill = okResult<{ id: string; status: string; requiredRoles: string[] }>(await as('avery', 'bill.create', { entityId: 'E-PAYSON', vendorId: gc.vendorId, invoiceNumber: 'RB-PAYAPP-06', invoiceDate: '2026-12-28', dueDate: '2027-01-27',
      description: 'Pay application #6', retainageBps: 500, submit: true, lines: [{ accountNumber: '1510', amount: 41200000, description: 'Tilt-up panels', projectId: gc.projectId, costCodeId: 'CC-04-300', contractId: gc.id }] }));
    billId = bill.id;
    expect(bill).toMatchObject({ status: 'awaiting_approval', requiredRoles: ['executive'] });
    expect(await as('avery', 'bill.approve', { billId })).toMatchObject({ ok: false, code: 'cannot_approve' });   // entered it
    expect(await as('morgan', 'bill.approve', { billId })).toMatchObject({ ok: false, code: 'cannot_approve' });  // wrong role
    expect(await as('riley', 'bill.pay', { billId, amount: 100, date: '2026-12-29', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'x' })).toMatchObject({ ok: false, code: 'not_approved' });
    expect(await scalar('select count(*)::int from journal_entries where org_id = $1', [org])).toBe(jeBefore);    // nothing posted yet
    okResult(await as('jordan', 'bill.approve', { billId }));
    const pay = okResult<{ jeId: string }>(await as('riley', 'bill.pay', { billId, amount: 39140000, date: '2026-12-29', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'ACH-9001', acknowledgeMissingWaiver: true }));
    expect(okResult<number>(await as('riley', 'bank.simulateFeed', { bankAccountId: 'BANK-PAYSON' }))).toBe(1);
    const s1 = await readState(db, org), line = s1.journal.find((j) => j.id === pay.jeId)!.lines.find((l) => l.credit > 0)!, txn = s1.bankTxns.find((t) => t.simulatedFromLineId === line.id)!;
    okResult(await as('riley', 'bank.acceptMatch', { txnId: txn.id, lineId: line.id }));
    const row = (await pg.query<Record<string, unknown>>('select status, paid::int, retainage_held::int, je_id from bills where org_id = $1 and id = $2', [org, billId])).rows[0];
    expect(row).toMatchObject({ status: 'paid', paid: 39140000, retainage_held: 2060000 });
    expect(await scalar('select count(*)::int from journal_entries where org_id = $1', [org])).toBe(jeBefore + 2);
    expect(await scalar('select matched_by from bank_transactions where org_id = $1 and id = $2', [org, txn.id])).toBe('U-RILEY');
    const s2 = await readState(db, org);
    for (const c of controlChecks(s2, s2.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0);
    expect(verifyAuditChain(s2)).toBeNull();
  });
  it('blocks the duplicate at the engine, and the database would block it too', async () => {
    const s = await readState(db, org), b = s.bills.find((x) => x.id === billId)!;
    expect(await as('morgan', 'bill.create', { entityId: 'E-PAYSON', vendorId: b.vendorId, invoiceNumber: 'rb payapp 06', invoiceDate: '2026-12-29', dueDate: '2027-01-28', description: 'dup', lines: [{ accountNumber: '6500', amount: 100, description: 'x' }] })).toMatchObject({ ok: false, code: 'duplicate_invoice' });
    await expect(pg.query(`insert into bills (org_id, id, entity_id, vendor_id, invoice_number, invoice_date, due_date, total, status, created_by, created_at) values ($1, 'BILL-X', 'E-PAYSON', $2, 'RB PAYAPP-06', '2026-12-29', '2027-01-28', 100, 'needs_review', 'U-AVERY', now())`, [org, b.vendorId])).rejects.toThrow(/bills_no_duplicates/);
  });
  it('a refused command writes nothing at all', async () => {
    const count = async () => `${await scalar('select count(*) from journal_entries')}/${await scalar('select count(*) from audit_log')}/${await scalar('select count(*) from bills')}/${await scalar('select sum(value) from id_sequences')}`;
    const before = await count();
    expect(await as('riley', 'journal.postManual', { entityId: 'E-DEV', date: '2026-12-10', memo: 'unbalanced', lines: [{ accountNumber: '6600', debit: 100 }, { accountNumber: '1000', credit: 99 }] })).toMatchObject({ ok: false, code: 'unbalanced' });
    expect(await as('riley', 'journal.postManual', { entityId: 'E-DEV', date: '2026-10-10', memo: 'closed period', lines: [{ accountNumber: '6600', debit: 100 }, { accountNumber: '1000', credit: 100 }] })).toMatchObject({ ok: false, code: 'period_closed' });
    expect(await as('riley', 'intercompany.transfer', { fromEntityId: 'E-HOLD', toEntityId: 'E-HOLD', amount: 100, date: '2026-12-10', memo: 'x' })).toMatchObject({ ok: false, code: 'same_entity' });
    expect(await count()).toBe(before);
  });
  it('rejects unknown commands, malformed input, and callers it cannot identify', async () => {
    expect(await as('riley', 'bills.deleteAll', {})).toMatchObject({ ok: false, code: 'unknown_command' });
    expect(await as('riley', 'bill.approve', { billId: 7 })).toMatchObject({ ok: false, code: 'bad_input' });
    expect(await as('riley', 'bill.approve', { billId, asUser: 'U-JORDAN' })).toMatchObject({ ok: false, code: 'bad_input' });   // cannot name another user
    expect(await as('avery', 'vendor.create', { name: 'Sneaky LLC', category: 'x', w9OnFile: true, is1099: false, bankVerified: true })).toMatchObject({ ok: false, code: 'bad_input' });
    expect(await as('stranger', 'bill.approve', { billId })).toMatchObject({ ok: false, code: 'no_membership' });
    expect(await executeCommand(db, { authUserId: "x' or 1=1 --" }, 'bill.approve', { billId })).toMatchObject({ ok: false, code: 'unauthenticated' });
  });
  it('role-restricted actions are refused for the wrong person and work for the right one', async () => {
    const v = okResult<{ id: string; bankVerified: boolean }>(await as('avery', 'vendor.create', { name: 'New Sub LLC', category: 'Subcontractor', w9OnFile: true, is1099: true }));
    expect(v.bankVerified).toBe(false);
    expect(await as('avery', 'vendor.verifyBank', { vendorId: v.id })).toMatchObject({ ok: false, code: 'forbidden_role' });
    okResult(await as('riley', 'vendor.verifyBank', { vendorId: v.id }));
    expect(await as('morgan', 'period.close', { entityId: 'E-DEV', through: '2026-11' })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await as('riley', 'user.updateAccess', { userId: 'U-AVERY', roles: ['admin'], entityIds: { all: true } })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await scalar(`select roles::text from app_users where org_id = $1 and id = 'U-AVERY'`, [org])).toBe('["accounting"]');
  });
});

describe('entity isolation with two signed-in users', () => {
  it('the engine refuses writes to an entity the caller cannot access', async () => {
    const lines = [{ accountNumber: '6600', debit: 500 }, { accountNumber: '1000', credit: 500 }];
    expect(await as('taylor', 'journal.postManual', { entityId: 'E-PAYSON', date: '2026-12-10', memo: 'x', lines })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    expect(await as('taylor', 'journal.postManual', { entityId: 'E-GENEVA', date: '2026-12-10', memo: 'Allowed entity', lines })).toMatchObject({ ok: true });
    expect(await as('taylor', 'bill.pay', { billId: (await readState(db, org)).bills.find((b) => b.entityId === 'E-PAYSON' && b.status === 'approved')!.id, amount: 100, date: '2026-12-29', method: 'check', bankAccountId: 'BANK-PAYSON', reference: 'x' })).toMatchObject({ ok: false, code: 'forbidden_entity' });
  });
  it('row-level security limits what each person can read', async () => {
    const ents = async (who: keyof typeof AUTH) => (await asBrowser<{ e: string }>(who, 'select distinct entity_id as e from journal_entries order by 1')).map((r) => r.e);
    expect(await ents('taylor')).toEqual(['E-FREEDOM', 'E-GENEVA', 'E-MGMT']);
    expect((await ents('riley')).length).toBe(8);
    expect(await asBrowser('taylor', `select id from bills where entity_id = 'E-PAYSON'`)).toEqual([]);
    expect(await asBrowser('taylor', `select l.id from bill_lines l join bills b on b.org_id = l.org_id and b.id = l.bill_id where l.project_id is not null`)).toEqual([]);   // child rows follow the parent
    expect(await asBrowser('taylor', `select id from bank_transactions where bank_account_id = 'BANK-PAYSON'`)).toEqual([]);
    expect((await asBrowser('taylor', `select id from bank_transactions where bank_account_id = 'BANK-GENEVA'`)).length).toBeGreaterThan(0);
    expect((await asBrowser('taylor', 'select id from entities')).length).toBe(3);
    expect((await asBrowser('taylor', 'select entity_id from trial_balance group by entity_id')).length).toBe(3);   // views respect it too
  });
  it('people outside the organization, and other tenants, see nothing', async () => {
    for (const t of ['journal_entries', 'bills', 'vendors', 'app_users', 'audit_log', 'organizations']) expect(await asBrowser('stranger', `select 1 from ${t}`), t).toEqual([]);
    const mine = await asBrowser<{ org_id: string }>('otherOrg', 'select distinct org_id from journal_entries');
    expect(mine).toEqual([{ org_id: org2 }]);
    expect((await asBrowser<{ org_id: string }>('riley', 'select distinct org_id from vendors'))).toEqual([{ org_id: org }]);
    await expect(asBrowser(null, 'select 1 from bills')).rejects.toThrow(/permission denied/);   // not signed in
  });
  it('a command in one tenant never touches another', async () => {
    const before = await scalar('select count(*)::int from journal_entries where org_id = $1', [org]);
    okResult(await as('otherOrg', 'journal.postManual', { entityId: 'E-DEV', date: '2026-12-10', memo: 'Other tenant', lines: [{ accountNumber: '6600', debit: 100 }, { accountNumber: '1000', credit: 100 }] }));
    expect(await scalar('select count(*)::int from journal_entries where org_id = $1', [org])).toBe(before);
  });
});

describe('the browser cannot write tables directly', () => {
  it.each([
    ['insert a vendor', `insert into vendors (org_id, id, name) select org_id, 'VEN-HACK', 'Hack' from app_users limit 1`],
    ['mark a bill paid', `update bills set status = 'paid'`],
    ['change their own roles', `update app_users set roles = '["admin"]'`],
    ['delete bank transactions', `delete from bank_transactions`],
    ['append a journal line', `insert into journal_lines (org_id, id, entry_id, entity_id, position, account_id, debit) select org_id, 'JL-HACK', id, entity_id, 99, entity_id || ':1000', 1 from journal_entries limit 1`],
    ['forge an audit event', `insert into audit_log (org_id, seq, at, user_id, action, detail, prev_hash, hash) select org_id, 999999, 'x', 'U-RILEY', 'x', 'x', 'x', 'x' from app_users limit 1`],
  ])('a signed-in controller cannot %s', async (_label, sql) => { await expect(asBrowser('riley', sql)).rejects.toThrow(/permission denied/); });
});

describe('database-level integrity, with the application bypassed', () => {
  const je = async () => (await pg.query<{ id: string; entity_id: string }>(`select id, entity_id from journal_entries where org_id = $1 order by ord desc limit 1`, [org])).rows[0];
  it('posted entries and their lines are immutable', async () => {
    const e = await je();
    await expect(pg.query(`update journal_entries set memo = 'changed' where org_id = $1 and id = $2`, [org, e.id])).rejects.toThrow(/immutable/);
    await expect(pg.query(`delete from journal_entries where org_id = $1 and id = $2`, [org, e.id])).rejects.toThrow();
    await expect(pg.query(`update journal_lines set debit = debit + 1 where org_id = $1 and entry_id = $2 and debit > 0`, [org, e.id])).rejects.toThrow(/posted/);
  });
  it('an unbalanced or closed-period entry cannot be posted', async () => {
    const draft = async (id: string, date: string, credit: number) => {
      await pg.query(`insert into journal_entries (org_id, id, entity_id, date, memo, posted_at, posted_by) values ($1, $2, 'E-DEV', $3, 'direct', now(), 'U-RILEY')`, [org, id, date]);
      await pg.query(`insert into journal_lines (org_id, id, entry_id, entity_id, position, account_id, debit, credit) values ($1, $2, $3, 'E-DEV', 0, 'E-DEV:6600', 100, 0), ($1, $4, $3, 'E-DEV', 1, 'E-DEV:1000', 0, $5)`, [org, id + 'a', id, id + 'b', credit]);
      return pg.query(`update journal_entries set status = 'posted' where org_id = $1 and id = $2`, [org, id]);
    };
    await expect(draft('JE-BAD1', '2026-12-10', 99)).rejects.toThrow(/does not balance/);
    await expect(draft('JE-BAD2', '2026-09-10', 100)).rejects.toThrow(/closed/);
  });
  it('a line cannot use another entity\'s account, and a bill cannot be paid from another entity\'s bank account', async () => {
    await pg.query(`insert into journal_entries (org_id, id, entity_id, date, memo, posted_at, posted_by) values ($1, 'JE-BAD3', 'E-DEV', '2026-12-10', 'direct', now(), 'U-RILEY')`, [org]);
    await expect(pg.query(`insert into journal_lines (org_id, id, entry_id, entity_id, position, account_id, debit) values ($1, 'JL-BAD3', 'JE-BAD3', 'E-DEV', 0, 'E-HOLD:1000', 100)`, [org])).rejects.toThrow(/foreign key/);
    const p = (await pg.query<Record<string, string>>(`select id, bill_id, je_id from payments where org_id = $1 and entity_id = 'E-PAYSON' limit 1`, [org])).rows[0];
    await expect(pg.query(`insert into payments (org_id, id, entity_id, bill_id, date, amount, method, bank_account_id, je_id, created_by) values ($1, 'PMT-BAD', 'E-PAYSON', $2, '2026-12-10', 100, 'ach', 'BANK-HOLD', $3, 'U-RILEY')`, [org, p.bill_id, p.je_id])).rejects.toThrow(/foreign key/);
  });
  it('rows cannot reference another tenant', async () => {
    await expect(pg.query(`insert into bills (org_id, id, entity_id, vendor_id, invoice_number, invoice_date, due_date, total, status, created_by, created_at) select $1, 'BILL-XT', 'E-DEV', v.id, 'XT-1', '2026-12-01', '2026-12-31', 100, 'needs_review', 'U-AVERY', now() from vendors v where v.org_id = $2 and v.name = 'New Sub LLC'`, [org2, org])).rejects.toThrow(/foreign key/);
  });
  it('self-approval, double approval, overpayment and audit edits are refused', async () => {
    const b = (await pg.query<Record<string, string>>(`select id, created_by from bills where org_id = $1 and status = 'awaiting_approval' limit 1`, [org])).rows[0];
    await expect(pg.query(`insert into bill_approvals (org_id, bill_id, position, role, user_id, at) values ($1, $2, 0, 'executive', $3, now())`, [org, b.id, b.created_by])).rejects.toThrow(/Separation of duties/);
    await pg.query(`insert into bill_approvals (org_id, bill_id, position, role, user_id, at) values ($1, $2, 0, 'pm', 'U-MORGAN', now())`, [org, b.id]);
    await expect(pg.query(`insert into bill_approvals (org_id, bill_id, position, role, user_id, at) values ($1, $2, 1, 'controller', 'U-MORGAN', now())`, [org, b.id])).rejects.toThrow(/duplicate key/);
    await pg.query(`delete from bill_approvals where org_id = $1 and bill_id = $2`, [org, b.id]);
    await expect(pg.query(`update bills set paid = total + 1 where org_id = $1 and je_id is not null`, [org])).rejects.toThrow(/check/);
    await expect(pg.query(`update bills set paid = 1 where org_id = $1 and id = $2`, [org, b.id])).rejects.toThrow(/check/);   // not yet a posted liability
    await expect(pg.query(`update audit_log set detail = 'edited'`)).rejects.toThrow(/append-only/);
    await expect(pg.query(`delete from audit_log`)).rejects.toThrow(/append-only/);
  });
});
