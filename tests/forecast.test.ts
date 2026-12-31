// Loan-in-balance and cash forecast, steps 1–3: monthly cost to complete, projected funding, interest reserve.
// Every forecast function takes the current month as a parameter; the tests pin it to December 2026.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/commands';
import { cashFlow } from '../src/domain/cashflow';
import { clearSpread, equityPosition, fundingForecast, inBalanceTest, sourcesAndUses, monthlyCost, saveSpread, setCommittedEquity, setFundingRule, spreadView } from '../src/domain/cashForecast';
import { user } from '../src/domain/core';
import { loanPosition } from '../src/domain/draws';
import { interestFor, interestPreview, postInterest } from '../src/domain/interest';
import { trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { addChangeOrder, budgetReport, decideChangeOrder, overrideForecast } from '../src/domain/projects';
import { accountBalance } from '../src/domain/ledger';
import { raisePotential } from '../src/domain/commitments';
import { retainagePosition } from '../src/domain/retainage';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const NOW = '2026-12', base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const pid = (st: State = s) => st.projects.find((p) => p.entityId === 'E-PAYSON')!.id;
const loan = () => s.loans.find((l) => l.id === 'LOAN-PAYSON')!;
const rep = () => budgetReport(s, pid());
const LEDGER = JSON.stringify(base.journal), BUDGET = JSON.stringify(budgetReport(base, pid(base)).totals);
function holds(st: State = s) {
  const ids = st.entities.map((e) => e.id);
  for (const c of controlChecks(st, ids)) expect(c.difference, c.label).toBe(0);
  expect(trialBalance(st, ids).balanced).toBe(true);
  for (const g of [...ids.map((id) => [id]), ids]) expect(cashFlow(st, g, '2026-07-01', '2026-12-30').check).toBe(0);
}
const sum = (m: Map<string, number>) => [...m.values()].reduce((a, x) => a + x, 0);

describe('monthly cost to complete', () => {
  it("every cost code's months add up to its cost to complete", () => {
    const mc = monthlyCost(s, pid(), NOW);
    for (const r of mc.rows) { expect(sum(r.months), r.costCode.code).toBe(r.toComplete); expect(r.spreadTotal).toBe(r.toComplete); expect(r.difference).toBe(0); expect(r.stale).toBe(false); }
    expect(mc.toComplete).toBe(rep().totals.toComplete); expect(mc.spreadTotal).toBe(mc.toComplete); expect(mc.unspread).toBe(0); expect(sum(mc.forecastByMonth)).toBe(mc.toComplete);
    expect(mc.futurePeriods).toEqual(['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08']);   // through target completion
    const tilt = mc.rows.find((r) => r.costCode.code === '04-300')!;
    expect(tilt.mode).toBe('manual'); expect([...tilt.months]).toEqual([['2027-01', usd(610000)], ['2027-02', usd(470000)], ['2027-03', usd(300000)]]);
    const roof = mc.rows.find((r) => r.costCode.code === '05-100')!; expect(roof.mode).toBe('even'); expect([...roof.months.keys()]).toEqual(['2027-02', '2027-03', '2027-04']);
    const legal = mc.rows.find((r) => r.costCode.code === '08-200')!; expect(legal.mode).toBe('default'); expect(legal.months.size).toBe(9);   // nobody chose: even to target completion
  });
  it('past months come from the ledger and agree with the cost report', () => {
    const mc = monthlyCost(s, pid(), NOW);
    expect(mc.pastPeriods).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    expect(sum(mc.incurredByMonth)).toBe(rep().totals.actual); expect(mc.incurredByMonth.get('2026-11')).toBe(usd(1280000));   // pay application #4
    for (const r of mc.rows) expect(r.incurredTotal, r.costCode.code).toBe(rep().rows.find((x) => x.costCode.id === r.costCode.id)!.actual);
    expect([...mc.forecastByMonth.keys()].every((m) => m >= NOW)).toBe(true);
  });
  it('a changed forecast is flagged and the saved months are not rescaled', () => {
    const before = [...spreadView(s, pid(), 'CC-04-300', NOW).months];
    const co = addChangeOrder(s, U('U-MORGAN'), { contractId: s.contracts.find((c) => c.number === 'PF-GC-001')!.id, number: 'CO-08', costCodeId: 'CC-04-300', amount: usd(50000), description: 'Added panels', date: '2026-12-22' });
    decideChangeOrder(s, U('U-RILEY'), co.id, 'approved');
    const v = spreadView(s, pid(), 'CC-04-300', NOW);
    expect(v).toMatchObject({ stale: true, difference: usd(30000), spreadTotal: usd(1380000), toComplete: usd(1410000) });   // $20,000 of the change was already in the budget expect([...v.months]).toEqual(before);   // exactly as saved
    expect(v.staleReason).toMatch(/now \$1,410,000\.00, but these months were built for \$1,380,000\.00/);
    const mc = monthlyCost(s, pid(), NOW); expect(mc.unspread).toBe(usd(30000)); expect(mc.staleCount).toBe(1); expect(mc.spreadTotal + mc.unspread).toBe(mc.toComplete);
    expect(fundingForecast(s, pid(), NOW).notes.join(' ')).toMatch(/\$30,000\.00 of cost to complete is not in any month/);
    expect(spreadView(s, pid(), 'CC-08-200', NOW).stale).toBe(false);                                     // the default spread always follows the forecast
    saveSpread(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-04-300', mode: 'manual', startPeriod: '2027-01', endPeriod: '2027-03', months: [{ period: '2027-01', amount: usd(610000) }, { period: '2027-02', amount: usd(500000) }, { period: '2027-03', amount: usd(300000) }] }, NOW);
    expect(spreadView(s, pid(), 'CC-04-300', NOW)).toMatchObject({ stale: false, difference: 0 }); expect(monthlyCost(s, pid(), NOW).unspread).toBe(0);
    overrideForecast(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-05-100', toComplete: usd(760000), reason: 'Roofing quote came in higher' });   // an override also moves cost to complete
    expect(spreadView(s, pid(), 'CC-05-100', NOW)).toMatchObject({ stale: true, difference: usd(40000) });
    // When months pass, amounts still sitting in them are flagged too.
    expect(spreadView(base, pid(base), 'CC-04-300', '2027-02')).toMatchObject({ stale: true, difference: 0, staleReason: '$610,000.00 is still spread over months that have passed' });
  });
  it('a spread must equal cost to complete exactly, start no earlier than this month, and be saved by a project manager', () => {
    const save = (o: object, who = 'U-MORGAN') => code(() => saveSpread(s, U(who), { projectId: pid(), costCodeId: 'CC-06-100', mode: 'manual', startPeriod: '2027-03', endPeriod: '2027-04', months: [{ period: '2027-03', amount: usd(300000) }, { period: '2027-04', amount: usd(310000) }], ...o }, NOW));
    expect(save({ months: [{ period: '2027-03', amount: usd(300000) }, { period: '2027-04', amount: usd(310000) + 1 }] })).toBe('not_equal_to_complete');
    expect(save({ months: [{ period: '2027-03', amount: usd(610000) }, { period: '2027-05', amount: 0 }] })).toBe('bad_period');
    expect(save({ months: [{ period: '2027-03', amount: usd(300000) }, { period: '2027-03', amount: usd(310000) }] })).toBe('duplicate_month');
    expect(save({ startPeriod: '2026-11' })).toBe('past_month'); expect(save({ endPeriod: '2027-02' })).toBe('bad_period');
    expect(save({}, 'U-AVERY')).toBe('forbidden_role'); expect(save({}, 'U-TAYLOR')).toBe('forbidden_entity');
    expect(save({ costCodeId: 'CC-01-100', mode: 'even' })).toBe('nothing_to_spread');                    // land is fully spent
    expect(save({})).toBe('no error'); expect([...spreadView(s, pid(), 'CC-06-100', NOW).months]).toEqual([['2027-03', usd(300000)], ['2027-04', usd(310000)]]);
    expect(save({ mode: 'even', startPeriod: '2027-03', endPeriod: '2027-05', months: undefined })).toBe('no error');
    expect([...spreadView(s, pid(), 'CC-06-100', NOW).months.values()]).toEqual([20333334, 20333333, 20333333]);   // even, to the cent
    clearSpread(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-06-100' }); expect(spreadView(s, pid(), 'CC-06-100', NOW).mode).toBe('default');
    expect(code(() => clearSpread(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-06-100' }))).toBe('no_spread');
    expect(JSON.stringify(s.journal)).toBe(LEDGER); expect(JSON.stringify(rep().totals)).toBe(BUDGET); holds();   // no ledger, budget or commitment effect
  });
});

describe('projected funding', () => {
  /** Checks that hold whatever the rule, equity or loan size. */
  function consistent(st: State = s) {
    const f = fundingForecast(st, pid(st), NOW);
    let avail = f.openingAvailability, bal = f.openingBalance, eq = f.equity.remaining;
    for (const m of f.months) {
      expect(m.loan + m.equity + m.gap, m.period).toBe(m.toFund);                                          // loan plus equity (plus any shortfall) is exactly what must be paid
      expect(m.toFund).toBe(m.openingPayables + m.cost - m.retainageWithheld + m.retainageReleased);
      expect(m.interestToLoan + m.interestFromEquity + m.interestGap).toBe(m.interest);
      for (const k of ['loan', 'equity', 'gap', 'interestToLoan', 'interestFromEquity', 'interestGap'] as const) expect(m[k], `${m.period} ${k}`).toBeGreaterThanOrEqual(0);
      avail -= m.loan + m.interestToLoan; bal += m.loan + m.interestToLoan; eq -= m.equity + m.interestFromEquity;
      expect(m.availability).toBe(avail); expect(m.loanBalance).toBe(bal); expect(m.equityRemaining).toBe(eq);
      expect(avail).toBeGreaterThanOrEqual(0); expect(eq).toBeGreaterThanOrEqual(0); if (f.loan) expect(bal).toBeLessThanOrEqual(f.loan.commitment);   // never past the commitment
    }
    expect(f.totals.loan + f.totals.interestToLoan).toBeLessThanOrEqual(f.openingAvailability);
    expect(f.months.slice(0, -1).every((m) => m.retainageReleased === 0)).toBe(true);
    return f;
  }
  it('loan plus equity equals what must be paid each month, and the loan never exceeds availability', () => {
    const f = consistent();
    expect(f.rule).toBe('equity_first'); expect(f.equity).toEqual({ committed: usd(4800000), assumed: false, contributed: usd(3150650), remaining: usd(1649350) });
    expect(f.openingBalance).toBe(loanPosition(s, 'LOAN-PAYSON').funded); expect(f.totals.gap).toBe(0); expect(f.totals.interestGap).toBe(0);
    expect(f.months[0]).toMatchObject({ openingPayables: usd(1315000), loan: 0 }); expect(f.months[0].equity).toBe(f.months[0].toFund);   // equity first
    expect(f.totals.equity).toBe(usd(1649350)); expect(f.months.findIndex((m) => m.loan > 0)).toBe(1);                                  // the loan starts once equity is in
    const mc = monthlyCost(s, pid(), NOW), fin = mc.rows.filter((r) => r.costCode.category === 'financing').reduce((a, r) => a + r.toComplete, 0);
    expect(f.totals.cost).toBe(mc.toComplete - fin);                                                       // financing cost is projected as interest, not double counted
    const held = s.contracts.filter((c) => c.projectId === pid()).reduce((a, c) => a + retainagePosition(s, c.id).held, 0);
    expect(f.totals.retainageReleased).toBe(held + f.totals.retainageWithheld); expect(f.months[f.months.length - 1].retainageReleased).toBe(f.totals.retainageReleased);
    expect(JSON.stringify(s.journal)).toBe(LEDGER);
  });
  it('a fixed loan share and a short loan both stay inside availability and show the shortfall', () => {
    expect(code(() => setFundingRule(s, U('U-MORGAN'), { loanId: 'LOAN-PAYSON', rule: 'loan_share', shareBps: 6500 }))).toBe('forbidden_role');
    expect(code(() => setFundingRule(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', rule: 'loan_share' }))).toBe('bad_input');
    setFundingRule(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', rule: 'loan_share', shareBps: 6500 });
    const f = consistent(); expect(f.rule).toBe('loan_share'); expect(f.months[0].loan).toBe(Math.round(f.months[0].toFund * 0.65)); expect(f.totals.gap).toBeGreaterThan(0);   // 35% equity is more than was committed
    setFundingRule(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', rule: 'equity_first' }); expect(loan().loanShareBps).toBeUndefined();
    loan().commitment = loanPosition(s, 'LOAN-PAYSON').funded + usd(100000);                               // a loan with only $100,000 left
    const short = consistent(); expect(short.totals.loan + short.totals.interestToLoan).toBe(usd(100000)); expect(short.totals.gap).toBeGreaterThan(usd(5000000));
  });
  it('committed equity is entered by a person; until then budget less loan commitment is assumed', () => {
    delete s.projects.find((p) => p.id === pid())!.committedEquity;
    expect(equityPosition(s, pid())).toMatchObject({ committed: usd(14020000 - 9400000), assumed: true }); expect(fundingForecast(s, pid(), NOW).notes.join(' ')).toMatch(/Committed equity has not been entered/);
    expect(code(() => setCommittedEquity(s, U('U-MORGAN'), { projectId: pid(), amount: usd(5000000) }))).toBe('forbidden_role');
    setCommittedEquity(s, U('U-JORDAN'), { projectId: pid(), amount: usd(5000000) });
    expect(equityPosition(s, pid())).toMatchObject({ committed: usd(5000000), assumed: false, remaining: usd(5000000 - 3150650) }); consistent();
    const vg = s.projects.find((p) => p.entityId === 'E-VG')!.id; expect(fundingForecast(s, vg, NOW).months.every((m) => m.loan + m.equity + m.gap === m.toFund)).toBe(true);
  });
});

describe('interest reserve', () => {
  it('projected interest uses the same calculation as posted interest for a month with a known balance', () => {
    const f = fundingForecast(s, pid(), NOW), dec = interestPreview(s, 'LOAN-PAYSON', '2026-12'), nov = interestPreview(s, 'LOAN-PAYSON', '2026-11');
    expect(f.months[0].loan).toBe(0);                                                                      // no loan funding in December, so the balance is known all month
    expect(dec.amount).toBe(interestFor(f.openingBalance, 825, 31));
    expect(f.unpostedInterest).toBe(nov.amount); expect(f.months[0].interest).toBe(dec.amount + nov.amount);   // December plus November, which has not been posted yet
    postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: nov.amount });
    const g = fundingForecast(s, pid(), NOW); expect(g.unpostedInterest).toBe(0); expect(g.months[0].interest).toBe(interestPreview(s, 'LOAN-PAYSON', '2026-12').amount);
    const jan = g.months[1]; expect(jan.interest).toBe(interestFor(g.months[0].loanBalance, 825, 31) + interestFor(jan.loan, 825, 15));   // opening balance for the month, plus half a month on new funding
  });
  it('compares projected interest with what is left in the Financing Costs budget', () => {
    const f = fundingForecast(s, pid(), NOW);
    expect(f.reserve.remainingBudget).toBe(usd(520000) - 10437396);                                        // budget less interest and fees already charged
    expect(f.reserve.projectedInterest).toBe(f.totals.interest); expect(f.reserve.surplus).toBe(f.reserve.remainingBudget - f.reserve.projectedInterest);
    expect(f.reserve.surplus).toBeGreaterThan(0); expect(f.reserve.runsOut).toBeUndefined();               // the reserve lasts to completion
    expect(f.months[f.months.length - 1].cumulativeInterest).toBe(f.totals.interest);
    loan().rateBps = 1650;                                                                                 // at twice the rate it does not
    const g = fundingForecast(s, pid(), NOW);
    expect(g.reserve.surplus).toBeLessThan(0); expect(g.reserve.runsOut).toBe(g.months.find((m) => m.cumulativeInterest > g.reserve.remainingBudget)!.period); expect(g.reserve.runsOut! > NOW).toBe(true);
  });
});

describe('loan-in-balance test', () => {
  it('the result equals sources less uses, line by line', () => {
    const t = inBalanceTest(s, pid(), NOW);
    expect(t.lines.reduce((a, l) => a + l.remainingUse, 0) + t.interestBeyondBudget).toBe(t.uses.total);
    for (const l of t.lines) expect(l.remainingUse).toBe(l.unpaid + l.costToComplete);
    expect(t.sources.total).toBe(t.sources.loanAvailability + t.sources.equityRemaining);
    expect(t.result).toBe(t.sources.total - t.uses.total);
    expect(t.resultWithPotential).toBe(t.result - t.lines.reduce((a, l) => a + l.potential, 0));
    expect(t.resultWithPending).toBe(t.resultWithPotential - t.lines.reduce((a, l) => a + l.pending, 0));
    // the demo: in balance by $135,000; $43,000 with open potential change orders; $5,000 with pending change orders too
    expect(t).toMatchObject({ result: usd(135000), resultWithPotential: usd(43000), resultWithPending: usd(5000), inBalance: true, inBalanceWithPotential: true, equityNeeded: 0 });
    expect(t.uses).toMatchObject({ unpaid: usd(1493500), potential: usd(92000), pending: usd(38000) });
    expect(t.sources.loanAvailability).toBe(loanPosition(s, 'LOAN-PAYSON').commitment - loanPosition(s, 'LOAN-PAYSON').funded);
    expect(t.sources.equityRemaining).toBe(equityPosition(s, pid()).remaining);
  });
  it('unpaid cost agrees with open bills and retainage held', () => {
    const t = inBalanceTest(s, pid(), NOW), f = fundingForecast(s, pid(), NOW);
    const held = s.contracts.filter((c) => c.projectId === pid()).reduce((a, c) => a + retainagePosition(s, c.id).held, 0);
    expect(t.uses.unpaid).toBe(f.totals.openingPayables + held);
  });
  it('a new potential change order moves only the second result, and can put the project out of balance', () => {
    const before = inBalanceTest(s, pid(), NOW);
    raisePotential(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-05-100', description: 'Roof curb changes', amount: usd(60000), likelihood: 'medium', date: '2026-12-15' } as never);
    const after = inBalanceTest(s, pid(), NOW);
    expect(after.result).toBe(before.result); expect(after.resultWithPotential).toBe(before.resultWithPotential - usd(60000));
    expect(after).toMatchObject({ inBalance: true, inBalanceWithPotential: false, equityNeededWithPotential: usd(17000) });
  });
  it('less committed equity puts the project out of balance by exactly that much', () => {
    setCommittedEquity(s, U('U-RILEY'), { projectId: pid(), amount: usd(4600000) });
    expect(inBalanceTest(s, pid(), NOW)).toMatchObject({ result: usd(-65000), inBalance: false, equityNeeded: usd(65000) });
  });
  it('reads only: the ledger, budget and commitments are unchanged', () => {
    inBalanceTest(s, pid(), NOW); sourcesAndUses(s, pid(), NOW);
    expect(JSON.stringify(s.journal)).toBe(LEDGER); expect(JSON.stringify(rep().totals)).toBe(BUDGET);
  });
});

describe('sources and uses', () => {
  it('ties to the ledger', () => {
    const su = sourcesAndUses(s, pid(), NOW);
    expect(su.ties.map((x) => x.ok)).toEqual([true, true, true, true, true]);
    // independently: uses to date are the land and construction-in-progress balances of this single-project entity
    const gl = (n: string) => accountBalance(s, s.accounts.find((a) => a.entityId === 'E-PAYSON' && a.number === n)!.id);
    expect(su.totals.uses.toDate).toBe(gl('1500') + gl('1510'));
    expect(su.sources[0].toDate).toBe(Math.abs(gl('2500')));
    expect(su.sources[0].toDate).toBe(loanPosition(s, 'LOAN-PAYSON').funded);
  });
  it('columns add across and down, and total sources equal total uses', () => {
    const su = sourcesAndUses(s, pid(), NOW), t = inBalanceTest(s, pid(), NOW);
    for (const r of [...su.uses, ...su.sources]) expect(r.toDate + r.remaining).toBe(r.total);
    expect(su.totals.sources.toDate).toBe(su.totals.uses.toDate); expect(su.totals.sources.total).toBe(su.totals.uses.total);
    expect(su.totals.uses.total).toBe(rep().totals.forecastAtCompletion);
    expect(su.fundingGap).toBe(0); expect(su.unusedCommitment).toBe(t.result);          // what the loan does not need is the in-balance margin
  });
  it('shows a funding gap, not a forced balance, when sources fall short', () => {
    setCommittedEquity(s, U('U-RILEY'), { projectId: pid(), amount: usd(4600000) });
    const su = sourcesAndUses(s, pid(), NOW);
    expect(su.fundingGap).toBe(usd(65000)); expect(su.unusedCommitment).toBe(0);
    expect(su.totals.sources.total).toBe(su.totals.uses.total); expect(su.ties.every((x) => x.ok)).toBe(true);
  });
  it('still ties after interest is posted to the loan', () => {
    postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: interestPreview(s, 'LOAN-PAYSON', '2026-11').amount });
    expect(sourcesAndUses(s, pid(), NOW).ties.every((x) => x.ok)).toBe(true);
    expect(inBalanceTest(s, pid(), NOW).result).toBe(usd(135000));                       // interest moved from "to come" to "incurred", funded by the loan
  });
});

describe('cash forecast through the server and database', () => {
  const AUTH = { morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003', taylor: '00000000-0000-4000-8000-000000000005' };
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
    for (const [u, a] of [['U-MORGAN', AUTH.morgan], ['U-RILEY', AUTH.riley], ['U-TAYLOR', AUTH.taylor]] as const) await linkAuthUser(db, org, u, a);
  }, 300000);
  it('the demo forecast survives the round trip and gives the same answer', async () => {
    const s1 = await readState(db, org);
    expect(s1.costSpreads.map((x) => ({ ...x, updatedAt: '' }))).toEqual(base.costSpreads.map((x) => ({ ...x, updatedAt: '' })));
    const a = fundingForecast(s1, pid(s1), NOW), b = fundingForecast(base, pid(base), NOW);
    expect(a.months).toEqual(b.months); expect(a.reserve).toEqual(b.reserve); expect(a.equity).toEqual(b.equity); holds(s1);
  });
  it('spreads, the funding rule and committed equity run as commands', async () => {
    const s0 = await readState(db, org), p = pid(s0), far = { startPeriod: '2099-01', endPeriod: '2099-02' };   // far-future months, so the test does not depend on today's date
    expect(await as('taylor', 'forecast.spread', { projectId: p, costCodeId: 'CC-06-100', mode: 'even', ...far })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    expect(await as('morgan', 'forecast.spread', { projectId: p, costCodeId: 'CC-06-100', mode: 'manual', ...far, months: [{ period: '2099-01', amount: 1 }] })).toMatchObject({ ok: false, code: 'not_equal_to_complete' });
    await ok('morgan', 'forecast.spread', { projectId: p, costCodeId: 'CC-06-100', mode: 'manual', ...far, months: [{ period: '2099-01', amount: 30000000 }, { period: '2099-02', amount: 31000000 }] });
    await ok('morgan', 'forecast.spread', { projectId: p, costCodeId: 'CC-06-100', mode: 'even', ...far });   // saving again replaces the months
    await ok('morgan', 'forecast.clearSpread', { projectId: p, costCodeId: 'CC-07-200' });
    expect(await as('morgan', 'loan.setFundingRule', { loanId: 'LOAN-PAYSON', rule: 'loan_share', shareBps: 7000 })).toMatchObject({ ok: false, code: 'forbidden_role' });
    await ok('riley', 'loan.setFundingRule', { loanId: 'LOAN-PAYSON', rule: 'loan_share', shareBps: 7000 }); await ok('riley', 'project.setCommittedEquity', { projectId: p, amount: 500000000 });
    const s1 = await readState(db, org);
    expect(s1.costSpreads.find((x) => x.costCodeId === 'CC-06-100')).toMatchObject({ mode: 'even', basis: 61000000, months: [{ period: '2099-01', amount: 30500000 }, { period: '2099-02', amount: 30500000 }] });
    expect(s1.costSpreads.find((x) => x.costCodeId === 'CC-07-200')).toMatchObject({ mode: 'default', months: [], basis: 0 }); expect(spreadView(s1, p, 'CC-07-200', NOW).mode).toBe('default');
    expect(s1.loans.find((l) => l.id === 'LOAN-PAYSON')).toMatchObject({ fundingRule: 'loan_share', loanShareBps: 7000 }); expect(s1.projects.find((x) => x.id === p)!.committedEquity).toBe(500000000); holds(s1);
    await ok('riley', 'loan.setFundingRule', { loanId: 'LOAN-PAYSON', rule: 'equity_first' });
    expect((await pg.query(`select funding_rule, loan_share_bps from loans where org_id = $1 and id = 'LOAN-PAYSON'`, [org])).rows[0]).toEqual({ funding_rule: 'equity_first', loan_share_bps: null });
  });
  it('the database itself keeps a spread equal to its basis', async () => {
    const sp = (await pg.query<Record<string, string>>(`select id from cost_spreads where org_id = $1 and cost_code_id = 'CC-04-300'`, [org])).rows[0];
    await expect(pg.transaction(async (tx) => { await tx.query(`update cost_spread_months set amount = amount + 1 where org_id = $1 and spread_id = $2 and period = '2027-01'`, [org, sp.id]); })).rejects.toThrow(/add up to/);
    await expect(pg.transaction(async (tx) => { await tx.query(`delete from cost_spread_months where org_id = $1 and spread_id = $2 and period = '2027-01'`, [org, sp.id]); })).rejects.toThrow(/add up to/);
    await expect(pg.transaction(async (tx) => { await tx.query(`update cost_spreads set basis = basis + 100 where org_id = $1 and id = $2`, [org, sp.id]); })).rejects.toThrow(/add up to/);
    await expect(pg.transaction(async (tx) => { await tx.query(`update cost_spread_months set period = '2031-01' where org_id = $1 and spread_id = $2 and period = '2027-01'`, [org, sp.id]); })).rejects.toThrow(/outside its range/);
    await expect(pg.query(`update loans set funding_rule = 'loan_share' where org_id = $1 and id = 'LOAN-PAYSON'`, [org])).rejects.toThrow(/loans_share_with_rule/);
    const read = (who: keyof typeof AUTH, sql: string) => pg.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]); await tx.query('set local role authenticated'); return (await tx.query<Record<string, unknown>>(sql)).rows; });
    expect((await read('morgan', 'select id from cost_spreads')).length).toBeGreaterThan(0); expect((await read('taylor', 'select id from cost_spreads')).length).toBe(0); expect((await read('taylor', 'select 1 from cost_spread_months')).length).toBe(0);
    await expect(read('morgan', `update cost_spread_months set amount = 0`)).rejects.toThrow(/permission denied/);
  });
  it('a forecast command cannot post or change a budget', () => {
    const st = seedState(), morgan = user(st, 'U-MORGAN'), ledger = JSON.stringify(st.journal);
    expect(code(() => runCommand(st, morgan, 'forecast.spread', { projectId: pid(st), costCodeId: 'CC-06-100', mode: 'even', startPeriod: '2099-01', endPeriod: '2099-02', basis: 1 }))).toBe('bad_input');
    expect(code(() => runCommand(st, morgan, 'forecast.post', {}))).toBe('unknown_command');
    runCommand(st, morgan, 'forecast.spread', { projectId: pid(st), costCodeId: 'CC-06-100', mode: 'even', startPeriod: '2099-01', endPeriod: '2099-02' });
    expect(JSON.stringify(st.journal)).toBe(ledger); expect(JSON.stringify(budgetReport(st, pid(st)).totals)).toBe(BUDGET);
  });
});
