// Phase 4, part F: portfolio cash flow forecast. Twelve months of expected cash for each entity, built from what is
// already on record (open invoices and bills, leases, the approved operating budget, loan schedules, project funding
// forecasts, capital calls and approved distributions) plus items a person adds. A projection: nothing here posts,
// pays, bills or moves money, and it is not reviewed by a CPA. Timing is assumed, not known.
import { openBalance } from './ap';
import { invoiceOpen } from './ar';
import { fundingForecast } from './cashForecast';
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { loanSchedule } from './debt';
import { nextPeriod, periodEnd, periodStart } from './interest';
import { accountBalance, incomeStatement, periodOf } from './ledger';
import { baseRentFor, CAM_ACCOUNT, camEstimateFor, RENT_ACCOUNT } from './leases';
import { loanBalance } from './metrics';
import { fmt, type Cents } from './money';
import { approvedBudget } from './opBudget';
import type { Account, CashMinimum, CashPlanItem, Entity, ID, ISODate, State, User } from './types';

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);

export function addCashPlanItem(s: State, actor: User, input: { entityId: ID; date: ISODate; direction: CashPlanItem['direction']; amount: Cents; description: string }): CashPlanItem {
  const e = must(s.entities.find((x) => x.id === input.entityId), 'Entity'); assertAccess(actor, e.id); assertRole(actor, 'add planned cash items', 'accounting', 'controller', 'executive');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (input.direction !== 'in' && input.direction !== 'out') fail('bad_input', 'A planned item is money coming in or going out');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Enter an amount of more than zero');
  if (!input.description?.trim()) fail('description_required', 'Say what the item is');
  const i: CashPlanItem = { id: nextId(s, 'CPI'), entityId: e.id, date: input.date, direction: input.direction, amount: input.amount, description: input.description.trim(), status: 'active', createdBy: actor.id, createdAt: new Date().toISOString() };
  s.cashPlanItems.push(i); audit(s, actor.id, 'cash_plan.add', `${e.name}: planned ${i.direction === 'in' ? 'receipt' : 'payment'} of ${fmt(i.amount)} on ${i.date}: ${i.description}`, { entityId: e.id, ref: i.id });
  return i;
}
export function removeCashPlanItem(s: State, actor: User, input: { itemId: ID }): CashPlanItem {
  const i = must(s.cashPlanItems.find((x) => x.id === input.itemId), 'Planned item'); assertAccess(actor, i.entityId); assertRole(actor, 'remove planned cash items', 'accounting', 'controller', 'executive');
  if (i.status !== 'active') fail('not_active', 'This item was already removed');
  i.status = 'removed'; i.removedBy = actor.id; i.removedAt = new Date().toISOString();
  audit(s, actor.id, 'cash_plan.remove', `Planned item removed: ${fmt(i.amount)} on ${i.date}: ${i.description}`, { entityId: i.entityId, ref: i.id });
  return i;
}
export function setCashMinimum(s: State, actor: User, input: { entityId: ID; minimum: Cents }): CashMinimum {
  const e = must(s.entities.find((x) => x.id === input.entityId), 'Entity'); assertAccess(actor, e.id); assertRole(actor, 'set minimum cash', 'controller', 'executive');
  if (!Number.isSafeInteger(input.minimum) || input.minimum < 0) fail('bad_amount', 'The minimum is zero or more');
  let m = s.cashMinimums.find((x) => x.entityId === e.id); const now = new Date().toISOString(), was = m?.minimum;
  if (m) { m.minimum = input.minimum; m.updatedBy = actor.id; m.updatedAt = now; } else { m = { id: nextId(s, 'CMN'), entityId: e.id, minimum: input.minimum, updatedBy: actor.id, updatedAt: now }; s.cashMinimums.push(m); }
  audit(s, actor.id, 'cash_plan.minimum', `${e.name}: minimum cash ${was === undefined ? '' : `${fmt(was)} → `}${fmt(input.minimum)}`, { entityId: e.id, ref: m.id });
  return m;
}

export type CashLineKey = 'ar' | 'rent' | 'other_revenue' | 'calls' | 'transfer_in' | 'plan_in' | 'opex' | 'ap' | 'debt' | 'project' | 'distributions' | 'transfer_out' | 'plan_out';
export const CASH_LINES: { key: CashLineKey; label: string; inflow: boolean }[] = [
  { key: 'ar', label: 'Open receivables, by due date', inflow: true }, { key: 'rent', label: 'Rent and expense estimates from leases', inflow: true }, { key: 'other_revenue', label: 'Other revenue', inflow: true },
  { key: 'calls', label: 'Capital calls issued, not yet received', inflow: true }, { key: 'transfer_in', label: 'Transfers between entities, requested', inflow: true }, { key: 'plan_in', label: 'Planned receipts entered by a person', inflow: true },
  { key: 'opex', label: 'Operating expenses', inflow: false }, { key: 'ap', label: 'Open payables, by due date', inflow: false }, { key: 'debt', label: 'Loan payments', inflow: false },
  { key: 'project', label: 'Project costs paid from equity', inflow: false }, { key: 'distributions', label: 'Distributions approved, not yet paid', inflow: false }, { key: 'transfer_out', label: 'Transfers between entities, requested', inflow: false }, { key: 'plan_out', label: 'Planned payments entered by a person', inflow: false }];
export interface CashLine { key: CashLineKey; label: string; inflow: boolean; /** signed: receipts positive, payments negative */ months: Cents[]; total: Cents }
export interface EntityCash { entity: Entity; opening: Cents; lines: CashLine[]; net: Cents[]; ending: Cents[]; minimum?: Cents; /** months that end below the minimum (or below zero when none is set) */ short: string[]; lowest: { period: string; amount: Cents }; /** where the figures came from and what is left out */ basis: string[] }
export interface CashForecastOptions { months?: number; /** what-if only, never saved: share of future lease billings assumed collected */ collectionBps?: number }
const periodsFrom = (asOf: ISODate, n: number) => Array.from({ length: n }, (_, i) => nextPeriod(periodOf(asOf), i + 1));

/** Expected cash for one entity for the months after the as-of date. A read. */
export function entityCashForecast(s: State, entityId: ID, asOf: ISODate, opts: CashForecastOptions = {}): EntityCash {
  const entity = must(s.entities.find((e) => e.id === entityId), 'Entity'), n = Math.min(24, Math.max(1, opts.months ?? 12)), collect = Math.min(10000, Math.max(0, opts.collectionBps ?? 10000));
  const periods = periodsFrom(asOf, n), last = periodEnd(periods[n - 1]), basis: string[] = [];
  const at = (date: ISODate) => (date > last ? -1 : Math.max(0, periods.indexOf(periodOf(date))));             // anything already due falls in the first month
  const m = Object.fromEntries(CASH_LINES.map((l) => [l.key, Array<number>(n).fill(0)])) as Record<CashLineKey, Cents[]>;
  const put = (key: CashLineKey, date: ISODate, amount: Cents) => { const i = at(date); if (i >= 0) m[key][i] += amount; };
  const opening = sum(s.bankAccounts.filter((b) => b.entityId === entityId && !b.restricted).map((b) => accountBalance(s, b.accountId, asOf)));

  for (const i of s.arInvoices) if (i.entityId === entityId && i.status === 'open' && i.date <= asOf && invoiceOpen(i) > 0) put('ar', i.dueDate, invoiceOpen(i));
  const leases = s.leases.filter((l) => l.entityId === entityId && l.status === 'active');
  for (const l of leases) periods.forEach((p, i) => { if (!s.leaseBillings.some((b) => b.leaseId === l.id && b.period === p)) m.rent[i] += Math.round(((baseRentFor(l, p) + camEstimateFor(l, p)) * collect) / 10000); });
  if (leases.length) basis.push(`Rent: ${leases.length} lease${leases.length === 1 ? '' : 's'}, billed and collected in the month${collect < 10000 ? `, at ${collect / 100}% collected (what-if)` : ''}`);

  // Operating revenue and expense: the approved budget where there is one, otherwise the average of the last three months.
  const acct = (num: string): Account | undefined => s.accounts.find((a) => a.entityId === entityId && a.number === num);
  const leased = (num: string) => leases.length > 0 && (num === RENT_ACCOUNT || num === CAM_ACCOUNT), cashExpense = (a?: Account) => !!a && a.type === 'expense' && a.role !== 'interest' && a.role !== 'depreciation';
  const trail = incomeStatement(s, [entityId], periodStart(nextPeriod(periodOf(asOf), -2)), periodEnd(periodOf(asOf)));
  const avgRevenue = Math.round(sum(trail.revenue.filter((r) => !leased(r.number)).map((r) => r.net)) / 3), avgExpense = Math.round(sum(trail.expenses.filter((r) => cashExpense(acct(r.number))).map((r) => r.net)) / 3);
  const used = new Set<string>();
  periods.forEach((p, i) => { const b = approvedBudget(s, entityId, Number(p.slice(0, 4))), k = Number(p.slice(5, 7)) - 1;
    if (b) { used.add(`approved ${b.year} budget`); for (const l of b.lines) { const a = acct(l.accountNumber); if (a?.type === 'revenue' && !leased(a.number)) m.other_revenue[i] += l.months[k]; if (cashExpense(a)) m.opex[i] -= l.months[k]; } }
    else { used.add(`average of the three months to ${periodOf(asOf)} (no approved ${p.slice(0, 4)} budget)`); m.other_revenue[i] += Math.max(0, avgRevenue); m.opex[i] -= Math.max(0, avgExpense); } });
  basis.push(`Operating expenses and other revenue: ${[...used].join('; ')}`);

  const projects = s.projects.filter((p) => p.entityId === entityId && p.status !== 'complete');
  for (const b of s.bills) if (b.entityId === entityId && b.invoiceDate <= asOf && openBalance(b) > 0 && !b.lines.some((l) => l.projectId)) put('ap', b.dueDate, -openBalance(b));
  for (const p of projects) { const ff = fundingForecast(s, p.id, periods[0]);
    for (const fm of ff.months) { const i = periods.indexOf(fm.period); if (i >= 0) m.project[i] -= fm.equity + fm.gap + fm.interestFromEquity + fm.interestGap; }
    basis.push(`${p.name}: equity share of forecast cost from the project funding forecast; the loan-funded share and capitalized interest are not cash here`); }
  for (const l of s.loans.filter((x) => x.entityId === entityId)) {
    if (projects.some((p) => p.loanId === l.id)) continue;                                                           // a construction loan's interest is in the project line
    const sc = loanSchedule(s, l.id, asOf);
    if (sc.hasTerms) { for (const r of sc.rows) if (!r.recorded) put('debt', r.due, -r.payment); }
    else { const interest = Math.round((loanBalance(s, l, asOf) * l.rateBps) / 120000); if (interest > 0) { periods.forEach((_, i) => { m.debt[i] -= interest; }); basis.push(`${l.lender} loan: no repayment terms on record, so interest only on today's balance`); } }
  }
  for (const c of s.capitalCalls) if (c.entityId === entityId && c.status === 'issued') put('calls', c.dueDate, sum(c.lines.map((l) => l.amount - l.received)));
  for (const d of s.distributions) if (d.entityId === entityId && d.status === 'approved') put('distributions', d.date, -d.total);
  // Requested transfers with the owner entities: the entity's side, and each owner's side. Across both they add to zero.
  for (const t of s.entityTransfers) if (t.status === 'requested') { const into = t.kind === 'contribution';
    if (t.entityId === entityId) put(into ? 'transfer_in' : 'transfer_out', t.date, into ? t.total : -t.total);
    for (const l of t.lines) if (l.ownerEntityId === entityId) put(into ? 'transfer_out' : 'transfer_in', t.date, into ? -l.amount : l.amount); }
  for (const i of s.cashPlanItems) if (i.entityId === entityId && i.status === 'active' && i.date > asOf && i.date <= last) put(i.direction === 'in' ? 'plan_in' : 'plan_out', i.date, i.direction === 'in' ? i.amount : -i.amount);

  const lines = CASH_LINES.map((l): CashLine => ({ ...l, months: m[l.key], total: sum(m[l.key]) })), net = periods.map((_, i) => sum(lines.map((l) => l.months[i])));
  const ending: Cents[] = []; net.forEach((x, i) => ending.push((i ? ending[i - 1] : opening) + x));
  const minimum = s.cashMinimums.find((x) => x.entityId === entityId)?.minimum, floor = minimum ?? 0, lowI = ending.indexOf(Math.min(...ending));
  return { entity, opening, lines, net, ending, minimum, short: periods.filter((_, i) => ending[i] < floor), lowest: { period: periods[lowI], amount: ending[lowI] }, basis };
}
export interface PortfolioCash { asOf: ISODate; periods: string[]; entities: EntityCash[]; opening: Cents; lines: CashLine[]; net: Cents[]; ending: Cents[]; /** entities with at least one month below their minimum */ shortEntities: number; minimum: Cents }
/** The entity forecasts side by side and added together. Transfers between entities are not modeled, so one entity's surplus does not cover another's shortfall here. */
export function portfolioCashForecast(s: State, entityIds: ID[], asOf: ISODate, opts: CashForecastOptions = {}): PortfolioCash {
  const entities = s.entities.filter((e) => entityIds.includes(e.id)).map((e) => entityCashForecast(s, e.id, asOf, opts)), n = Math.min(24, Math.max(1, opts.months ?? 12)), periods = periodsFrom(asOf, n);
  const lines = CASH_LINES.map((l): CashLine => { const months = periods.map((_, i) => sum(entities.map((e) => e.lines.find((x) => x.key === l.key)!.months[i]))); return { ...l, months, total: sum(months) }; });
  const net = periods.map((_, i) => sum(lines.map((l) => l.months[i]))), opening = sum(entities.map((e) => e.opening)), ending: Cents[] = []; net.forEach((x, i) => ending.push((i ? ending[i - 1] : opening) + x));
  return { asOf, periods, entities, opening, lines, net, ending, shortEntities: entities.filter((e) => e.short.length > 0).length, minimum: sum(entities.map((e) => e.minimum ?? 0)) };
}
