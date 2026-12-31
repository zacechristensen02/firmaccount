// Commitment and budget control, steps 4–5: buyout tracking and schedule-of-values line control.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { approveBill, billFlags, overrideSovLine, sovLineCheck } from '../src/domain/ap';
import { approveCredit } from '../src/domain/apCorrections';
import { cashFlow } from '../src/domain/cashflow';
import { approveBudgetTransfer, buyoutReport, markBoughtOut } from '../src/domain/commitments';
import { user } from '../src/domain/core';
import { trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { addChangeOrder, budgetReport, decideChangeOrder } from '../src/domain/projects';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const pid = (st: State = s) => st.projects.find((p) => p.entityId === 'E-PAYSON')!.id;
const bill = (n: string, st: State = s) => st.bills.find((b) => b.invoiceNumber === n)!;
const gc = () => s.contracts.find((c) => c.number === 'PF-GC-001')!;
function holds(st: State = s) {
  const ids = st.entities.map((e) => e.id);
  for (const c of controlChecks(st, ids)) expect(c.difference, c.label).toBe(0);
  expect(trialBalance(st, ids).balanced).toBe(true);
  for (const g of [...ids.map((id) => [id]), ids]) expect(cashFlow(st, g, '2026-07-01', '2026-12-30').check).toBe(0);
}

describe('buyout tracking', () => {
  const row = (c: string) => buyoutReport(s, pid()).rows.find((r) => r.costCode.code === c)!;
  it('buyout savings equal budget less award, for every cost code that is fully bought out', () => {
    const r = buyoutReport(s, pid()), cost = budgetReport(s, pid());
    expect(r.counts).toMatchObject({ full: 13, partial: 1 });
    for (const x of r.rows.filter((q) => q.status === 'full')) { expect(x.savings, x.costCode.code).toBe(x.budget - x.awarded); expect(x.unbought).toBe(0); expect(x.awarded).toBe(x.originalAward + x.approvedChanges); }
    expect(row('03-200')).toMatchObject({ budget: usd(438000), originalAward: usd(400000), approvedChanges: usd(18000), awarded: usd(418000), savings: usd(20000), status: 'full', contracts: ['PF-GC-001'] });
    expect(row('04-100')).toMatchObject({ savings: usd(30000) });
    expect(row('03-100')).toMatchObject({ awarded: usd(1195000), savings: usd(-45000) });                  // bought out $45,000 over its budget
    expect(r.totals.awarded).toBe(cost.totals.revisedCommitments);
    expect(r.totals.net).toBe(r.rows.filter((q) => q.status === 'full').reduce((a, q) => a + q.budget - q.awarded, 0)); expect(r.totals.net).toBe(r.totals.savings - r.totals.overruns);
  });
  it('shows what is partly bought out, not yet awarded, and the budget still exposed to pricing', () => {
    const r = buyoutReport(s, pid());
    expect(row('07-200')).toMatchObject({ status: 'partial', savings: 0 }); expect(row('07-200').unbought).toBe(row('07-200').budget - row('07-200').awarded);
    expect(row('02-300')).toMatchObject({ status: 'none', awarded: 0, contracts: [] }); expect(row('02-300').unbought).toBe(row('02-300').budget);
    for (const c of ['01-100', '08-100', '09-100']) expect(row(c)).toMatchObject({ status: 'not_applicable', unbought: 0, savings: 0 });   // land, financing and contingency are not bought through contracts
    expect(r.totals.unbought).toBe(r.rows.filter((q) => q.status === 'partial' || q.status === 'none').reduce((a, q) => a + Math.max(0, q.budget - q.awarded), 0));
    expect(r.totals.unbought).toBeGreaterThan(0);
  });
  it('a person marks a cost code bought out or reopens it; it posts nothing', () => {
    const ledger = JSON.stringify(s.journal);
    expect(code(() => markBoughtOut(s, U('U-AVERY'), { projectId: pid(), costCodeId: 'CC-07-200', complete: true }))).toBe('forbidden_role');
    expect(code(() => markBoughtOut(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-02-300', complete: true }))).toBe('nothing_awarded');
    expect(code(() => markBoughtOut(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-03-200', complete: true }))).toBe('bad_status');
    markBoughtOut(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-07-200', complete: true });
    expect(row('07-200')).toMatchObject({ status: 'full', unbought: 0, markedBy: 'U-MORGAN' }); expect(row('07-200').savings).toBe(row('07-200').budget - row('07-200').awarded);
    markBoughtOut(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-03-200', complete: false });
    expect(row('03-200')).toMatchObject({ status: 'partial', savings: 0, unbought: usd(20000) });
    approveBudgetTransfer(s, U('U-RILEY'), { transferId: s.budgetTransfers.find((t) => t.status === 'pending')!.id });
    expect(row('03-100').savings).toBe(0);                                                                 // the contingency transfer covers the overrun
    expect(JSON.stringify(s.journal)).toBe(ledger); holds();
  });
});

describe('schedule-of-values line control', () => {
  const rock = () => bill('RB-ROCK-01');
  it('the demo has a bill that overbills its line; approval is refused until a controller overrides with a reason', () => {
    expect(sovLineCheck(s, rock())).toEqual([{ contractId: gc().id, contractNumber: 'PF-GC-001', costCodeId: 'CC-03-300', costCode: '03-300 Excavation', scheduled: usd(370000), billedBefore: usd(370000), backCharges: 0, remaining: 0, thisBill: usd(15000), over: usd(15000) }]);
    expect(billFlags(s, rock()).some((f) => f === 'Overbills schedule-of-values line PF-GC-001 03-300 Excavation by $15,000.00')).toBe(true);
    expect(rock().requiredRoles).toEqual(['pm', 'controller']);
    const n = s.journal.length;
    expect(code(() => approveBill(s, U('U-MORGAN'), rock().id))).toBe('line_overbilled'); expect(code(() => approveBill(s, U('U-RILEY'), rock().id))).toBe('line_overbilled');
    expect(rock().approvals.length).toBe(0); expect(s.journal.length).toBe(n);
    expect(code(() => overrideSovLine(s, U('U-MORGAN'), { billId: rock().id, reason: 'Change order is coming' }))).toBe('forbidden_role');   // only a controller
    expect(code(() => overrideSovLine(s, U('U-RILEY'), { billId: rock().id, reason: '  ' }))).toBe('reason_required');
    overrideSovLine(s, U('U-RILEY'), { billId: rock().id, reason: 'Rock work verified on site; change order CO-04 in progress' });
    expect(rock()).toMatchObject({ sovOverrideReason: 'Rock work verified on site; change order CO-04 in progress', sovOverrideBy: 'U-RILEY' });
    expect(s.audit[s.audit.length - 1].detail).toBe('SCHEDULE-OF-VALUES LIMIT OVERRIDDEN (PF-GC-001 03-300 Excavation over by $15,000.00): Rock work verified on site; change order CO-04 in progress');
    expect(rock().status).toBe('awaiting_approval');                                                       // the override is not an approval
    approveBill(s, U('U-MORGAN'), rock().id); approveBill(s, U('U-RILEY'), rock().id);
    expect(rock().status).toBe('approved'); expect(s.journal.length).toBe(n + 1); holds();
  });
  it('the limit is the contract line plus approved change orders, less billed to date, less approved back-charges', () => {
    const app5 = bill('RB-PAYAPP-05'), site = () => sovLineCheck(s, app5).find((x) => x.costCodeId === 'CC-03-100')!;
    expect(site()).toMatchObject({ scheduled: usd(1100000 + 95000), billedBefore: usd(1130000), backCharges: 0, remaining: usd(65000), thisBill: usd(60000), over: 0 });
    expect(sovLineCheck(s, app5).every((x) => x.over === 0)).toBe(true);
    const fits = structuredClone(s); approveBill(fits, user(fits, 'U-JORDAN'), app5.id);   // $850,000 needs the executive expect(bill('RB-PAYAPP-05', fits).approvals.length).toBe(1);
    expect(code(() => overrideSovLine(s, U('U-RILEY'), { billId: app5.id, reason: 'x' }))).toBe('nothing_to_override');
    approveCredit(s, U('U-RILEY'), { creditId: s.vendorCredits.find((c) => c.number === 'BC-PF-001')!.id });   // the $12,000 curb back-charge
    expect(site()).toMatchObject({ backCharges: usd(12000), remaining: usd(53000), over: usd(7000) });
    expect(code(() => approveBill(s, U('U-JORDAN'), app5.id))).toBe('line_overbilled');
    // An approved change order raises the line, and the same bill then fits.
    const co = addChangeOrder(s, U('U-MORGAN'), { contractId: gc().id, number: 'CO-09', costCodeId: 'CC-03-100', amount: usd(7000), description: 'Added curb', date: '2026-12-22' });
    expect(site().over).toBe(usd(7000)); decideChangeOrder(s, U('U-RILEY'), co.id, 'approved'); expect(site().over).toBe(0);
    approveBill(s, U('U-JORDAN'), app5.id); expect(app5.approvals.length).toBe(1);
  });
  it('does not check retainage releases or lines with no contract, and keeps the contract-total warning', () => {
    expect(sovLineCheck(s, bill('RET-PF-GC-001-01'))).toEqual([]); expect(sovLineCheck(s, bill('HC-11902'))).toEqual([]);
    expect(sovLineCheck(s, bill('RB-PAYAPP-04')).every((x) => x.over === 0)).toBe(true);                   // posted bills are measured against earlier bills only
    const big = structuredClone(s), b = bill('RB-ROCK-01', big); b.lines[0].amount = usd(9000000); b.total = usd(9000000);
    const flags = billFlags(big, b); expect(flags.some((f) => /Overbills schedule-of-values line/.test(f))).toBe(true); expect(flags.some((f) => /contract/i.test(f) && !/schedule-of-values/.test(f))).toBe(true);
  });
});

describe('steps 4–5 through the server and database', () => {
  const AUTH = { morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003', avery: '00000000-0000-4000-8000-000000000001' };
  let pg: PGlite, db: Db, org: string;
  const as = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  const ok = async (who: keyof typeof AUTH, name: string, input: unknown) => { const r = await as(who, name, input); if (!r.ok) throw new Error(`${name}: ${r.message}`); return r.result; };
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    org = await loadDemoOrganization(db);
    for (const [u, a] of [['U-AVERY', AUTH.avery], ['U-MORGAN', AUTH.morgan], ['U-RILEY', AUTH.riley]] as const) await linkAuthUser(db, org, u, a);
  }, 300000);
  it('buyout marks survive the round trip, and the override and approval run as commands', async () => {
    const s0 = await readState(db, org), b = bill('RB-ROCK-01', s0);
    expect(buyoutReport(s0, pid(s0)).counts).toEqual(buyoutReport(base, pid(base)).counts); expect(buyoutReport(s0, pid(s0)).totals).toEqual(buyoutReport(base, pid(base)).totals);
    expect(await as('morgan', 'bill.approve', { billId: b.id })).toMatchObject({ ok: false, code: 'line_overbilled' });
    expect(await as('morgan', 'bill.overrideLine', { billId: b.id, reason: 'x' })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await as('riley', 'bill.approve', { billId: b.id, sovOverrideReason: 'x' })).toMatchObject({ ok: false, code: 'bad_input' });   // approval cannot carry an override
    await ok('riley', 'bill.overrideLine', { billId: b.id, reason: 'Verified on site' }); await ok('morgan', 'bill.approve', { billId: b.id }); await ok('riley', 'bill.approve', { billId: b.id });
    await ok('morgan', 'budget.markBoughtOut', { projectId: pid(s0), costCodeId: 'CC-07-200', complete: true }); await ok('morgan', 'budget.markBoughtOut', { projectId: pid(s0), costCodeId: 'CC-05-100', complete: false });
    expect(await as('avery', 'budget.markBoughtOut', { projectId: pid(s0), costCodeId: 'CC-05-100', complete: true })).toMatchObject({ ok: false, code: 'forbidden_role' });
    const s1 = await readState(db, org);
    expect(bill('RB-ROCK-01', s1)).toMatchObject({ status: 'approved', sovOverrideReason: 'Verified on site', sovOverrideBy: 'U-RILEY' });
    expect(buyoutReport(s1, pid(s1)).rows.filter((r) => ['07-200', '05-100'].includes(r.costCode.code)).map((r) => r.status)).toEqual(['partial', 'full']); holds(s1);
    const bl = s1.budgetLines.find((x) => x.costCodeId === 'CC-05-100' && x.projectId === pid(s1))!; expect(bl.buyoutComplete).toBeUndefined(); expect(bl.buyoutBy).toBeUndefined();
  });
  it('the database keeps an override intact and a buyout mark complete', async () => {
    await expect(pg.query(`update bills set sov_override_reason = 'changed' where org_id = $1 and sov_override_reason is not null`, [org])).rejects.toThrow(/cannot be changed or removed/);
    await expect(pg.query(`update bills set sov_override_reason = null, sov_override_by = null, sov_override_at = null where org_id = $1 and sov_override_reason is not null`, [org])).rejects.toThrow(/cannot be changed or removed/);
    await expect(pg.query(`update bills set sov_override_reason = 'no author' where org_id = $1 and invoice_number = 'RB-PAYAPP-05'`, [org])).rejects.toThrow(/bills_sov_override_complete/);
    await expect(pg.query(`update budget_lines set buyout_complete = true where org_id = $1 and buyout_complete is null`, [org])).rejects.toThrow(/budget_lines_buyout_complete/);
    await expect(pg.query(`update budget_lines set buyout_complete = false where org_id = $1 and buyout_complete is true`, [org])).rejects.toThrow(/budget_lines_buyout_complete/);
  });
});
