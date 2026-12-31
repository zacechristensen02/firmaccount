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
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql']) await pg.exec(sqlFile(f));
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
  it('the database keeps receipts append-only and on purchase orders', async () => {
    const st = await readState(db, ORG), id = st.poReceipts[0].id;
    await expect(pg.query(`update po_receipts set amount = amount + 1 where org_id = $1 and id = $2`, [ORG, id])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`delete from po_receipts where org_id = $1 and id = $2`, [ORG, id])).rejects.toThrow(/cannot be changed or deleted/);
    const gc = st.contracts.find((c) => c.number === 'PF-GC-001')!;
    await expect(pg.query(`insert into po_receipts (org_id, id, contract_id, entity_id, cost_code_id, date, amount, received_by, received_at) values ($1, 'RCV-X', $2, 'E-PAYSON', 'CC-04-300', '2026-12-28', 100, 'U-MORGAN', now())`, [ORG, gc.id])).rejects.toThrow(/purchase orders/);
    await expect(pg.query(`update projects set payment_lag_months = 9 where org_id = $1 and id = $2`, [ORG, pid(st)])).rejects.toThrow();
  });
});
