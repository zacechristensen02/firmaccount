// Commitment and budget control, steps 1–3: potential change orders, budget transfers, contingency drawdown.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/commands';
import { cashFlow } from '../src/domain/cashflow';
import { approveBudgetTransfer, budgetLog, contingencyReport, convertPotential, dropPotential, exposureSummary, proposeBudgetTransfer, raisePotential, rejectBudgetTransfer, setContingencyAlert, transferable, updatePotential } from '../src/domain/commitments';
import { user } from '../src/domain/core';
import { trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport, decideChangeOrder } from '../src/domain/projects';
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
const gc = () => s.contracts.find((c) => c.number === 'PF-GC-001')!;
const rep = (st: State = s) => budgetReport(st, pid(st));
const row = (c: string, st: State = s) => rep(st).rows.find((r) => r.costCode.code === c)!;
function holds(st: State = s) {
  const ids = st.entities.map((e) => e.id);
  for (const c of controlChecks(st, ids)) expect(c.difference, c.label).toBe(0);
  expect(trialBalance(st, ids).balanced).toBe(true);
  for (const g of [...ids.map((id) => [id]), ids]) expect(cashFlow(st, g, '2026-07-01', '2026-12-30').check).toBe(0);
}
const LEDGER = JSON.stringify(base.journal);

describe('potential change orders', () => {
  it('the demo has two open items and one that became a change order', () => {
    expect(s.potentialChanges.map((p) => [p.status, p.amount, p.likelihood])).toEqual([['converted', usd(38000), 'high'], ['open', usd(28000), 'medium'], ['open', usd(64000), 'low']]);
    const co = s.changeOrders.find((c) => c.id === s.potentialChanges[0].changeOrderId)!; expect(co).toMatchObject({ number: 'CO-02', status: 'pending', amount: usd(38000), contractId: gc().id });
    expect(exposureSummary(s, pid())).toMatchObject({ total: usd(92000), byLikelihood: { low: usd(64000), medium: usd(28000), high: 0 } });
  });
  it('exposure is shown beside the forecast but is not part of committed cost or the calculated forecast', () => {
    const without = structuredClone(s); without.potentialChanges = [];
    const a = rep(without).totals, b = rep().totals;
    for (const k of ['revisedBudget', 'originalCommitments', 'approvedCOs', 'pendingCOs', 'revisedCommitments', 'actual', 'remainingCommitments', 'uncommittedForecast', 'calcForecast', 'toComplete', 'forecastAtCompletion', 'variance'] as const) expect(b[k], k).toBe(a[k]);
    expect(a.exposure).toBe(0); expect(b.exposure).toBe(usd(92000));
    expect(b.forecastWithExposure).toBe(b.forecastAtCompletion + usd(92000)); expect(b.varianceWithExposure).toBe(b.variance - usd(92000));
    expect(row('03-300')).toMatchObject({ exposure: usd(28000) }); expect(row('03-300').forecastWithExposure).toBe(row('03-300').forecastAtCompletion + usd(28000));
    const before = rep().totals;
    raisePotential(s, U('U-AVERY'), { projectId: pid(), costCodeId: 'CC-05-100', description: 'Roof curb changes', amount: usd(-5000), likelihood: 'high', date: '2026-12-20' });   // an expected credit
    expect(rep().totals).toMatchObject({ forecastAtCompletion: before.forecastAtCompletion, revisedCommitments: before.revisedCommitments, exposure: usd(87000) });
    expect(JSON.stringify(s.journal)).toBe(LEDGER); holds();                                              // nothing posts to the ledger
  });
  it('converting creates exactly one pending change order and cannot be done twice', () => {
    const rock = s.potentialChanges[1], n = s.changeOrders.length, before = rep().totals;
    expect(code(() => convertPotential(s, U('U-AVERY'), { potentialId: rock.id, number: 'CO-04', date: '2026-12-22' }))).toBe('forbidden_role');
    expect(code(() => convertPotential(s, U('U-MORGAN'), { potentialId: rock.id, number: 'co-02', date: '2026-12-22' }))).toBe('duplicate_number');
    expect(code(() => convertPotential(s, U('U-MORGAN'), { potentialId: s.potentialChanges[2].id, number: 'CO-05', date: '2026-12-22' }))).toBe('contract_required');   // no contract chosen yet
    expect(s.changeOrders.length).toBe(n);
    const co = convertPotential(s, U('U-MORGAN'), { potentialId: rock.id, number: 'CO-04', date: '2026-12-22', amount: usd(31500) });   // priced a little above the estimate
    expect(s.changeOrders.length).toBe(n + 1); expect(co).toMatchObject({ status: 'pending', amount: usd(31500), costCodeId: 'CC-03-300', contractId: gc().id });
    expect(rock).toMatchObject({ status: 'converted', changeOrderId: co.id, closedBy: 'U-MORGAN' });
    expect(code(() => convertPotential(s, U('U-MORGAN'), { potentialId: rock.id, number: 'CO-06', date: '2026-12-23' }))).toBe('bad_status'); expect(s.changeOrders.length).toBe(n + 1);
    const after = rep().totals;
    expect(after.exposure).toBe(before.exposure - usd(28000)); expect(after.pendingCOs).toBe(before.pendingCOs + usd(31500)); expect(after.revisedCommitments).toBe(before.revisedCommitments);   // still not committed until approved
    decideChangeOrder(s, U('U-RILEY'), co.id, 'approved'); expect(rep().totals.revisedCommitments).toBe(before.revisedCommitments + usd(31500)); holds();
  });
  it('an open item can be re-estimated or dropped with a reason; a closed one cannot change', () => {
    const pad = s.potentialChanges[2];
    updatePotential(s, U('U-MORGAN'), { potentialId: pad.id, amount: usd(71000), likelihood: 'medium', description: pad.description, contractId: gc().id });
    expect(exposureSummary(s, pid())).toMatchObject({ total: usd(99000), byLikelihood: { low: 0, medium: usd(99000), high: 0 } });
    expect(code(() => dropPotential(s, U('U-MORGAN'), { potentialId: pad.id, reason: ' ' }))).toBe('reason_required');
    dropPotential(s, U('U-MORGAN'), { potentialId: pad.id, reason: 'Utility confirmed the existing pad is adequate' });
    expect(pad).toMatchObject({ status: 'dropped', note: 'Utility confirmed the existing pad is adequate' }); expect(rep().totals.exposure).toBe(usd(28000));
    expect(code(() => updatePotential(s, U('U-MORGAN'), { potentialId: pad.id, amount: 1, likelihood: 'low', description: 'x' }))).toBe('bad_status');
    expect(code(() => dropPotential(s, U('U-MORGAN'), { potentialId: s.potentialChanges[0].id, reason: 'x' }))).toBe('bad_status');
    expect(code(() => raisePotential(s, U('U-TAYLOR'), { projectId: pid(), costCodeId: 'CC-05-100', description: 'x', amount: 1, likelihood: 'low', date: '2026-12-20' }))).toBe('forbidden_entity');
    expect(code(() => raisePotential(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-05-100', description: 'x', amount: 0, likelihood: 'low', date: '2026-12-20' }))).toBe('bad_amount');
  });
});

describe('budget transfers', () => {
  const move = (from: string, to: string, amount: number, who = 'U-MORGAN') => proposeBudgetTransfer(s, U(who), { projectId: pid(), fromCostCodeId: `CC-${from}`, toCostCodeId: `CC-${to}`, amount: usd(amount), date: '2026-12-20', reason: 'Test' });
  it('the demo transfer moved budget out of contingency and left the project total alone', () => {
    expect(row('03-200').revisedBudget).toBe(usd(438000)); expect(row('09-100').revisedBudget).toBe(usd(482000)); expect(rep().totals.revisedBudget).toBe(usd(14020000));
    const log = budgetLog(s, pid());
    expect(log.totals).toEqual({ original: usd(14020000), transfersIn: usd(18000), transfersOut: usd(18000), otherRevisions: 0, revised: usd(14020000) });
    expect(log.rows.find((r) => r.costCode.code === '03-200')!.entries).toMatchObject([{ kind: 'transfer', amount: usd(18000), by: 'U-RILEY', memo: 'Transfer from 09-100 Contingency: Fund CO-03, relocated fire hydrant' }]);
    expect(s.budgetTransfers.map((t) => [t.status, t.amount])).toEqual([['approved', usd(18000)], ['pending', usd(45000)]]);
  });
  it('a transfer leaves the project total unchanged, and nothing changes until a controller approves', () => {
    const pending = s.budgetTransfers[1], before = rep().totals;
    expect(before.variance).toBe(usd(-45000)); expect(row('03-100').revisedBudget).toBe(usd(1150000));  // proposed but not approved
    approveBudgetTransfer(s, U('U-RILEY'), { transferId: pending.id });
    const after = rep().totals;
    expect(after.revisedBudget).toBe(before.revisedBudget); expect(after.originalBudget).toBe(before.originalBudget); expect(after.revisions).toBe(0);
    expect(row('03-100').revisedBudget).toBe(usd(1195000)); expect(row('09-100').revisedBudget).toBe(usd(437000));
    expect(after.variance).toBe(0);                                                                        // contingency now covers the soils change order
    expect(after.revisedCommitments).toBe(before.revisedCommitments); expect(after.actual).toBe(before.actual);
    expect(JSON.stringify(s.journal)).toBe(LEDGER); holds();
  });
  it('the proposer cannot approve, and only a controller can', () => {
    const mine = move('09-100', '05-100', 1000, 'U-RILEY'), theirs = s.budgetTransfers[1];
    expect(code(() => approveBudgetTransfer(s, U('U-RILEY'), { transferId: mine.id }))).toBe('self_approval');
    expect(code(() => rejectBudgetTransfer(s, U('U-RILEY'), { transferId: mine.id, reason: 'x' }))).toBe('self_approval');
    expect(code(() => approveBudgetTransfer(s, U('U-MORGAN'), { transferId: theirs.id }))).toBe('forbidden_role');
    expect(code(() => approveBudgetTransfer(s, U('U-JORDAN'), { transferId: theirs.id }))).toBe('forbidden_role');
    expect(code(() => move('09-100', '05-100', 1000, 'U-AVERY'))).toBe('forbidden_role');
    expect(code(() => rejectBudgetTransfer(s, U('U-JORDAN'), { transferId: theirs.id, reason: '' }))).toBe('reason_required');
    rejectBudgetTransfer(s, U('U-JORDAN'), { transferId: theirs.id, reason: 'Hold until the claim is settled' });
    expect(theirs.status).toBe('rejected'); expect(row('03-100').revisedBudget).toBe(usd(1150000));
    expect(code(() => approveBudgetTransfer(s, U('U-RILEY'), { transferId: theirs.id }))).toBe('bad_status');
  });
  it('cannot take a cost code below what is committed or spent, counting transfers already waiting', () => {
    expect(transferable(s, pid(), 'CC-04-100')).toEqual({ budget: usd(1450000), floor: usd(1420000), pendingOut: 0, available: usd(30000) });   // $1.42M under contract
    expect(transferable(s, pid(), 'CC-02-300')).toMatchObject({ floor: usd(198000), available: usd(42000) });                                    // $198,000 of permits already spent
    expect(code(() => move('04-100', '05-100', 30000.01))).toBe('below_committed');
    expect(code(() => move('03-100', '05-100', 1))).toBe('below_committed');                              // site work is already over its budget
    const t = move('04-100', '05-100', 30000);
    expect(code(() => move('04-100', '06-100', 0.01))).toBe('below_committed');                           // the $30,000 is already spoken for
    expect(code(() => move('04-100', '04-100', 1))).toBe('same_code'); expect(code(() => move('09-100', '05-100', 0))).toBe('bad_amount');
    // Commitments rise after the proposal (CO-02 is approved): the transfer can no longer be approved.
    decideChangeOrder(s, U('U-RILEY'), s.changeOrders.find((c) => c.number === 'CO-02')!.id, 'approved');
    expect(code(() => approveBudgetTransfer(s, U('U-RILEY'), { transferId: t.id }))).toBe('below_committed'); expect(t.status).toBe('pending');
    expect(row('04-100').revisedBudget).toBe(usd(1450000));
  });
});

describe('contingency drawdown', () => {
  it('remaining contingency equals starting less transfers out', () => {
    const c = contingencyReport(s, pid());
    expect(c).toMatchObject({ starting: usd(500000), transfersOut: usd(18000), transfersIn: 0, spent: 0, remaining: usd(482000), pendingOut: usd(45000), alertBps: 500, belowAlert: false });
    expect(c.remaining).toBe(c.starting - c.transfersOut);
    expect(c.uses.map((u) => [u.to.code, u.amount, u.transfer.reason])).toEqual([['03-200', usd(18000), 'Fund CO-03, relocated fire hydrant']]);
    expect(c.costToComplete).toBe(rep().rows.filter((r) => r.costCode.category !== 'contingency').reduce((a, r) => a + r.toComplete, 0));
    expect(c.pctOfCostToComplete).toBeCloseTo(c.remaining / c.costToComplete, 12);
    approveBudgetTransfer(s, U('U-RILEY'), { transferId: s.budgetTransfers[1].id });
    const d = contingencyReport(s, pid());
    expect(d).toMatchObject({ transfersOut: usd(63000), remaining: usd(437000), pendingOut: 0 }); expect(d.uses.length).toBe(2); expect(d.remaining).toBe(d.starting - d.transfersOut);
    const back = proposeBudgetTransfer(s, U('U-MORGAN'), { projectId: pid(), fromCostCodeId: 'CC-07-100', toCostCodeId: 'CC-09-100', amount: usd(50000), date: '2026-12-21', reason: 'Tenant improvement scope reduced' });
    approveBudgetTransfer(s, U('U-RILEY'), { transferId: back.id });
    expect(contingencyReport(s, pid())).toMatchObject({ transfersIn: usd(50000), remaining: usd(487000) }); expect(rep().totals.revisedBudget).toBe(usd(14020000));
  });
  it('flags when remaining contingency falls below the level set for the project', () => {
    const c = contingencyReport(s, pid()), pct = c.remaining / c.costToComplete;
    expect(pct).toBeGreaterThan(0.05); expect(c.alertAmount).toBe(Math.round(c.costToComplete * 0.05));
    expect(code(() => setContingencyAlert(s, U('U-AVERY'), { projectId: pid(), bps: 1000 }))).toBe('forbidden_role');
    expect(code(() => setContingencyAlert(s, U('U-MORGAN'), { projectId: pid(), bps: 6000 }))).toBe('bad_input');
    const bps = Math.ceil(pct * 10000) + 50;                                                               // just above where the project stands
    setContingencyAlert(s, U('U-MORGAN'), { projectId: pid(), bps });
    expect(contingencyReport(s, pid())).toMatchObject({ alertBps: bps, belowAlert: true });
    setContingencyAlert(s, U('U-MORGAN'), { projectId: pid(), bps: 0 }); expect(contingencyReport(s, pid()).belowAlert).toBe(false);
    expect(contingencyReport(s, s.projects.find((p) => p.entityId === 'E-VG')!.id)).toMatchObject({ starting: usd(650000), remaining: usd(650000), uses: [] });
  });
});

describe('commitment control through the server and database', () => {
  const AUTH = { avery: '00000000-0000-4000-8000-000000000001', morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003', taylor: '00000000-0000-4000-8000-000000000005' };
  let pg: PGlite, db: Db, org: string;
  const as = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  const ok = async (who: keyof typeof AUTH, name: string, input: unknown) => { const r = await as(who, name, input); if (!r.ok) throw new Error(`${name}: ${r.message}`); return r.result as Record<string, never>; };
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    org = await loadDemoOrganization(db);
    for (const [u, a] of [['U-AVERY', AUTH.avery], ['U-MORGAN', AUTH.morgan], ['U-RILEY', AUTH.riley], ['U-TAYLOR', AUTH.taylor]] as const) await linkAuthUser(db, org, u, a);
  }, 300000);

  it('the demo records survive the round trip', async () => {
    const s1 = await readState(db, org), strip = (xs: object[]) => xs.map((x) => ({ ...x, raisedAt: '', closedAt: '', decidedAt: '' }));
    expect(strip(s1.potentialChanges)).toEqual(strip(base.potentialChanges)); expect(strip(s1.budgetTransfers)).toEqual(strip(base.budgetTransfers));
    expect(budgetReport(s1, pid(s1)).totals).toEqual(rep(base).totals); expect(budgetLog(s1, pid(s1))).toEqual(budgetLog(base, pid(base))); holds(s1);
  });
  it('a transfer approval, a conversion and an alert level run as commands', async () => {
    const s0 = await readState(db, org), t = s0.budgetTransfers.find((x) => x.status === 'pending')!, rock = s0.potentialChanges.find((x) => x.status === 'open' && x.contractId)!;
    expect(await as('morgan', 'budget.approveTransfer', { transferId: t.id })).toMatchObject({ ok: false, code: 'forbidden_role' });
    await ok('riley', 'budget.approveTransfer', { transferId: t.id });
    expect(await as('riley', 'budget.approveTransfer', { transferId: t.id })).toMatchObject({ ok: false, code: 'bad_status' });
    expect(await as('avery', 'pco.convert', { potentialId: rock.id, number: 'CO-04', date: '2026-12-22' })).toMatchObject({ ok: false, code: 'forbidden_role' });
    await ok('morgan', 'pco.convert', { potentialId: rock.id, number: 'CO-04', date: '2026-12-22' });
    expect(await as('morgan', 'pco.convert', { potentialId: rock.id, number: 'CO-07', date: '2026-12-22' })).toMatchObject({ ok: false, code: 'bad_status' });
    await ok('morgan', 'project.setContingencyAlert', { projectId: pid(s0), bps: 800 });
    await ok('avery', 'pco.raise', { projectId: pid(s0), costCodeId: 'CC-05-100', description: 'Roof drains', amount: 900000, likelihood: 'low', date: '2026-12-22' });
    expect(await as('taylor', 'pco.raise', { projectId: pid(s0), costCodeId: 'CC-05-100', description: 'x', amount: 1, likelihood: 'low', date: '2026-12-22' })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    const s1 = await readState(db, org), r = budgetReport(s1, pid(s1));
    expect(r.totals).toMatchObject({ revisedBudget: usd(14020000), variance: 0, exposure: usd(64000 + 9000) });
    expect(contingencyReport(s1, pid(s1))).toMatchObject({ remaining: usd(437000), alertBps: 800 }); expect(s1.changeOrders.filter((c) => c.number === 'CO-04').length).toBe(1); holds(s1);
  });
  it('the database itself keeps a transfer balanced and decided records frozen', async () => {
    const bl = (await pg.query<Record<string, string>>(`select id from budget_lines where org_id = $1 and cost_code_id = 'CC-05-100' limit 1`, [org])).rows[0];
    const t = (await pg.query<Record<string, string>>(`select id from budget_transfers where org_id = $1 and status = 'approved' limit 1`, [org])).rows[0];
    // A third, unbalanced revision claiming to belong to an approved transfer is refused when the transaction commits.
    await expect(pg.transaction(async (tx) => { await tx.query(`insert into budget_revisions (org_id, id, budget_line_id, position, amount, date, memo, approved_by, transfer_id) values ($1, 'BR-X1', $2, 99, 500, '2026-12-28', 'x', 'U-RILEY', $3)`, [org, bl.id, t.id]); })).rejects.toThrow(/exactly two equal and opposite/);
    await expect(pg.transaction(async (tx) => { await tx.query(`insert into budget_revisions (org_id, id, budget_line_id, position, amount, date, memo, approved_by, transfer_id) values ($1, 'BR-X2', $2, 98, 500, '2026-12-28', 'x', 'U-RILEY', 'BT-NONE')`, [org, bl.id]); })).rejects.toThrow(/not an approved transfer/);
    expect((await pg.query(`select 1 from budget_revisions where org_id = $1 and id in ('BR-X1', 'BR-X2')`, [org])).rows.length).toBe(0);
    await expect(pg.query(`update budget_transfers set amount = amount + 1 where org_id = $1 and id = $2`, [org, t.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from budget_transfers where org_id = $1`, [org])).rejects.toThrow(/cannot be deleted/);
    const p = (await pg.query<Record<string, string>>(`select project_id, entity_id from budget_transfers where org_id = $1 limit 1`, [org])).rows[0];
    const ins = (id: string, decided: string | null, status: string) => pg.query(`insert into budget_transfers (org_id, id, project_id, entity_id, from_cost_code_id, to_cost_code_id, amount, date, reason, status, proposed_by, decided_by) values ($1, $2, $3, $4, 'CC-09-100', 'CC-05-100', 100, '2026-12-28', 'x', $6, 'U-MORGAN', $5)`, [org, id, p.project_id, p.entity_id, decided, status]);
    await expect(ins('BT-X1', 'U-MORGAN', 'approved')).rejects.toThrow(/check/);                           // decided by the proposer
    await expect(ins('BT-X2', null, 'approved')).rejects.toThrow(/check/);                                 // approved with no approver
    await expect(pg.query(`update potential_changes set amount = 1 where org_id = $1 and status = 'converted'`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update potential_changes set status = 'converted' where org_id = $1 and status = 'open'`, [org])).rejects.toThrow(/check/);   // no change order to point at
    await expect(pg.query(`update potential_changes set status = 'dropped', closed_by = 'U-MORGAN', closed_at = now() where org_id = $1 and status = 'open'`, [org])).rejects.toThrow(/check/);   // no reason
    const read = (who: keyof typeof AUTH, sql: string) => pg.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]); await tx.query('set local role authenticated'); return (await tx.query<Record<string, unknown>>(sql)).rows; });
    expect((await read('morgan', 'select id from potential_changes')).length).toBeGreaterThan(0); expect((await read('taylor', 'select id from potential_changes')).length).toBe(0);
    expect((await read('taylor', 'select id from budget_transfers')).length).toBe(0);
    await expect(read('riley', `update budget_transfers set status = 'approved'`)).rejects.toThrow(/permission denied/);
    await expect(read('morgan', `delete from potential_changes`)).rejects.toThrow(/permission denied/);
  });
  it('no command approves a transfer or a change order as part of creating it', () => {
    const st = seedState(), morgan = user(st, 'U-MORGAN');
    expect(code(() => runCommand(st, morgan, 'budget.transfer', { projectId: pid(st), fromCostCodeId: 'CC-09-100', toCostCodeId: 'CC-05-100', amount: 100, date: '2026-12-20', reason: 'x', status: 'approved' }))).toBe('bad_input');
    expect(code(() => runCommand(st, morgan, 'pco.convert', { potentialId: 'x', number: 'CO-9', date: '2026-12-20', approve: true }))).toBe('bad_input');
    expect(code(() => runCommand(st, morgan, 'budget.autoTransfer', {}))).toBe('unknown_command');
  });
});
