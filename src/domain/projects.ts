// Development projects: budgets, cost codes, contracts, change orders, and the budget / cost-to-complete report.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { allocate, type Cents } from './money';
import type { Bill, BudgetLine, ChangeOrder, Contract, CostCode, ID, ISODate, Project, State, User } from './types';

export function createProject(s: State, actor: User, input: Omit<Project, 'id'>): Project {
  assertAccess(actor, input.entityId); assertRole(actor, 'create projects', 'pm', 'controller', 'executive');
  if (!input.name.trim()) fail('name_required', 'Project name is required');
  const p: Project = { ...input, id: nextId(s, 'PRJ') };
  s.projects.push(p);
  audit(s, actor.id, 'project.create', p.name, { entityId: p.entityId, ref: p.id });
  return p;
}

export function setBudget(s: State, actor: User, projectId: ID, costCodeId: ID, original: Cents): BudgetLine {
  const p = must(s.projects.find((x) => x.id === projectId), 'Project');
  assertAccess(actor, p.entityId); assertRole(actor, 'set project budgets', 'pm', 'controller', 'executive');
  must(s.costCodes.find((c) => c.id === costCodeId), 'Cost code');
  if (!Number.isSafeInteger(original) || original < 0) fail('bad_amount', 'Budget must be a non-negative amount');
  let line = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === costCodeId);
  if (line) {
    if (line.revisions.length) fail('budget_locked', 'Original budget has revisions; add a budget revision instead');
    line.original = original;
  } else s.budgetLines.push((line = { id: nextId(s, 'BL'), projectId, costCodeId, original, revisions: [] }));
  audit(s, actor.id, 'budget.set', `${projectId} ${costCodeId} original ${original / 100}`, { entityId: p.entityId, ref: line.id });
  return line;
}
export function reviseBudget(s: State, actor: User, projectId: ID, costCodeId: ID, amount: Cents, date: ISODate, memo: string): BudgetLine {
  const p = must(s.projects.find((x) => x.id === projectId), 'Project');
  assertAccess(actor, p.entityId); assertRole(actor, 'approve budget revisions', 'controller', 'executive');
  let line = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === costCodeId);
  if (!line) s.budgetLines.push((line = { id: nextId(s, 'BL'), projectId, costCodeId, original: 0, revisions: [] }));
  if (amount === 0) fail('bad_amount', 'Revision amount cannot be zero');
  line.revisions.push({ id: nextId(s, 'BR'), amount, date, memo, approvedBy: actor.id });
  audit(s, actor.id, 'budget.revise', `${projectId} ${costCodeId} ${amount / 100} — ${memo}`, { entityId: p.entityId, ref: line.id });
  return line;
}

export function createContract(s: State, actor: User, input: Omit<Contract, 'id' | 'entityId'>): Contract {
  const p = must(s.projects.find((x) => x.id === input.projectId), 'Project');
  assertAccess(actor, p.entityId); assertRole(actor, 'create contracts', 'pm', 'controller', 'executive');
  must(s.vendors.find((v) => v.id === input.vendorId), 'Vendor');
  if (!input.lines.length || input.lines.some((l) => l.amount <= 0)) fail('bad_lines', 'A contract needs at least one positive schedule-of-values line');
  if (s.contracts.some((c) => c.projectId === input.projectId && c.number.toLowerCase() === input.number.toLowerCase()))
    fail('duplicate_contract', `Contract number ${input.number} already exists on this project`);
  for (const l of input.lines) must(s.costCodes.find((c) => c.id === l.costCodeId), 'Cost code');
  const c: Contract = { ...input, id: nextId(s, 'CON'), entityId: p.entityId };
  s.contracts.push(c);
  audit(s, actor.id, 'contract.create', `${c.number} ${c.title}`, { entityId: c.entityId, ref: c.id });
  return c;
}
export function addChangeOrder(s: State, actor: User, input: Omit<ChangeOrder, 'id' | 'status' | 'decidedBy'>): ChangeOrder {
  const c = must(s.contracts.find((x) => x.id === input.contractId), 'Contract');
  assertAccess(actor, c.entityId); assertRole(actor, 'create change orders', 'pm', 'controller', 'executive');
  if (input.amount === 0) fail('bad_amount', 'Change order amount cannot be zero');
  const co: ChangeOrder = { ...input, id: nextId(s, 'CO'), status: 'pending' };
  s.changeOrders.push(co);
  audit(s, actor.id, 'changeorder.create', `${co.number} on ${c.number}`, { entityId: c.entityId, ref: co.id });
  return co;
}
export function decideChangeOrder(s: State, actor: User, coId: ID, decision: 'approved' | 'rejected'): ChangeOrder {
  const co = must(s.changeOrders.find((x) => x.id === coId), 'Change order');
  const c = must(s.contracts.find((x) => x.id === co.contractId), 'Contract');
  assertAccess(actor, c.entityId); assertRole(actor, 'approve change orders', 'controller', 'executive');
  if (co.status !== 'pending') fail('already_decided', `Change order is already ${co.status}`);
  co.status = decision; co.decidedBy = actor.id;
  audit(s, actor.id, `changeorder.${decision}`, `${co.number} ${co.amount / 100}`, { entityId: c.entityId, ref: co.id });
  return co;
}

/**
 * Replaces the calculated cost-to-complete for one cost code with a person's estimate. The calculated figure is kept and
 * shown beside it; the override changes the forecast and variance only — never the budget, commitments or the ledger.
 */
export function overrideForecast(s: State, actor: User, input: { projectId: ID; costCodeId: ID; toComplete: Cents; reason: string }): BudgetLine {
  const p = must(s.projects.find((x) => x.id === input.projectId), 'Project');
  assertAccess(actor, p.entityId); assertRole(actor, 'override project forecasts', 'pm', 'controller', 'executive');
  must(s.costCodes.find((c) => c.id === input.costCodeId), 'Cost code');
  if (!Number.isSafeInteger(input.toComplete) || input.toComplete < 0) fail('bad_amount', 'Forecast to complete must be zero or more');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required to override a forecast');
  let line = s.budgetLines.find((b) => b.projectId === input.projectId && b.costCodeId === input.costCodeId);
  if (!line) s.budgetLines.push((line = { id: nextId(s, 'BL'), projectId: input.projectId, costCodeId: input.costCodeId, original: 0, revisions: [] }));
  line.forecastToComplete = input.toComplete; line.forecastReason = input.reason.trim(); line.forecastBy = actor.id; line.forecastAt = new Date().toISOString();
  audit(s, actor.id, 'forecast.override', `${input.projectId} ${input.costCodeId} to-complete set to ${input.toComplete / 100} — ${line.forecastReason}`, { entityId: p.entityId, ref: line.id });
  return line;
}
export function clearForecastOverride(s: State, actor: User, input: { projectId: ID; costCodeId: ID }): BudgetLine {
  const p = must(s.projects.find((x) => x.id === input.projectId), 'Project');
  assertAccess(actor, p.entityId); assertRole(actor, 'override project forecasts', 'pm', 'controller', 'executive');
  const line = must(s.budgetLines.find((b) => b.projectId === input.projectId && b.costCodeId === input.costCodeId), 'Budget line');
  if (line.forecastToComplete === undefined) fail('no_override', 'There is no forecast override on this cost code');
  delete line.forecastToComplete; delete line.forecastReason; delete line.forecastBy; delete line.forecastAt;
  audit(s, actor.id, 'forecast.clear', `${input.projectId} ${input.costCodeId} returned to the calculated forecast`, { entityId: p.entityId, ref: line.id });
  return line;
}

// ---------------------------------------------------------------- Calculations
const posted = (b: Bill) => !!b.jeId;
export interface ContractSummary {
  contract: Contract; original: Cents; approvedCOs: Cents; pendingCOs: Cents; revised: Cents;
  billed: Cents; paid: Cents; /** retainage withheld to date on this contract's pay applications */ retainageHeld: Cents;
  /** withheld amounts since released into Accounts Payable */ retainageReleased: Cents; /** still in Retainage Payable */ retainageRemaining: Cents;
  remaining: Cents; overbilled: boolean;
}
export function contractSummary(s: State, contractId: ID): ContractSummary {
  const contract = must(s.contracts.find((c) => c.id === contractId), 'Contract');
  const cos = s.changeOrders.filter((c) => c.contractId === contractId);
  const original = contract.lines.reduce((a, l) => a + l.amount, 0);
  const approvedCOs = cos.filter((c) => c.status === 'approved').reduce((a, c) => a + c.amount, 0);
  const pendingCOs = cos.filter((c) => c.status === 'pending').reduce((a, c) => a + c.amount, 0);
  let billed = 0, paid = 0, retainageHeld = 0;
  for (const b of s.bills.filter(posted)) {
    const mine = b.lines.map((l) => (l.contractId === contractId ? l.amount : 0));
    const share = mine.reduce((a, x) => a + x, 0);
    if (!share) continue;
    billed += share;
    const all = b.lines.map((l) => l.amount);
    paid += allocate(b.paid, all).reduce((a, x, i) => a + (mine[i] ? x : 0), 0);
    retainageHeld += allocate(b.retainageHeld, all).reduce((a, x, i) => a + (mine[i] ? x : 0), 0);
  }
  // Approved vendor credits and back-charges coded to the contract reduce what has been billed and the retainage held on it.
  for (const c of s.vendorCredits) if (c.status === 'approved') { billed -= c.lines.filter((l) => l.contractId === contractId).reduce((a, l) => a + l.amount, 0); if (c.contractId === contractId) retainageHeld -= c.retainageReduced; }
  const revised = original + approvedCOs;
  const retainageReleased = s.retainageReleases.filter((r) => r.contractId === contractId && r.status === 'approved').reduce((a, r) => a + r.amount, 0);
  return { contract, original, approvedCOs, pendingCOs, revised, billed, paid, retainageHeld, retainageReleased, retainageRemaining: retainageHeld - retainageReleased, remaining: Math.max(0, revised - billed), overbilled: billed > revised };
}

export interface BudgetRow {
  costCode: CostCode; originalBudget: Cents; revisions: Cents; revisedBudget: Cents;
  originalCommitments: Cents; approvedCOs: Cents; pendingCOs: Cents; revisedCommitments: Cents;
  /** Incurred cost, read from the ledger (journal lines tagged with this project + cost code). */
  actual: Cents; paid: Cents; billedOnContracts: Cents;
  /** Month-end accruals still in `actual` at the as-of date (always 0 when the report is not dated, because each accrual posts with its reversal). */
  accrued: Cents; /** the part of `accrued` that is unbilled work on contract lines; treated like billing so the forecast does not count it twice */ accruedOnContracts: Cents;
  remainingCommitments: Cents; uncommittedForecast: Cents;
  /** Cost still to come as calculated: remaining commitments + uncommitted forecast. */
  calcToComplete: Cents; /** actual + calcToComplete */ calcForecast: Cents;
  /** Cost still to come actually used: the override when one is set, otherwise the calculated figure. */
  toComplete: Cents; overridden: boolean; overrideReason?: string; overrideBy?: ID; overrideAt?: string;
  /** actual + toComplete */ forecastAtCompletion: Cents; variance: Cents; pctComplete: number;
  /** Open potential change orders on this cost code. Shown beside the forecast; never part of commitments or of forecastAtCompletion. */
  exposure: Cents; /** forecastAtCompletion + exposure */ forecastWithExposure: Cents; /** revisedBudget − forecastWithExposure */ varianceWithExposure: Cents;
}
export interface BudgetReport { project: Project; rows: BudgetRow[]; totals: Omit<BudgetRow, 'costCode'>; /** set when the report was asked for as of a date */ asOf?: ISODate }

/**
 * Commitments, incurred cost and payments are three separate measures and are never added together:
 *   forecast at completion = incurred + remaining commitments (revised commitments − billed against contracts)
 *                          + uncommitted forecast (budget not yet committed or spent outside contracts)
 */
/**
 * With `opts.asOf`, every dated record is cut off at that date: ledger entries, bills (invoice date), payments, credits,
 * contracts, change orders, budget revisions and potential change orders. Each record's current status is used (a change
 * order approved later counts from its own date), and forecast overrides are not dated. Without it, everything is included.
 */
export function budgetReport(s: State, projectId: ID, opts: { asOf?: ISODate } = {}): BudgetReport {
  const project = must(s.projects.find((p) => p.id === projectId), 'Project'), asOf = opts.asOf, on = (d: ISODate) => !asOf || d <= asOf;
  const acc = new Map<ID, Omit<BudgetRow, 'costCode'>>();
  const row = (ccId: ID) => {
    let r = acc.get(ccId);
    if (!r) acc.set(ccId, (r = { originalBudget: 0, revisions: 0, revisedBudget: 0, originalCommitments: 0, approvedCOs: 0, pendingCOs: 0,
      revisedCommitments: 0, actual: 0, paid: 0, billedOnContracts: 0, accrued: 0, accruedOnContracts: 0, remainingCommitments: 0, uncommittedForecast: 0, calcToComplete: 0, calcForecast: 0, toComplete: 0, overridden: false, forecastAtCompletion: 0, variance: 0, pctComplete: 0, exposure: 0, forecastWithExposure: 0, varianceWithExposure: 0 }));
    return r;
  };
  for (const b of s.budgetLines.filter((x) => x.projectId === projectId)) {
    const r = row(b.costCodeId); r.originalBudget += b.original; r.revisions += b.revisions.reduce((a, x) => a + (on(x.date) ? x.amount : 0), 0);
  }
  const contracts = s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft' && on(c.date));
  const contractIds = new Set(contracts.map((c) => c.id));
  for (const c of contracts) for (const l of c.lines) row(l.costCodeId).originalCommitments += l.amount;
  for (const co of s.changeOrders.filter((x) => contractIds.has(x.contractId) && on(x.date))) {
    if (co.status === 'approved') row(co.costCodeId).approvedCOs += co.amount;
    if (co.status === 'pending') row(co.costCodeId).pendingCOs += co.amount;
  }
  // Incurred cost comes from the general ledger, not from the bill sub-ledger.
  const accrualEntries = new Set(s.journal.filter((j) => j.source.type === 'accrual').map((j) => j.id));
  for (const je of s.journal) if (on(je.date)) for (const l of je.lines) {
    if (l.projectId !== projectId || !l.costCodeId) continue;
    row(l.costCodeId).actual += l.debit - l.credit;
    if (accrualEntries.has(je.id) || (je.source.type === 'reversal' && je.source.id && accrualEntries.has(je.source.id))) row(l.costCodeId).accrued += l.debit - l.credit;
  }
  // Accruals outstanding at the as-of date: posted at their month-end, not yet reversed. Only possible when the report is dated.
  if (asOf) for (const w of s.accrualWorksheets) {
    if (w.projectId !== projectId || w.status !== 'posted') continue;
    const [y, m] = w.period.split('-').map(Number), end = `${w.period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    if (end <= asOf && asOf.slice(0, 7) === w.period) for (const l of w.lines) if (l.contractId) row(l.costCodeId).accruedOnContracts += l.amount;
  }
  for (const b of s.bills.filter(posted)) {
    if (!on(b.invoiceDate)) continue;
    const paidAsOf = asOf ? s.payments.filter((p) => p.billId === b.id && p.date <= asOf && !(p.voidDate && p.voidDate <= asOf)).reduce((a, p) => a + p.amount, 0) : b.paid;
    const paidParts = allocate(paidAsOf, b.lines.map((l) => l.amount));
    b.lines.forEach((l, i) => {
      if (l.projectId !== projectId || !l.costCodeId) return;
      const r = row(l.costCodeId); r.paid += paidParts[i];
      if (l.contractId && contractIds.has(l.contractId)) r.billedOnContracts += l.amount;
    });
  }
  for (const c of s.vendorCredits) if (c.status === 'approved' && on(c.date)) for (const l of c.lines)
    if (l.projectId === projectId && l.costCodeId && l.contractId && contractIds.has(l.contractId)) row(l.costCodeId).billedOnContracts -= l.amount;
  for (const pc of s.potentialChanges) if (pc.projectId === projectId && pc.status === 'open' && on(pc.date)) row(pc.costCodeId).exposure += pc.amount;
  const rows: BudgetRow[] = [];
  for (const [ccId, r] of acc) {
    r.revisedBudget = r.originalBudget + r.revisions;
    r.revisedCommitments = r.originalCommitments + r.approvedCOs;
    r.remainingCommitments = Math.max(0, r.revisedCommitments - r.billedOnContracts - r.accruedOnContracts);
    const nonContractActual = r.actual - r.billedOnContracts - r.accruedOnContracts;
    r.uncommittedForecast = Math.max(0, r.revisedBudget - r.revisedCommitments - nonContractActual);
    r.calcToComplete = r.remainingCommitments + r.uncommittedForecast; r.calcForecast = r.actual + r.calcToComplete;
    const bl = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === ccId);
    if (bl && bl.forecastToComplete !== undefined) { r.overridden = true; r.toComplete = bl.forecastToComplete; r.overrideReason = bl.forecastReason; r.overrideBy = bl.forecastBy; r.overrideAt = bl.forecastAt; }
    else r.toComplete = r.calcToComplete;
    r.forecastAtCompletion = r.actual + r.toComplete;
    r.variance = r.revisedBudget - r.forecastAtCompletion;
    r.forecastWithExposure = r.forecastAtCompletion + r.exposure; r.varianceWithExposure = r.revisedBudget - r.forecastWithExposure;
    r.pctComplete = r.forecastAtCompletion > 0 ? r.actual / r.forecastAtCompletion : 0;
    rows.push({ ...r, costCode: must(s.costCodes.find((c) => c.id === ccId), 'Cost code') });
  }
  rows.sort((a, b) => a.costCode.code.localeCompare(b.costCode.code));
  const keys = ['originalBudget', 'revisions', 'revisedBudget', 'originalCommitments', 'approvedCOs', 'pendingCOs', 'revisedCommitments', 'actual', 'paid',
    'billedOnContracts', 'accrued', 'accruedOnContracts', 'remainingCommitments', 'uncommittedForecast', 'calcToComplete', 'calcForecast', 'toComplete', 'forecastAtCompletion', 'variance', 'exposure', 'forecastWithExposure', 'varianceWithExposure'] as const;
  const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((a, r) => a + r[k], 0)])) as unknown as Omit<BudgetRow, 'costCode'>;
  totals.pctComplete = totals.forecastAtCompletion > 0 ? totals.actual / totals.forecastAtCompletion : 0;
  totals.overridden = rows.some((r) => r.overridden);
  return { project, rows, totals, asOf };
}

/** What is still sitting in Construction in Progress for a project: every CIP posting tagged to it, including transfers out. */
export function projectCipBalance(s: State, projectId: ID): Cents {
  const cip = new Set(s.accounts.filter((a) => a.role === 'cip').map((a) => a.id));
  let bal = 0;
  for (const je of s.journal) for (const l of je.lines) if (l.projectId === projectId && cip.has(l.accountId)) bal += l.debit - l.credit;
  return bal;
}

/** Budget remaining for a cost code before a proposed new cost (used to flag overruns at invoice entry). */
export function budgetHeadroom(s: State, projectId: ID, costCodeId: ID): Cents | null {
  const r = budgetReport(s, projectId).rows.find((x) => x.costCode.id === costCodeId);
  return r ? r.revisedBudget - r.actual : null;
}
