// Phase 4, part E: operating budgets. A yearly budget for an entity by revenue and expense account and month, the
// comparison of that budget with the ledger, a person's notes on variances, and a check of budgeted recoverable
// expenses against the CAM estimates tenants are billed. A budget is a plan: nothing in this file posts to the
// ledger, changes a lease or bills a tenant. Nothing here has been reviewed by a CPA.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { incomeStatement } from './ledger';
import { DEFAULT_RECOVERABLE } from './leases';
import { fmt, type Cents } from './money';
import { prorate } from './waterfall';
import type { Account, ID, ISODate, Lease, OperatingBudget, OperatingBudgetLine, State, User, VarianceNote } from './types';

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const pad = (n: number) => String(n).padStart(2, '0');
const monthEnd = (year: number, month: number): ISODate => `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
const budget = (s: State, id: ID): OperatingBudget => must(s.operatingBudgets.find((b) => b.id === id), 'Operating budget');
const forYear = (s: State, entityId: ID, year: number) => s.operatingBudgets.filter((b) => b.entityId === entityId && b.year === year);
/** The approved budget for an entity and year, if there is one. */
export const approvedBudget = (s: State, entityId: ID, year: number): OperatingBudget | undefined => forYear(s, entityId, year).find((b) => b.status === 'approved');
export const draftBudget = (s: State, entityId: ID, year: number): OperatingBudget | undefined => forYear(s, entityId, year).find((b) => b.status === 'draft');
export const budgetTotal = (b: OperatingBudget, s: State, type: Account['type']): Cents => sum(b.lines.filter((l) => s.accounts.find((a) => a.entityId === b.entityId && a.number === l.accountNumber)?.type === type).map((l) => sum(l.months)));

export interface BudgetInput { entityId: ID; year: number; lines: OperatingBudgetLine[]; note?: string }
/** Save a draft budget for an entity and year, replacing the draft already there. An approved budget is not touched. */
export function saveOperatingBudget(s: State, actor: User, input: BudgetInput): OperatingBudget {
  const entity = must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, entity.id); assertRole(actor, 'prepare operating budgets', 'accounting', 'controller', 'pm');
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2100) fail('bad_year', 'Enter the budget year');
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail('no_lines', 'A budget needs at least one account');
  const seen = new Set<string>(), lines: OperatingBudgetLine[] = [];
  for (const l of input.lines) {
    const a = s.accounts.find((x) => x.entityId === entity.id && x.number === String(l?.accountNumber));
    if (!a) fail('unknown_account', `${entity.name} has no account ${l?.accountNumber}`);
    if (a!.type !== 'revenue' && a!.type !== 'expense') fail('not_operating', `${a!.number} ${a!.name} is not a revenue or expense account; an operating budget covers only those`);
    if (seen.has(a!.number)) fail('duplicate_line', `Account ${a!.number} appears twice`); seen.add(a!.number);
    if (!Array.isArray(l.months) || l.months.length !== 12 || l.months.some((m) => !Number.isSafeInteger(m) || m < 0)) fail('bad_months', `Account ${a!.number} needs twelve monthly amounts of zero or more`);
    lines.push({ accountNumber: a!.number, months: [...l.months] });
  }
  if (lines.every((l) => sum(l.months) === 0)) fail('no_lines', 'Every amount in this budget is zero');
  lines.sort((a, b) => a.accountNumber.localeCompare(b.accountNumber));
  const now = new Date().toISOString(); let b = draftBudget(s, entity.id, input.year);
  if (b) { b.lines = lines; b.note = input.note?.trim() || undefined; b.preparedBy = actor.id; b.preparedAt = now; }
  else { b = { id: nextId(s, 'OPB'), entityId: entity.id, year: input.year, version: forYear(s, entity.id, input.year).length + 1, status: 'draft', lines, note: input.note?.trim() || undefined, preparedBy: actor.id, preparedAt: now }; s.operatingBudgets.push(b); }
  audit(s, actor.id, 'op_budget.save', `${entity.name} ${input.year} operating budget, version ${b.version} (draft): revenue ${fmt(budgetTotal(b, s, 'revenue'))}, expenses ${fmt(budgetTotal(b, s, 'expense'))}`, { entityId: entity.id, ref: b.id });
  return b;
}
/** Approve a draft. A controller or executive who did not prepare it. It replaces the approved budget for that year, which is kept as superseded. */
export function approveOperatingBudget(s: State, actor: User, input: { budgetId: ID }): OperatingBudget {
  const b = budget(s, input.budgetId); assertAccess(actor, b.entityId); assertRole(actor, 'approve operating budgets', 'controller', 'executive');
  if (b.status !== 'draft') fail('not_draft', `This budget is ${b.status}`);
  if (b.preparedBy === actor.id) fail('self_approval', 'The person who prepared a budget cannot approve it');
  const earlier = approvedBudget(s, b.entityId, b.year); if (earlier) earlier.status = 'superseded';
  b.status = 'approved'; b.approvedBy = actor.id; b.approvedAt = new Date().toISOString();
  audit(s, actor.id, 'op_budget.approve', `${b.year} operating budget, version ${b.version}, approved${earlier ? `; version ${earlier.version} superseded` : ''}`, { entityId: b.entityId, ref: b.id });
  return b;
}
export function discardOperatingBudget(s: State, actor: User, input: { budgetId: ID }): OperatingBudget {
  const b = budget(s, input.budgetId); assertAccess(actor, b.entityId); assertRole(actor, 'discard operating budgets', 'accounting', 'controller', 'pm');
  if (b.status !== 'draft') fail('not_draft', `This budget is ${b.status}; only a draft can be discarded`);
  b.status = 'discarded'; audit(s, actor.id, 'op_budget.discard', `${b.year} operating budget, version ${b.version}, discarded`, { entityId: b.entityId, ref: b.id });
  return b;
}
/** Record (or clear, with an empty note) the explanation of one account's variance for one month. */
export function setVarianceNote(s: State, actor: User, input: { entityId: ID; period: string; accountNumber: string; note: string }): VarianceNote {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'explain budget variances', 'accounting', 'controller', 'pm');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period)) fail('bad_period', 'Enter the month as YYYY-MM');
  const a = must(s.accounts.find((x) => x.entityId === input.entityId && x.number === input.accountNumber), 'Account'), note = (input.note ?? '').trim();
  if (note.length > 500) fail('too_long', 'Keep the note under 500 characters');
  let v = s.varianceNotes.find((x) => x.entityId === input.entityId && x.period === input.period && x.accountNumber === a.number);
  if (!v && !note) fail('note_required', 'Write the explanation');
  const now = new Date().toISOString();
  if (v) { v.note = note; v.notedBy = actor.id; v.notedAt = now; } else { v = { id: nextId(s, 'VAR'), entityId: input.entityId, period: input.period, accountNumber: a.number, note, notedBy: actor.id, notedAt: now }; s.varianceNotes.push(v); }
  audit(s, actor.id, 'op_budget.note', `${a.number} ${a.name}, ${input.period}: ${note || 'note cleared'}`, { entityId: input.entityId, ref: v.id });
  return v;
}

/** A variance is flagged when it is unfavorable by at least this much and this share of the budget (or is unbudgeted). */
export const FLAG_AMOUNT: Cents = 100000, FLAG_BPS = 500;
export interface BvaRow { account: Account; group: 'revenue' | 'opex' | 'other'; monthBudget: Cents; monthActual: Cents; /** positive is favorable */ monthVariance: Cents; ytdBudget: Cents; ytdActual: Cents; ytdVariance: Cents; annualBudget: Cents;
  /** actual to date plus the budget for the months left */ outlook: Cents; flagged: boolean; note?: VarianceNote }
export interface BvaTotal { monthBudget: Cents; monthActual: Cents; monthVariance: Cents; ytdBudget: Cents; ytdActual: Cents; ytdVariance: Cents; annualBudget: Cents; outlook: Cents }
export interface Bva { entityId: ID; year: number; month: number; period: string; budget?: OperatingBudget; rows: BvaRow[]; revenue: BvaTotal; opex: BvaTotal; noi: BvaTotal; other: BvaTotal; net: BvaTotal; flagged: number; explained: number }
/** Budget against actual for a month and the year to date. Actuals are the ledger; the budget is the approved one. */
export function budgetVsActual(s: State, entityId: ID, year: number, month: number): Bva {
  must(s.entities.find((e) => e.id === entityId), 'Entity'); if (!Number.isInteger(month) || month < 1 || month > 12) fail('bad_period', 'Choose a month');
  const b = approvedBudget(s, entityId, year), period = `${year}-${pad(month)}`, end = monthEnd(year, month);
  const actual = (from: ISODate) => { const is = incomeStatement(s, [entityId], from, end); return new Map([...is.revenue, ...is.expenses].map((r) => [r.number, r.net])); };
  const mo = actual(`${period}-01`), ytd = actual(`${year}-01-01`), numbers = [...new Set([...(b?.lines.map((l) => l.accountNumber) ?? []), ...ytd.keys()])].sort();
  const rows = numbers.map((n): BvaRow => {
    const account = must(s.accounts.find((a) => a.entityId === entityId && a.number === n), 'Account'), months = b?.lines.find((l) => l.accountNumber === n)?.months ?? Array<number>(12).fill(0), sign = account.type === 'revenue' ? 1 : -1;
    const monthBudget = months[month - 1], monthActual = mo.get(n) ?? 0, ytdBudget = sum(months.slice(0, month)), ytdActual = ytd.get(n) ?? 0, annualBudget = sum(months), monthVariance = sign * (monthActual - monthBudget), ytdVariance = sign * (ytdActual - ytdBudget);
    const note = s.varianceNotes.find((v) => v.entityId === entityId && v.period === period && v.accountNumber === n && v.note);
    return { account, group: account.type === 'revenue' ? 'revenue' : account.role === 'opex' ? 'opex' : 'other', monthBudget, monthActual, monthVariance, ytdBudget, ytdActual, ytdVariance, annualBudget, outlook: ytdActual + annualBudget - ytdBudget,
      flagged: !!b && -ytdVariance >= FLAG_AMOUNT && -ytdVariance * 10000 >= ytdBudget * FLAG_BPS, note };
  });
  const total = (g: BvaRow['group']): BvaTotal => { const r = rows.filter((x) => x.group === g), t = (f: (x: BvaRow) => number) => sum(r.map(f));
    return { monthBudget: t((x) => x.monthBudget), monthActual: t((x) => x.monthActual), monthVariance: t((x) => x.monthVariance), ytdBudget: t((x) => x.ytdBudget), ytdActual: t((x) => x.ytdActual), ytdVariance: t((x) => x.ytdVariance), annualBudget: t((x) => x.annualBudget), outlook: t((x) => x.outlook) }; };
  const less = (a: BvaTotal, c: BvaTotal): BvaTotal => ({ monthBudget: a.monthBudget - c.monthBudget, monthActual: a.monthActual - c.monthActual, monthVariance: a.monthVariance + c.monthVariance, ytdBudget: a.ytdBudget - c.ytdBudget, ytdActual: a.ytdActual - c.ytdActual, ytdVariance: a.ytdVariance + c.ytdVariance, annualBudget: a.annualBudget - c.annualBudget, outlook: a.outlook - c.outlook });
  const revenue = total('revenue'), opex = total('opex'), other = total('other'), noi = less(revenue, opex);
  return { entityId, year, month, period, budget: b, rows, revenue, opex, noi, other, net: less(noi, other), flagged: rows.filter((r) => r.flagged).length, explained: rows.filter((r) => r.flagged && r.note).length };
}

export interface RecoveryRow { lease: Lease; tenant: string; proRataBps: number; /** the tenant's share of budgeted recoverable expenses, per month */ implied: Cents; /** the monthly estimate in the lease */ estimate: Cents; /** implied less estimate: positive means the estimate is short */ shortfall: Cents }
export interface RecoveryCheck { budget?: OperatingBudget; accounts: string[]; annual: Cents; /** months of the year that have a recoverable budget */ months: number; monthly: Cents; rows: RecoveryRow[]; estimates: Cents; implied: Cents; shortfall: Cents }
/**
 * Budgeted recoverable expenses, per budgeted month, against the monthly estimates in the NNN leases. Uses the approved budget,
 * or the draft when none is approved. A read: a lease's estimate is a term of the lease and is not changed here.
 */
export function recoveryCheck(s: State, entityId: ID, year: number): RecoveryCheck {
  const b = approvedBudget(s, entityId, year) ?? draftBudget(s, entityId, year), accounts = DEFAULT_RECOVERABLE.filter((n) => b?.lines.some((l) => l.accountNumber === n));
  const annual = sum((b?.lines ?? []).filter((l) => accounts.includes(l.accountNumber)).map((l) => sum(l.months)));
  const months = Array.from({ length: 12 }, (_, i) => sum((b?.lines ?? []).filter((l) => accounts.includes(l.accountNumber)).map((l) => l.months[i]))).filter((x) => x > 0).length, monthly = months ? Math.round(annual / months) : 0;
  const leases = s.leases.filter((l) => l.entityId === entityId && l.status === 'active' && l.recovery === 'nnn' && l.startDate <= `${year}-12-31` && l.endDate >= `${year}-01-01`);
  const shares = prorate(Math.round((monthly * sum(leases.map((l) => l.proRataBps))) / 10000), leases.map((l) => l.proRataBps));      // exact: the tenants' shares add up to their part of the month
  const rows = leases.map((lease, i): RecoveryRow => {
    const implied = shares[i];
    return { lease, tenant: s.customers.find((c) => c.id === lease.customerId)?.name ?? lease.customerId, proRataBps: lease.proRataBps, implied, estimate: lease.camEstimate, shortfall: implied - lease.camEstimate }; }).sort((a, c) => c.proRataBps - a.proRataBps);
  return { budget: b, accounts, annual, months, monthly, rows, estimates: sum(rows.map((r) => r.estimate)), implied: sum(rows.map((r) => r.implied)), shortfall: sum(rows.map((r) => r.shortfall)) };
}
