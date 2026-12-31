// Gap closure: job cost as of a date, forecast payment lag / holdback / rate what-if, and purchase-order receipts.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { suggestAccruals } from '../src/ai/accrualAgent';
import { approveAccrual, saveAccrual } from '../src/domain/accruals';
import { approveBill } from '../src/domain/ap';
import { fundingForecast, inBalanceTest, setForecastHoldback, setPaymentLag, sourcesAndUses } from '../src/domain/cashForecast';
import { user } from '../src/domain/core';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport } from '../src/domain/projects';
import { poBillCheck, poMatch, receiveOnPo } from '../src/domain/purchaseOrders';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState(), NOW = '2026-12';
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const pid = (st: State = s) => st.projects.find((p) => p.entityId === 'E-PAYSON')!.id;
const dec = () => s.accrualWorksheets.find((w) => w.period === '2026-12' && w.status !== 'voided')!;
const po = (st: State = s) => st.contracts.find((c) => c.number === 'VG-PO-001')!;
const zero = () => { for (const c of controlChecks(s, s.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); };

describe('job cost as of a date', () => {
  it('without a date nothing changes, and a date cuts every dated record off', () => {
    const all = budgetReport(s, pid()), far = budgetReport(s, pid(), { asOf: '2099-12-31' });
    expect(far.totals).toEqual(all.totals); expect(all.asOf).toBeUndefined(); expect(far.asOf).toBe('2099-12-31');
    const oct = budgetReport(s, pid(), { asOf: '2026-10-31' }), nov = budgetReport(s, pid(), { asOf: '2026-11-30' });
    expect(oct.totals.actual).toBeLessThan(nov.totals.actual); expect(nov.totals.actual).toBeLessThanOrEqual(all.totals.actual);
    expect(oct.totals.paid).toBeLessThanOrEqual(nov.totals.paid);
    // the ledger agrees: incurred through a date is the sum of project-tagged lines dated on or before it
    const ledger = (to: string) => s.journal.filter((j) => j.date <= to).reduce((a, j) => a + j.lines.reduce((x, l) => x + (l.projectId === pid() && l.costCodeId ? l.debit - l.credit : 0), 0), 0);
    expect(oct.totals.actual).toBe(ledger('2026-10-31')); expect(nov.totals.actual).toBe(ledger('2026-11-30'));
    expect(budgetReport(s, pid(), { asOf: '2026-06-30' }).totals).toMatchObject({ actual: 0, originalCommitments: 0, paid: 0 });   // before the first contract
  });
  it('a month-end accrual shows in cost at month-end without moving the forecast', () => {
    const before = budgetReport(s, pid(), { asOf: '2026-12-31' });
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    const at = budgetReport(s, pid(), { asOf: '2026-12-31' }), after = budgetReport(s, pid(), { asOf: '2027-01-01' }), undated = budgetReport(s, pid());
    expect(at.totals.accrued).toBe(usd(929350)); expect(at.totals.actual).toBe(before.totals.actual + usd(929350));
    expect(at.totals.accruedOnContracts).toBe(usd(925150));                              // everything but the $4,200 of legal time, which is not under a contract
    const tilt = at.rows.find((r) => r.costCode.id === 'CC-04-300')!, tiltBefore = before.rows.find((r) => r.costCode.id === 'CC-04-300')!;
    expect(tilt).toMatchObject({ accrued: usd(645600), remainingCommitments: tiltBefore.remainingCommitments - usd(645600), forecastAtCompletion: tiltBefore.forecastAtCompletion });
    expect(at.totals.forecastAtCompletion).toBe(before.totals.forecastAtCompletion + usd(4200) - (before.rows.find((r) => r.costCode.id === 'CC-08-200')!.uncommittedForecast - at.rows.find((r) => r.costCode.id === 'CC-08-200')!.uncommittedForecast));
    expect(at.totals.forecastAtCompletion).toBe(before.totals.forecastAtCompletion);     // the legal accrual comes out of that line's uncommitted budget
    expect(after.totals.accrued).toBe(0); expect(undated.totals.accrued).toBe(0); expect(after.totals.actual).toBe(before.totals.actual);
  });
});

describe('forecast payment lag, lender holdback and rate what-if', () => {
  it('a payment lag moves payments later and changes no totals but interest', () => {
    const a = fundingForecast(s, pid(), NOW);
    expect(code(() => setPaymentLag(s, U('U-AVERY'), { projectId: pid(), months: 1 }))).toBe('forbidden_role'); expect(code(() => setPaymentLag(s, U('U-MORGAN'), { projectId: pid(), months: 4 }))).toBe('bad_input');
    setPaymentLag(s, U('U-MORGAN'), { projectId: pid(), months: 1 });
    const b = fundingForecast(s, pid(), NOW);
    expect(b.paymentLagMonths).toBe(1); expect(b.months.length).toBe(a.months.length + 1);
    expect(b.totals.cost).toBe(a.totals.cost); expect(b.totals.toFund).toBe(a.totals.toFund); expect(b.totals.retainageWithheld).toBe(a.totals.retainageWithheld);
    expect(b.months[0].cost).toBe(0); expect(b.months[1].cost).toBe(a.months[0].cost);   // December's cost is paid in January
    const last = a.months[a.months.length - 1].period, through = (f: typeof a) => f.months.filter((m) => m.period <= last).reduce((x, m) => x + m.interest, 0);
    expect(through(b)).toBeLessThan(through(a));                                         // the loan is drawn later, so less interest over the same months
    expect(b.months[b.months.length - 1].retainageReleased).toBe(a.months[a.months.length - 1].retainageReleased);
    for (const m of b.months) { expect(m.loan + m.equity + m.gap).toBe(m.toFund); expect(m.availability).toBeGreaterThanOrEqual(0); }
  });
  it('a lender holdback comes out of availability in the forecast, the in-balance test and sources and uses', () => {
    const a = inBalanceTest(s, pid(), NOW);
    expect(code(() => setForecastHoldback(s, U('U-MORGAN'), { loanId: 'LOAN-PAYSON', amount: usd(100000) }))).toBe('forbidden_role');
    setForecastHoldback(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', amount: usd(200000) });
    const b = inBalanceTest(s, pid(), NOW), f = fundingForecast(s, pid(), NOW);
    expect(f.holdback).toBe(usd(200000)); expect(b.sources.loanAvailability).toBe(a.sources.loanAvailability - usd(200000));
    expect(b.result).toBe(a.result - usd(200000)); expect(b).toMatchObject({ result: usd(-65000), inBalance: false });
    for (const m of f.months) expect(m.loanBalance).toBeLessThanOrEqual(s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment - usd(200000));
    const su = sourcesAndUses(s, pid(), NOW); expect(su.fundingGap).toBe(usd(65000)); expect(su.ties.every((x) => x.ok)).toBe(true);
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));                 // projection inputs only
  });
  it('a rate what-if changes projected interest and saves nothing', () => {
    const before = JSON.stringify(s), a = fundingForecast(s, pid(), NOW), up = fundingForecast(s, pid(), NOW, { rateShiftBps: 100 }), down = fundingForecast(s, pid(), NOW, { rateShiftBps: -100 });
    expect(JSON.stringify(s)).toBe(before);
    expect(up.rateBps).toBe(a.rateBps + 100); expect(up.totals.interest).toBeGreaterThan(a.totals.interest); expect(down.totals.interest).toBeLessThan(a.totals.interest);
    expect(up.reserve.surplus).toBeLessThan(a.reserve.surplus); expect(up.totals.cost).toBe(a.totals.cost);
    expect(fundingForecast(s, pid(), NOW, { rateShiftBps: 0 }).months).toEqual(a.months);
    expect(a.reserve.surplus).toBe(usd(40862.24));                                        // the demo answer is unchanged
  });
});

describe('purchase order receipts', () => {
  it('shows ordered, received and billed side by side', () => {
    const r = poMatch(s, s.entities.map((e) => e.id)).find((x) => x.contract.number === 'VG-PO-001')!;
    expect(r).toMatchObject({ ordered: usd(64000), received: usd(40000), billed: 0, inApproval: usd(52000), receivedNotBilled: usd(40000), openOrder: usd(24000), status: 'received_not_billed' });
  });
  it('a bill cannot be approved for more than has been received; receiving the rest lets it through', () => {
    const b = s.bills.find((x) => x.invoiceNumber === 'BCE-702')!;
    expect(poBillCheck(s, b)[0]).toMatchObject({ received: usd(40000), thisBill: usd(52000), over: usd(12000) });
    expect(b.flags.join(' ')).toMatch(/\$12,000\.00 more than has been received/);
    const approvers = ['U-MORGAN', 'U-RILEY', 'U-JORDAN'], tryAll = () => approvers.map((u) => code(() => approveBill(s, U(u), b.id)));
    expect(tryAll()).toContain('po_not_received'); expect(b.jeId).toBeUndefined();
    receiveOnPo(s, U('U-MORGAN'), { contractId: po().id, costCodeId: 'CC-02-200', date: '2026-12-28', amount: usd(12000) });
    tryAll(); expect(b.jeId).toBeTruthy();
    expect(poMatch(s, ['E-VG'])[0]).toMatchObject({ received: usd(52000), billed: usd(52000), receivedNotBilled: 0, status: 'part_received' });
    zero();
  });
  it('receipts cannot exceed the order, are never edited, and a correction cannot go below what is billed', () => {
    const m = U('U-MORGAN'), rc = (amount: number, note?: string) => code(() => receiveOnPo(s, m, { contractId: po().id, costCodeId: 'CC-02-200', date: '2026-12-28', amount, note }));
    expect(rc(usd(24001))).toBe('over_ordered'); expect(rc(0)).toBe('bad_amount'); expect(rc(-usd(1000))).toBe('note_required');
    expect(rc(-usd(1000), 'Counted twice')).toBe('no error'); expect(poMatch(s, ['E-VG'])[0].received).toBe(usd(39000));
    expect(code(() => receiveOnPo(s, U('U-JORDAN'), { contractId: po().id, costCodeId: 'CC-02-200', date: '2026-12-28', amount: 100 }))).toBe('forbidden_role');
    expect(code(() => receiveOnPo(s, m, { contractId: s.contracts.find((c) => c.number === 'PF-GC-001')!.id, costCodeId: 'CC-04-300', date: '2026-12-28', amount: 100 }))).toBe('not_a_po');
    expect(code(() => receiveOnPo(s, m, { contractId: po().id, costCodeId: 'CC-04-300', date: '2026-12-28', amount: 100 }))).toBe('no_po_line');
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));                 // receipts never post
  });
  it('received and not billed is suggested for the month-end accrual, and the worksheet takes it', () => {
    const vg = po().projectId, g = suggestAccruals(s, vg, '2026-12', NOW).lines.find((l) => l.contractId === po().id)!;
    expect(g).toMatchObject({ earned: usd(40000), accrual: usd(40000) }); expect(g.reasons.join(' ')).toMatch(/\$40,000\.00 has been received on purchase order VG-PO-001/);
    expect(saveAccrual(s, U('U-MORGAN'), { projectId: vg, period: '2026-12', lines: [{ contractId: po().id, costCodeId: 'CC-02-200', earned: usd(40000) }] }).total).toBe(usd(40000));
  });
});

describe('gap closure through the server and database', () => {
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  const AUTH = { morgan: '00000000-0000-4000-8000-0000000000c1', riley: '00000000-0000-4000-8000-0000000000c2' };
  let pg: PGlite, db: Db, ORG: string;
  const run = (who: 'morgan' | 'riley', name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql']) await pg.exec(sqlFile(f));
    ORG = await loadDemoOrganization(db);
    await linkAuthUser(db, ORG, 'U-MORGAN', AUTH.morgan); await linkAuthUser(db, ORG, 'U-RILEY', AUTH.riley);
  }, 300000);
  it('the demo purchase order and its receipt load; receipts, the lag and the holdback run as commands', async () => {
    let st = await readState(db, ORG);
    expect(st.poReceipts.map((r) => r.amount)).toEqual([usd(40000)]);
    expect((await run('morgan', 'po.receive', { contractId: po(st).id, costCodeId: 'CC-02-200', date: '2026-12-28', amount: usd(30000) })).ok).toBe(false);          // more than ordered
    expect((await run('morgan', 'po.receive', { contractId: po(st).id, costCodeId: 'CC-02-200', date: '2026-12-28', amount: usd(12000) })).ok).toBe(true);
    expect((await run('morgan', 'project.setPaymentLag', { projectId: pid(st), months: 1 })).ok).toBe(true);
    expect((await run('morgan', 'loan.setForecastHoldback', { loanId: 'LOAN-PAYSON', amount: usd(200000) })).ok).toBe(false);
    expect((await run('riley', 'loan.setForecastHoldback', { loanId: 'LOAN-PAYSON', amount: usd(200000) })).ok).toBe(true);
    st = await readState(db, ORG);
    expect(st.poReceipts.reduce((a, r) => a + r.amount, 0)).toBe(usd(52000));
    expect(st.projects.find((p) => p.id === pid(st))!.paymentLagMonths).toBe(1); expect(st.loans.find((l) => l.id === 'LOAN-PAYSON')!.forecastHoldback).toBe(usd(200000));
    expect(inBalanceTest(st, pid(st), NOW).result).toBe(usd(-65000));
  });
  it('an allocation and stored materials run as commands and the database guards them', async () => {
    let st = await readState(db, ORG);
    expect(st.storedEntries.map((e) => e.amount)).toEqual([usd(120000)]);
    const b = st.bills.find((x) => x.entityId === 'E-DEV' && x.jeId && x.lines[0].accountNumber === '6600')!;
    expect((await run('morgan', 'bill.allocate', { billId: b.id, lineId: b.lines[0].id, toEntityId: 'E-GENEVA', amount: usd(12000), date: '2026-12-20', memo: 'Property accounting time' })).ok).toBe(false);
    expect((await run('riley', 'bill.allocate', { billId: b.id, lineId: b.lines[0].id, toEntityId: 'E-GENEVA', amount: usd(12000), date: '2026-12-20', memo: 'Property accounting time' })).ok).toBe(true);
    st = await readState(db, ORG); const a = st.billAllocations[0];
    expect(a).toMatchObject({ status: 'posted', amount: usd(12000), toEntityId: 'E-GENEVA' }); expect(st.journal.filter((j) => j.source.type === 'bill_allocation').length).toBe(2);
    await expect(pg.query(`update bill_allocations set amount = amount + 1 where org_id = $1 and id = $2`, [ORG, a.id])).rejects.toThrow(/cannot be edited/);
    await expect(pg.query(`delete from bill_allocations where org_id = $1 and id = $2`, [ORG, a.id])).rejects.toThrow(/cannot be deleted/);
    expect((await run('riley', 'bill.reverseAllocation', { allocationId: a.id, date: '2026-12-22', reason: 'Wrong property' })).ok).toBe(true);
    st = await readState(db, ORG); expect(st.billAllocations[0]).toMatchObject({ status: 'reversed', reverseReason: 'Wrong property' });
    await expect(pg.query(`update bill_allocations set reverse_reason = 'x' where org_id = $1 and id = $2`, [ORG, a.id])).rejects.toThrow(/reversed and cannot be changed/);
    const pa = st.bills.find((x) => x.invoiceNumber === 'RB-PAYAPP-04')!, line = pa.lines.find((l) => l.costCodeId === 'CC-04-200')!;
    expect((await run('morgan', 'stored.record', { billId: pa.id, lineId: line.id, date: '2026-12-12', amount: -usd(70000) })).ok).toBe(true);
    expect((await run('morgan', 'stored.record', { billId: pa.id, lineId: line.id, date: '2026-12-12', amount: -usd(70000) })).ok).toBe(false);
    st = await readState(db, ORG); expect(st.storedEntries.reduce((x, e) => x + e.amount, 0)).toBe(usd(50000));
    await expect(pg.query(`update stored_entries set amount = 1 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed or deleted/);
    expect(cashBasisIncome(st, st.entities.map((e) => e.id), undefined, undefined).ties.every((x) => x.ok)).toBe(true);
  });
  it('the database keeps receipts append-only and on purchase orders', async () => {
    const st = await readState(db, ORG), id = st.poReceipts[0].id;
    await expect(pg.query(`update po_receipts set amount = amount + 1 where org_id = $1 and id = $2`, [ORG, id])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`delete from po_receipts where org_id = $1 and id = $2`, [ORG, id])).rejects.toThrow(/cannot be changed or deleted/);
    const gc = st.contracts.find((c) => c.number === 'PF-GC-001')!;
    await expect(pg.query(`insert into po_receipts (org_id, id, contract_id, entity_id, cost_code_id, date, amount, received_by, received_at) values ($1, 'RCV-X', $2, 'E-PAYSON', 'CC-04-300', '2026-12-28', 100, 'U-MORGAN', now())`, [ORG, gc.id])).rejects.toThrow(/purchase orders/);
    await expect(pg.query(`update projects set payment_lag_months = 9 where org_id = $1 and id = $2`, [ORG, pid(st)])).rejects.toThrow();
  });
});

// ---------------------------------------------------------------- steps 4-6
import { allocateBillLine, allocatedOut, recordStored, reverseAllocation, storedBalance } from '../src/domain/allocations';
import { intercompanyBalances } from '../src/domain/banking';
import { cashBasisIncome } from '../src/domain/cashBasis';
import { cashFlow } from '../src/domain/cashflow';
import { drawPackage } from '../src/domain/draws';
import { lenderApplication } from '../src/domain/lenderForm';
import { balanceSheet, incomeStatement } from '../src/domain/ledger';

describe('a bill allocated across entities', () => {
  const payroll = () => s.bills.find((b) => b.entityId === 'E-DEV' && b.jeId && b.lines.every((l) => !l.projectId) && b.lines[0].accountNumber === '6600')!;
  const all = () => s.entities.map((e) => e.id);
  it('posts balanced intercompany entries in both entities and leaves the consolidated result unchanged', () => {
    const b = payroll(), l = b.lines[0], before = { dev: incomeStatement(s, ['E-DEV'], undefined, undefined).netIncome, gen: incomeStatement(s, ['E-GENEVA'], undefined, undefined).netIncome, all: incomeStatement(s, all(), undefined, undefined).netIncome };
    const a = allocateBillLine(s, U('U-RILEY'), { billId: b.id, lineId: l.id, toEntityId: 'E-GENEVA', amount: usd(12000), date: '2026-12-20', memo: 'Property accounting time for Geneva' });
    expect(a).toMatchObject({ status: 'posted', amount: usd(12000), toAccountNumber: '6600' }); expect(allocatedOut(s, l.id)).toBe(usd(12000));
    const from = s.journal.find((j) => j.id === a.jeFromId)!, to = s.journal.find((j) => j.id === a.jeToId)!;
    expect(from.entityId).toBe('E-DEV'); expect(to.entityId).toBe('E-GENEVA');
    expect(from.lines.map((x) => [x.accountId.split(':')[1], x.debit, x.credit, x.counterpartyEntityId])).toEqual([['1300', usd(12000), 0, 'E-GENEVA'], ['6600', 0, usd(12000), undefined]]);
    expect(to.lines.map((x) => [x.accountId.split(':')[1], x.debit, x.credit, x.counterpartyEntityId])).toEqual([['6600', usd(12000), 0, undefined], ['2300', 0, usd(12000), 'E-DEV']]);
    expect(incomeStatement(s, ['E-DEV'], undefined, undefined).netIncome).toBe(before.dev + usd(12000)); expect(incomeStatement(s, ['E-GENEVA'], undefined, undefined).netIncome).toBe(before.gen - usd(12000));
    expect(incomeStatement(s, all(), undefined, undefined).netIncome).toBe(before.all);
    expect(intercompanyBalances(s).every((p) => p.inBalance)).toBe(true); expect(balanceSheet(s, all(), '2026-12-31', { eliminate: true } as never).difference).toBe(0);
    expect(cashFlow(s, all(), '2026-12-01', '2026-12-31').check).toBe(0); zero();
    expect(b.total).toBe(payroll().total);                                                 // the bill and what the vendor is owed do not change
  });
  it('is limited to what is left on the line, needs a controller with access to both entities, and refuses project lines', () => {
    const b = payroll(), l = b.lines[0], go = (who: string, over: Partial<Parameters<typeof allocateBillLine>[2]> = {}) => code(() => allocateBillLine(s, U(who), { billId: b.id, lineId: l.id, toEntityId: 'E-GENEVA', amount: usd(1000), date: '2026-12-20', memo: 'x', ...over }));
    expect(go('U-AVERY')).toBe('forbidden_role'); expect(go('U-RILEY', { toEntityId: 'E-DEV' })).toBe('same_entity'); expect(go('U-RILEY', { amount: l.amount + 1 })).toBe('over_allocated');
    expect(go('U-RILEY', { memo: ' ' })).toBe('memo_required'); expect(go('U-RILEY', { amount: l.amount })).toBe('no error'); expect(go('U-RILEY', { amount: 1 })).toBe('over_allocated');
    const pb = s.bills.find((x) => x.jeId && x.lines.some((y) => y.projectId))!;
    expect(code(() => allocateBillLine(s, U('U-RILEY'), { billId: pb.id, lineId: pb.lines.find((y) => y.projectId)!.id, toEntityId: 'E-GENEVA', amount: 100, date: '2026-12-20', memo: 'x' }))).toBe('project_line');
    const open = s.bills.find((x) => !x.jeId && x.lines.every((y) => !y.projectId));
    if (open) expect(code(() => allocateBillLine(s, U('U-RILEY'), { billId: open.id, lineId: open.lines[0].id, toEntityId: 'E-GENEVA', amount: 100, date: '2026-12-20', memo: 'x' }))).toBe('not_posted');
  });
  it('is reversed by posting the opposite entries, never by editing', () => {
    const b = payroll(), before = incomeStatement(s, ['E-DEV'], undefined, undefined).netIncome, n = s.journal.length;
    const a = allocateBillLine(s, U('U-RILEY'), { billId: b.id, lineId: b.lines[0].id, toEntityId: 'E-GENEVA', amount: usd(12000), date: '2026-12-20', memo: 'Property accounting time' });
    expect(code(() => reverseAllocation(s, U('U-RILEY'), { allocationId: a.id, date: '2026-12-22', reason: ' ' }))).toBe('reason_required');
    reverseAllocation(s, U('U-RILEY'), { allocationId: a.id, date: '2026-12-22', reason: 'Wrong property' });
    expect(s.journal.length).toBe(n + 4); expect(a).toMatchObject({ status: 'reversed', reverseReason: 'Wrong property' }); expect(allocatedOut(s, b.lines[0].id)).toBe(0);
    expect(incomeStatement(s, ['E-DEV'], undefined, undefined).netIncome).toBe(before); expect(intercompanyBalances(s).every((p) => p.inBalance)).toBe(true);
    expect(code(() => reverseAllocation(s, U('U-RILEY'), { allocationId: a.id, date: '2026-12-22', reason: 'again' }))).toBe('already_reversed'); zero();
  });
});

describe('stored materials on a draw', () => {
  const dec4 = () => s.draws.find((d) => d.status === 'draft')!, steel = () => { const b = s.bills.find((x) => x.invoiceNumber === 'RB-PAYAPP-04')!; return { b, l: b.lines.find((y) => y.costCodeId === 'CC-04-200')! }; };
  it('shows in its own column without changing what is billed, and the form still ties', () => {
    const f = lenderApplication(s, dec4().id), p = drawPackage(s, dec4().id), row = f.rows.find((r) => r.item === '04-200' && r.section.startsWith('PF-GC-001'))!;
    expect(f.ties.every((t) => t.ok)).toBe(true); expect(f.totals.stored).toBe(usd(120000)); expect(row.stored).toBe(usd(120000));
    expect(row.completed).toBe(row.previous + row.current + row.stored); expect(f.totals.previous + f.totals.current + f.totals.stored).toBe(p.totals.previous + p.gross);
    expect(f.summary.currentDue).toBe(p.total);                                           // the payment requested is the same
    for (const d of s.draws.filter((x) => x.id !== dec4().id)) expect(lenderApplication(s, d.id).totals.stored).toBe(0);   // earlier draws are dated before the materials were stored
  });
  it('installing materials moves them back to work in place; limits are enforced; nothing posts', () => {
    const { b, l } = steel(), rec = (amount: number, extra: object = {}) => code(() => recordStored(s, U('U-MORGAN'), { billId: b.id, lineId: l.id, date: '2026-12-12', amount, ...extra }));
    expect(rec(usd(10000))).toBe('location_required'); expect(rec(l.amount, { location: 'Yard' })).toBe('over_line'); expect(rec(-usd(120001))).toBe('below_zero'); expect(rec(0)).toBe('bad_amount');
    expect(rec(-usd(70000))).toBe('no error'); expect(storedBalance(s, l.id)).toBe(usd(50000));
    const f = lenderApplication(s, dec4().id); expect(f.totals.stored).toBe(usd(50000)); expect(f.ties.every((t) => t.ok)).toBe(true);
    expect(code(() => recordStored(s, U('U-JORDAN'), { billId: b.id, lineId: l.id, date: '2026-12-12', amount: -100 }))).toBe('forbidden_role');
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
});

describe('cash-basis income statement', () => {
  const all = () => s.entities.map((e) => e.id);
  it('reconciles to the accrual statement for every entity and period tried', () => {
    for (const ids of [all(), ['E-GENEVA'], ['E-DEV'], ['E-PAYSON'], ['E-FREEDOM']]) for (const [from, to] of [[undefined, undefined], ['2026-07-01', '2026-12-31'], ['2026-11-01', '2026-11-30'], ['2026-12-01', '2026-12-31']] as const) {
      const c = cashBasisIncome(s, ids, from, to), a = incomeStatement(s, ids, from, to);
      expect(c.ties.map((x) => x.ok), `${ids.join(',')} ${from}..${to}`).toEqual([true, true]);
      expect(c.accrualNetIncome).toBe(a.netIncome); expect(c.difference).toBe(a.netIncome - c.netIncome); expect(c.netIncome).toBe(c.totalRevenue - c.totalExpenses);
      expect(c.rows.reduce((x, r) => x + r.accrual * (r.type === 'revenue' ? 1 : -1), 0)).toBe(a.netIncome);
    }
  });
  it('counts an expense when its bill is paid, not when it is approved, and leaves out depreciation', () => {
    const c = cashBasisIncome(s, all(), undefined, undefined), a = incomeStatement(s, all(), undefined, undefined);
    const dep = a.expenses.find((r) => r.number === '7100')!; expect(dep.net).toBeGreaterThan(0); expect(c.rows.find((r) => r.number === '7100')?.cash ?? 0).toBe(0);
    expect(c.bridge.find((x) => x.label.startsWith('Entries with no cash'))!.cash).toBe(0);
    expect(c.bridge.find((x) => x.label.startsWith('Entries that moved cash'))!.accrual).toBe(c.bridge.find((x) => x.label.startsWith('Entries that moved cash'))!.cash);
  });
  it('is a read-only view, and cost moved to another entity counts for neither until settled', () => {
    const before = JSON.stringify(s); cashBasisIncome(s, all(), '2026-01-01', '2026-12-31'); expect(JSON.stringify(s)).toBe(before);
    const b = s.bills.find((x) => x.entityId === 'E-DEV' && x.jeId && x.paid > 0 && x.lines[0].accountNumber === '6600')!, dev0 = cashBasisIncome(s, ['E-DEV'], undefined, undefined), gen0 = cashBasisIncome(s, ['E-GENEVA'], undefined, undefined);
    allocateBillLine(s, U('U-RILEY'), { billId: b.id, lineId: b.lines[0].id, toEntityId: 'E-GENEVA', amount: Math.round(b.lines[0].amount / 4), date: '2026-12-20', memo: 'Quarter of the month for Geneva' });
    const dev1 = cashBasisIncome(s, ['E-DEV'], undefined, undefined), gen1 = cashBasisIncome(s, ['E-GENEVA'], undefined, undefined);
    expect(dev1.totalExpenses).toBe(dev0.totalExpenses - Math.round(b.paid / 4)); expect(gen1.totalExpenses).toBe(gen0.totalExpenses);
    expect(dev1.ties.every((x) => x.ok)).toBe(true); expect(gen1.ties.every((x) => x.ok)).toBe(true);
  });
});
