// Project cash forecast: cost still to come by month, how it is expected to be funded, and whether the interest reserve
// lasts. Everything here is a projection for planning. Nothing posts to the general ledger, and nothing changes the
// budget or commitments. It is not a lender's calculation; a lender's own in-balance test may differ.
import { assertAccess, assertRole, audit, fail, must, nextId, today } from './core';
import { openBalance } from './ap';
import { loanPosition } from './draws';
import { interestDue, interestFor, interestPreview, isPeriod, monthsBetween, nextPeriod, periodEnd, reserveInterest } from './interest';
import { periodOf } from './ledger';
import { allocate, fmt, type Cents } from './money';
import { budgetReport } from './projects';
import { retainagePosition } from './retainage';
import type { CostCode, CostSpread, ID, Loan, Project, State, User } from './types';

export const thisPeriod = (): string => periodOf(today());
const project = (s: State, id: ID): Project => must(s.projects.find((p) => p.id === id), 'Project');
const range = (from: string, to: string): string[] => { const out: string[] = []; for (let p = from; p <= to && out.length < 240; p = nextPeriod(p)) out.push(p); return out; };
/** The last month of the forecast when nobody has said otherwise: the project's target completion, never earlier than now. */
export const defaultEnd = (p: Project, now: string): string => { const t = p.targetCompletion.slice(0, 7); return t > now ? t : now; };

// ---------------------------------------------------------------- 1. Monthly cost to complete
export interface SpreadView {
  costCode: CostCode; toComplete: Cents; /** saved by a person, or the even default when nothing is saved */ saved?: CostSpread; mode: 'even' | 'manual' | 'default';
  startPeriod: string; endPeriod: string; months: Map<string, Cents>; spreadTotal: Cents;
  /** toComplete − spreadTotal. Not zero only when the forecast moved after the spread was saved. */ difference: Cents;
  /** the saved spread no longer matches: the forecast changed, or it still has amounts in months that are now past */ stale: boolean; staleReason?: string;
}
export function spreadView(s: State, projectId: ID, costCodeId: ID, now = thisPeriod()): SpreadView {
  const p = project(s, projectId), r = budgetReport(s, projectId).rows.find((x) => x.costCode.id === costCodeId);
  const costCode = r?.costCode ?? must(s.costCodes.find((c) => c.id === costCodeId), 'Cost code'), toComplete = r?.toComplete ?? 0;
  const saved = s.costSpreads.find((x) => x.projectId === projectId && x.costCodeId === costCodeId && x.mode !== 'default');
  if (!saved) {   // no one has chosen: spread evenly from this month to target completion, always on today's forecast
    const end = defaultEnd(p, now), periods = range(now, end), parts = allocate(toComplete, periods.map(() => 1));
    return { costCode, toComplete, mode: 'default', startPeriod: now, endPeriod: end, months: new Map(periods.map((m, i) => [m, parts[i]])), spreadTotal: toComplete, difference: 0, stale: false };
  }
  const months = new Map(saved.months.map((m) => [m.period, m.amount])), spreadTotal = saved.months.reduce((a, m) => a + m.amount, 0);
  const past = saved.months.filter((m) => m.period < now && m.amount > 0).reduce((a, m) => a + m.amount, 0), difference = toComplete - spreadTotal;
  const staleReason = difference !== 0 ? `Cost to complete is now ${fmt(toComplete)}, but these months were built for ${fmt(saved.basis)}` : past > 0 ? `${fmt(past)} is still spread over months that have passed` : undefined;
  return { costCode, toComplete, saved, mode: saved.mode as 'even' | 'manual', startPeriod: saved.startPeriod, endPeriod: saved.endPeriod, months, spreadTotal, difference, stale: !!staleReason, staleReason };
}
export interface SpreadInput { projectId: ID; costCodeId: ID; mode: 'even' | 'manual'; startPeriod: string; endPeriod: string; months?: { period: string; amount: Cents }[] }
/**
 * Saves how a cost code's cost to complete falls across months. The months must add up to the cost to complete exactly.
 * The amounts are stored as entered: if the forecast later changes they are flagged, never rescaled.
 */
export function saveSpread(s: State, actor: User, input: SpreadInput, now = thisPeriod()): CostSpread {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'spread the cost forecast', 'pm', 'controller', 'executive');
  const r = budgetReport(s, p.id).rows.find((x) => x.costCode.id === input.costCodeId), code = must(s.costCodes.find((c) => c.id === input.costCodeId), 'Cost code'), toComplete = r?.toComplete ?? 0;
  if (toComplete <= 0) fail('nothing_to_spread', `${code.code} ${code.name} has no cost still to come`);
  if (!isPeriod(input.startPeriod) || !isPeriod(input.endPeriod) || input.endPeriod < input.startPeriod) fail('bad_period', 'Start and end must be months (YYYY-MM), with the end on or after the start');
  if (input.startPeriod < now) fail('past_month', `Forecast months cannot start before the current month (${now})`);
  if (monthsBetween(input.startPeriod, input.endPeriod) > 119) fail('bad_period', 'A spread can cover at most ten years');
  const periods = range(input.startPeriod, input.endPeriod);
  let months: { period: string; amount: Cents }[];
  if (input.mode === 'even') { const parts = allocate(toComplete, periods.map(() => 1)); months = periods.map((period, i) => ({ period, amount: parts[i] })); }
  else if (input.mode === 'manual') {
    const given = new Map<string, Cents>();
    for (const m of input.months ?? []) {
      if (!isPeriod(m.period) || m.period < input.startPeriod || m.period > input.endPeriod) fail('bad_period', `${m.period} is outside ${input.startPeriod} to ${input.endPeriod}`);
      if (!Number.isSafeInteger(m.amount) || m.amount < 0) fail('bad_amount', 'Monthly amounts must be zero or more');
      if (given.has(m.period)) fail('duplicate_month', `${m.period} is listed twice`);
      given.set(m.period, m.amount);
    }
    months = periods.map((period) => ({ period, amount: given.get(period) ?? 0 }));
    const sum = months.reduce((a, m) => a + m.amount, 0);
    if (sum !== toComplete) fail('not_equal_to_complete', `The months add up to ${fmt(sum)} but cost to complete for ${code.code} ${code.name} is ${fmt(toComplete)} (difference ${fmt(toComplete - sum)})`);
  } else fail('bad_input', 'Mode is even or manual');
  let sp = s.costSpreads.find((x) => x.projectId === p.id && x.costCodeId === code.id);
  if (!sp) s.costSpreads.push((sp = { id: nextId(s, 'SPR'), projectId: p.id, entityId: p.entityId, costCodeId: code.id, mode: input.mode, startPeriod: input.startPeriod, endPeriod: input.endPeriod, months: [], basis: 0, updatedBy: actor.id, updatedAt: '' }));
  sp.mode = input.mode; sp.startPeriod = input.startPeriod; sp.endPeriod = input.endPeriod; sp.months = months!; sp.basis = toComplete; sp.updatedBy = actor.id; sp.updatedAt = new Date().toISOString();
  audit(s, actor.id, 'forecast.spread', `${p.name} ${code.code}: ${fmt(toComplete)} spread ${input.mode === 'even' ? 'evenly' : 'by hand'} over ${input.startPeriod} to ${input.endPeriod}`, { entityId: p.entityId, ref: sp.id });
  return sp;
}
export function clearSpread(s: State, actor: User, input: { projectId: ID; costCodeId: ID }): void {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'spread the cost forecast', 'pm', 'controller', 'executive');
  const sp = s.costSpreads.find((x) => x.projectId === p.id && x.costCodeId === input.costCodeId && x.mode !== 'default');
  if (!sp) return fail('no_spread', 'This cost code is already on the default even spread');
  // The record is kept and emptied rather than deleted, so the change is visible in every copy of the data.
  sp.mode = 'default'; sp.months = []; sp.basis = 0; sp.updatedBy = actor.id; sp.updatedAt = new Date().toISOString();
  audit(s, actor.id, 'forecast.spread_clear', `${p.name} ${input.costCodeId} returned to the default even spread`, { entityId: p.entityId, ref: sp.id });
}
export interface MonthlyCost {
  project: Project; now: string; periods: string[]; /** months before `now`, from the ledger */ pastPeriods: string[]; futurePeriods: string[];
  rows: (SpreadView & { incurred: Map<string, Cents>; incurredTotal: Cents })[];
  incurredByMonth: Map<string, Cents>; forecastByMonth: Map<string, Cents>; toComplete: Cents; spreadTotal: Cents; /** cost to complete not placed in any month because a saved spread is out of date */ unspread: Cents; staleCount: number;
}
export function monthlyCost(s: State, projectId: ID, now = thisPeriod()): MonthlyCost {
  const p = project(s, projectId), rep = budgetReport(s, projectId);
  const incurred = new Map<ID, Map<string, Cents>>();
  for (const je of s.journal) for (const l of je.lines) if (l.projectId === projectId && l.costCodeId) {   // the same lines the cost report reads
    const m = incurred.get(l.costCodeId) ?? new Map<string, Cents>(), per = periodOf(je.date); m.set(per, (m.get(per) ?? 0) + l.debit - l.credit); incurred.set(l.costCodeId, m);
  }
  const rows = rep.rows.map((r) => { const v = spreadView(s, projectId, r.costCode.id, now), inc = incurred.get(r.costCode.id) ?? new Map<string, Cents>(); return { ...v, incurred: inc, incurredTotal: [...inc.values()].reduce((a, x) => a + x, 0) }; });
  const allInc = rows.flatMap((r) => [...r.incurred.keys()]).sort(), first = allInc[0] && allInc[0] < now ? allInc[0] : now;
  const last = rows.reduce((a, r) => [...r.months.keys()].reduce((b, m) => (m > b ? m : b), a), defaultEnd(p, now));
  const periods = range(first, last), incurredByMonth = new Map<string, Cents>(), forecastByMonth = new Map<string, Cents>();
  for (const r of rows) { for (const [m, a] of r.incurred) incurredByMonth.set(m, (incurredByMonth.get(m) ?? 0) + a); for (const [m, a] of r.months) if (m >= now) forecastByMonth.set(m, (forecastByMonth.get(m) ?? 0) + a); }
  const toComplete = rows.reduce((a, r) => a + r.toComplete, 0), spreadTotal = [...forecastByMonth.values()].reduce((a, x) => a + x, 0);
  return { project: p, now, periods, pastPeriods: periods.filter((m) => m < now), futurePeriods: periods.filter((m) => m >= now), rows, incurredByMonth, forecastByMonth, toComplete, spreadTotal, unspread: toComplete - spreadTotal, staleCount: rows.filter((r) => r.stale).length };
}

// ---------------------------------------------------------------- 2 and 3. Projected funding and the interest reserve
export function setFundingRule(s: State, actor: User, input: { loanId: ID; rule: 'equity_first' | 'loan_share'; shareBps?: number }): Loan {
  const loan = must(s.loans.find((l) => l.id === input.loanId), 'Loan');
  assertAccess(actor, loan.entityId); assertRole(actor, 'set the funding rule', 'controller', 'executive');
  if (input.rule !== 'equity_first' && input.rule !== 'loan_share') fail('bad_input', 'The rule is equity first, or a fixed loan share');
  if (input.rule === 'loan_share' && !(Number.isSafeInteger(input.shareBps) && input.shareBps! > 0 && input.shareBps! <= 10000)) fail('bad_input', 'The loan share must be between 0.01% and 100%');
  loan.fundingRule = input.rule; if (input.rule === 'loan_share') loan.loanShareBps = input.shareBps; else delete loan.loanShareBps;
  audit(s, actor.id, 'loan.funding_rule', `${loan.collateral}: ${input.rule === 'equity_first' ? 'equity first, then loan' : `loan funds ${input.shareBps! / 100}% of each month`}`, { entityId: loan.entityId, ref: loan.id });
  return loan;
}
/** Projection inputs only: how long after cost is incurred it is paid, and commitment the lender is expected to hold back. */
export function setPaymentLag(s: State, actor: User, input: { projectId: ID; months: number }): Project {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'set the payment lag', 'pm', 'controller', 'executive');
  if (!Number.isInteger(input.months) || input.months < 0 || input.months > 3) fail('bad_input', 'The payment lag is 0, 1, 2 or 3 months');
  audit(s, actor.id, 'project.payment_lag', `${p.name}: forecast payment lag ${p.paymentLagMonths ?? 0} → ${input.months} month${input.months === 1 ? '' : 's'}`, { entityId: p.entityId, ref: p.id });
  p.paymentLagMonths = input.months;
  return p;
}
export function setForecastHoldback(s: State, actor: User, input: { loanId: ID; amount: Cents }): Loan {
  const loan = must(s.loans.find((l) => l.id === input.loanId), 'Loan');
  assertAccess(actor, loan.entityId); assertRole(actor, 'set the lender holdback', 'controller', 'executive');
  if (!Number.isSafeInteger(input.amount) || input.amount < 0 || input.amount > loan.commitment) fail('bad_amount', 'The holdback is between zero and the loan commitment');
  audit(s, actor.id, 'loan.forecast_holdback', `${loan.collateral}: forecast lender holdback ${fmt(loan.forecastHoldback ?? 0)} → ${fmt(input.amount)}`, { entityId: loan.entityId, ref: loan.id });
  loan.forecastHoldback = input.amount;
  return loan;
}
export function setCommittedEquity(s: State, actor: User, input: { projectId: ID; amount: Cents }): Project {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'set committed equity', 'controller', 'executive');
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) fail('bad_amount', 'Committed equity must be zero or more');
  audit(s, actor.id, 'project.committed_equity', `${p.name}: ${fmt(equityPosition(s, p.id).committed)} → ${fmt(input.amount)}`, { entityId: p.entityId, ref: p.id });
  p.committedEquity = input.amount;
  return p;
}
export interface EquityPosition { committed: Cents; /** true when no one has entered a figure and budget less loan commitment is assumed */ assumed: boolean; /** project cost paid to date that loan draws did not fund */ contributed: Cents; remaining: Cents }
export function equityPosition(s: State, projectId: ID): EquityPosition {
  const p = project(s, projectId), rep = budgetReport(s, projectId), loan = p.loanId ? loanPosition(s, p.loanId) : undefined;
  const committed = p.committedEquity ?? Math.max(0, rep.totals.revisedBudget - (loan?.commitment ?? 0));
  const drawn = loan ? loan.funded - reserveInterest(s, loan.loan.id) : 0, contributed = Math.max(0, rep.totals.paid - drawn);
  return { committed, assumed: p.committedEquity === undefined, contributed, remaining: Math.max(0, committed - contributed) };
}
export interface FundingMonth {
  period: string; /** forecast cost for the month, excluding financing cost codes (interest is projected separately) */ cost: Cents;
  /** approved bills not yet paid at the start of the forecast; assumed paid in the first month */ openingPayables: Cents;
  retainageWithheld: Cents; retainageReleased: Cents; /** openingPayables + cost − retainageWithheld + retainageReleased */ toFund: Cents;
  loan: Cents; equity: Cents; /** needed beyond remaining loan availability and committed equity */ gap: Cents;
  interest: Cents; interestToLoan: Cents; /** interest the loan cannot absorb, paid in cash from equity */ interestFromEquity: Cents; interestGap: Cents;
  loanBalance: Cents; availability: Cents; equityRemaining: Cents; cumulativeInterest: Cents;
}
export interface FundingForecast {
  project: Project; loan?: Loan; now: string; rule: 'equity_first' | 'loan_share'; loanShareBps?: number; equity: EquityPosition; openingBalance: Cents; /** commitment − balance − holdback */ openingAvailability: Cents;
  /** months between cost and payment used */ paymentLagMonths: number; /** lender holdback taken out of availability */ holdback: Cents; /** rate used for projected interest, after any what-if shift */ rateBps: number; rateShiftBps: number;
  months: FundingMonth[]; totals: { cost: Cents; openingPayables: Cents; retainageWithheld: Cents; retainageReleased: Cents; toFund: Cents; loan: Cents; equity: Cents; gap: Cents; interest: Cents; interestToLoan: Cents; interestFromEquity: Cents; interestGap: Cents };
  /** interest for past months that has not been posted yet; included in the first month */ unpostedInterest: Cents;
  reserve: { /** Financing Costs budget less what has been charged to it */ remainingBudget: Cents; projectedInterest: Cents; /** remainingBudget − projectedInterest */ surplus: Cents; /** first month in which cumulative projected interest passes the remaining budget */ runsOut?: string };
  /** cost to complete left out of the months because a saved spread is out of date */ unspread: Cents; notes: string[];
}
/**
 * Month by month from `now`: what must be paid, and how the funding rule splits it between loan and equity. Assumptions,
 * all stated on screen: costs are paid in the month they are forecast; approved unpaid bills are paid in the first month;
 * retainage is withheld at each contract's rate and all retainage is released in the final month; interest accrues on
 * the balance at the start of the month plus half a month on that month's loan funding, and is added to the loan.
 */
export function fundingForecast(s: State, projectId: ID, now = thisPeriod(), opts: { /** what-if only, never saved: added to the loan's rate for projected interest */ rateShiftBps?: number } = {}): FundingForecast {
  const p = project(s, projectId), rep = budgetReport(s, projectId), mc = monthlyCost(s, projectId, now), loan = p.loanId ? s.loans.find((l) => l.id === p.loanId) : undefined;
  const pos = loan ? loanPosition(s, loan.id) : undefined, equity = equityPosition(s, projectId), rule = loan?.fundingRule ?? 'equity_first';
  const lag = p.paymentLagMonths ?? 0, holdback = Math.min(loan?.forecastHoldback ?? 0, Math.max(0, pos ? pos.commitment - pos.funded : 0)), rateShiftBps = opts.rateShiftBps ?? 0, rateBps = Math.max(0, (loan?.rateBps ?? 0) + rateShiftBps);
  // Cost is paid `lag` months after the month it is forecast in, so the payment months run that much longer.
  const periods = [...mc.futurePeriods]; for (let i = 0; i < lag; i++) periods.push(nextPeriod(periods[periods.length - 1] ?? now));
  const isFin = (c: CostCode) => c.category === 'financing';
  // Retainage expected on forecast cost: each contract's rate on what is left to bill on that contract line.
  const contracts = s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft');
  const cost = new Map<string, Cents>(), withheld = new Map<string, Cents>();
  for (const r of mc.rows) {
    if (isFin(r.costCode)) continue;
    let leftToBill = 0, ret = 0;
    for (const c of contracts) {
      const sched = c.lines.filter((l) => l.costCodeId === r.costCode.id).reduce((a, l) => a + l.amount, 0) + s.changeOrders.filter((co) => co.contractId === c.id && co.costCodeId === r.costCode.id && co.status === 'approved').reduce((a, co) => a + co.amount, 0);
      const billed = s.bills.filter((b) => b.jeId).reduce((a, b) => a + b.lines.filter((l) => l.contractId === c.id && l.costCodeId === r.costCode.id).reduce((x, l) => x + l.amount, 0), 0);
      const left = Math.max(0, sched - billed); leftToBill += left; ret += Math.round((left * c.retainageBps) / 10000);
    }
    const future = [...r.months].filter(([m]) => m >= now), total = future.reduce((a, [, x]) => a + x, 0);
    const codeRet = leftToBill > 0 && total > 0 ? Math.round((ret * Math.min(total, leftToBill)) / leftToBill) : 0, parts = allocate(codeRet, future.map(([, x]) => x));
    future.forEach(([m0, x], i) => { const m = nextPeriod(m0, lag); cost.set(m, (cost.get(m) ?? 0) + x); withheld.set(m, (withheld.get(m) ?? 0) + parts[i]); });
  }
  const heldNow = contracts.reduce((a, c) => a + retainagePosition(s, c.id).held, 0);
  const openingPayables = s.bills.filter((b) => b.entityId === p.entityId && b.lines.some((l) => l.projectId === projectId) || (b.kind === 'retainage_release' && contracts.some((c) => c.id === s.retainageReleases.find((r) => r.id === b.releaseId)?.contractId))).reduce((a, b) => a + openBalance(b), 0);
  const unpostedInterest = loan ? interestDue(s, loan.id).filter((m) => m < now).reduce((a, m) => a + interestPreview(s, loan.id, m).amount, 0) : 0;
  let balance = pos?.funded ?? 0, avail = Math.max(0, pos ? pos.commitment - pos.funded - holdback : 0), eq = equity.remaining, cum = 0;
  const openingBalance = balance, openingAvailability = avail, months: FundingMonth[] = [], totalWithheld = [...withheld.values()].reduce((a, x) => a + x, 0);
  periods.forEach((period, i) => {
    const c = cost.get(period) ?? 0, w = withheld.get(period) ?? 0, pay = i === 0 ? openingPayables : 0, rel = i === periods.length - 1 ? heldNow + totalWithheld : 0, toFund = pay + c - w + rel;
    let ln = 0, e = 0;
    if (rule === 'loan_share') { ln = Math.min(avail, Math.round((toFund * (loan?.loanShareBps ?? 0)) / 10000)); e = Math.min(eq, toFund - ln); }
    else { e = Math.min(eq, toFund); ln = Math.min(avail, toFund - e); }
    const gap = toFund - ln - e; avail -= ln; eq -= e;
    const days = Number(periodEnd(period).slice(8));
    const interest = loan ? interestFor(balance, rateBps, days) + interestFor(ln, rateBps, Math.floor(days / 2)) + (i === 0 ? unpostedInterest : 0) : 0;
    const toLoan = Math.min(avail, interest), fromEq = Math.min(eq, interest - toLoan), iGap = interest - toLoan - fromEq;
    avail -= toLoan; eq -= fromEq; balance += ln + toLoan; cum += interest;
    months.push({ period, cost: c, openingPayables: pay, retainageWithheld: w, retainageReleased: rel, toFund, loan: ln, equity: e, gap, interest, interestToLoan: toLoan, interestFromEquity: fromEq, interestGap: iGap, loanBalance: balance, availability: avail, equityRemaining: eq, cumulativeInterest: cum });
  });
  const t = (k: keyof FundingMonth) => months.reduce((a, m) => a + (m[k] as number), 0);
  const remainingBudget = rep.rows.filter((r) => isFin(r.costCode)).reduce((a, r) => a + r.revisedBudget - r.actual, 0), projectedInterest = t('interest');
  const notes: string[] = [];
  if (mc.unspread !== 0) notes.push(`${fmt(mc.unspread)} of cost to complete is not in any month because ${mc.staleCount} saved spread${mc.staleCount === 1 ? ' is' : 's are'} out of date. Re-spread to include it.`);
  if (equity.assumed) notes.push('Committed equity has not been entered; budget less loan commitment is assumed.');
  if (!loan) notes.push('This project has no construction loan, so everything is funded by equity and no interest is projected.');
  if (lag > 0) notes.push(`Cost is assumed to be paid ${lag} month${lag === 1 ? '' : 's'} after the month it is forecast in.`);
  if (holdback > 0) notes.push(`${fmt(holdback)} of the loan commitment is treated as held back by the lender and is not counted as available.`);
  if (rateShiftBps !== 0) notes.push(`What-if: interest is projected at ${(rateBps / 100).toFixed(2)}%, the rate on file ${rateShiftBps > 0 ? 'plus' : 'less'} ${(Math.abs(rateShiftBps) / 100).toFixed(2)} points. Nothing is saved.`);
  return { project: p, loan, now, rule, loanShareBps: loan?.loanShareBps, equity, openingBalance, openingAvailability, paymentLagMonths: lag, holdback, rateBps, rateShiftBps, months,
    totals: { cost: t('cost'), openingPayables: t('openingPayables'), retainageWithheld: t('retainageWithheld'), retainageReleased: t('retainageReleased'), toFund: t('toFund'), loan: t('loan'), equity: t('equity'), gap: t('gap'), interest: projectedInterest, interestToLoan: t('interestToLoan'), interestFromEquity: t('interestFromEquity'), interestGap: t('interestGap') },
    unpostedInterest, reserve: { remainingBudget, projectedInterest, surplus: remainingBudget - projectedInterest, runsOut: months.find((m) => m.cumulativeInterest > remainingBudget)?.period }, unspread: mc.unspread, notes };
}

// ---------------------------------------------------------------- 4. Loan-in-balance test
export interface InBalanceLine {
  costCode: CostCode; revisedBudget: Cents; /** incurred to date, from the ledger */ incurred: Cents; /** incurred but not yet paid: approved bills and retainage held */ unpaid: Cents;
  costToComplete: Cents; /** unpaid + costToComplete */ remainingUse: Cents; /** open potential change orders */ potential: Cents; /** change orders awaiting approval */ pending: Cents;
  /** revisedBudget − incurred − costToComplete; negative when the line is forecast over budget */ lineVariance: Cents; note?: string;
}
export interface InBalanceTest {
  project: Project; loan?: Loan; now: string; lines: InBalanceLine[];
  /** projected interest (step 3) beyond the cost to complete on financing cost codes; zero when the reserve lasts */ interestBeyondBudget: Cents;
  uses: { unpaid: Cents; costToComplete: Cents; interestBeyondBudget: Cents; total: Cents; potential: Cents; pending: Cents };
  sources: { loanAvailability: Cents; equityRemaining: Cents; equityAssumed: boolean; total: Cents };
  /** sources − uses on the current forecast */ result: Cents; /** result − open potential change orders */ resultWithPotential: Cents; /** resultWithPotential − change orders awaiting approval */ resultWithPending: Cents;
  inBalance: boolean; inBalanceWithPotential: boolean;
  /** equity that would have to be added to bring each case back to zero */ equityNeeded: Cents; equityNeededWithPotential: Cents; notes: string[];
}
/** Interest added to the loan from the reserve, by cost code. It is incurred cost that no bill paid; the loan funded it. */
function loanFundedInterest(s: State, p: Project): Map<ID, Cents> {
  const out = new Map<ID, Cents>();
  for (const a of s.interestAccruals) {
    if (a.loanId !== p.loanId || a.paidFrom !== 'reserve') continue;
    const je = s.journal.find((j) => j.id === a.jeId); if (!je) continue;
    for (const l of je.lines) if (l.projectId === p.id && l.costCodeId) out.set(l.costCodeId, (out.get(l.costCodeId) ?? 0) + l.debit - l.credit);
  }
  return out;
}
/**
 * Remaining uses against remaining sources, line by line. Uses: for each cost code, cost incurred but not yet paid plus
 * the forecast cost to complete. Sources: loan commitment not yet funded, plus committed equity not yet contributed.
 * A planning test only; it reads the ledger and the forecast and saves nothing.
 */
export function inBalanceTest(s: State, projectId: ID, now = thisPeriod()): InBalanceTest {
  const p = project(s, projectId), rep = budgetReport(s, projectId), f = fundingForecast(s, projectId, now), cap = loanFundedInterest(s, p);
  const lines: InBalanceLine[] = rep.rows.map((r) => {
    const unpaid = r.actual - r.paid - (cap.get(r.costCode.id) ?? 0);
    return { costCode: r.costCode, revisedBudget: r.revisedBudget, incurred: r.actual, unpaid, costToComplete: r.toComplete, remainingUse: unpaid + r.toComplete, potential: r.exposure, pending: r.pendingCOs,
      lineVariance: r.revisedBudget - r.actual - r.toComplete, note: r.overridden ? 'cost to complete overridden' : undefined };
  }).filter((l) => l.revisedBudget !== 0 || l.incurred !== 0 || l.remainingUse !== 0 || l.potential !== 0 || l.pending !== 0);
  const sumOf = (k: 'unpaid' | 'costToComplete' | 'potential' | 'pending') => lines.reduce((a, l) => a + l[k], 0);
  const finToComplete = lines.filter((l) => l.costCode.category === 'financing').reduce((a, l) => a + l.costToComplete, 0);
  const interestBeyondBudget = Math.max(0, f.reserve.projectedInterest - finToComplete);
  const uses = { unpaid: sumOf('unpaid'), costToComplete: sumOf('costToComplete'), interestBeyondBudget, total: 0, potential: sumOf('potential'), pending: sumOf('pending') };
  uses.total = uses.unpaid + uses.costToComplete + uses.interestBeyondBudget;
  const sources = { loanAvailability: f.openingAvailability, equityRemaining: f.equity.remaining, equityAssumed: f.equity.assumed, total: f.openingAvailability + f.equity.remaining };
  const result = sources.total - uses.total, resultWithPotential = result - uses.potential, resultWithPending = resultWithPotential - uses.pending;
  const notes: string[] = [];
  if (f.equity.assumed) notes.push('Committed equity has not been entered; budget less loan commitment is assumed.');
  if (!f.loan) notes.push('This project has no construction loan; the only remaining source is committed equity.');
  if (f.holdback > 0) notes.push(`${fmt(f.holdback)} of the loan commitment is treated as held back by the lender and is left out of sources.`);
  if (interestBeyondBudget > 0) notes.push(`Projected interest to completion is ${fmt(interestBeyondBudget)} more than the cost to complete on financing cost codes; that amount is added to uses.`);
  if (uses.pending !== 0) notes.push(`${fmt(uses.pending)} of change orders are awaiting approval. They are not in the forecast and are shown as a third result.`);
  return { project: p, loan: f.loan, now, lines, interestBeyondBudget, uses, sources, result, resultWithPotential, resultWithPending, inBalance: result >= 0, inBalanceWithPotential: resultWithPotential >= 0,
    equityNeeded: Math.max(0, -result), equityNeededWithPotential: Math.max(0, -resultWithPotential), notes };
}

// ---------------------------------------------------------------- 5. Sources and uses
export interface SourcesUsesRow { label: string; code?: string; toDate: Cents; remaining: Cents; total: Cents; memo?: boolean }
export interface SourcesUses {
  project: Project; now: string; asOf: string; uses: SourcesUsesRow[]; sources: SourcesUsesRow[];
  totals: { uses: Omit<SourcesUsesRow, 'label'>; sources: Omit<SourcesUsesRow, 'label'> };
  /** loan commitment that the forecast does not need (the in-balance result when it is positive) */ unusedCommitment: Cents; /** remaining uses that no source covers */ fundingGap: Cents;
  ties: { label: string; statement: Cents; ledger: Cents; ok: boolean }[];
}
/**
 * One statement per project: where the money has come from and gone to date (from the ledger), what is still to come
 * (projection), and the total at completion. Remaining equity is taken at the committed amount; the loan covers the rest
 * up to its availability; anything still uncovered is shown as a funding gap so that total sources always equal total uses.
 */
export function sourcesAndUses(s: State, projectId: ID, now = thisPeriod()): SourcesUses {
  const t = inBalanceTest(s, projectId, now), p = t.project, pos = p.loanId ? loanPosition(s, p.loanId) : undefined, eq = equityPosition(s, projectId);
  const uses: SourcesUsesRow[] = t.lines.filter((l) => l.incurred !== 0 || l.costToComplete !== 0).map((l) => ({ code: l.costCode.code, label: l.costCode.name, toDate: l.incurred, remaining: l.costToComplete, total: l.incurred + l.costToComplete }));
  if (t.interestBeyondBudget > 0) uses.push({ label: 'Projected interest beyond the Financing Costs forecast', toDate: 0, remaining: t.interestBeyondBudget, total: t.interestBeyondBudget });
  const add = (rows: SourcesUsesRow[]) => rows.filter((r) => !r.memo).reduce((a, r) => ({ toDate: a.toDate + r.toDate, remaining: a.remaining + r.remaining, total: a.total + r.total }), { toDate: 0, remaining: 0, total: 0 });
  const U = add(uses), loanToDate = pos?.funded ?? 0, unpaid = t.uses.unpaid;
  // Remaining cash need = cost still to incur + what is incurred but unpaid. Equity first at its commitment, then the loan.
  const need = U.remaining + unpaid, equityToCome = Math.min(eq.remaining, Math.max(0, need)), loanToCome = Math.min(t.sources.loanAvailability, Math.max(0, need - equityToCome)), gap = Math.max(0, need - equityToCome - loanToCome);
  const sources: SourcesUsesRow[] = [
    { label: `Construction loan${pos ? ` (commitment ${fmt(pos.commitment)})` : ''}`, toDate: loanToDate, remaining: loanToCome, total: loanToDate + loanToCome },
    { label: `Equity${eq.assumed ? ' (commitment assumed)' : ` (commitment ${fmt(eq.committed)})`}`, toDate: eq.contributed, remaining: equityToCome, total: eq.contributed + equityToCome },
    { label: 'Cost incurred, not yet paid (payables and retainage held)', toDate: unpaid, remaining: -unpaid, total: 0 },
  ];
  if (gap > 0) sources.push({ label: 'Funding gap (no source identified)', toDate: 0, remaining: gap, total: gap });
  const S = add(sources);
  // Ledger figures for the tie-out, each taken a different way from the statement's own figure.
  const ledgerCost = s.journal.reduce((a, je) => a + je.lines.reduce((x, l) => x + (l.projectId === p.id && l.costCodeId ? l.debit - l.credit : 0), 0), 0);
  const contracts = s.contracts.filter((c) => c.projectId === p.id && c.status !== 'draft');
  const openBills = s.bills.filter((b) => b.jeId && b.kind !== 'retainage_release' && b.lines.some((l) => l.projectId === p.id)).reduce((a, b) => a + openBalance(b), 0)
    + s.bills.filter((b) => b.jeId && b.kind === 'retainage_release' && contracts.some((c) => c.id === s.retainageReleases.find((r) => r.id === b.releaseId)?.contractId)).reduce((a, b) => a + openBalance(b), 0);
  const held = contracts.reduce((a, c) => a + retainagePosition(s, c.id).held, 0);
  const fundedDraws = s.draws.filter((d) => d.loanId === p.loanId && d.status === 'funded').reduce((a, d) => a + d.loanAmount, 0);
  const ties = [
    { label: 'Uses to date = project cost in the general ledger', statement: U.toDate, ledger: ledgerCost },
    { label: 'Loan balance in the general ledger = funded draws + interest added to the loan', statement: loanToDate, ledger: fundedDraws + (p.loanId ? reserveInterest(s, p.loanId) : 0) },
    { label: 'Not yet paid = open approved bills + retainage held', statement: unpaid, ledger: openBills + held },
    { label: 'Sources to date = uses to date', statement: S.toDate, ledger: U.toDate },
    { label: 'Total sources = total uses', statement: S.total, ledger: U.total },
  ].map((x) => ({ ...x, ok: x.statement === x.ledger }));
  return { project: p, now, asOf: today(), uses, sources, totals: { uses: U, sources: S }, unusedCommitment: Math.max(0, t.sources.loanAvailability - loanToCome), fundingGap: gap, ties };
}
