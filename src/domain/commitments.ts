// Commitment and budget control: potential change orders, budget transfers and the contingency drawdown.
// These are planning and budget records. None of them posts to the general ledger.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { fmt, type Cents } from './money';
import { addChangeOrder, budgetReport } from './projects';
import type { BudgetTransfer, ChangeOrder, CostCode, ID, ISODate, PotentialChange, Project, State, User } from './types';

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const project = (s: State, id: ID): Project => must(s.projects.find((p) => p.id === id), 'Project');
const code = (s: State, id: ID): CostCode => must(s.costCodes.find((c) => c.id === id), 'Cost code');

// ---------------------------------------------------------------- Potential change orders
export interface PotentialInput { projectId: ID; costCodeId: ID; contractId?: ID; description: string; amount: Cents; likelihood: PotentialChange['likelihood']; date: ISODate }
function checkPotential(s: State, p: Project, i: Pick<PotentialInput, 'costCodeId' | 'contractId' | 'description' | 'amount' | 'likelihood'>): void {
  code(s, i.costCodeId);
  if (!i.description.trim()) fail('description_required', 'Describe the potential change');
  if (!Number.isSafeInteger(i.amount) || i.amount === 0) fail('bad_amount', 'Enter an estimated amount (it can be negative for an expected credit)');
  if (!['low', 'medium', 'high'].includes(i.likelihood)) fail('bad_input', 'Likelihood is low, medium or high');
  if (i.contractId && must(s.contracts.find((c) => c.id === i.contractId), 'Contract').projectId !== p.id) fail('contract_mismatch', 'That contract belongs to a different project');
}
export function raisePotential(s: State, actor: User, input: PotentialInput): PotentialChange {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'log potential change orders', 'pm', 'accounting', 'controller', 'executive');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  checkPotential(s, p, input);
  const pc: PotentialChange = { id: nextId(s, 'PCO'), projectId: p.id, entityId: p.entityId, costCodeId: input.costCodeId, contractId: input.contractId || undefined, description: input.description.trim(), amount: input.amount,
    likelihood: input.likelihood, status: 'open', date: input.date, raisedBy: actor.id, raisedAt: new Date().toISOString() };
  s.potentialChanges.push(pc);
  audit(s, actor.id, 'pco.raise', `${p.name} ${code(s, pc.costCodeId).code}: ${fmt(pc.amount)} (${pc.likelihood}) — ${pc.description}`, { entityId: pc.entityId, ref: pc.id });
  return pc;
}
const open = (s: State, actor: User, id: ID, what: string, ...roles: Parameters<typeof assertRole>[2][]): PotentialChange => {
  const pc = must(s.potentialChanges.find((x) => x.id === id), 'Potential change order');
  assertAccess(actor, pc.entityId); assertRole(actor, what, ...roles);
  if (pc.status !== 'open') fail('bad_status', `This item was already ${pc.status}`);
  return pc;
};
/** Changes the estimate, likelihood or description while the item is open. Each change is in the audit log. */
export function updatePotential(s: State, actor: User, input: { potentialId: ID; amount: Cents; likelihood: PotentialChange['likelihood']; description: string; contractId?: ID }): PotentialChange {
  const pc = open(s, actor, input.potentialId, 'update potential change orders', 'pm', 'accounting', 'controller', 'executive');
  checkPotential(s, project(s, pc.projectId), { ...input, costCodeId: pc.costCodeId });
  const was = `${fmt(pc.amount)} (${pc.likelihood})`;
  pc.amount = input.amount; pc.likelihood = input.likelihood; pc.description = input.description.trim(); pc.contractId = input.contractId || undefined;
  audit(s, actor.id, 'pco.update', `${was} → ${fmt(pc.amount)} (${pc.likelihood}) — ${pc.description}`, { entityId: pc.entityId, ref: pc.id });
  return pc;
}
/** Turns the item into a real change order on its contract. The change order is created pending and follows the usual approval. */
export function convertPotential(s: State, actor: User, input: { potentialId: ID; number: string; date: ISODate; amount?: Cents; contractId?: ID }): ChangeOrder {
  const pc = open(s, actor, input.potentialId, 'convert potential change orders', 'pm', 'controller', 'executive');
  const contractId = input.contractId ?? pc.contractId;
  if (!contractId) fail('contract_required', 'Choose the contract this change order belongs to');
  const c = must(s.contracts.find((x) => x.id === contractId), 'Contract');
  if (c.projectId !== pc.projectId) fail('contract_mismatch', 'That contract belongs to a different project');
  if (!input.number.trim()) fail('number_required', 'A change order number is required');
  if (s.changeOrders.some((x) => x.contractId === c.id && x.number.toLowerCase() === input.number.trim().toLowerCase())) fail('duplicate_number', `${input.number} already exists on contract ${c.number}`);
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  const co = addChangeOrder(s, actor, { contractId: c.id, number: input.number.trim(), costCodeId: pc.costCodeId, amount: input.amount ?? pc.amount, description: pc.description, date: input.date });
  pc.status = 'converted'; pc.contractId = c.id; pc.changeOrderId = co.id; pc.closedBy = actor.id; pc.closedAt = new Date().toISOString();
  audit(s, actor.id, 'pco.convert', `Became change order ${co.number} on ${c.number} for ${fmt(co.amount)} (estimate was ${fmt(pc.amount)})`, { entityId: pc.entityId, ref: pc.id });
  return co;
}
export function dropPotential(s: State, actor: User, input: { potentialId: ID; reason: string }): PotentialChange {
  const pc = open(s, actor, input.potentialId, 'drop potential change orders', 'pm', 'controller', 'executive');
  if (!input.reason.trim()) fail('reason_required', 'Say why this is no longer expected');
  pc.status = 'dropped'; pc.note = input.reason.trim(); pc.closedBy = actor.id; pc.closedAt = new Date().toISOString();
  audit(s, actor.id, 'pco.drop', `${fmt(pc.amount)} dropped: ${pc.note}`, { entityId: pc.entityId, ref: pc.id });
  return pc;
}
export interface ExposureSummary { open: PotentialChange[]; total: Cents; byLikelihood: Record<PotentialChange['likelihood'], Cents>; /** forecast at completion as calculated, without exposure */ forecast: Cents; forecastWithExposure: Cents; budget: Cents }
export function exposureSummary(s: State, projectId: ID): ExposureSummary {
  const openItems = s.potentialChanges.filter((x) => x.projectId === projectId && x.status === 'open'), t = budgetReport(s, projectId).totals;
  const by = { low: 0, medium: 0, high: 0 }; for (const x of openItems) by[x.likelihood] += x.amount;
  return { open: openItems, total: openItems.reduce((a, x) => a + x.amount, 0), byLikelihood: by, forecast: t.forecastAtCompletion, forecastWithExposure: t.forecastWithExposure, budget: t.revisedBudget };
}

// ---------------------------------------------------------------- Buyout
export interface BuyoutRow { costCode: CostCode; budget: Cents; /** contract values at award */ originalAward: Cents; approvedChanges: Cents; /** originalAward + approvedChanges */ awarded: Cents; contracts: string[];
  status: 'full' | 'partial' | 'none' | 'not_applicable'; /** budget − awarded once fully bought out; also shown when awards already exceed budget */ savings: Cents; /** budget not yet under contract, still exposed to pricing */ unbought: Cents; markedBy?: ID; markedAt?: string }
export interface BuyoutReport { rows: BuyoutRow[]; totals: { budget: Cents; awarded: Cents; savings: Cents; overruns: Cents; net: Cents; unbought: Cents; boughtOutBudget: Cents }; counts: Record<BuyoutRow['status'], number> }
/**
 * Budget against awarded contract value by cost code. A cost code is "fully bought out" only when a person marks it so,
 * because the system cannot know whether another contract is still coming. Land, financing and contingency are not
 * bought through contracts and are left out unless something was awarded on them.
 */
export function buyoutReport(s: State, projectId: ID): BuyoutReport {
  const rep = budgetReport(s, projectId), contracts = s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft');
  const rows = rep.rows.map((r): BuyoutRow => {
    const bl = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === r.costCode.id), awarded = r.revisedCommitments;
    const buyable = r.costCode.category === 'hard' || r.costCode.category === 'soft';
    const status: BuyoutRow['status'] = awarded === 0 ? (buyable ? 'none' : 'not_applicable') : bl?.buyoutComplete ? 'full' : 'partial';
    return { costCode: r.costCode, budget: r.revisedBudget, originalAward: r.originalCommitments, approvedChanges: r.approvedCOs, awarded, contracts: contracts.filter((c) => c.lines.some((l) => l.costCodeId === r.costCode.id)).map((c) => c.number), status,
      savings: status === 'full' || awarded > r.revisedBudget ? r.revisedBudget - awarded : 0, unbought: status === 'partial' || status === 'none' ? Math.max(0, r.revisedBudget - awarded) : 0, markedBy: bl?.buyoutBy, markedAt: bl?.buyoutAt };
  });
  const sum = (f: (r: BuyoutRow) => Cents) => rows.reduce((a, r) => a + f(r), 0), counts = { full: 0, partial: 0, none: 0, not_applicable: 0 };
  for (const r of rows) counts[r.status]++;
  const savings = sum((r) => Math.max(0, r.savings)), overruns = sum((r) => Math.max(0, -r.savings));
  return { rows, counts, totals: { budget: sum((r) => (r.status === 'not_applicable' ? 0 : r.budget)), awarded: sum((r) => r.awarded), savings, overruns, net: savings - overruns, unbought: sum((r) => r.unbought), boughtOutBudget: sum((r) => (r.status === 'full' ? r.budget : 0)) } };
}
export function markBoughtOut(s: State, actor: User, input: { projectId: ID; costCodeId: ID; complete: boolean }): void {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'mark cost codes bought out', 'pm', 'controller', 'executive');
  const r = budgetReport(s, p.id).rows.find((x) => x.costCode.id === input.costCodeId), c = code(s, input.costCodeId);
  if (input.complete && !(r && r.revisedCommitments > 0)) fail('nothing_awarded', `${c.code} ${c.name} has no awarded contract value yet`);
  const bl = line(s, p.id, c.id);
  if (!!bl.buyoutComplete === input.complete) fail('bad_status', input.complete ? 'This cost code is already marked fully bought out' : 'This cost code is not marked bought out');
  if (input.complete) { bl.buyoutComplete = true; bl.buyoutBy = actor.id; bl.buyoutAt = new Date().toISOString(); } else { delete bl.buyoutComplete; delete bl.buyoutBy; delete bl.buyoutAt; }
  audit(s, actor.id, 'budget.buyout', `${p.name} ${c.code} ${c.name}: ${input.complete ? `marked fully bought out at ${fmt(r!.revisedCommitments)} against a budget of ${fmt(r!.revisedBudget)}` : 'reopened for further awards'}`, { entityId: p.entityId, ref: bl.id });
}

// ---------------------------------------------------------------- Budget transfers
/** Budget on a cost code that could be moved elsewhere: revised budget less what is committed or spent, less transfers out already waiting. */
export function transferable(s: State, projectId: ID, costCodeId: ID, excludeTransferId?: ID): { budget: Cents; floor: Cents; pendingOut: Cents; available: Cents } {
  const r = budgetReport(s, projectId).rows.find((x) => x.costCode.id === costCodeId);
  const budget = r?.revisedBudget ?? 0, floor = r ? Math.max(r.revisedCommitments, r.actual + r.remainingCommitments) : 0;
  const pendingOut = s.budgetTransfers.filter((t) => t.projectId === projectId && t.fromCostCodeId === costCodeId && t.status === 'pending' && t.id !== excludeTransferId).reduce((a, t) => a + t.amount, 0);
  return { budget, floor, pendingOut, available: budget - floor - pendingOut };
}
export function proposeBudgetTransfer(s: State, actor: User, input: { projectId: ID; fromCostCodeId: ID; toCostCodeId: ID; amount: Cents; date: ISODate; reason: string }): BudgetTransfer {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'propose budget transfers', 'pm', 'controller');
  const from = code(s, input.fromCostCodeId), to = code(s, input.toCostCodeId);
  if (from.id === to.id) fail('same_code', 'Choose two different cost codes');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Transfer amount must be more than zero');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  const room = transferable(s, p.id, from.id);
  if (input.amount > room.available) fail('below_committed', `${from.code} ${from.name} has ${fmt(room.budget)} of budget and ${fmt(room.floor)} committed or spent${room.pendingOut ? `, with ${fmt(room.pendingOut)} already waiting to move out` : ''}. At most ${fmt(Math.max(0, room.available))} can be moved.`);
  const t: BudgetTransfer = { id: nextId(s, 'BT'), projectId: p.id, entityId: p.entityId, fromCostCodeId: from.id, toCostCodeId: to.id, amount: input.amount, date: input.date, reason: input.reason.trim(), status: 'pending', proposedBy: actor.id };
  s.budgetTransfers.push(t);
  audit(s, actor.id, 'budget.transfer_propose', `${p.name}: ${fmt(t.amount)} from ${from.code} to ${to.code} — ${t.reason}`, { entityId: t.entityId, ref: t.id });
  return t;
}
const line = (s: State, projectId: ID, costCodeId: ID) => { let l = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === costCodeId);
  if (!l) s.budgetLines.push((l = { id: nextId(s, 'BL'), projectId, costCodeId, original: 0, revisions: [] })); return l; };
/** Controller approval writes two equal and opposite budget revisions, so the project total cannot change. */
export function approveBudgetTransfer(s: State, actor: User, input: { transferId: ID }): BudgetTransfer {
  const t = must(s.budgetTransfers.find((x) => x.id === input.transferId), 'Budget transfer');
  assertAccess(actor, t.entityId); assertRole(actor, 'approve budget transfers', 'controller');
  if (t.status !== 'pending') fail('bad_status', `This transfer is already ${t.status}`);
  if (t.proposedBy === actor.id) fail('self_approval', 'The person who proposed a transfer cannot approve it');
  const from = code(s, t.fromCostCodeId), to = code(s, t.toCostCodeId), room = transferable(s, t.projectId, from.id, t.id);
  if (t.amount > room.available) fail('below_committed', `${from.code} ${from.name} can now give up at most ${fmt(Math.max(0, room.available))}; commitments or cost changed since this was proposed`);
  line(s, t.projectId, from.id).revisions.push({ id: nextId(s, 'BR'), amount: -t.amount, date: t.date, memo: `Transfer to ${to.code} ${to.name}: ${t.reason}`, approvedBy: actor.id, transferId: t.id });
  line(s, t.projectId, to.id).revisions.push({ id: nextId(s, 'BR'), amount: t.amount, date: t.date, memo: `Transfer from ${from.code} ${from.name}: ${t.reason}`, approvedBy: actor.id, transferId: t.id });
  t.status = 'approved'; t.decidedBy = actor.id; t.decidedAt = new Date().toISOString();
  audit(s, actor.id, 'budget.transfer_approve', `${fmt(t.amount)} from ${from.code} to ${to.code}`, { entityId: t.entityId, ref: t.id });
  return t;
}
export function rejectBudgetTransfer(s: State, actor: User, input: { transferId: ID; reason: string }): BudgetTransfer {
  const t = must(s.budgetTransfers.find((x) => x.id === input.transferId), 'Budget transfer');
  assertAccess(actor, t.entityId); assertRole(actor, 'reject budget transfers', 'controller', 'executive');
  if (t.status !== 'pending') fail('bad_status', `This transfer is already ${t.status}`);
  if (t.proposedBy === actor.id) fail('self_approval', 'The person who proposed a transfer cannot decide it');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  t.status = 'rejected'; t.decidedBy = actor.id; t.decidedAt = new Date().toISOString(); t.note = input.reason.trim();
  audit(s, actor.id, 'budget.transfer_reject', input.reason, { entityId: t.entityId, ref: t.id });
  return t;
}
export interface BudgetLogRow { costCode: CostCode; original: Cents; transfersIn: Cents; transfersOut: Cents; otherRevisions: Cents; revised: Cents;
  entries: { date: ISODate; kind: 'transfer' | 'revision'; amount: Cents; memo: string; by: ID; transferId?: ID }[] }
/** How each cost code's budget got from original to revised: transfers (which net to zero across the project) and other revisions (which change the total). */
export function budgetLog(s: State, projectId: ID): { rows: BudgetLogRow[]; totals: { original: Cents; transfersIn: Cents; transfersOut: Cents; otherRevisions: Cents; revised: Cents } } {
  const rows = s.budgetLines.filter((b) => b.projectId === projectId).map((b): BudgetLogRow => {
    const entries = b.revisions.map((r) => ({ date: r.date, kind: (r.transferId ? 'transfer' : 'revision') as 'transfer' | 'revision', amount: r.amount, memo: r.memo, by: r.approvedBy, transferId: r.transferId }));
    const sum = (f: (e: typeof entries[number]) => boolean) => entries.filter(f).reduce((a, e) => a + e.amount, 0);
    const transfersIn = sum((e) => e.kind === 'transfer' && e.amount > 0), transfersOut = -sum((e) => e.kind === 'transfer' && e.amount < 0), otherRevisions = sum((e) => e.kind === 'revision');
    return { costCode: code(s, b.costCodeId), original: b.original, transfersIn, transfersOut, otherRevisions, revised: b.original + transfersIn - transfersOut + otherRevisions, entries };
  }).sort((a, b) => a.costCode.code.localeCompare(b.costCode.code));
  const t = (k: 'original' | 'transfersIn' | 'transfersOut' | 'otherRevisions' | 'revised') => rows.reduce((a, r) => a + r[k], 0);
  return { rows, totals: { original: t('original'), transfersIn: t('transfersIn'), transfersOut: t('transfersOut'), otherRevisions: t('otherRevisions'), revised: t('revised') } };
}

// ---------------------------------------------------------------- Contingency drawdown
export const DEFAULT_CONTINGENCY_ALERT_BPS = 500;
export interface ContingencyReport {
  project: Project; /** original contingency budget plus any revisions that were not transfers */ starting: Cents;
  uses: { transfer: BudgetTransfer; to: CostCode; amount: Cents }[]; transfersOut: Cents; transfersIn: Cents; pendingOut: Cents; spent: Cents;
  /** starting − transfers out + transfers in − cost charged straight to contingency */ remaining: Cents;
  /** forecast cost still to come on every other cost code */ costToComplete: Cents; /** remaining ÷ costToComplete */ pctOfCostToComplete: number;
  alertBps: number; belowAlert: boolean; /** contingency the alert level calls for at today's cost to complete */ alertAmount: Cents;
}
export function contingencyReport(s: State, projectId: ID): ContingencyReport {
  const p = project(s, projectId), rep = budgetReport(s, projectId), log = budgetLog(s, projectId);
  const isCont = (id: ID) => s.costCodes.find((c) => c.id === id)?.category === 'contingency';
  const mine = log.rows.filter((r) => r.costCode.category === 'contingency');
  const starting = mine.reduce((a, r) => a + r.original + r.otherRevisions, 0), transfersOut = mine.reduce((a, r) => a + r.transfersOut, 0), transfersIn = mine.reduce((a, r) => a + r.transfersIn, 0);
  const spent = rep.rows.filter((r) => r.costCode.category === 'contingency').reduce((a, r) => a + r.actual, 0);
  const all = s.budgetTransfers.filter((t) => t.projectId === projectId);
  const uses = all.filter((t) => t.status === 'approved' && isCont(t.fromCostCodeId)).map((transfer) => ({ transfer, to: code(s, transfer.toCostCodeId), amount: transfer.amount }));
  const pendingOut = all.filter((t) => t.status === 'pending' && isCont(t.fromCostCodeId)).reduce((a, t) => a + t.amount, 0);
  const remaining = starting - transfersOut + transfersIn - spent;
  const costToComplete = rep.rows.filter((r) => r.costCode.category !== 'contingency').reduce((a, r) => a + r.toComplete, 0);
  const alertBps = p.contingencyAlertBps ?? DEFAULT_CONTINGENCY_ALERT_BPS, alertAmount = Math.round((costToComplete * alertBps) / 10000);
  return { project: p, starting, uses, transfersOut, transfersIn, pendingOut, spent, remaining, costToComplete, pctOfCostToComplete: costToComplete > 0 ? remaining / costToComplete : 0, alertBps, belowAlert: costToComplete > 0 && remaining < alertAmount, alertAmount };
}
export function setContingencyAlert(s: State, actor: User, input: { projectId: ID; bps: number }): Project {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'set the contingency alert level', 'pm', 'controller', 'executive');
  if (!Number.isSafeInteger(input.bps) || input.bps < 0 || input.bps > 5000) fail('bad_input', 'The alert level must be between 0% and 50%');
  audit(s, actor.id, 'contingency.alert', `${p.name}: alert level ${(p.contingencyAlertBps ?? DEFAULT_CONTINGENCY_ALERT_BPS) / 100}% → ${input.bps / 100}%`, { entityId: p.entityId, ref: p.id });
  p.contingencyAlertBps = input.bps;
  return p;
}
