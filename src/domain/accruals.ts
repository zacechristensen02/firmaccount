// Month-end accruals for work in place that has not been billed. A worksheet per project and month: the project team
// enters percent complete by contract line, the system works out earned less billed, a controller approves, and approval
// posts one entry at month-end (Dr Construction in Progress, Cr Accrued Liabilities) together with its reversal on the
// first day of the next month. Posted entries are never edited: a posted worksheet is corrected by voiding it, which posts
// reversing entries, and preparing a new one.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { transferredOut } from './fixedAssets';
import { isPeriod, nextPeriod, periodEnd, periodStart } from './interest';
import { isPeriodClosed, postAutoReversal, postEntry, type LineInput } from './ledger';
import { fmt, type Cents } from './money';
import type { AccrualLine, AccrualWorksheet, Contract, CostCode, ID, ISODate, Project, State, User } from './types';

export const CIP_ACCOUNT = '1510', ACCRUED_ACCOUNT = '2100';
const project = (s: State, id: ID): Project => must(s.projects.find((p) => p.id === id), 'Project');
const sheet = (s: State, id: ID): AccrualWorksheet => must(s.accrualWorksheets.find((w) => w.id === id), 'Accrual worksheet');
const liveContracts = (s: State, projectId: ID): Contract[] => s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft');

/** Contract line value including approved change orders. */
export function scheduledValue(s: State, contractId: ID, costCodeId: ID): Cents {
  const c = must(s.contracts.find((x) => x.id === contractId), 'Contract');
  return c.lines.filter((l) => l.costCodeId === costCodeId).reduce((a, l) => a + l.amount, 0) + s.changeOrders.filter((co) => co.contractId === contractId && co.costCodeId === costCodeId && co.status === 'approved').reduce((a, co) => a + co.amount, 0);
}
/** Posted bills on the contract line dated on or before `through`, less approved credits dated on or before it. */
export function billedThrough(s: State, contractId: ID, costCodeId: ID, through: ISODate): Cents {
  let n = 0;
  for (const b of s.bills) if (b.jeId && b.invoiceDate <= through) for (const l of b.lines) if (l.contractId === contractId && l.costCodeId === costCodeId) n += l.amount;
  for (const c of s.vendorCredits) if (c.status === 'approved' && c.date <= through) for (const l of c.lines) if (l.contractId === contractId && l.costCodeId === costCodeId) n -= l.amount;
  return n;
}
/** Invoices entered for the line and dated in or before the month that have not been approved and posted yet. */
export function inApproval(s: State, contractId: ID, costCodeId: ID, through: ISODate): Cents {
  let n = 0;
  for (const b of s.bills) if (!b.jeId && b.invoiceDate <= through && b.status !== 'rejected' && (b.status as string) !== 'void') for (const l of b.lines) if (l.contractId === contractId && l.costCodeId === costCodeId) n += l.amount;
  return n;
}

export interface AccrualLineInput { costCodeId: ID; contractId?: ID; /** percent complete in basis points; contract lines only */ pctBps?: number; /** or the value of work in place */ earned?: Cents; /** cost not under a contract: the amount to accrue */ amount?: Cents; description?: string }
export interface SaveAccrualInput { projectId: ID; period: string; lines: AccrualLineInput[] }
function buildLine(s: State, p: Project, period: string, i: AccrualLineInput): AccrualLine {
  must(s.costCodes.find((c) => c.id === i.costCodeId), 'Cost code');
  const intOk = (v: unknown) => v === undefined || Number.isSafeInteger(v);
  if (!intOk(i.pctBps) || !intOk(i.earned) || !intOk(i.amount)) fail('bad_amount', 'Amounts must be whole cents and percentages whole basis points');
  if (i.contractId) {
    const c = must(s.contracts.find((x) => x.id === i.contractId), 'Contract');
    if (c.projectId !== p.id || c.status === 'draft') fail('wrong_contract', 'That contract is not an executed contract on this project');
    const scheduled = scheduledValue(s, c.id, i.costCodeId);
    if (scheduled <= 0) fail('no_contract_line', `Contract ${c.number} has no value on that cost code`);
    if ((i.pctBps === undefined) === (i.earned === undefined) || i.amount !== undefined) fail('bad_input', 'A contract line takes a percent complete or the value of work in place, one or the other');
    if (i.pctBps !== undefined && (i.pctBps < 0 || i.pctBps > 10000)) fail('bad_percent', 'Percent complete is between 0% and 100%');
    const earned = i.pctBps !== undefined ? Math.round((scheduled * i.pctBps) / 10000) : i.earned!;
    if (earned < 0 || earned > scheduled) fail('over_scheduled', `Work in place of ${fmt(earned)} is outside the contract line's value of ${fmt(scheduled)}. A change order comes first.`);
    const billed = billedThrough(s, c.id, i.costCodeId, periodEnd(period));
    return { costCodeId: i.costCodeId, contractId: c.id, description: i.description?.trim() || undefined, scheduled, pctBps: i.pctBps, earned, billed, amount: Math.max(0, earned - billed) };
  }
  if (i.pctBps !== undefined || i.earned !== undefined || i.amount === undefined) fail('bad_input', 'A line without a contract takes the amount to accrue');
  if (i.amount! <= 0) fail('bad_amount', 'The amount to accrue must be more than zero');
  if (!i.description?.trim()) fail('description_required', 'Say what the cost is when it is not under a contract');
  return { costCodeId: i.costCodeId, description: i.description!.trim(), scheduled: 0, earned: i.amount!, billed: 0, amount: i.amount! };
}
const lineKey = (l: { costCodeId: ID; contractId?: ID; description?: string }) => `${l.contractId ?? ''}|${l.costCodeId}|${l.contractId ? '' : (l.description ?? '').trim().toLowerCase()}`;
const current = (s: State, projectId: ID, period: string) => s.accrualWorksheets.find((w) => w.projectId === projectId && w.period === period && w.status !== 'voided');

/** Create or replace the draft worksheet for a project and month. Nothing is posted. */
export function saveAccrual(s: State, actor: User, input: SaveAccrualInput): AccrualWorksheet {
  const p = project(s, input.projectId);
  assertAccess(actor, p.entityId); assertRole(actor, 'prepare accruals', 'pm', 'accounting', 'controller');
  if (!isPeriod(input.period)) fail('bad_period', `"${input.period}" is not a month (YYYY-MM)`);
  if (isPeriodClosed(s, p.entityId, periodEnd(input.period))) fail('period_closed', `${input.period} is closed for this entity`);
  if (!Array.isArray(input.lines) || input.lines.length === 0) fail('no_lines', 'An accrual worksheet needs at least one line');
  const existing = current(s, p.id, input.period);
  if (existing?.status === 'submitted') fail('submitted', 'This worksheet is waiting for approval. It has to be sent back before it can be changed.');
  if (existing?.status === 'posted') fail('already_posted', `The ${input.period} accrual for this project is posted. Void it before preparing another.`);
  const lines = input.lines.map((l) => buildLine(s, p, input.period, l)), seen = new Set<string>();
  for (const l of lines) { const k = lineKey(l); if (seen.has(k)) fail('duplicate_line', 'The same contract line or cost appears twice'); seen.add(k); }
  const total = lines.reduce((a, l) => a + l.amount, 0), now = new Date().toISOString();
  if (existing) { existing.lines = lines; existing.total = total; existing.preparedBy = actor.id; existing.preparedAt = now; audit(s, actor.id, 'accrual.save', `${p.name} ${input.period}: ${fmt(total)} (draft updated)`, { entityId: p.entityId, ref: existing.id }); return existing; }
  const w: AccrualWorksheet = { id: nextId(s, 'ACW'), projectId: p.id, entityId: p.entityId, period: input.period, status: 'draft', lines, total, preparedBy: actor.id, preparedAt: now };
  s.accrualWorksheets.push(w);
  audit(s, actor.id, 'accrual.save', `${p.name} ${input.period}: ${fmt(total)} (draft)`, { entityId: p.entityId, ref: w.id });
  return w;
}
export function submitAccrual(s: State, actor: User, input: { worksheetId: ID }): AccrualWorksheet {
  const w = sheet(s, input.worksheetId);
  assertAccess(actor, w.entityId); assertRole(actor, 'submit accruals', 'pm', 'accounting', 'controller');
  if (w.status !== 'draft') fail('not_draft', `This worksheet is ${w.status}`);
  if (w.total <= 0) fail('nothing_to_accrue', 'Nothing on this worksheet is unbilled, so there is nothing to accrue');
  w.status = 'submitted'; w.submittedBy = actor.id; w.submittedAt = new Date().toISOString(); delete w.returnNote;
  audit(s, actor.id, 'accrual.submit', `${project(s, w.projectId).name} ${w.period}: ${fmt(w.total)} submitted for approval`, { entityId: w.entityId, ref: w.id });
  return w;
}
export function returnAccrual(s: State, actor: User, input: { worksheetId: ID; reason: string }): AccrualWorksheet {
  const w = sheet(s, input.worksheetId);
  assertAccess(actor, w.entityId); assertRole(actor, 'send back accruals', 'controller', 'executive');
  if (w.status !== 'submitted') fail('not_submitted', `This worksheet is ${w.status}`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why it is being sent back');
  w.status = 'draft'; w.returnNote = input.reason.trim(); delete w.submittedBy; delete w.submittedAt;
  audit(s, actor.id, 'accrual.return', `${project(s, w.projectId).name} ${w.period} sent back: ${w.returnNote}`, { entityId: w.entityId, ref: w.id });
  return w;
}
/** Lines whose billed-to-date has moved since the worksheet was saved (a bill or credit was posted in the meantime). */
export function staleLines(s: State, w: AccrualWorksheet): { line: AccrualLine; billedNow: Cents; scheduledNow: Cents }[] {
  return w.lines.filter((l) => l.contractId).map((l) => ({ line: l, billedNow: billedThrough(s, l.contractId!, l.costCodeId, periodEnd(w.period)), scheduledNow: scheduledValue(s, l.contractId!, l.costCodeId) }))
    .filter((x) => x.billedNow !== x.line.billed || x.scheduledNow !== x.line.scheduled);
}
/** Approve and post: the accrual at month-end and its reversal on the first of the next month, both or neither. */
export function approveAccrual(s: State, actor: User, input: { worksheetId: ID }): AccrualWorksheet {
  const w = sheet(s, input.worksheetId), p = project(s, w.projectId);
  assertAccess(actor, w.entityId); assertRole(actor, 'approve accruals', 'controller', 'executive');
  if (w.status !== 'submitted') fail('not_submitted', `This worksheet is ${w.status}`);
  if (w.preparedBy === actor.id || w.submittedBy === actor.id) fail('self_approval', 'The person who prepared or submitted an accrual cannot approve it');
  const stale = staleLines(s, w);
  if (stale.length) fail('stale', `Billing or the contract value has changed on ${stale.length} line${stale.length === 1 ? '' : 's'} since this worksheet was saved. Send it back and save it again so the accrual is worked out on current figures.`);
  if (transferredOut(s, p.id) > 0) fail('in_service', 'Part of this project has been placed in service. Accrue its remaining cost with a journal entry so the right asset account is used.');
  const end = periodEnd(w.period), lines: LineInput[] = w.lines.filter((l) => l.amount > 0).map((l) => {
    const c = l.contractId ? s.contracts.find((x) => x.id === l.contractId) : undefined;
    return { accountNumber: CIP_ACCOUNT, debit: l.amount, memo: c ? `Unbilled work, ${c.number}` : `Accrued: ${l.description}`, projectId: p.id, costCodeId: l.costCodeId };
  });
  lines.push({ accountNumber: ACCRUED_ACCOUNT, credit: w.total, memo: `Unbilled work in place, ${w.period}`, projectId: p.id });
  const je = postEntry(s, actor, { entityId: w.entityId, date: end, memo: `Accrual of unbilled work in place, ${p.name}, ${w.period}`, kind: 'adjusting', source: { type: 'accrual', id: w.id }, lines });
  const rev = postAutoReversal(s, actor, je);
  w.status = 'posted'; w.approvedBy = actor.id; w.approvedAt = new Date().toISOString(); w.jeId = je.id; w.reversalJeId = rev.id;
  audit(s, actor.id, 'accrual.approve', `${p.name} ${w.period}: ${fmt(w.total)} accrued (${je.id}), reversing ${rev.date} (${rev.id})`, { entityId: w.entityId, ref: w.id });
  return w;
}
/** Take a posted accrual back out: reversing entries on the same two dates. The worksheet and its entries stay on file. */
export function voidAccrual(s: State, actor: User, input: { worksheetId: ID; reason: string }): AccrualWorksheet {
  const w = sheet(s, input.worksheetId), p = project(s, w.projectId);
  assertAccess(actor, w.entityId); assertRole(actor, 'void accruals', 'controller');
  if (w.status !== 'posted') fail('not_posted', `Only a posted accrual can be voided; this one is ${w.status}`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the accrual is being voided');
  const je = must(s.journal.find((j) => j.id === w.jeId), 'Accrual entry'), rev = must(s.journal.find((j) => j.id === w.reversalJeId), 'Reversal entry');
  const flip = (j: typeof je): LineInput[] => j.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo, projectId: l.projectId, costCodeId: l.costCodeId }));
  const v1 = postEntry(s, actor, { entityId: w.entityId, date: je.date, memo: `Void of accrual ${je.id}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'accrual', id: w.id }, lines: flip(je) });
  const v2 = postEntry(s, actor, { entityId: w.entityId, date: rev.date, memo: `Void of accrual reversal ${rev.id}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'accrual', id: w.id }, lines: flip(rev) });
  w.status = 'voided'; w.voidedBy = actor.id; w.voidedAt = new Date().toISOString(); w.voidReason = input.reason.trim(); w.voidJeId = v1.id; w.voidReversalJeId = v2.id;
  audit(s, actor.id, 'accrual.void', `${p.name} ${w.period}: accrual of ${fmt(w.total)} voided (${v1.id}, ${v2.id}): ${w.voidReason}`, { entityId: w.entityId, ref: w.id });
  return w;
}

// ---------------------------------------------------------------- Read side
export interface WorksheetRow {
  key: string; costCode: CostCode; contract?: Contract; vendor?: string; description?: string; scheduled: Cents; billed: Cents; billedPct: number; inApproval: Cents;
  /** percent complete on the last posted accrual for this line, if any */ priorPctBps?: number; line?: AccrualLine; /** billed is ahead of the work in place entered: nothing to accrue */ overbilled: Cents; stale: boolean;
}
export interface WorksheetView { project: Project; period: string; periodClosed: boolean; worksheet?: AccrualWorksheet; rows: WorksheetRow[]; total: Cents; staleCount: number; voided: AccrualWorksheet[] }
/** Every contract line on the project for the month, with what has been billed, plus the saved worksheet's entries. */
export function worksheetView(s: State, projectId: ID, period: string): WorksheetView {
  const p = project(s, projectId), end = periodEnd(period), w = current(s, projectId, period), rows: WorksheetRow[] = [];
  const prior = s.accrualWorksheets.filter((x) => x.projectId === projectId && x.status === 'posted' && x.period < period).sort((a, b) => b.period.localeCompare(a.period))[0];
  const code = (id: ID) => must(s.costCodes.find((c) => c.id === id), 'Cost code');
  for (const c of liveContracts(s, projectId)) for (const ccId of [...new Set([...c.lines.map((l) => l.costCodeId), ...s.changeOrders.filter((co) => co.contractId === c.id && co.status === 'approved').map((co) => co.costCodeId)])]) {
    const scheduled = scheduledValue(s, c.id, ccId), billed = billedThrough(s, c.id, ccId, end), line = w?.lines.find((l) => l.contractId === c.id && l.costCodeId === ccId);
    if (scheduled <= 0 && !line) continue;
    rows.push({ key: `${c.id}|${ccId}`, costCode: code(ccId), contract: c, vendor: s.vendors.find((v) => v.id === c.vendorId)?.name, scheduled, billed, billedPct: scheduled > 0 ? billed / scheduled : 0, inApproval: inApproval(s, c.id, ccId, end),
      priorPctBps: prior?.lines.find((l) => l.contractId === c.id && l.costCodeId === ccId)?.pctBps, line, overbilled: line ? Math.max(0, billed - line.earned) : 0,
      stale: !!line && w!.status !== 'posted' && (line.billed !== billed || line.scheduled !== scheduled) });
  }
  rows.sort((a, b) => a.costCode.code.localeCompare(b.costCode.code) || (a.contract?.number ?? '').localeCompare(b.contract?.number ?? ''));
  for (const l of w?.lines.filter((x) => !x.contractId) ?? []) rows.push({ key: lineKey(l), costCode: code(l.costCodeId), description: l.description, scheduled: 0, billed: 0, billedPct: 0, inApproval: 0, line: l, overbilled: 0, stale: false });
  return { project: p, period, periodClosed: isPeriodClosed(s, p.entityId, end), worksheet: w, rows, total: w?.total ?? 0, staleCount: rows.filter((r) => r.stale).length,
    voided: s.accrualWorksheets.filter((x) => x.projectId === projectId && x.period === period && x.status === 'voided') };
}
export interface RegisterRow { worksheet: AccrualWorksheet; project: Project; accrualDate?: ISODate; reversalDate?: ISODate; /** still on the balance sheet at the as-of date */ outstanding: Cents;
  /** posted accrual whose lines have since had billing dated in the month posted: the work may be counted twice at month-end until it is voided and redone */ billedSince: number }
export interface AccrualRegister { rows: RegisterRow[]; asOf: ISODate; /** posted accruals not yet reversed at the as-of date */ outstanding: Cents; /** the same figure from the entries themselves, on Accrued Liabilities */ ledger: Cents; difference: Cents;
  /** projects with unbilled contract value and no accrual prepared for the month */ missing: { project: Project; period: string }[] }
export function accrualRegister(s: State, entityIds: ID[], asOf: ISODate, period?: string): AccrualRegister {
  const rows: RegisterRow[] = s.accrualWorksheets.filter((w) => entityIds.includes(w.entityId)).map((w) => {
    const accrualDate = w.jeId ? periodEnd(w.period) : undefined, reversalDate = w.jeId ? periodStart(nextPeriod(w.period)) : undefined;
    return { worksheet: w, project: project(s, w.projectId), accrualDate, reversalDate, outstanding: w.status === 'posted' && accrualDate! <= asOf && asOf < reversalDate! ? w.total : 0, billedSince: w.status === 'posted' ? staleLines(s, w).length : 0 };
  }).sort((a, b) => b.worksheet.period.localeCompare(a.worksheet.period) || a.project.name.localeCompare(b.project.name));
  const ids = new Set(rows.map((r) => r.worksheet.id)), mine = new Set(s.journal.filter((j) => j.source.type === 'accrual' && j.source.id && ids.has(j.source.id)).map((j) => j.id));
  let ledger = 0;
  for (const j of s.journal) if (j.date <= asOf && entityIds.includes(j.entityId) && (mine.has(j.id) || (j.source.type === 'reversal' && j.source.id && mine.has(j.source.id))))
    for (const l of j.lines) if (l.accountId.split(':')[1] === ACCRUED_ACCOUNT) ledger += l.credit - l.debit;
  const outstanding = rows.reduce((a, r) => a + r.outstanding, 0), missing: AccrualRegister['missing'] = [];
  if (period && isPeriod(period)) for (const p of s.projects.filter((x) => entityIds.includes(x.entityId))) {
    const end = periodEnd(period), open = liveContracts(s, p.id).some((c) => c.date <= end && c.lines.some((l) => scheduledValue(s, c.id, l.costCodeId) > billedThrough(s, c.id, l.costCodeId, end)));
    if (open && !current(s, p.id, period)) missing.push({ project: p, period });
  }
  return { rows, asOf, outstanding, ledger, difference: outstanding - ledger, missing };
}

// ---------------------------------------------------------------- True-up and the close checklist
export interface TrueUpLine {
  costCode: CostCode; contract?: Contract; description?: string; accrued: Cents;
  /** billing dated in the accrual month that was posted after the accrual */ billedLate: Cents; /** billing dated after month-end, up to the window's end */ billedAfter: Cents;
  /** accrued − billedLate − billedAfter: positive = accrued and not billed yet; negative = billed more than was accrued */ difference: Cents;
  result: 'not_billed' | 'billed_less' | 'matched' | 'billed_more';
}
export interface TrueUpSheet { worksheet: AccrualWorksheet; project: Project; through: ISODate; lines: TrueUpLine[]; accrued: Cents; billed: Cents; difference: Cents }
/**
 * What each posted accrual turned into: the billing that arrived for the same contract line afterwards. Billing after
 * month-end usually includes the next month's new work as well, so "billed more" is expected; "billed less" or "not
 * billed" a month later is the signal that the estimate was high or an invoice is missing.
 */
export function accrualTrueUp(s: State, entityIds: ID[], through?: ISODate): TrueUpSheet[] {
  const code = (id: ID) => must(s.costCodes.find((c) => c.id === id), 'Cost code');
  return s.accrualWorksheets.filter((w) => w.status === 'posted' && entityIds.includes(w.entityId)).sort((a, b) => b.period.localeCompare(a.period)).map((w) => {
    const end = periodEnd(w.period), to = through && through > end ? through : periodEnd(nextPeriod(w.period));
    const lines: TrueUpLine[] = w.lines.filter((l) => l.amount > 0).map((l) => {
      let billedLate = 0, billedAfter = 0;
      if (l.contractId) { const atEnd = billedThrough(s, l.contractId, l.costCodeId, end); billedLate = atEnd - l.billed; billedAfter = billedThrough(s, l.contractId, l.costCodeId, to) - atEnd; }
      else for (const b of s.bills) if (b.jeId && b.invoiceDate > end && b.invoiceDate <= to) for (const bl of b.lines) if (bl.projectId === w.projectId && bl.costCodeId === l.costCodeId && !bl.contractId) billedAfter += bl.amount;
      const billed = billedLate + billedAfter, difference = l.amount - billed;
      return { costCode: code(l.costCodeId), contract: l.contractId ? s.contracts.find((c) => c.id === l.contractId) : undefined, description: l.description, accrued: l.amount, billedLate, billedAfter, difference,
        result: billed === 0 ? 'not_billed' : difference > 0 ? 'billed_less' : difference < 0 ? 'billed_more' : 'matched' };
    });
    const accrued = lines.reduce((a, l) => a + l.accrued, 0), billed = lines.reduce((a, l) => a + l.billedLate + l.billedAfter, 0);
    return { worksheet: w, project: project(s, w.projectId), through: to, lines, accrued, billed, difference: accrued - billed };
  });
}
export interface ChecklistRow { project: Project; period: string; status: 'posted' | 'submitted' | 'draft' | 'missing' | 'not_needed'; total: Cents; worksheetId?: ID; /** posted, but billing dated in the month has been posted since */ billedSince: boolean }
/** For the month being closed: where each project's accrual stands. A reminder for the person closing; it does not block the close. */
export function accrualChecklist(s: State, entityIds: ID[], period: string): ChecklistRow[] {
  if (!isPeriod(period)) return [];
  const end = periodEnd(period);
  return s.projects.filter((p) => entityIds.includes(p.entityId)).map((p): ChecklistRow => {
    const w = current(s, p.id, period);
    if (w) return { project: p, period, status: w.status as 'posted' | 'submitted' | 'draft', total: w.total, worksheetId: w.id, billedSince: w.status === 'posted' && staleLines(s, w).length > 0 };
    const open = liveContracts(s, p.id).some((c) => c.date <= end && c.lines.some((l) => scheduledValue(s, c.id, l.costCodeId) > billedThrough(s, c.id, l.costCodeId, end)));
    return { project: p, period, status: open ? 'missing' : 'not_needed', total: 0, billedSince: false };
  }).sort((a, b) => a.project.name.localeCompare(b.project.name));
}
