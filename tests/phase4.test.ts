// Phase 4, part A: investors and commitments, capital calls and receipts, distributions, capital accounts, tie-outs.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cashFlow } from '../src/domain/cashflow';
import { user } from '../src/domain/core';
import { capitalAccounts, createCapitalCall, createInvestor, decideDistribution, entityStakes, equityTieOut, issueCapitalCall, payDistribution, proRataCall, proposeDistribution, receiveCapital, setCommitment, unrestrictedCash, voidCapitalCall, voidDistribution } from '../src/domain/equity';
import { checkCovenant, debtTieOut, formatCovenant, levelPayment, loanCovenants, loanSchedule, monthInterest, recordLoanPayment, retireCovenant, saveCovenantTest, setCovenant, setLoanTerms, voidLoanPayment } from '../src/domain/debt';
import { accountBalance, incomeStatement, trialBalance } from '../src/domain/ledger';
import { approveCam, baseRentFor, billMonth, billingPreview, camEstimateFor, camStale, createLease, endLease, prepareCam, recoverablePool, rentRoll } from '../src/domain/leases';
import { runCommand } from '../src/commands';
import { fingerprint, portfolioAnalytics, recordPackage, removePackage, removeReport, runPackage, runReport, savePackage, saveReport } from '../src/domain/reports';
import { apAging } from '../src/domain/ap';
import { postEntry } from '../src/domain/ledger';
import { decideTransfer, ownerEntities, requestTransfer, transferCheck, transferTieOut, voidTransfer } from '../src/domain/transfers';
import { balanceSheet } from '../src/domain/ledger';
import { addCashPlanItem, entityCashForecast, portfolioCashForecast, removeCashPlanItem, setCashMinimum } from '../src/domain/portfolioCash';
import { approveOperatingBudget, approvedBudget, budgetVsActual, discardOperatingBudget, draftBudget, recoveryCheck, saveOperatingBudget, setVarianceNote } from '../src/domain/opBudget';
import { prorate, setWaterfallTerms, waterfallAllocation, waterfallPositions, waterfallStale, waterfallTerms } from '../src/domain/waterfall';
import { loanBalance } from '../src/domain/metrics';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState(), DEP = 'E-DEP';
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const inv = (n: string, st: State = s) => st.investors.find((i) => i.name.startsWith(n))!.id;
const gl = (e: string, n: string) => accountBalance(s, s.accounts.find((a) => a.entityId === e && a.number === n)!.id);
const gl2 = (st: State, e: string, n: string) => accountBalance(st, st.accounts.find((a) => a.entityId === e && a.number === n)!.id);
const call1 = (st: State = s) => st.capitalCalls.find((c) => c.entityId === DEP && c.number === 1)!;
const dist1 = (st: State = s) => st.distributions.find((d) => d.entityId === DEP && d.number === 1)!;
const zero = () => { for (const c of controlChecks(s, s.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); const tb = trialBalance(s, s.entities.map((e) => e.id)); expect(tb.balanced).toBe(true);
  for (const t of equityTieOut(s, s.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0); };

describe('investors and commitments', () => {
  it('the demo assigns all of the vehicle\'s capital to its investors and posts nothing', () => {
    const st = entityStakes(s, DEP);
    expect(st).toMatchObject({ committed: usd(8000000), contributed: usd(5135000), unfunded: usd(2865000), ownershipBps: 10000, unassignedCapital: 0 });
    expect(st.contributed).toBe(gl(DEP, '3000')); expect(st.rows.map((r) => r.calledOpen)).toEqual([usd(250000), usd(150000), usd(100000)]);
    expect(base.journal.some((j) => j.source.type === 'capital_receipt' || j.source.type === 'distribution')).toBe(false); zero();
  });
  it('ownership cannot pass 100%, a commitment cannot drop below what is funded or called, and assigned capital cannot exceed the ledger', () => {
    const r = U('U-RILEY'), n = createInvestor(s, r, { name: 'New LP (fictional)', kind: 'fund' }).id, set = (o: Partial<Parameters<typeof setCommitment>[2]>) => code(() => setCommitment(s, r, { entityId: DEP, investorId: n, committed: usd(100000), ownershipBps: 0, date: '2026-12-30', ...o }));
    expect(set({ ownershipBps: 1 })).toBe('over_100'); expect(set({ openingContributed: 1 })).toBe('over_ledger'); expect(set({})).toBe('no error');
    expect(code(() => setCommitment(s, r, { entityId: DEP, investorId: inv('Aspen'), committed: usd(2800000), ownershipBps: 5000, date: '2026-12-30', openingContributed: usd(2567500) }))).toBe('below_funded');   // 2,567,500 in plus 250,000 called
    expect(code(() => createInvestor(s, r, { name: 'new lp (FICTIONAL)', kind: 'fund' }))).toBe('duplicate_investor'); expect(code(() => createInvestor(s, U('U-AVERY'), { name: 'X', kind: 'fund' }))).toBe('forbidden_role');
    expect(code(() => setCommitment(s, U('U-TAYLOR'), { entityId: DEP, investorId: n, committed: 1, ownershipBps: 0, date: '2026-12-30' }))).toBe('forbidden_entity');
  });
});

describe('capital calls', () => {
  it('splits by unfunded commitment, cannot exceed it, and is issued by an executive who did not prepare it', () => {
    expect(proRataCall(s, DEP, usd(473000)).map((l) => l.amount).reduce((a, x) => a + x, 0)).toBe(usd(473000));
    expect(call1()).toMatchObject({ status: 'issued', total: usd(500000) }); expect(call1().lines.map((l) => l.amount)).toEqual([usd(250000), usd(150000), usd(100000)]);
    const r = U('U-RILEY'), mk = (total: number, lines?: { investorId: string; amount: number }[]) => code(() => createCapitalCall(s, r, { entityId: DEP, date: '2026-12-30', dueDate: '2027-01-15', purpose: 'x', total, lines }));
    expect(mk(usd(2365001))).toBe('over_commitment'); expect(mk(usd(2365000))).toBe('no error'); voidCapitalCall(s, r, { callId: s.capitalCalls[s.capitalCalls.length - 1].id, reason: 'test' });                                         // 2,865,000 unfunded less 500,000 already called
    expect(mk(usd(100), [{ investorId: inv('Aspen'), amount: usd(50) }])).toBe('lines_total'); expect(mk(usd(1182501), [{ investorId: inv('Aspen'), amount: usd(1182501) }])).toBe('over_commitment');
    const c = createCapitalCall(s, U('U-JORDAN'), { entityId: DEP, date: '2026-12-30', dueDate: '2027-01-15', purpose: 'Second call', total: usd(200000) });
    expect(c).toMatchObject({ status: 'draft', number: 3 }); expect(code(() => issueCapitalCall(s, U('U-JORDAN'), { callId: c.id }))).toBe('self_approval'); expect(code(() => issueCapitalCall(s, r, { callId: c.id }))).toBe('forbidden_role');
    expect(code(() => receiveCapital(s, U('U-AVERY'), { callId: c.id, investorId: inv('Aspen'), amount: 100, date: '2026-12-30', bankAccountId: 'BANK-DEP', reference: '' }))).toBe('not_issued');
    voidCapitalCall(s, r, { callId: c.id, reason: 'Not needed' }); expect(c.status).toBe('void'); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('a receipt posts cash and contributed capital, reduces what is unfunded, and closes the call when everything is in', () => {
    const a = U('U-AVERY'), cash = gl(DEP, '1000'), cap = gl(DEP, '3000'), rec = (who: string, amount: number, over: object = {}) => receiveCapital(s, a, { callId: call1().id, investorId: inv(who), amount, date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: 'wire', ...over });
    const r1 = rec('Aspen', usd(100000)), je = s.journal.find((j) => j.id === r1.jeId)!;
    expect(je).toMatchObject({ entityId: DEP, date: '2026-12-29', source: { type: 'capital_receipt', id: r1.id } }); expect(je.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit])).toEqual([['1000', usd(100000), 0], ['3000', 0, usd(100000)]]);
    expect(gl(DEP, '1000')).toBe(cash + usd(100000)); expect(gl(DEP, '3000')).toBe(cap + usd(100000)); expect(call1().status).toBe('issued');
    expect(code(() => rec('Aspen', usd(150001)))).toBe('over_call'); expect(code(() => rec('Aspen', 100, { bankAccountId: 'BANK-DEV' }))).toBe('commingling');
    expect(code(() => voidCapitalCall(s, U('U-RILEY'), { callId: call1().id, reason: 'x' }))).toBe('has_receipts');
    rec('Aspen', usd(150000)); rec('Harmon', usd(150000)); rec('Sponsor', usd(100000));
    expect(call1().status).toBe('closed'); expect(entityStakes(s, DEP)).toMatchObject({ contributed: usd(5635000), unfunded: usd(2365000), unassignedCapital: 0 });
    expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').check).toBe(0); expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').financing.find((l) => l.label === 'Capital contributed')!.amount).toBe(usd(500000)); zero();
    expect(code(() => rec('Aspen', 100))).toBe('not_issued');
  });
});

describe('distributions', () => {
  // These two cover an entity with no waterfall terms: the seeded vehicle is put back to a plain ownership split.
  const legacy = () => { s.waterfallTerms = []; const d = dist1(); d.kind = 'profit'; for (const k of ['tierPref', 'tierCapital', 'tierCatchUp', 'tierResidual'] as const) delete d[k]; for (const l of d.lines) for (const k of ['pref', 'capital', 'catchUp', 'promote', 'byOwnership'] as const) delete l[k]; };
  it('is split by ownership, needs an executive who did not propose it, and posts only when paid', () => {
    legacy();
    const d = dist1(); expect(d).toMatchObject({ status: 'proposed', total: usd(120000) }); expect(d.lines.map((l) => l.amount)).toEqual([usd(60000), usd(36000), usd(24000)]);
    expect(code(() => payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' }))).toBe('not_approved');
    expect(code(() => decideDistribution(s, U('U-RILEY'), { distributionId: d.id, approve: true }))).toBe('forbidden_role');
    const own = proposeDistribution(s, U('U-JORDAN'), { entityId: DEP, date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'x' }); expect(code(() => decideDistribution(s, U('U-JORDAN'), { distributionId: own.id, approve: true }))).toBe('self_approval');
    decideDistribution(s, U('U-JORDAN'), { distributionId: d.id, approve: true }); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
    const cash = gl(DEP, '1000'); payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const je = s.journal.find((j) => j.id === d.jeId)!; expect(je.source).toEqual({ type: 'distribution', id: d.id });
    expect(je.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit])).toEqual([['3100', usd(60000), 0], ['3100', usd(36000), 0], ['3100', usd(24000), 0], ['1000', 0, usd(120000)]]);
    expect(gl(DEP, '1000')).toBe(cash - usd(120000)); expect(d).toMatchObject({ status: 'paid', simulated: true });
    expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').check).toBe(0); zero();
    expect(incomeStatement(s, [DEP], undefined, undefined).netIncome).toBe(incomeStatement(base, [DEP], undefined, undefined).netIncome);          // a distribution is not an expense
  });
  it('is refused when the bank account does not hold the cash, when ownership is not 100%, and for a return of more capital than was put in', () => {
    legacy();
    const r = U('U-RILEY'), j = U('U-JORDAN'), big = proposeDistribution(s, r, { entityId: DEP, date: '2026-12-30', kind: 'profit', total: unrestrictedCash(s, DEP) + 1, memo: 'Too much' });
    decideDistribution(s, j, { distributionId: big.id, approve: true }); expect(code(() => payDistribution(s, r, { distributionId: big.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' }))).toBe('insufficient_cash');
    expect(code(() => payDistribution(s, r, { distributionId: big.id, date: '2026-12-30', bankAccountId: 'BANK-DEV' }))).toBe('commingling');
    expect(code(() => proposeDistribution(s, r, { entityId: 'E-GENEVA', date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'x' }))).toBe('ownership_incomplete');   // Geneva's owners are entities, not investors on record
    expect(code(() => proposeDistribution(s, r, { entityId: DEP, date: '2026-12-30', kind: 'return_of_capital', total: usd(5135001), memo: 'x' }))).toBe('over_capital');
    expect(code(() => decideDistribution(s, j, { distributionId: dist1().id, approve: false }))).toBe('reason_required');
    decideDistribution(s, j, { distributionId: dist1().id, approve: false, note: 'Hold cash for Valley Grove' }); expect(dist1()).toMatchObject({ status: 'rejected', decisionNote: 'Hold cash for Valley Grove' });
  });
  it('voiding a paid distribution posts the opposite entry and leaves the original alone', () => {
    const d = dist1(), cash = gl(DEP, '1000'); decideDistribution(s, U('U-JORDAN'), { distributionId: d.id, approve: true }); payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const n = s.journal.length; voidDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-31', reason: 'Paid in error' });
    expect(s.journal.length).toBe(n + 1); expect(d).toMatchObject({ status: 'void', voidReason: 'Paid in error' }); expect(gl(DEP, '1000')).toBe(cash); expect(gl(DEP, '3100')).toBe(0); zero();
    expect(code(() => voidDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-31', reason: 'again' }))).toBe('not_open');
  });
});

describe('capital accounts', () => {
  it('opening plus contributions less distributions plus the share of income, per investor', () => {
    receiveCapital(s, U('U-AVERY'), { callId: call1().id, investorId: inv('Aspen'), amount: usd(250000), date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: '' });
    decideDistribution(s, U('U-JORDAN'), { distributionId: dist1().id, approve: true }); payDistribution(s, U('U-RILEY'), { distributionId: dist1().id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const acc = capitalAccounts(s, DEP), aspen = acc.find((a) => a.investor.name.startsWith('Aspen'))!, income = incomeStatement(s, [DEP], undefined, undefined).netIncome;
    expect(aspen).toMatchObject({ opening: usd(2567500), contributions: usd(250000), distributions: usd(60000), shareOfIncome: Math.round(income * 0.5), unfunded: usd(4000000 - 2567500 - 250000) });
    for (const a of acc) expect(a.ending).toBe(a.opening + a.contributions - a.distributions + a.shareOfIncome);
    expect(aspen.activity.map((x) => x.amount)).toEqual([usd(250000), -usd(60000)]);
    // together the capital accounts are the entity's equity: contributed capital, less distributions, plus earnings
    expect(acc.reduce((x, a) => x + a.ending, 0)).toBe(gl(DEP, '3000') + gl(DEP, '3100') + income);
    expect(capitalAccounts(s, DEP, '2026-12-28').find((a) => a.investor.name.startsWith('Aspen'))!).toMatchObject({ contributions: 0, distributions: 0 });
  });
});

// ---------------------------------------------------------------- Part B: debt
describe('loan terms and the amortization schedule', () => {
  it('each row is a month of interest on the balance and the rest principal, ending in a balloon at maturity', () => {
    const sc = loanSchedule(s, 'LOAN-GENEVA', '2026-12-31'), loan = s.loans.find((l) => l.id === 'LOAN-GENEVA')!;
    expect(sc).toMatchObject({ hasTerms: true, startingPrincipal: usd(18883600), difference: 0 }); expect(sc.startingPrincipal).toBe(loanBalance(s, loan)); expect(sc.rows.length).toBe(55);
    let bal = sc.startingPrincipal;
    for (const r of sc.rows) { expect(r.opening).toBe(bal); expect(r.interest).toBe(monthInterest(bal, 585)); expect(r.payment).toBe(r.interest + r.principal); if (!r.balloon) expect(r.payment).toBe(usd(112025)); bal -= r.principal; expect(r.balance).toBe(bal); }
    expect(bal).toBe(0); expect(sc.rows[0]).toMatchObject({ due: '2027-01-01', interest: usd(92057.55), principal: usd(19967.45) });
    expect(sc.rows[54]).toMatchObject({ due: '2031-07-01', balloon: true }); expect(sc.balloon).toBe(sc.rows[54].principal); expect(sc.balloon).toBe(usd(17653523.06));
    expect(sc.totalInterest).toBe(sc.rows.reduce((a, r) => a + r.interest, 0));
    expect(levelPayment(usd(100000), 600, 360)).toBe(usd(599.56)); expect(levelPayment(usd(120000), 0, 12)).toBe(usd(10000));
  });
  it('terms are for permanent loans, set by a controller or executive, and must cover the interest', () => {
    const r = U('U-RILEY');
    expect(code(() => setLoanTerms(s, r, { loanId: 'LOAN-PAYSON', amortMonths: 300, scheduleStart: '2027-01-01' }))).toBe('not_permanent');
    expect(code(() => setLoanTerms(s, U('U-AVERY'), { loanId: 'LOAN-GENEVA', amortMonths: 300, scheduleStart: '2027-01-01' }))).toBe('forbidden_role');
    expect(code(() => setLoanTerms(s, r, { loanId: 'LOAN-GENEVA', amortMonths: 300, scheduleStart: '2027-01-01', payment: usd(90000) }))).toBe('payment_below_interest');
    expect(code(() => setLoanTerms(s, r, { loanId: 'LOAN-GENEVA', amortMonths: 300, scheduleStart: '2031-08-01' }))).toBe('bad_date');
    const io = setLoanTerms(s, r, { loanId: 'LOAN-GENEVA', amortMonths: 0, scheduleStart: '2027-01-01' }); expect(io.scheduledPayment).toBe(usd(92057.55));
    const sc = loanSchedule(s, 'LOAN-GENEVA', '2026-12-31'); expect(sc.rows.slice(0, -1).every((x) => x.principal === 0)).toBe(true); expect(sc.balloon).toBe(usd(18883600));
    const lvl = setLoanTerms(s, r, { loanId: 'LOAN-GENEVA', amortMonths: 300, scheduleStart: '2027-01-01' }); expect(lvl.scheduledPayment).toBe(levelPayment(usd(18883600), 585, 300)); expect(lvl.monthlyDebtService).toBe(lvl.scheduledPayment);
  });
});

describe('loan payments', () => {
  const pay = (due: string, date = due, who = 'U-AVERY') => recordLoanPayment(s, U(who), { loanId: 'LOAN-GENEVA', dueDate: due, date, bankAccountId: 'BANK-GENEVA' });
  it('posts interest, principal and cash, in order, and the ledger then agrees with the schedule', () => {
    const loan = s.loans.find((l) => l.id === 'LOAN-GENEVA')!, cash = gl('E-GENEVA', '1000'), bal = loanBalance(s, loan), exp = incomeStatement(s, ['E-GENEVA'], undefined, undefined).netIncome;
    expect(loanSchedule(s, 'LOAN-GENEVA', '2027-01-15')).toMatchObject({ difference: usd(19967.45) }); expect(loanSchedule(s, 'LOAN-GENEVA', '2027-01-15').pastDue.map((r) => r.due)).toEqual(['2027-01-01']);
    expect(code(() => pay('2027-02-01'))).toBe('out_of_order'); expect(code(() => pay('2027-01-15'))).toBe('not_scheduled');
    const p = pay('2027-01-01'), je = s.journal.find((j) => j.id === p.jeId)!;
    expect(p).toMatchObject({ interest: usd(92057.55), principal: usd(19967.45), amount: usd(112025), simulated: true });
    expect(je.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit])).toEqual([['7000', usd(92057.55), 0], ['2600', usd(19967.45), 0], ['1000', 0, usd(112025)]]);
    expect(gl('E-GENEVA', '1000')).toBe(cash - usd(112025)); expect(loanBalance(s, loan)).toBe(bal - usd(19967.45)); expect(incomeStatement(s, ['E-GENEVA'], undefined, undefined).netIncome).toBe(exp - usd(92057.55));
    expect(loanSchedule(s, 'LOAN-GENEVA', '2027-01-15')).toMatchObject({ difference: 0, pastDue: [] }); expect(code(() => pay('2027-01-01'))).toBe('already_recorded');
    const p2 = pay('2027-02-01'); expect(p2.interest).toBe(monthInterest(bal - usd(19967.45), 585)); expect(p2.amount).toBe(usd(112025));
    expect(code(() => recordLoanPayment(s, U('U-AVERY'), { loanId: 'LOAN-GENEVA', dueDate: '2027-03-01', date: '2027-03-01', bankAccountId: 'BANK-FREEDOM' }))).toBe('commingling');
    expect(code(() => pay('2027-03-01', '2027-03-01', 'U-MORGAN'))).toBe('forbidden_role');
    for (const t of debtTieOut(s, s.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0);
    expect(cashFlow(s, ['E-GENEVA'], '2027-01-01', '2027-02-28').check).toBe(0); zero();
  });
  it('is refused when the account does not hold the cash; only the latest payment can be voided, by a reversing entry', () => {
    setLoanTerms(s, U('U-RILEY'), { loanId: 'LOAN-FREEDOM', amortMonths: 12, scheduleStart: '2027-01-01', payment: usd(2000000) });       // far more than Freedom holds
    const fr = () => recordLoanPayment(s, U('U-AVERY'), { loanId: 'LOAN-FREEDOM', dueDate: '2027-01-01', date: '2027-01-01', bankAccountId: 'BANK-FREEDOM' });
    expect(code(fr)).toBe('insufficient_cash'); expect(s.loanPayments.length).toBe(0);
    const a = pay('2027-01-01'), b = pay('2027-02-01'), loan = s.loans.find((l) => l.id === 'LOAN-GENEVA')!, n = s.journal.length;
    expect(code(() => voidLoanPayment(s, U('U-RILEY'), { paymentId: a.id, date: '2027-02-02', reason: 'x' }))).toBe('not_latest'); expect(code(() => voidLoanPayment(s, U('U-AVERY'), { paymentId: b.id, date: '2027-02-02', reason: 'x' }))).toBe('forbidden_role');
    voidLoanPayment(s, U('U-RILEY'), { paymentId: b.id, date: '2027-02-02', reason: 'Recorded twice' }); expect(s.journal.length).toBe(n + 1); expect(b).toMatchObject({ voidReason: 'Recorded twice' });
    expect(loanBalance(s, loan)).toBe(usd(18883600) - a.principal); expect(loanSchedule(s, 'LOAN-GENEVA', '2027-02-15').next?.due).toBe('2027-02-01');
    expect(pay('2027-02-01', '2027-02-03').amount).toBe(usd(112025));                      // and it can be recorded again
    for (const t of debtTieOut(s, s.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0); zero();
  });
});

describe('covenants', () => {
  const cov = (loan: string, kind: string, st: State = s) => st.covenants.find((c) => c.loanId === loan && c.kind === kind && c.active)!;
  it('are worked out from the books: ratio, pass or fail, and cushion', () => {
    const g = checkCovenant(s, cov('LOAN-GENEVA', 'dscr_min').id, '2026-12-31'), q = incomeStatement(s, ['E-GENEVA'], '2026-09-01', '2026-11-30').noi * 4;
    expect(g).toMatchObject({ numerator: q, denominator: usd(112025) * 12, pass: true }); expect(g.value).toBe(Math.round((q * 10000) / (usd(112025) * 12))); expect(g.cushion).toBe(g.value! - 12500);
    expect(formatCovenant('dscr_min', g.value!)).toBe('1.70x');
    expect(checkCovenant(s, cov('LOAN-GENEVA', 'ltv_max').id, '2026-12-31')).toMatchObject({ numerator: usd(18883600), denominator: usd(36500000), value: 5174, pass: true, cushion: 1326 });
    expect(checkCovenant(s, cov('LOAN-FREEDOM', 'debt_yield_min').id, '2026-12-31')).toMatchObject({ value: 1079, pass: true });
    expect(checkCovenant(s, cov('LOAN-FREEDOM', 'liquidity_min').id, '2026-12-31')).toMatchObject({ value: usd(419998), pass: false, cushion: usd(419998 - 500000) });
    expect(loanCovenants(s, 'LOAN-FREEDOM', '2026-12-31').map((k) => k.pass)).toEqual([true, true, false]);
  });
  it('a saved test is a snapshot; a failing one needs a note; a covenant is retired, not edited', () => {
    const r = U('U-RILEY'), before = JSON.stringify(s.journal), liq = cov('LOAN-FREEDOM', 'liquidity_min');
    expect(code(() => saveCovenantTest(s, r, { covenantId: liq.id, asOf: '2026-12-31' }))).toBe('note_required'); expect(code(() => saveCovenantTest(s, U('U-AVERY'), { covenantId: liq.id, asOf: '2026-12-31', note: 'x' }))).toBe('forbidden_role');
    const t = saveCovenantTest(s, r, { covenantId: liq.id, asOf: '2026-12-31', note: 'Sponsor to fund $100,000 before quarter-end reporting' });
    expect(t).toMatchObject({ pass: false, value: usd(419998), threshold: usd(500000) }); expect(checkCovenant(s, liq.id, '2026-12-31').lastTest?.id).toBe(t.id);
    const ok = saveCovenantTest(s, r, { covenantId: cov('LOAN-GENEVA', 'dscr_min').id, asOf: '2026-12-31' }); expect(ok.pass).toBe(true); expect(JSON.stringify(s.journal)).toBe(before);
    expect(code(() => setCovenant(s, r, { loanId: 'LOAN-GENEVA', kind: 'dscr_min', threshold: 13000, frequency: 'quarterly' }))).toBe('duplicate_covenant');
    retireCovenant(s, r, { covenantId: cov('LOAN-GENEVA', 'dscr_min').id }); expect(setCovenant(s, r, { loanId: 'LOAN-GENEVA', kind: 'dscr_min', threshold: 13000, frequency: 'quarterly' }).threshold).toBe(13000);
    expect(s.covenantTests.find((x) => x.id === ok.id)!.threshold).toBe(12500);            // the earlier test keeps the threshold it was run against
    expect(code(() => setCovenant(s, r, { loanId: 'LOAN-GENEVA', kind: 'ltv_max', threshold: 10001, frequency: 'annual' }))).toBe('bad_percent');
    expect(code(() => saveCovenantTest(s, r, { covenantId: ok.covenantId, asOf: '2026-12-31' }))).toBe('not_active');
  });
});

// ---------------------------------------------------------------- Part C: leases and CAM
describe('leases and the rent roll', () => {
  const L = (n: string, st: State = s) => st.leases.find((l) => st.customers.find((c) => c.id === l.customerId)!.name.startsWith(n))!;
  it('rent steps up on each anniversary, is nothing during free rent, and is by the day in a part month', () => {
    const l = L('Northwind'); expect(l).toMatchObject({ baseRent: usd(92000), escalationBps: 300, proRataBps: 5189, sf: 110000 });
    expect(baseRentFor(l, '2026-07')).toBe(usd(92000)); expect(baseRentFor(l, '2027-06')).toBe(usd(92000)); expect(baseRentFor(l, '2027-07')).toBe(usd(94760)); expect(baseRentFor(l, '2028-07')).toBe(usd(97602.8));
    expect(baseRentFor(l, '2026-06')).toBe(0); expect(baseRentFor(l, '2031-06')).toBe(0); expect(baseRentFor(l, '2031-05')).toBe(baseRentFor(l, '2030-07'));
    const part = { ...l, startDate: '2026-07-16', freeRentMonths: 0 }; expect(baseRentFor(part, '2026-07')).toBe(Math.round((usd(92000) * 16) / 31));
    const free = { ...l, freeRentMonths: 2 }; expect([baseRentFor(free, '2026-07'), baseRentFor(free, '2026-08'), baseRentFor(free, '2026-09')]).toEqual([0, 0, usd(92000)]);
    expect(camEstimateFor(l, '2026-07')).toBe(usd(18500)); expect(camEstimateFor({ ...l, recovery: 'gross' }, '2026-07')).toBe(0);
  });
  it('the rent roll agrees with the tenant records and adds up', () => {
    const rr = rentRoll(s, s.entities.map((e) => e.id), '2026-12-31');
    expect(rr).toMatchObject({ leasedSf: 249500, buildingSf: 253500, occupancyBps: 9842, monthlyRent: usd(253000), monthlyCam: usd(49400) }); expect(rr.rows.length).toBe(5);
    expect(rr.monthlyRent).toBe(s.customers.filter((c) => c.type === 'tenant').reduce((a, c) => a + (c.monthlyRent ?? 0), 0));
    expect(rr.rows.find((r) => r.tenant.startsWith('Northwind'))!.nextIncrease).toEqual({ date: '2027-07-01', rent: usd(94760) });
    expect(rentRoll(s, ['E-GENEVA'], '2027-09-15').rows.map((r) => r.lease.suite)).toEqual(['A', 'B']);          // Alpine's lease has ended
  });
  it('a lease cannot overlap a suite, exceed the building or 100% of expenses, and its terms are ended, not edited', () => {
    const a = U('U-AVERY'), cust = s.customers.find((c) => c.name.startsWith('Alpine'))!.id, mk = (o: object) => code(() => createLease(s, a, { customerId: cust, suite: 'D', sf: 1000, startDate: '2027-01-01', endDate: '2028-12-31', baseRent: usd(1000), escalationBps: 0, freeRentMonths: 0, recovery: 'gross', camEstimate: 0, securityDeposit: 0, ...o }));
    expect(mk({ suite: 'c' })).toBe('suite_taken'); expect(mk({ sf: 1 })).toBe('over_building'); expect(mk({ recovery: 'gross', camEstimate: 5 })).toBe('gross_has_no_cam');
    expect(mk({ endDate: '2026-12-31' })).toBe('bad_date'); expect(mk({ baseRent: 0 })).toBe('bad_amount'); expect(mk({ startDate: '2027-09-01', sf: 34000, recovery: 'nnn', camEstimate: 100, proRataBps: 1603 })).toBe('no error');   // after Alpine's lease ends
    expect(code(() => endLease(s, a, { leaseId: L('Cobalt').id, endDate: '2027-06-30', reason: 'x' }))).toBe('forbidden_role');
    endLease(s, U('U-RILEY'), { leaseId: L('Cobalt').id, endDate: '2027-06-30', reason: 'Early termination agreed' });
    expect(L('Cobalt')).toMatchObject({ status: 'ended', endDate: '2027-06-30' }); expect(s.customers.find((c) => c.name.startsWith('Cobalt'))!.leaseEnd).toBe('2027-06-30');
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
});

describe('billing a month from leases', () => {
  it('creates one invoice per lease for rent and the estimate, once, and skips months invoiced by hand', () => {
    expect(billingPreview(s, 'PROP-GENEVA', '2026-12')).toMatchObject({ count: 0, toBill: 0 }); expect(billingPreview(s, 'PROP-GENEVA', '2026-12').rows.every((r) => r.status === 'invoiced_by_hand')).toBe(true);
    expect(code(() => billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2026-12' }))).toBe('nothing_to_bill');
    const pv = billingPreview(s, 'PROP-GENEVA', '2027-01'); expect(pv).toMatchObject({ count: 3, toBill: usd(229900) });
    const ar = gl('E-GENEVA', '1200'), n = s.arInvoices.length, out = billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2027-01' });
    expect(out.length).toBe(3); expect(s.arInvoices.length).toBe(n + 3); expect(gl('E-GENEVA', '1200')).toBe(ar + usd(229900));
    const inv = s.arInvoices.find((i) => i.id === out[0].invoiceId)!; expect(inv).toMatchObject({ date: '2027-01-01', dueDate: '2027-01-10', total: usd(110500) }); expect(inv.lines.map((l) => [l.accountNumber, l.amount])).toEqual([['4000', usd(92000)], ['4100', usd(18500)]]);
    expect(code(() => billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2027-01' }))).toBe('nothing_to_bill'); expect(code(() => billMonth(s, U('U-MORGAN'), { propertyId: 'PROP-GENEVA', period: '2027-02' }))).toBe('forbidden_role');
    expect(billingPreview(s, 'PROP-GENEVA', '2027-07').toBill).toBe(usd(235452.5));                              // after the July increases
    zero();
  });
});

describe('CAM and NNN reconciliation', () => {
  const draft = (st: State = s) => st.camReconciliations.find((r) => r.status === 'draft')!;
  it('each tenant\'s share is the pool times its percentage for the days it occupied, less the estimates billed', () => {
    const r = draft(), pool = recoverablePool(s, 'E-GENEVA', '2026-07-01', '2026-12-31', r.accounts);
    expect(r.pool).toBe(usd(233700)); expect(pool.reduce((a, x) => a + x.amount, 0)).toBe(r.pool);
    const is = incomeStatement(s, ['E-GENEVA'], '2026-07-01', '2026-12-31'); expect(r.pool).toBe(is.expenses.filter((e) => r.accounts.includes(e.number)).reduce((a, e) => a + e.net, 0));
    expect(r.lines.map((l) => [l.proRataBps, l.occupiedDays, l.share, l.billed, l.balance])).toEqual([[5189, 184, usd(121266.93), usd(111000), usd(10266.93)], [3208, 184, usd(74970.96), usd(73200), usd(1770.96)], [1603, 184, usd(37462.11), usd(46200), -usd(8737.89)]]);
    for (const l of r.lines) { expect(l.share).toBe(Math.round((r.pool * l.proRataBps) / 10000)); expect(l.balance).toBe(l.share - l.billed); }
    expect(JSON.stringify(s.journal.length)).toBe(JSON.stringify(base.journal.length));
  });
  it('approval invoices tenants who owe and carries credits forward; the preparer cannot approve; a stale draft is refused', () => {
    const r = draft(), n = s.arInvoices.length;
    expect(code(() => approveCam(s, U('U-AVERY'), { reconciliationId: r.id, date: '2026-12-31' }))).toBe('forbidden_role');
    const own = prepareCam(s, U('U-RILEY'), { propertyId: 'PROP-GENEVA', fromDate: '2026-07-01', toDate: '2026-12-31' }); expect(r.status).toBe('discarded');
    expect(code(() => approveCam(s, U('U-RILEY'), { reconciliationId: own.id, date: '2026-12-31' }))).toBe('self_approval');
    const mine = prepareCam(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', fromDate: '2026-07-01', toDate: '2026-12-31' }); expect(own.status).toBe('discarded');
    expect(code(() => approveCam(s, U('U-RILEY'), { reconciliationId: mine.id, date: '2026-12-30' }))).toBe('bad_date'); expect(code(() => approveCam(s, U('U-JORDAN'), { reconciliationId: mine.id, date: '2026-12-31' }))).toBe('forbidden_role');
    const ok = approveCam(s, U('U-RILEY'), { reconciliationId: mine.id, date: '2026-12-31' });
    expect(ok.status).toBe('approved'); expect(s.arInvoices.length).toBe(n + 2);
    expect(ok.lines.map((l) => [!!l.invoiceId, l.creditRemaining])).toEqual([[true, 0], [true, 0], [false, usd(8737.89)]]);
    expect(s.arInvoices.find((i) => i.id === ok.lines[0].invoiceId)).toMatchObject({ total: usd(10266.93), date: '2026-12-31' });
    expect(code(() => prepareCam(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', fromDate: '2026-10-01', toDate: '2027-03-31' }))).toBe('already_reconciled');
    // the credit comes off Alpine's next estimates until it is used up; the true-up invoices are not counted as estimates
    billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2027-01' }); billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2027-02' });
    const alpine = s.leaseBillings.filter((b) => b.leaseId === ok.lines[2].leaseId); expect(alpine.map((b) => [b.cam, b.creditApplied])).toEqual([[0, usd(7700)], [usd(6662.11), usd(1037.89)]]); expect(ok.lines[2].creditRemaining).toBe(0);
    expect(s.arInvoices.find((i) => i.id === alpine[0].invoiceId)!.lines.map((l) => l.accountNumber)).toEqual(['4000']);
    const next = prepareCam(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', fromDate: '2027-01-01', toDate: '2027-02-28' }); expect(next.lines[2].billed).toBe(usd(15400));   // credit used counts as billed
    zero();
  });
  it('a draft goes stale when an expense is posted in the period', () => {
    const r = draft(); expect(camStale(s, r)).toBe(false);
    runCommand(s, U('U-RILEY'), 'journal.postManual', { entityId: 'E-GENEVA', date: '2026-12-30', memo: 'Snow removal accrual', lines: [{ accountNumber: '6100', debit: usd(1800) }, { accountNumber: '2100', credit: usd(1800) }] });
    expect(camStale(s, r)).toBe(true); expect(code(() => approveCam(s, U('U-RILEY'), { reconciliationId: r.id, date: '2026-12-31' }))).toBe('stale');
    expect(prepareCam(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', fromDate: '2026-07-01', toDate: '2026-12-31' }).pool).toBe(usd(235500));
    expect(code(() => prepareCam(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', fromDate: '2026-07-01', toDate: '2026-12-31', accounts: ['4000'] }))).toBe('not_expense');
  });
});

describe('waterfall and preferred return', () => {
  const r = () => U('U-RILEY'), j = () => U('U-JORDAN'), terms = (over: Record<string, unknown> = {}) => ({ entityId: DEP, active: true, prefRateBps: 800, startDate: '2026-07-01', catchUpBps: 0, promoteBps: 2000, sponsorInvestorId: inv('Sponsor'), ...over });
  const sumOf = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
  it('splits exactly, and accrues a simple preferred return on unreturned capital by the day', () => {
    expect(prorate(100, [1, 1, 1])).toEqual([34, 33, 33]); expect(prorate(usd(120000), [10129315, 6077589, 4051726])).toEqual([usd(60000), usd(36000), usd(24000)]); expect(prorate(5, [0, 0])).toEqual([0, 0]);
    const p = waterfallPositions(s, DEP, '2026-12-28');                                    // 180 days from 1 July at 8%
    expect(p.rows.map((x) => [x.investor.name.split(' ')[0], x.contributed, x.prefAccrued])).toEqual([['Aspen', usd(2567500), usd(101293.15)], ['Harmon', usd(1540500), usd(60775.89)], ['Sponsor', usd(1027000), usd(40517.26)]]);
    expect(p).toMatchObject({ contributed: usd(5135000), unreturned: usd(5135000), prefAccrued: usd(202586.3), prefPaid: 0, prefUnpaid: usd(202586.3) });
    expect(p.rows[0].periods).toEqual([{ fromDate: '2026-07-01', toDate: '2026-12-28', days: 180, balance: usd(2567500), accrued: usd(101293.15) }]);
    expect(waterfallPositions(s, DEP, '2026-06-30').prefAccrued).toBe(0);
    const d = dist1(); expect(d).toMatchObject({ kind: 'waterfall', tierPref: usd(120000), tierCapital: 0, tierCatchUp: 0, tierResidual: 0 }); expect(d.lines.map((l) => [l.amount, l.pref])).toEqual([[usd(60000), usd(60000)], [usd(36000), usd(36000)], [usd(24000), usd(24000)]]);
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('divides an amount through preferred return, capital, and the promote', () => {
    const a = waterfallAllocation(s, DEP, '2026-12-28', usd(6000000)), sp = a.lines.find((l) => l.investorId === inv('Sponsor'))!;
    expect(a).toMatchObject({ tierPref: usd(202586.3), tierCapital: usd(5135000), tierCatchUp: 0, tierResidual: usd(662413.7) });
    expect(sumOf(a.lines.map((l) => l.amount))).toBe(usd(6000000)); expect(sumOf(a.lines.map((l) => l.pref))).toBe(a.tierPref); expect(sumOf(a.lines.map((l) => l.capital))).toBe(a.tierCapital);
    expect(sp.promote).toBe(usd(132482.74)); expect(sumOf(a.lines.map((l) => l.byOwnership))).toBe(usd(662413.7) - usd(132482.74)); expect(a.lines.map((l) => l.capital)).toEqual([usd(2567500), usd(1540500), usd(1027000)]);
    expect(a.lines[0].byOwnership).toBe(usd(264965.48));                                   // half of the 80% shared by ownership
    const small = waterfallAllocation(s, DEP, '2026-12-28', usd(300000)); expect(small).toMatchObject({ tierPref: usd(202586.3), tierCapital: usd(97413.7), tierResidual: 0 });
    expect(JSON.stringify(s.distributions)).toBe(JSON.stringify(base.distributions));        // a read
  });
  it('gives the sponsor a catch-up to its promote share of profit when the terms have one', () => {
    voidDistribution(s, r(), { distributionId: dist1().id, date: '2026-12-28', reason: 'Terms being corrected' });
    expect(code(() => setWaterfallTerms(s, r(), terms({ catchUpBps: 1500 })))).toBe('bad_catch_up');
    setWaterfallTerms(s, r(), terms({ catchUpBps: 10000 }));
    const a = waterfallAllocation(s, DEP, '2026-12-28', usd(6000000)), sp = a.lines.find((l) => l.investorId === inv('Sponsor'))!;
    expect(a.tierCatchUp).toBe(usd(50646.57)); expect(sp.catchUp).toBe(usd(50646.57)); expect(Math.round((sp.catchUp / (a.tierPref + a.tierCatchUp)) * 10000)).toBe(2000);   // 20% of profit so far
    expect(a.tierResidual).toBe(usd(6000000) - a.tierPref - a.tierCapital - a.tierCatchUp); expect(sp.promote).toBe(usd(122353.43)); expect(sumOf(a.lines.map((l) => l.amount))).toBe(usd(6000000));
    setWaterfallTerms(s, r(), terms({ catchUpBps: 5000 })); const half = waterfallAllocation(s, DEP, '2026-12-28', usd(6000000)), sh = half.lines.find((l) => l.investorId === inv('Sponsor'))!;
    expect(half.tierCatchUp).toBe(Math.floor((2000 * usd(202586.3)) / 3000)); expect(Math.abs(sh.catchUp * 10000 - 2000 * (half.tierPref + half.tierCatchUp))).toBeLessThan(20000);
  });
  it('pays in order: the next distribution starts from what the last one paid, and capital returned stops earning', () => {
    const d = dist1(); decideDistribution(s, j(), { distributionId: d.id, approve: true });
    expect(code(() => payDistribution(s, r(), { distributionId: d.id, date: '2026-12-27', bankAccountId: 'BANK-DEP' }))).toBe('bad_date');
    payDistribution(s, r(), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const p = waterfallPositions(s, DEP, '2026-12-31'); expect(p.prefAccrued).toBe(usd(205962.74)); expect(p).toMatchObject({ prefPaid: usd(120000), prefUnpaid: usd(85962.74), waterfallPref: usd(120000) });
    expect(code(() => proposeDistribution(s, r(), { entityId: DEP, date: '2026-12-29', kind: 'waterfall', total: usd(1000), memo: 'x' }))).toBe('out_of_order');
    const n = proposeDistribution(s, r(), { entityId: DEP, date: '2026-12-31', kind: 'waterfall', total: usd(150000), memo: 'Year-end distribution' });
    expect(n).toMatchObject({ number: 2, kind: 'waterfall', tierPref: usd(85962.74), tierCapital: usd(64037.26), tierResidual: 0 });
    expect(code(() => proposeDistribution(s, r(), { entityId: DEP, date: '2026-12-31', kind: 'waterfall', total: usd(1000), memo: 'x' }))).toBe('distribution_open');
    expect(code(() => voidDistribution(s, r(), { distributionId: d.id, date: '2026-12-31', reason: 'x' }))).toBe('not_latest');
    decideDistribution(s, j(), { distributionId: n.id, approve: true }); payDistribution(s, r(), { distributionId: n.id, date: '2026-12-31', bankAccountId: 'BANK-DEP' });
    const q = waterfallPositions(s, DEP, '2027-01-31'), aspen = q.rows[0];
    expect(q).toMatchObject({ unreturned: usd(5135000) - usd(64037.26), prefPaid: usd(205962.74) }); expect(aspen.periods.length).toBe(2); expect(aspen.periods[1]).toMatchObject({ fromDate: '2026-12-31', toDate: '2027-01-31', days: 31, balance: aspen.unreturned });
    expect(q.prefUnpaid).toBe(q.prefAccrued - q.prefPaid); expect(q.prefUnpaid).toBeLessThan(Math.round((usd(5135000) * 31 * 800) / 3650000));       // less than a month on the full capital
    expect(capitalAccounts(s, DEP).reduce((a, x) => a + x.distributions, 0)).toBe(usd(270000)); expect(gl(DEP, '3100')).toBe(gl2(base, DEP, '3100') - usd(270000)); zero();
    voidDistribution(s, r(), { distributionId: n.id, date: '2026-12-31', reason: 'Paid in error' }); expect(waterfallPositions(s, DEP, '2027-01-31').unreturned).toBe(usd(5135000)); zero();
  });
  it('keeps the rules: who may set terms, when they are fixed, and a division that no longer matches the records', () => {
    expect(code(() => setWaterfallTerms(s, U('U-AVERY'), terms()))).toBe('forbidden_role'); expect(code(() => setWaterfallTerms(s, r(), terms({ prefRateBps: 900 })))).toBe('terms_in_use');
    expect(code(() => proposeDistribution(s, r(), { entityId: DEP, date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'x' }))).toBe('use_waterfall');
    expect(code(() => proposeDistribution(s, r(), { entityId: 'E-HOLD', date: '2026-12-30', kind: 'waterfall', total: usd(1000), memo: 'x' }))).toBe('no_waterfall');
    expect(code(() => setWaterfallTerms(s, r(), terms({ entityId: 'E-HOLD' })))).toBe('not_an_investor');
    expect(waterfallStale(s, dist1())).toBe(false);
    receiveCapital(s, U('U-AVERY'), { callId: call1().id, investorId: inv('Aspen'), amount: usd(250000), date: '2026-12-20', bankAccountId: 'BANK-DEP', reference: 'wire' });       // capital dated before the distribution
    expect(waterfallStale(s, dist1())).toBe(true); expect(code(() => decideDistribution(s, j(), { distributionId: dist1().id, approve: true }))).toBe('stale_distribution');
    decideDistribution(s, j(), { distributionId: dist1().id, approve: false, note: 'Divide again' });
    setWaterfallTerms(s, r(), terms({ active: false })); expect(waterfallTerms(s, DEP)).toBeUndefined();
    expect(proposeDistribution(s, r(), { entityId: DEP, date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'By ownership' }).lines.map((l) => l.amount)).toEqual([usd(500), usd(300), usd(200)]);
  });
  it('runs as commands', () => {
    expect(code(() => runCommand(s, r(), 'waterfall.setTerms', { ...terms(), bogus: 1 }))).toBe('bad_input'); expect(code(() => runCommand(s, r(), 'waterfall.setTerms', terms()))).toBe('terms_in_use');
    expect(code(() => runCommand(s, r(), 'distribution.propose', { entityId: DEP, date: '2026-12-30', kind: 'waterfall', total: usd(1000), memo: 'x' }))).toBe('distribution_open');
  });
});

describe('operating budgets', () => {
  const G = 'E-GENEVA', twelve = (n: number) => Array<number>(12).fill(usd(n)), row = (b: ReturnType<typeof budgetVsActual>, n: string) => b.rows.find((r) => r.account.number === n)!;
  it('compares the approved budget with the ledger for the month and the year to date', () => {
    const b = approvedBudget(s, G, 2026)!; expect(b).toMatchObject({ version: 1, status: 'approved', preparedBy: 'U-AVERY', approvedBy: 'U-JORDAN' }); expect(draftBudget(s, G, 2027)).toMatchObject({ status: 'draft', version: 1 });
    const v = budgetVsActual(s, G, 2026, 12);
    expect(v.revenue).toMatchObject({ ytdBudget: usd(1379400), ytdActual: usd(1379400), ytdVariance: 0, monthActual: usd(229900) });
    expect(v.opex).toMatchObject({ ytdBudget: usd(225300), ytdActual: usd(233700), ytdVariance: -usd(8400) }); expect(v.noi).toMatchObject({ ytdBudget: usd(1154100), ytdActual: usd(1145700), ytdVariance: -usd(8400), annualBudget: usd(1154100), outlook: usd(1145700) });
    expect(v.noi.ytdActual).toBe(incomeStatement(s, [G], '2026-01-01', '2026-12-31').noi); expect(v.net.ytdActual).toBe(incomeStatement(s, [G], '2026-01-01', '2026-12-31').netIncome);
    expect(row(v, '6100')).toMatchObject({ monthBudget: usd(3000), monthActual: usd(4200), monthVariance: -usd(1200), ytdVariance: -usd(7200), flagged: true });
    expect(row(v, '6000')).toMatchObject({ ytdVariance: -usd(1800), flagged: false });                 // over, but under 5%
    expect(row(v, '6300')).toMatchObject({ monthVariance: usd(600), ytdVariance: usd(600), flagged: false }); expect(v).toMatchObject({ flagged: 1, explained: 0 });
    const sep = budgetVsActual(s, G, 2026, 9); expect(row(sep, '6100')).toMatchObject({ ytdBudget: usd(9000), ytdActual: usd(12600), annualBudget: usd(18000), outlook: usd(21600), flagged: true });
    const none = budgetVsActual(s, 'E-FREEDOM', 2026, 12); expect(none.budget).toBeUndefined(); expect(none.noi.ytdActual).toBe(incomeStatement(s, ['E-FREEDOM'], '2026-01-01', '2026-12-31').noi); expect(none.flagged).toBe(0);
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('is prepared as a draft, approved by someone else, and replaces the approved budget without changing it', () => {
    const a = U('U-AVERY'), r = U('U-RILEY'), j = U('U-JORDAN'), line = (n: string, amt = 100) => ({ accountNumber: n, months: twelve(amt) });
    expect(code(() => saveOperatingBudget(s, j, { entityId: G, year: 2027, lines: [line('6000')] }))).toBe('forbidden_role'); expect(code(() => saveOperatingBudget(s, U('U-TAYLOR'), { entityId: 'E-PAYSON', year: 2027, lines: [line('6000')] }))).toBe('forbidden_entity');
    expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [line('9999')] }))).toBe('unknown_account'); expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [line('1000')] }))).toBe('not_operating');
    expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [line('6000'), line('6000')] }))).toBe('duplicate_line'); expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [{ accountNumber: '6000', months: twelve(1).slice(1) }] }))).toBe('bad_months');
    expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [{ accountNumber: '6000', months: [-1, ...twelve(1).slice(1)] }] }))).toBe('bad_months'); expect(code(() => saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [line('6000', 0)] }))).toBe('no_lines');
    const d = draftBudget(s, G, 2027)!, again = saveOperatingBudget(s, a, { entityId: G, year: 2027, lines: [line('6000', 500), line('4000', 1000)] }); expect(again.id).toBe(d.id); expect(again.lines.map((l) => l.accountNumber)).toEqual(['4000', '6000']); expect(s.operatingBudgets.filter((b) => b.year === 2027).length).toBe(1);
    expect(code(() => approveOperatingBudget(s, a, { budgetId: d.id }))).toBe('forbidden_role'); approveOperatingBudget(s, r, { budgetId: d.id }); expect(code(() => approveOperatingBudget(s, j, { budgetId: d.id }))).toBe('not_draft'); expect(code(() => discardOperatingBudget(s, a, { budgetId: d.id }))).toBe('not_draft');
    const v1 = approvedBudget(s, G, 2026)!, frozen = JSON.stringify(v1.lines), v2 = saveOperatingBudget(s, r, { entityId: G, year: 2026, lines: [...v1.lines.filter((l) => l.accountNumber !== '6100'), { accountNumber: '6100', months: [0, 0, 0, 0, 0, 0, ...Array<number>(6).fill(usd(4200))] }] });
    expect(v2).toMatchObject({ version: 2, status: 'draft' }); expect(budgetVsActual(s, G, 2026, 12).flagged).toBe(1);                                   // a draft is not used
    expect(code(() => approveOperatingBudget(s, r, { budgetId: v2.id }))).toBe('self_approval'); approveOperatingBudget(s, j, { budgetId: v2.id });
    expect(v1.status).toBe('superseded'); expect(JSON.stringify(v1.lines)).toBe(frozen); expect(approvedBudget(s, G, 2026)!.id).toBe(v2.id); expect(budgetVsActual(s, G, 2026, 12)).toMatchObject({ flagged: 0 });
    const junk = saveOperatingBudget(s, a, { entityId: G, year: 2026, lines: [line('6000')] }); discardOperatingBudget(s, a, { budgetId: junk.id }); expect(junk).toMatchObject({ status: 'discarded', version: 3 }); expect(approvedBudget(s, G, 2026)!.id).toBe(v2.id); zero();
  });
  it('keeps a note on a variance and checks budgeted recoveries against the estimates in the leases', () => {
    const a = U('U-AVERY'); expect(code(() => setVarianceNote(s, a, { entityId: G, period: '2026-12', accountNumber: '6100', note: ' ' }))).toBe('note_required'); expect(code(() => setVarianceNote(s, a, { entityId: G, period: '2026-13', accountNumber: '6100', note: 'x' }))).toBe('bad_period');
    expect(code(() => setVarianceNote(s, U('U-JORDAN'), { entityId: G, period: '2026-12', accountNumber: '6100', note: 'x' }))).toBe('forbidden_role');
    setVarianceNote(s, a, { entityId: G, period: '2026-12', accountNumber: '6100', note: 'Dock door repairs after the October storm' }); expect(budgetVsActual(s, G, 2026, 12)).toMatchObject({ flagged: 1, explained: 1 }); expect(budgetVsActual(s, G, 2026, 11).explained).toBe(0);
    setVarianceNote(s, a, { entityId: G, period: '2026-12', accountNumber: '6100', note: '' }); expect(budgetVsActual(s, G, 2026, 12).explained).toBe(0); expect(s.varianceNotes.length).toBe(1);
    const c = recoveryCheck(s, G, 2027); expect(c.budget!.status).toBe('draft'); expect(c).toMatchObject({ accounts: ['6000', '6100', '6200', '6300'], annual: usd(489600), monthly: usd(40800), estimates: usd(38400), implied: usd(40800), shortfall: usd(2400) });
    expect(c.rows.map((x) => [x.tenant.split(' ')[0], x.implied, x.shortfall])).toEqual([['Northwind', usd(21171.12), usd(2671.12)], ['Cobalt', usd(13088.64), usd(888.64)], ['Alpine', usd(6540.24), -usd(1159.76)]]);
    expect(recoveryCheck(s, G, 2026)).toMatchObject({ annual: usd(225300), months: 6, monthly: usd(37550), shortfall: -usd(850) }); expect(recoveryCheck(s, 'E-FREEDOM', 2027)).toMatchObject({ annual: 0, shortfall: -usd(11000) }); expect(JSON.stringify(s.leases)).toBe(JSON.stringify(base.leases));
    expect(code(() => runCommand(s, a, 'opBudget.save', { entityId: G, year: 2027, lines: [], extra: 1 }))).toBe('bad_input');
  });
});

describe('portfolio cash forecast', () => {
  const AS = '2026-12-31', line = (e: ReturnType<typeof entityCashForecast>, k: string) => e.lines.find((l) => l.key === k)!;
  it('builds twelve months for an entity from leases, actuals, the loan schedule and planned items', () => {
    const g = entityCashForecast(s, 'E-GENEVA', AS);
    expect(g.opening).toBe(unrestrictedCash(s, 'E-GENEVA')); expect(g.net.length).toBe(12);
    expect(line(g, 'rent').months.slice(0, 2)).toEqual([usd(229900), usd(229900)]); expect(line(g, 'rent').months[8]).toBe(line(g, 'rent').months[7] - usd(38500) * 1.025 - usd(7700));       // Alpine's lease ends 31 August
    expect(line(g, 'opex').months[0]).toBe(-usd(38850));                                    // no approved 2027 budget: the average of October to December
    expect(line(g, 'debt').months.every((x) => x === -usd(112025))).toBe(true); expect(line(g, 'plan_out').months[3]).toBe(-usd(185000)); expect(line(g, 'plan_out').total).toBe(-usd(185000));
    expect(line(g, 'ar').months[0]).toBe(s.arInvoices.filter((i) => i.entityId === 'E-GENEVA' && i.status === 'open').reduce((a, i) => a + i.total - i.received, 0)); expect(line(g, 'ar').months.slice(1).every((x) => x === 0)).toBe(true);
    for (let i = 0; i < 12; i++) expect(g.ending[i]).toBe(g.opening + g.net.slice(0, i + 1).reduce((a, x) => a + x, 0));
    expect(g.net[0]).toBe(g.lines.reduce((a, l) => a + l.months[0], 0)); expect(g).toMatchObject({ minimum: usd(250000), short: [] });
    expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('uses the approved budget once there is one, and does not count a billed month twice', () => {
    const before = entityCashForecast(s, 'E-GENEVA', AS); approveOperatingBudget(s, U('U-RILEY'), { budgetId: draftBudget(s, 'E-GENEVA', 2027)!.id });
    const g = entityCashForecast(s, 'E-GENEVA', AS); expect(line(g, 'opex').months[0]).toBe(-usd(40800)); expect(g.basis.join(' ')).toContain('approved 2027 budget');       // interest and depreciation in the budget are left out
    billMonth(s, U('U-AVERY'), { propertyId: 'PROP-GENEVA', period: '2027-01' });
    const after = entityCashForecast(s, 'E-GENEVA', AS); expect(line(after, 'rent').months[0]).toBe(0); expect(line(after, 'rent').months[1]).toBe(usd(229900)); expect(line(after, 'ar').months[0]).toBe(line(before, 'ar').months[0]);   // January's invoices are dated after the as-of date
    const jan = entityCashForecast(s, 'E-GENEVA', '2027-01-01'); expect(line(jan, 'ar').months[0]).toBe(line(before, 'ar').months[0] + usd(229900)); expect(line(jan, 'rent').months[0]).toBe(usd(229900));       // a day later the January invoices are open receivables and the forecast starts in February
    expect(line(entityCashForecast(s, 'E-GENEVA', AS, { collectionBps: 9000 }), 'rent').months[1]).toBe(usd(206910));
  });
  it('shows a loan maturity and project equity needs, and flags months below the minimum', () => {
    const f = entityCashForecast(s, 'E-FREEDOM', AS), sc = loanSchedule(s, 'LOAN-FREEDOM', AS), balloon = sc.rows.find((r) => r.balloon)!;
    expect(line(f, 'debt').months[0]).toBe(-usd(38567)); expect(line(f, 'debt').months[f.net.length - 4]).toBe(-balloon.payment); expect(line(f, 'debt').total).toBe(-sc.rows.reduce((a, r) => a + r.payment, 0));
    expect(f.short[0]).toBe('2027-01'); expect(f.short).toEqual(['2027-01', '2027-02', '2027-03', '2027-09', '2027-10', '2027-11', '2027-12']); expect(f.lowest.period).toBe('2027-09'); expect(f.lowest.amount).toBeLessThan(0);          // under its $500,000 minimum at first, then the loan matures
    const vg = entityCashForecast(s, 'E-VG', AS); expect(line(vg, 'project').total).toBeLessThan(0); expect(line(vg, 'debt').total).toBe(0); expect(vg.short.length).toBeGreaterThan(0);
    const dep = entityCashForecast(s, DEP, AS); expect(line(dep, 'calls').months[0]).toBe(usd(500000)); expect(line(dep, 'distributions').total).toBe(0);            // proposed, not approved
    decideDistribution(s, U('U-JORDAN'), { distributionId: dist1().id, approve: true }); expect(line(entityCashForecast(s, DEP, AS), 'distributions').months[0]).toBe(-usd(120000));
    const p = portfolioCashForecast(s, s.entities.map((e) => e.id), AS); expect(p.entities.length).toBe(8); expect(p.opening).toBe(p.entities.reduce((a, e) => a + e.opening, 0));
    for (let i = 0; i < 12; i++) expect(p.ending[i]).toBe(p.entities.reduce((a, e) => a + e.ending[i], 0)); expect(p.shortEntities).toBeGreaterThanOrEqual(3); expect(p.lines.find((l) => l.key === 'rent')!.total).toBe(p.entities.reduce((a, e) => a + line(e, 'rent').total, 0));
  });
  it('keeps planned items and minimums as records a person sets', () => {
    const a = U('U-AVERY'), r = U('U-RILEY'), item = { entityId: 'E-FREEDOM', date: '2027-08-15', direction: 'in' as const, amount: usd(6000000), description: 'Refinance proceeds (assumed)' };
    expect(code(() => addCashPlanItem(s, U('U-MORGAN'), item))).toBe('forbidden_role'); expect(code(() => addCashPlanItem(s, a, { ...item, amount: 0 }))).toBe('bad_amount'); expect(code(() => addCashPlanItem(s, a, { ...item, description: ' ' }))).toBe('description_required');
    expect(code(() => addCashPlanItem(s, a, { ...item, direction: 'sideways' as never }))).toBe('bad_input'); expect(code(() => addCashPlanItem(s, U('U-TAYLOR'), { ...item, entityId: 'E-PAYSON' }))).toBe('forbidden_entity');
    const i = addCashPlanItem(s, a, item), f = entityCashForecast(s, 'E-FREEDOM', AS); expect(line(f, 'plan_in').months[7]).toBe(usd(6000000)); expect(f.lowest.amount).toBeGreaterThan(0);
    removeCashPlanItem(s, a, { itemId: i.id }); expect(code(() => removeCashPlanItem(s, a, { itemId: i.id }))).toBe('not_active'); expect(line(entityCashForecast(s, 'E-FREEDOM', AS), 'plan_in').total).toBe(0); expect(s.cashPlanItems.find((x) => x.id === i.id)).toMatchObject({ status: 'removed', removedBy: 'U-AVERY' });
    expect(code(() => setCashMinimum(s, a, { entityId: 'E-GENEVA', minimum: usd(1) }))).toBe('forbidden_role'); expect(code(() => setCashMinimum(s, r, { entityId: 'E-GENEVA', minimum: -1 }))).toBe('bad_amount');
    setCashMinimum(s, r, { entityId: 'E-GENEVA', minimum: usd(1500000) }); expect(s.cashMinimums.filter((m) => m.entityId === 'E-GENEVA').length).toBe(1); expect(entityCashForecast(s, 'E-GENEVA', AS).short).toContain('2027-01');
    expect(code(() => runCommand(s, a, 'cashPlan.addItem', { ...item, extra: 1 }))).toBe('bad_input'); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal)); zero();
  });
});

describe('transfers between entities', () => {
  const AS = '2026-12-31', all = () => s.entities.map((e) => e.id), xfr = (e: string) => s.entityTransfers.find((t) => t.entityId === e)!, ties = () => { for (const t of transferTieOut(s, all())) expect(t.difference, t.label).toBe(0); };
  const fl = (e: string, k: string, asOf = AS) => entityCashForecast(s, e, asOf).lines.find((l) => l.key === k)!;
  it('a request is split by ownership, posts nothing, and shows on both sides of the cash forecast', () => {
    const v = xfr('E-VG'); expect(v).toMatchObject({ kind: 'contribution', status: 'requested', total: usd(1000000), number: 1 }); expect(v.lines).toEqual([{ ownerEntityId: 'E-HOLD', bps: 8000, amount: usd(800000) }, { ownerEntityId: 'E-DEP', bps: 2000, amount: usd(200000) }]);
    expect(JSON.stringify(s.journal.length)).toBe(JSON.stringify(base.journal.length)); expect(ownerEntities(s, DEP)).toBeNull(); expect(transferTieOut(s, all())).toEqual([]);
    expect(fl('E-VG', 'transfer_in').months[0]).toBe(usd(1000000)); expect(fl('E-HOLD', 'transfer_out').months[0]).toBe(-usd(800000)); expect(fl('E-HOLD', 'transfer_in').months[0]).toBe(usd(240000)); expect(fl('E-GENEVA', 'transfer_out').months[0]).toBe(-usd(300000));
    const p = portfolioCashForecast(s, all(), AS), tot = (k: string) => p.lines.find((l) => l.key === k)!.total; expect(tot('transfer_in') + tot('transfer_out')).toBe(0); expect(tot('transfer_in')).toBe(usd(1300000));
    expect(transferCheck(s, v)).toMatchObject({ ok: true, problems: [] }); expect(transferCheck(s, v).payers.map((x) => [x.entity.id, x.needs])).toEqual([['E-HOLD', usd(800000)], ['E-DEP', usd(200000)]]);
  });
  it('approval by a second person posts in the entity and in each owner, and the consolidation still eliminates', () => {
    const v = xfr('E-VG'), cash = (e: string) => unrestrictedCash(s, e), was = { vg: cash('E-VG'), hold: cash('E-HOLD'), dep: cash(DEP), cap: gl('E-VG', '3000'), inv: gl('E-HOLD', '1800') };
    expect(code(() => decideTransfer(s, U('U-AVERY'), { transferId: v.id, approve: true }))).toBe('forbidden_role'); expect(code(() => decideTransfer(s, U('U-RILEY'), { transferId: v.id, approve: false }))).toBe('reason_required');
    decideTransfer(s, U('U-RILEY'), { transferId: v.id, approve: true }); expect(v).toMatchObject({ status: 'posted', postDate: '2027-01-15', decidedBy: 'U-RILEY', simulated: true }); expect(v.jeIds!.length).toBe(3);
    expect([cash('E-VG') - was.vg, cash('E-HOLD') - was.hold, cash(DEP) - was.dep]).toEqual([usd(1000000), -usd(800000), -usd(200000)]); expect(gl('E-VG', '3000') - was.cap).toBe(usd(1000000)); expect(gl('E-HOLD', '1800') - was.inv).toBe(usd(800000));
    const subJe = s.journal.find((j) => j.id === v.jeIds![0])!; expect(subJe).toMatchObject({ entityId: 'E-VG', source: { type: 'entity_transfer', id: v.id } }); expect(subJe.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit, l.counterpartyEntityId ?? ''])).toEqual([['3000', 0, usd(800000), 'E-HOLD'], ['3000', 0, usd(200000), DEP], ['1000', usd(1000000), 0, '']]);
    expect(balanceSheet(s, all()).difference).toBe(0); expect(balanceSheet(s, all()).totalAssets).toBe(balanceSheet(base, base.entities.map((e) => e.id)).totalAssets); zero(); ties(); expect(transferTieOut(s, all()).length).toBe(2);
    expect(incomeStatement(s, all(), undefined, undefined).netIncome).toBe(incomeStatement(base, all(), undefined, undefined).netIncome); expect(fl('E-VG', 'transfer_in', '2027-01-31').total).toBe(0);
    expect(code(() => decideTransfer(s, U('U-JORDAN'), { transferId: v.id, approve: true }))).toBe('not_requested');
    const own = requestTransfer(s, U('U-RILEY'), { entityId: 'E-VG', kind: 'contribution', date: '2027-02-01', total: usd(1000), memo: 'x' }); expect(own.number).toBe(2); expect(code(() => decideTransfer(s, U('U-RILEY'), { transferId: own.id, approve: true }))).toBe('self_approval');
  });
  it('a distribution goes the other way, and is refused when the cash or the period does not allow it', () => {
    const g = xfr('E-GENEVA'), cash = (e: string) => unrestrictedCash(s, e), was = { g: cash('E-GENEVA'), hold: cash('E-HOLD'), d: gl('E-GENEVA', '3100'), inv: gl(DEP, '1800') };
    decideTransfer(s, U('U-JORDAN'), { transferId: g.id, approve: true, note: 'Within the loan covenants' }); expect(g.decisionNote).toBe('Within the loan covenants');
    expect([cash('E-GENEVA') - was.g, cash('E-HOLD') - was.hold]).toEqual([-usd(300000), usd(240000)]); expect(gl('E-GENEVA', '3100') - was.d).toBe(-usd(300000)); expect(gl(DEP, '1800') - was.inv).toBe(-usd(60000)); expect(balanceSheet(s, all()).difference).toBe(0); zero(); ties();
    const a = U('U-AVERY'), r = U('U-RILEY'), big = requestTransfer(s, a, { entityId: 'E-GENEVA', kind: 'distribution', date: '2027-01-25', total: usd(5000000), memo: 'Too much' });
    expect(transferCheck(s, big).ok).toBe(false); expect(code(() => decideTransfer(s, r, { transferId: big.id, approve: true }))).toBe('cannot_post'); decideTransfer(s, r, { transferId: big.id, approve: false, note: 'Not enough cash' }); expect(big.status).toBe('rejected');
    const old = requestTransfer(s, a, { entityId: 'E-GENEVA', kind: 'distribution', date: '2026-10-15', total: usd(1000), memo: 'In a closed month' }); expect(code(() => decideTransfer(s, r, { transferId: old.id, approve: true }))).toBe('cannot_post'); decideTransfer(s, r, { transferId: old.id, approve: true, date: '2027-01-25' }); expect(old.postDate).toBe('2027-01-25');
    expect(code(() => requestTransfer(s, a, { entityId: DEP, kind: 'distribution', date: '2027-01-25', total: usd(1000), memo: 'x' }))).toBe('no_owner_entities'); expect(code(() => requestTransfer(s, U('U-TAYLOR'), { entityId: 'E-VG', kind: 'contribution', date: '2027-01-25', total: usd(1000), memo: 'x' }))).toBe('forbidden_entity');
    expect(code(() => requestTransfer(s, a, { entityId: 'E-VG', kind: 'loan' as never, date: '2027-01-25', total: usd(1000), memo: 'x' }))).toBe('bad_input'); expect(code(() => requestTransfer(s, U('U-JORDAN'), { entityId: 'E-VG', kind: 'contribution', date: '2027-01-25', total: usd(1000), memo: 'x' }))).toBe('forbidden_role');
  });
  it('a request is withdrawn and a posted transfer is reversed in every entity', () => {
    const a = U('U-AVERY'), r = U('U-RILEY'), g = xfr('E-GENEVA'), v = xfr('E-VG'), tb = JSON.stringify(trialBalance(s, all()));
    voidTransfer(s, a, { transferId: g.id, date: '2027-01-02', reason: 'Hold the cash' }); expect(g).toMatchObject({ status: 'void', voidReason: 'Hold the cash' }); expect(g.voidJeIds).toBeUndefined(); expect(s.journal.length).toBe(base.journal.length);
    decideTransfer(s, r, { transferId: v.id, approve: true }); expect(code(() => voidTransfer(s, a, { transferId: v.id, date: '2027-01-16', reason: 'x' }))).toBe('forbidden_role'); expect(code(() => voidTransfer(s, r, { transferId: v.id, date: '2027-01-14', reason: 'x' }))).toBe('bad_date');
    voidTransfer(s, r, { transferId: v.id, date: '2027-01-16', reason: 'Draw delayed' }); expect(v.voidJeIds!.length).toBe(3); expect(s.journal.find((j) => j.id === v.voidJeIds![0])!.kind).toBe('reversing');
    expect(JSON.stringify(trialBalance(s, all()))).toBe(tb); ties(); zero(); expect(balanceSheet(s, all()).difference).toBe(0); expect(code(() => voidTransfer(s, r, { transferId: v.id, date: '2027-01-17', reason: 'x' }))).toBe('not_open');
    expect(code(() => runCommand(s, a, 'transfer.request', { entityId: 'E-VG', kind: 'contribution', date: '2027-02-01', total: usd(1000), memo: 'x', lines: [] }))).toBe('bad_input');
  });
});

describe('portfolio analytics, saved reports and packages', () => {
  const AS = '2026-12-31', all = () => s.entities.map((e) => e.id), rep = (name: string) => s.savedReports.find((r) => r.name === name)!, row = (t: ReturnType<typeof runReport>, label: string) => t.rows.find((r) => String(r.cells[0]).startsWith(label))!;
  it('analytics take each figure from the page that owns it', () => {
    const a = portfolioAnalytics(s, all(), AS), g = a.properties.find((p) => p.entity.id === 'E-GENEVA')!, f = a.properties.find((p) => p.entity.id === 'E-FREEDOM')!, rr = rentRoll(s, ['E-GENEVA'], AS);
    expect(a.properties.map((p) => p.entity.id)).toEqual(['E-GENEVA', 'E-FREEDOM']); expect(g).toMatchObject({ leasedSf: rr.leasedSf, occupancyBps: rr.occupancyBps, monthlyRent: rr.monthlyRent, cash: unrestrictedCash(s, 'E-GENEVA'), minimumCash: usd(250000) });
    expect(g.noiAnnualized).toBe(incomeStatement(s, ['E-GENEVA'], '2026-09-01', '2026-11-30').noi * 4); expect(g.debtService).toBe(usd(112025) * 12); expect(g.dscr).toBe(Math.round((g.noiAnnualized * 10000) / g.debtService));
    expect(f.lowestCash.period).toBe('2027-09'); expect(f.covenants).toBeGreaterThan(0); expect(a.totals.leasedSf).toBe(249500); expect(a.totals.monthlyRent).toBe(usd(253000)); expect(a.totals.noiAnnualized).toBe(g.noiAnnualized + f.noiAnnualized);
    expect(a.projects.map((p) => p.entity.id).sort()).toEqual(['E-PAYSON', 'E-VG']); for (const p of a.projects) { expect(p.forecastAtCompletion).toBe(p.actual + p.costToComplete); expect(p.percentCompleteBps).toBeLessThanOrEqual(10000); }
    expect(portfolioAnalytics(s, ['E-GENEVA'], AS).totals.cash).toBe(unrestrictedCash(s, 'E-GENEVA')); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('a saved report is a definition that is rerun on the books, within the reader\'s access', () => {
    const riley = U('U-RILEY'), taylor = U('U-TAYLOR'), is = runReport(s, rep('Geneva income statement, year to date'), AS, riley), actual = incomeStatement(s, ['E-GENEVA'], '2026-01-01', AS);
    expect(is.title).toBe('Income statement'); expect(is.subtitle).toContain('Geneva Industrial SPE'); expect(row(is, 'Net operating income').cells[1]).toBe(actual.noi); expect(row(is, 'Net income').cells[1]).toBe(actual.netIncome); expect(row(is, 'Total revenue').cells[1]).toBe(usd(1379400));
    const bs = runReport(s, rep('Consolidated balance sheet'), AS, riley), whole = balanceSheet(s, all(), AS); expect(row(bs, 'Total assets').cells[1]).toBe(whole.totalAssets); expect(row(bs, 'Liabilities and equity').cells[1]).toBe(whole.totalAssets); expect(bs.notes.join(' ')).toContain('eliminated');
    const mine = runReport(s, rep('Consolidated balance sheet'), AS, taylor); expect(mine.subtitle).toContain('(3)'); expect(row(mine, 'Total assets').cells[1]).toBe(balanceSheet(s, ['E-GENEVA', 'E-FREEDOM', 'E-MGMT'], AS).totalAssets);
    const rr = runReport(s, rep('Operating properties rent roll'), AS, riley); expect(row(rr, 'Total').cells[4]).toBe(usd(253000)); expect(rr.rows.length).toBe(6);
    const hidden = runReport(s, { type: 'rent_roll', entityIds: ['E-GENEVA', 'E-PAYSON'], period: 'month' }, AS, taylor); expect(hidden.notes[0]).toContain('1 of the 2 entities'); expect(runReport(s, { type: 'trial_balance', entityIds: ['E-PAYSON'], period: 'month' }, AS, taylor).rows.length).toBe(0);
    const bva = runReport(s, rep('Geneva budget vs actual'), AS, riley); expect(row(bva, 'Net operating income').cells.slice(1, 4)).toEqual([usd(1154100), usd(1145700), -usd(8400)]); expect(row(bva, '6100').cells[0]).toContain('over budget');
    const tb = runReport(s, { type: 'trial_balance', entityIds: ['E-GENEVA'], period: 'month' }, AS, riley); expect(row(tb, 'Total').cells[1]).toBe(row(tb, 'Total').cells[2]);
    const ap = runReport(s, { type: 'ap_aging', entityIds: [], period: 'month' }, AS, riley), cf = runReport(s, rep('Portfolio cash forecast'), AS, riley), q = runReport(s, { type: 'income_statement', entityIds: ['E-GENEVA'], period: 'quarter' }, AS, riley);
    expect(row(ap, 'Total').cells[2]).toBe(apAging(s, all(), AS).reduce((x, b) => x + b.amount, 0)); expect(cf.columns.length).toBe(14); expect(row(cf, 'Ending cash').cells[12]).toBe(portfolioCashForecast(s, all(), AS).ending[11]); expect(q.subtitle).toContain('2026-09-01 to 2026-11-30');
    postEntry(s, riley, { entityId: 'E-GENEVA', date: AS, memo: 'Late repair invoice', lines: [{ accountNumber: '6100', debit: usd(500) }, { accountNumber: '1000', credit: usd(500) }] });                                                                           // the books change; the saved report follows
    expect(row(runReport(s, rep('Consolidated balance sheet'), AS, riley), 'Total assets').cells[1]).toBe(balanceSheet(s, all(), AS).totalAssets);
  });
  it('saving, removing and packaging follow the rules', () => {
    const a = U('U-AVERY'), r = U('U-RILEY'), m = U('U-MORGAN'), def = { name: 'Freedom receivables', type: 'ar_aging' as const, entityIds: ['E-FREEDOM'], period: 'month' as const };
    expect(s.savedReports.length).toBe(6); expect(s.reportPackages[0]).toMatchObject({ name: 'Month-end package', status: 'active' }); expect(s.reportPackages[0].reportIds.length).toBe(6);
    expect(code(() => saveReport(s, a, { ...def, name: ' ' }))).toBe('name_required'); expect(code(() => saveReport(s, a, { ...def, type: 'tax_return' as never }))).toBe('bad_input'); expect(code(() => saveReport(s, a, { ...def, entityIds: ['E-FREEDOM', 'E-FREEDOM'] }))).toBe('bad_input');
    expect(code(() => saveReport(s, U('U-TAYLOR'), { ...def, entityIds: ['E-PAYSON'] }))).toBe('forbidden_entity'); expect(code(() => saveReport(s, a, { ...def, name: 'portfolio analytics' }))).toBe('duplicate_name');
    const mineM = saveReport(s, m, { ...def, name: 'Morgan trial balance', type: 'trial_balance' }), fr = saveReport(s, a, def);
    expect(code(() => removeReport(s, a, { reportId: mineM.id }))).toBe('forbidden_role'); removeReport(s, m, { reportId: mineM.id }); expect(code(() => removeReport(s, r, { reportId: mineM.id }))).toBe('not_active');
    expect(code(() => removeReport(s, r, { reportId: s.savedReports[0].id }))).toBe('in_use');
    expect(code(() => savePackage(s, m, { name: 'x', reportIds: [fr.id] }))).toBe('forbidden_role'); expect(code(() => savePackage(s, a, { name: 'x', reportIds: [] }))).toBe('no_reports'); expect(code(() => savePackage(s, a, { name: 'x', reportIds: [mineM.id] }))).toBe('unknown_report');
    expect(code(() => savePackage(s, a, { name: 'month-end package', reportIds: [fr.id] }))).toBe('duplicate_name');
    const p = savePackage(s, a, { name: 'Lender package', reportIds: [fr.id, s.savedReports[2].id] }); savePackage(s, a, { packageId: p.id, name: 'Lender package', reportIds: [s.savedReports[2].id] }); expect(p.reportIds).toEqual([s.savedReports[2].id]); removeReport(s, a, { reportId: fr.id });
    removePackage(s, a, { packageId: p.id }); expect(code(() => removePackage(s, a, { packageId: p.id }))).toBe('not_active'); expect(code(() => recordPackage(s, a, { packageId: p.id, asOf: AS }))).toBe('not_active');
    expect(code(() => runCommand(s, a, 'report.save', { ...def, name: 'y', shared: true }))).toBe('bad_input');
  });
  it('a produced package is recorded with a fingerprint that changes when the figures do', () => {
    const r = U('U-RILEY'), p = s.reportPackages[0], tables = runPackage(s, p, AS, r).map((x) => x.table), journal = JSON.stringify(s.journal);
    expect(tables.map((t) => t.title)).toEqual(['Income statement', 'Operating budget vs actual', 'Rent roll', 'Balance sheet', 'Cash forecast, twelve months', 'Portfolio analytics']);
    expect(code(() => recordPackage(s, U('U-MORGAN'), { packageId: p.id, asOf: AS }))).toBe('forbidden_role'); expect(code(() => recordPackage(s, r, { packageId: p.id, asOf: 'yesterday' }))).toBe('bad_date');
    const run = recordPackage(s, r, { packageId: p.id, asOf: AS, note: 'December close' }); expect(run).toMatchObject({ reportCount: 6, producedBy: 'U-RILEY', asOf: AS, note: 'December close' }); expect(run.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(run.fingerprint).toBe(fingerprint(tables)); expect(fingerprint(runPackage(s, p, AS, r).map((x) => x.table))).toBe(run.fingerprint); expect(JSON.stringify(s.journal)).toBe(journal);
    expect(fingerprint(runPackage(s, p, AS, U('U-TAYLOR')).map((x) => x.table))).not.toBe(run.fingerprint);                    // a narrower view is a different package
    postEntry(s, r, { entityId: 'E-GENEVA', date: AS, memo: 'Late repair invoice', lines: [{ accountNumber: '6100', debit: usd(500) }, { accountNumber: '1000', credit: usd(500) }] }); expect(fingerprint(runPackage(s, p, AS, r).map((x) => x.table))).not.toBe(run.fingerprint); expect(s.packageRuns.length).toBe(1);
  });
});

describe('investor equity through the server and database', () => {
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  const AUTH = { avery: '00000000-0000-4000-8000-0000000000d1', riley: '00000000-0000-4000-8000-0000000000d2', jordan: '00000000-0000-4000-8000-0000000000d3' };
  let pg: PGlite, db: Db, ORG: string;
  const run = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    ORG = await loadDemoOrganization(db);
    await linkAuthUser(db, ORG, 'U-AVERY', AUTH.avery); await linkAuthUser(db, ORG, 'U-RILEY', AUTH.riley); await linkAuthUser(db, ORG, 'U-JORDAN', AUTH.jordan);
  }, 300000);
  it('a call is received in full and a distribution approved and paid, as commands, and reads back the same', async () => {
    let st = await readState(db, ORG); const c = call1(st), d = dist1(st);
    expect(st.investors.length).toBe(3); expect(entityStakes(st, DEP)).toMatchObject({ committed: usd(8000000), unassignedCapital: 0 });
    expect((await run('avery', 'capitalCall.receive', { callId: c.id, investorId: inv('Aspen', st), amount: usd(250001), date: '2026-12-29', bankAccountId: 'BANK-DEP' })).ok).toBe(false);
    for (const [who, amt] of [['Aspen', 250000], ['Harmon', 150000], ['Sponsor', 100000]] as const) expect((await run('avery', 'capitalCall.receive', { callId: c.id, investorId: inv(who, st), amount: usd(amt), date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: 'wire' })).ok).toBe(true);
    expect((await run('riley', 'distribution.decide', { distributionId: d.id, approve: true })).ok).toBe(false);
    expect((await run('jordan', 'distribution.decide', { distributionId: d.id, approve: true })).ok).toBe(true);
    expect((await run('riley', 'distribution.pay', { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' })).ok).toBe(true);
    st = await readState(db, ORG);
    expect(call1(st)).toMatchObject({ status: 'closed' }); expect(call1(st).lines.map((l) => l.received)).toEqual([usd(250000), usd(150000), usd(100000)]); expect(st.capitalReceipts.length).toBe(3);
    expect(dist1(st)).toMatchObject({ status: 'paid', payDate: '2026-12-30' });
    for (const t of equityTieOut(st, st.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0);
    expect(capitalAccounts(st, DEP).reduce((a, x) => a + x.contributions, 0)).toBe(usd(500000));
  });
  it('a loan payment and a covenant test run as commands and the database guards them', async () => {
    expect((await run('riley', 'loan.recordPayment', { loanId: 'LOAN-GENEVA', dueDate: '2027-02-01', date: '2027-02-01', bankAccountId: 'BANK-GENEVA' })).ok).toBe(false);          // out of order
    expect((await run('avery', 'loan.recordPayment', { loanId: 'LOAN-GENEVA', dueDate: '2027-01-01', date: '2027-01-01', bankAccountId: 'BANK-GENEVA' })).ok).toBe(true);
    let st = await readState(db, ORG); const p = st.loanPayments[0];
    expect(p).toMatchObject({ dueDate: '2027-01-01', interest: usd(92057.55), principal: usd(19967.45) }); expect(st.loans.find((l) => l.id === 'LOAN-GENEVA')).toMatchObject({ amortMonths: 360, scheduleStart: '2027-01-01', scheduledPayment: usd(112025) });
    expect(loanSchedule(st, 'LOAN-GENEVA', '2027-01-15').difference).toBe(0);
    await expect(pg.query(`update loan_payments set principal = principal + 1, amount = amount + 1 where org_id = $1 and id = $2`, [ORG, p.id])).rejects.toThrow(/cannot be edited/);
    await expect(pg.query(`delete from loan_payments where org_id = $1 and id = $2`, [ORG, p.id])).rejects.toThrow(/cannot be deleted/);
    const liq = st.covenants.find((c) => c.loanId === 'LOAN-FREEDOM' && c.kind === 'liquidity_min')!;
    expect((await run('riley', 'covenant.test', { covenantId: liq.id, asOf: '2026-12-31' })).ok).toBe(false);
    expect((await run('riley', 'covenant.test', { covenantId: liq.id, asOf: '2026-12-31', note: 'Sponsor to fund the shortfall' })).ok).toBe(true);
    st = await readState(db, ORG); expect(st.covenantTests[0]).toMatchObject({ pass: false, note: 'Sponsor to fund the shortfall', threshold: usd(500000) });
    await expect(pg.query(`update covenant_tests set pass = true where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`update covenants set threshold = 1 where org_id = $1 and id = $2`, [ORG, liq.id])).rejects.toThrow(/cannot be edited/);
    expect((await run('riley', 'loan.voidPayment', { paymentId: p.id, date: '2027-01-02', reason: 'Wrong account' })).ok).toBe(true);
    st = await readState(db, ORG); expect(st.loanPayments[0]).toMatchObject({ voidReason: 'Wrong account' }); expect(loanSchedule(st, 'LOAN-GENEVA', '2027-01-15').next?.due).toBe('2027-01-01');
  });
  it('leases load, a month is billed and a reconciliation approved as commands, and the database guards them', async () => {
    let st = await readState(db, ORG); expect(st.leases.length).toBe(5); expect(st.camReconciliations[0]).toMatchObject({ status: 'draft', pool: usd(233700), accounts: ['6000', '6100', '6200', '6300', '6400'] });
    expect((await run('avery', 'lease.billMonth', { propertyId: 'PROP-FREEDOM', period: '2027-01' })).ok).toBe(true);
    expect((await run('avery', 'lease.billMonth', { propertyId: 'PROP-FREEDOM', period: '2027-01' })).ok).toBe(false);
    expect((await run('avery', 'cam.approve', { reconciliationId: st.camReconciliations[0].id, date: '2026-12-31' })).ok).toBe(false);
    expect((await run('riley', 'cam.approve', { reconciliationId: st.camReconciliations[0].id, date: '2026-12-31' })).ok).toBe(true);
    st = await readState(db, ORG);
    expect(st.leaseBillings.map((b) => [b.period, b.baseRent + b.cam])).toEqual([['2027-01', usd(32400)], ['2027-01', usd(40100)]]);
    expect(st.camReconciliations[0]).toMatchObject({ status: 'approved', approvedBy: 'U-RILEY' }); expect(st.camReconciliations[0].lines.map((l) => l.creditRemaining)).toEqual([0, 0, usd(8737.89)]);
    await expect(pg.query(`update leases set base_rent = base_rent + 1 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be edited/);
    await expect(pg.query(`update lease_billings set cam = 0 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`update cam_reconciliations set pool = 1 where org_id = $1 and id = $2`, [ORG, st.camReconciliations[0].id])).rejects.toThrow(/approved and cannot be changed/);
    await expect(pg.query(`insert into lease_billings (org_id, id, lease_id, entity_id, period, invoice_id, base_rent, cam, credit_applied, billed_by) select org_id, 'LBL-X', lease_id, entity_id, period, invoice_id, base_rent, cam, 0, billed_by from lease_billings where org_id = $1 limit 1`, [ORG])).rejects.toThrow();
  });
  it('the database refuses changes that the engine would never make', async () => {
    const st = await readState(db, ORG), c = call1(st), d = dist1(st);
    await expect(pg.query(`update capital_receipts set amount = amount + 1 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`update capital_call_lines set received = received - 1 where org_id = $1 and call_id = $2 and position = 0`, [ORG, c.id])).rejects.toThrow();
    await expect(pg.query(`update distributions set total = total + 1 where org_id = $1 and id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from distributions where org_id = $1 and id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update distribution_lines set amount = amount + 1 where org_id = $1 and distribution_id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update equity_commitments set ownership_bps = 9000 where org_id = $1 and investor_id = $2`, [ORG, inv('Aspen', st)])).rejects.toThrow(/more than 100/);
    await expect(pg.query(`update capital_calls set issued_by = created_by where org_id = $1 and id = $2`, [ORG, c.id])).rejects.toThrow();
  });
  it('a waterfall distribution is divided, stored with its tiers, and guarded by the database', async () => {
    let st = await readState(db, ORG); const sponsor = inv('Sponsor', st);
    expect(st.waterfallTerms[0]).toMatchObject({ entityId: DEP, active: true, prefRateBps: 800, startDate: '2026-07-01', catchUpBps: 0, promoteBps: 2000, sponsorInvestorId: sponsor });
    expect(dist1(st)).toMatchObject({ kind: 'waterfall', tierPref: usd(120000), tierCapital: 0, tierCatchUp: 0, tierResidual: 0 }); expect(dist1(st).lines[0]).toMatchObject({ amount: usd(60000), pref: usd(60000), capital: 0, catchUp: 0, promote: 0, byOwnership: 0 });
    expect((await run('riley', 'waterfall.setTerms', { entityId: DEP, active: true, prefRateBps: 900, startDate: '2026-07-01', catchUpBps: 0, promoteBps: 2000, sponsorInvestorId: sponsor })).ok).toBe(false);       // in use
    expect((await run('riley', 'distribution.propose', { entityId: DEP, date: '2026-12-31', kind: 'profit', total: usd(1000), memo: 'x' })).ok).toBe(false);
    expect((await run('riley', 'distribution.propose', { entityId: DEP, date: '2026-12-31', kind: 'waterfall', total: usd(200000), memo: 'Year-end distribution' })).ok).toBe(true);
    expect((await run('riley', 'distribution.propose', { entityId: DEP, date: '2026-12-31', kind: 'waterfall', total: usd(1000), memo: 'x' })).ok).toBe(false);         // one open at a time
    st = await readState(db, ORG); const d = st.distributions.find((x) => x.entityId === DEP && x.number === 2)!, pos = waterfallPositions(st, DEP, '2026-12-31');
    expect(d.tierPref).toBe(pos.prefUnpaid); expect(d.tierPref! + d.tierCapital!).toBe(usd(200000)); expect(d.tierCapital).toBeGreaterThan(0); expect(waterfallStale(st, d)).toBe(false);
    expect(d.lines.reduce((a, l) => a + l.pref! + l.capital! + l.catchUp! + l.promote! + l.byOwnership!, 0)).toBe(usd(200000));
    await expect(pg.query(`update distributions set tier_pref = tier_pref - 1, tier_capital = tier_capital + 1 where org_id = $1 and id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update waterfall_terms set pref_rate_bps = 900 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from waterfall_terms where org_id = $1`, [ORG])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update distribution_lines set pref = pref + 1 where org_id = $1 and distribution_id = $2`, [ORG, d.id])).rejects.toThrow();
    expect((await run('jordan', 'distribution.decide', { distributionId: d.id, approve: true })).ok).toBe(true);
    expect((await run('riley', 'distribution.pay', { distributionId: d.id, date: '2026-12-31', bankAccountId: 'BANK-DEP' })).ok).toBe(true);
    st = await readState(db, ORG); expect(waterfallPositions(st, DEP, '2026-12-31')).toMatchObject({ prefUnpaid: 0, unreturned: usd(5635000) - d.tierCapital! });
    for (const t of equityTieOut(st, st.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0);
  });
  it('an operating budget is saved, approved and guarded by the database', async () => {
    let st = await readState(db, ORG); expect(approvedBudget(st, 'E-GENEVA', 2026)!.lines.find((l) => l.accountNumber === '6100')!.months).toEqual([0, 0, 0, 0, 0, 0, ...Array<number>(6).fill(usd(3000))]); expect(draftBudget(st, 'E-GENEVA', 2027)!.lines.length).toBe(8);
    const lines = [{ accountNumber: '4000', months: Array<number>(12).fill(usd(61500)) }, { accountNumber: '6000', months: Array<number>(12).fill(usd(10100)) }];
    expect((await run('jordan', 'opBudget.save', { entityId: 'E-FREEDOM', year: 2027, lines })).ok).toBe(false);
    expect((await run('avery', 'opBudget.save', { entityId: 'E-FREEDOM', year: 2027, lines: [{ accountNumber: '1000', months: lines[0].months }] })).ok).toBe(false);
    expect((await run('avery', 'opBudget.save', { entityId: 'E-FREEDOM', year: 2027, lines })).ok).toBe(true);
    expect((await run('avery', 'opBudget.save', { entityId: 'E-FREEDOM', year: 2027, lines: [...lines, { accountNumber: '6200', months: Array<number>(12).fill(usd(6830)) }], note: 'With taxes' })).ok).toBe(true);
    st = await readState(db, ORG); const b = draftBudget(st, 'E-FREEDOM', 2027)!; expect(b.lines.map((l) => l.accountNumber)).toEqual(['4000', '6000', '6200']); expect(b.note).toBe('With taxes'); expect(st.operatingBudgets.filter((x) => x.entityId === 'E-FREEDOM').length).toBe(1);
    expect((await run('avery', 'opBudget.approve', { budgetId: b.id })).ok).toBe(false); expect((await run('riley', 'opBudget.approve', { budgetId: b.id })).ok).toBe(true);
    await expect(pg.query(`update operating_budget_lines set months = '[1,1,1,1,1,1,1,1,1,1,1,1]' where org_id = $1 and budget_id = $2`, [ORG, b.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update operating_budgets set status = 'draft', approved_by = null, approved_at = null where org_id = $1 and id = $2`, [ORG, b.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from operating_budgets where org_id = $1 and id = $2`, [ORG, b.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update operating_budgets set approved_by = prepared_by where org_id = $1 and id = $2`, [ORG, b.id])).rejects.toThrow();
    expect((await run('avery', 'opBudget.note', { entityId: 'E-GENEVA', period: '2026-12', accountNumber: '6100', note: 'Dock door repairs' })).ok).toBe(true);
    st = await readState(db, ORG); expect(approvedBudget(st, 'E-FREEDOM', 2027)).toMatchObject({ approvedBy: 'U-RILEY', version: 1 }); expect(budgetVsActual(st, 'E-GENEVA', 2026, 12)).toMatchObject({ flagged: 1, explained: 1 });
    await expect(pg.query(`delete from variance_notes where org_id = $1`, [ORG])).rejects.toThrow(/cannot be deleted/);
  });
  it('planned cash items and minimums are saved as commands and guarded by the database', async () => {
    let st = await readState(db, ORG); expect(st.cashMinimums.length).toBe(3); expect(st.cashPlanItems[0]).toMatchObject({ entityId: 'E-GENEVA', direction: 'out', amount: usd(185000), status: 'active' });
    expect((await run('avery', 'cashPlan.addItem', { entityId: 'E-FREEDOM', date: '2027-08-15', direction: 'in', amount: usd(6000000), description: 'Refinance proceeds (assumed)' })).ok).toBe(true);
    expect((await run('avery', 'cashPlan.setMinimum', { entityId: 'E-FREEDOM', minimum: usd(400000) })).ok).toBe(false); expect((await run('riley', 'cashPlan.setMinimum', { entityId: 'E-FREEDOM', minimum: usd(400000) })).ok).toBe(true);
    st = await readState(db, ORG); const item = st.cashPlanItems.find((x) => x.entityId === 'E-FREEDOM')!; expect(st.cashMinimums.find((m) => m.entityId === 'E-FREEDOM')!.minimum).toBe(usd(400000)); expect(st.cashMinimums.length).toBe(3);
    expect(entityCashForecast(st, 'E-FREEDOM', '2026-12-31').lines.find((l) => l.key === 'plan_in')!.total).toBe(usd(6000000));
    await expect(pg.query(`update cash_plan_items set amount = 1 where org_id = $1 and id = $2`, [ORG, item.id])).rejects.toThrow(/cannot be edited/);
    await expect(pg.query(`delete from cash_plan_items where org_id = $1 and id = $2`, [ORG, item.id])).rejects.toThrow(/cannot be deleted/);
    expect((await run('riley', 'cashPlan.removeItem', { itemId: item.id })).ok).toBe(true); expect((await run('riley', 'cashPlan.removeItem', { itemId: item.id })).ok).toBe(false);
    st = await readState(db, ORG); expect(st.cashPlanItems.find((x) => x.id === item.id)).toMatchObject({ status: 'removed', removedBy: 'U-RILEY' });
    await expect(pg.query(`update cash_plan_items set status = 'active', removed_by = null, removed_at = null where org_id = $1 and id = $2`, [ORG, item.id])).rejects.toThrow(/cannot be changed/);
  });
  it('a transfer between entities is approved, posted in three entities, voided, and guarded by the database', async () => {
    let st = await readState(db, ORG); const v = st.entityTransfers.find((t) => t.entityId === 'E-VG')!; expect(v).toMatchObject({ status: 'requested', total: usd(1000000) }); expect(v.lines.length).toBe(2);
    const before = unrestrictedCash(st, 'E-VG');
    expect((await run('avery', 'transfer.decide', { transferId: v.id, approve: true })).ok).toBe(false); { const res = await run('riley', 'transfer.decide', { transferId: v.id, approve: true }); expect(JSON.stringify(res)).toContain('"ok":true'); }
    st = await readState(db, ORG); const p = st.entityTransfers.find((t) => t.id === v.id)!; expect(p).toMatchObject({ status: 'posted', postDate: '2027-01-15', decidedBy: 'U-RILEY' }); expect(p.jeIds!.length).toBe(3); expect(unrestrictedCash(st, 'E-VG') - before).toBe(usd(1000000));
    for (const t of transferTieOut(st, st.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0); expect(balanceSheet(st, st.entities.map((e) => e.id)).difference).toBe(0);
    await expect(pg.query(`update entity_transfers set total = total + 1 where org_id = $1 and id = $2`, [ORG, v.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update entity_transfers set je_ids = '["x"]' where org_id = $1 and id = $2`, [ORG, v.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from entity_transfers where org_id = $1 and id = $2`, [ORG, v.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update entity_transfer_lines set amount = amount + 1 where org_id = $1 and transfer_id = $2`, [ORG, v.id])).rejects.toThrow(/cannot be changed/);
    expect((await run('riley', 'transfer.void', { transferId: v.id, date: '2027-01-16', reason: 'Draw delayed' })).ok).toBe(true);
    st = await readState(db, ORG); expect(st.entityTransfers.find((t) => t.id === v.id)).toMatchObject({ status: 'void', voidReason: 'Draw delayed' }); expect(st.entityTransfers.find((t) => t.id === v.id)!.voidJeIds!.length).toBe(3); expect(unrestrictedCash(st, 'E-VG')).toBe(before);
    expect((await run('avery', 'transfer.request', { entityId: 'E-DEP', kind: 'distribution', date: '2027-01-20', total: usd(1000), memo: 'x' })).ok).toBe(false);
  });
  it('saved reports, packages and production records are commands, guarded by the database', async () => {
    let st = await readState(db, ORG); expect(st.savedReports.length).toBe(6); expect(st.savedReports[2]).toMatchObject({ type: 'rent_roll', entityIds: ['E-GENEVA', 'E-FREEDOM'], period: 'month', status: 'active' }); expect(st.reportPackages[0].reportIds.length).toBe(6);
    expect((await run('avery', 'report.save', { name: 'Freedom receivables', type: 'ar_aging', entityIds: ['E-FREEDOM'], period: 'month' })).ok).toBe(true); expect((await run('avery', 'report.save', { name: 'freedom receivables', type: 'ar_aging', entityIds: [], period: 'month' })).ok).toBe(false);
    st = await readState(db, ORG); const fr = st.savedReports.find((r) => r.name === 'Freedom receivables')!;
    expect((await run('avery', 'package.save', { name: 'Lender package', reportIds: [fr.id, st.savedReports[2].id] })).ok).toBe(true); expect((await run('avery', 'report.remove', { reportId: fr.id })).ok).toBe(false);
    st = await readState(db, ORG); const pk = st.reportPackages.find((p) => p.name === 'Lender package')!; expect(pk.reportIds).toEqual([fr.id, st.savedReports[2].id]);
    expect((await run('riley', 'package.record', { packageId: pk.id, asOf: '2026-12-31', note: 'For the lender' })).ok).toBe(true);
    st = await readState(db, ORG); const runRow = st.packageRuns[0]; expect(runRow).toMatchObject({ packageId: pk.id, reportCount: 2, producedBy: 'U-RILEY', asOf: '2026-12-31' });
    expect(runRow.fingerprint).toBe(fingerprint(runPackage(st, pk, '2026-12-31', st.users.find((u) => u.id === 'U-RILEY')!).map((x) => x.table)));
    await expect(pg.query(`update package_runs set note = 'x' where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed/); await expect(pg.query(`delete from package_runs where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update saved_reports set period = 'ytd' where org_id = $1 and id = $2`, [ORG, fr.id])).rejects.toThrow(/cannot be edited/); await expect(pg.query(`delete from saved_reports where org_id = $1 and id = $2`, [ORG, fr.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update report_packages set report_ids = '["nope"]' where org_id = $1 and id = $2`, [ORG, pk.id])).rejects.toThrow(/not saved/);
    expect((await run('avery', 'package.save', { packageId: pk.id, name: 'Lender package', reportIds: [st.savedReports[2].id] })).ok).toBe(true); expect((await run('avery', 'report.remove', { reportId: fr.id })).ok).toBe(true);
    expect((await run('avery', 'package.remove', { packageId: pk.id })).ok).toBe(true); st = await readState(db, ORG); expect(st.reportPackages.find((p) => p.id === pk.id)!.status).toBe('removed'); expect(st.packageRuns.length).toBe(1);
  });
});
