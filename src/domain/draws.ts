// Construction loan draws. A draw gathers approved project invoices, asks the lender for part or all of their net amount,
// and — once funded — posts the loan advance to the ledger (Dr Cash, Cr Construction Loan Payable).
// Lifecycle: draft → submitted (authorized person) → lender_approved → funded. A draw that is not yet funded can be voided.
import { openBalance } from './ap';
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { reserveInterest } from './interest';
import { balances, postEntry, roleBalance } from './ledger';
import { allocate, fmt, type Cents } from './money';
import { budgetReport } from './projects';
import type { Bill, CostCode, Draw, ID, ISODate, Loan, Project, State, User } from './types';
import { billWaiverCheck } from './waivers';

const ACTIVE = (d: Draw) => d.status !== 'void';
/** The project an invoice belongs to for draw purposes: its coded lines, or — for a retainage release — its contract's project. */
function billProjectId(s: State, b: Bill): ID | undefined {
  if (b.kind === 'retainage_release') { const r = s.retainageReleases.find((x) => x.id === b.releaseId); return s.contracts.find((c) => c.id === r?.contractId)?.projectId; }
  return b.lines.find((l) => l.projectId)?.projectId;
}
/** Net amount an invoice contributes to a draw: what is actually payable (gross less retainage withheld). */
export const drawableAmount = (b: Bill): Cents => b.total - b.retainageHeld;

export interface Eligibility { bill: Bill; eligible: boolean; reason: string; amount: Cents }
/** Every posted-or-pending invoice touching the project, with whether it can go into a draw and why not if it cannot. */
export function eligibility(s: State, projectId: ID, forDrawId?: ID): Eligibility[] {
  const out: Eligibility[] = [];
  for (const b of s.bills) {
    const touches = billProjectId(s, b) === projectId || b.lines.some((l) => l.projectId === projectId);
    if (!touches || b.status === 'rejected') continue;
    const other = s.draws.find((d) => ACTIVE(d) && d.id !== forDrawId && d.items.some((i) => i.billId === b.id));
    const mixed = b.lines.some((l) => l.projectId && l.projectId !== projectId);
    const reason = other ? `Already in draw #${other.number} (${other.status.replace('_', ' ')})`
      : !b.jeId ? `Not approved yet (${b.status.replace('_', ' ')})`
      : mixed ? 'Coded to more than one project'
      : drawableAmount(b) <= 0 ? 'Nothing payable after retainage' : '';
    out.push({ bill: b, eligible: !reason, reason, amount: drawableAmount(b) });
  }
  return out.sort((a, b) => a.bill.invoiceDate.localeCompare(b.bill.invoiceDate));
}

export interface LoanPosition { loan: Loan; commitment: Cents; funded: Cents; /** requested in other draws that are submitted or lender-approved but not funded */ reserved: Cents; available: Cents }
export function loanPosition(s: State, loanId: ID, excludeDrawId?: ID): LoanPosition {
  const loan = must(s.loans.find((l) => l.id === loanId), 'Loan');
  const funded = balances(s, [loan.entityId]).find((r) => r.number === loan.accountNumber)?.gross ?? 0; // from the ledger, not from draw records
  const reserved = s.draws.filter((d) => d.loanId === loanId && d.id !== excludeDrawId && (d.status === 'submitted' || d.status === 'lender_approved')).reduce((a, d) => a + d.loanAmount, 0);
  return { loan, commitment: loan.commitment, funded, reserved, available: loan.commitment - funded - reserved };
}

function projectAndLoan(s: State, projectId: ID): { project: Project; loan: Loan } {
  const project = must(s.projects.find((p) => p.id === projectId), 'Project');
  const loan = s.loans.find((l) => l.id === project.loanId);
  if (!loan || loan.kind !== 'construction') return fail('no_loan', `${project.name} has no construction loan. Draws need one.`);
  if (loan.entityId !== project.entityId) return fail('entity_mismatch', 'The loan belongs to a different legal entity than the project');
  return { project, loan };
}
function buildItems(s: State, projectId: ID, billIds: ID[], drawId?: ID): Draw['items'] {
  if (new Set(billIds).size !== billIds.length) fail('duplicate_item', 'An invoice is listed twice');
  const elig = new Map(eligibility(s, projectId, drawId).map((e) => [e.bill.id, e]));
  return billIds.map((id) => {
    const e = elig.get(id);
    if (!e) return fail('not_eligible', `Invoice ${id} does not belong to this project`);
    if (!e.eligible) fail('not_eligible', `${e.bill.invoiceNumber} cannot be included: ${e.reason}`);
    return { billId: id, amount: e.amount };
  });
}
const total = (d: Pick<Draw, 'items'>): Cents => d.items.reduce((a, i) => a + i.amount, 0);
function checkLoanAmount(s: State, d: Pick<Draw, 'items' | 'loanAmount' | 'loanId'>, drawId?: ID): void {
  if (!Number.isSafeInteger(d.loanAmount) || d.loanAmount < 0) fail('bad_amount', 'Loan amount must be zero or more');
  if (d.loanAmount > total(d)) fail('over_request', `The loan portion (${fmt(d.loanAmount)}) cannot exceed the draw total (${fmt(total(d))})`);
  const pos = loanPosition(s, d.loanId, drawId);
  if (d.loanAmount > pos.available) fail('over_availability', `The loan portion (${fmt(d.loanAmount)}) exceeds remaining loan availability of ${fmt(pos.available)}${pos.reserved ? ` (${fmt(pos.reserved)} is reserved by other open draws)` : ''}`);
}

export interface DrawInput { projectId: ID; date: ISODate; billIds: ID[]; /** omit to request as much of the draw as the loan can fund */ loanAmount?: Cents; note: string }
export function createDraw(s: State, actor: User, input: DrawInput): Draw {
  const { project, loan } = projectAndLoan(s, input.projectId);
  assertAccess(actor, project.entityId); assertRole(actor, 'prepare draw requests', 'pm', 'accounting', 'controller');
  if (!input.billIds.length) fail('no_items', 'Select at least one invoice');
  const id = nextId(s, 'DRAW');
  const items = buildItems(s, project.id, input.billIds);
  const d: Draw = { id, projectId: project.id, entityId: project.entityId, loanId: loan.id, number: s.draws.filter((x) => x.projectId === project.id).length + 1, date: input.date,
    status: 'draft', items, loanAmount: 0, note: input.note.trim(), createdBy: actor.id };
  d.loanAmount = input.loanAmount ?? Math.max(0, Math.min(total(d), loanPosition(s, loan.id).available));
  checkLoanAmount(s, d);
  s.draws.push(d);
  audit(s, actor.id, 'draw.create', `Draw #${d.number} ${project.name}: ${items.length} invoices, ${fmt(total(d))} total, ${fmt(d.loanAmount)} from loan`, { entityId: d.entityId, ref: d.id });
  return d;
}
export function updateDraw(s: State, actor: User, input: { drawId: ID; billIds: ID[]; loanAmount: Cents; date: ISODate; note: string }): Draw {
  const d = must(s.draws.find((x) => x.id === input.drawId), 'Draw');
  assertAccess(actor, d.entityId); assertRole(actor, 'prepare draw requests', 'pm', 'accounting', 'controller');
  if (d.status !== 'draft') fail('bad_status', `Draw #${d.number} is ${d.status.replace('_', ' ')}; only a draft can be edited`);
  if (!input.billIds.length) fail('no_items', 'Select at least one invoice');
  const items = buildItems(s, d.projectId, input.billIds, d.id);
  checkLoanAmount(s, { items, loanAmount: input.loanAmount, loanId: d.loanId }, d.id);   // validate first; change nothing if it fails
  d.items = items; d.loanAmount = input.loanAmount; d.date = input.date; d.note = input.note.trim();
  audit(s, actor.id, 'draw.update', `Draw #${d.number}: ${d.items.length} invoices, ${fmt(total(d))}`, { entityId: d.entityId, ref: d.id });
  return d;
}

export function drawWaiverGaps(s: State, d: Draw): string[] {
  return d.items.map((i) => billWaiverCheck(s, must(s.bills.find((b) => b.id === i.billId), 'Bill'))).filter((w) => !w.satisfied).map((w) => w.missing);
}
/** Submission to the lender is an authorized human decision: controller or executive only. */
export function submitDraw(s: State, actor: User, input: { drawId: ID; acknowledgeMissingWaivers?: boolean }): Draw {
  const d = must(s.draws.find((x) => x.id === input.drawId), 'Draw');
  assertAccess(actor, d.entityId); assertRole(actor, 'submit draw requests to the lender', 'controller', 'executive');
  if (d.status !== 'draft') fail('bad_status', `Draw #${d.number} is already ${d.status.replace('_', ' ')}`);
  const items = buildItems(s, d.projectId, d.items.map((i) => i.billId), d.id); // re-check eligibility and refresh amounts
  checkLoanAmount(s, { items, loanAmount: d.loanAmount, loanId: d.loanId }, d.id);
  const gaps = drawWaiverGaps(s, { ...d, items });
  if (gaps.length && !input.acknowledgeMissingWaivers) fail('waiver_missing', `${gaps.length} lien waiver${gaps.length > 1 ? 's are' : ' is'} missing: ${gaps.join('; ')}. Submit again and acknowledge to proceed.`);
  d.items = items; d.status = 'submitted'; d.submittedBy = actor.id; d.submittedAt = new Date().toISOString(); d.waiversAcknowledged = gaps.length > 0 || undefined;
  audit(s, actor.id, 'draw.submit', `Draw #${d.number} submitted: ${fmt(d.loanAmount)} requested${gaps.length ? ` — ${gaps.length} MISSING LIEN WAIVER(S) ACKNOWLEDGED` : ''}`, { entityId: d.entityId, ref: d.id });
  return d;
}
export function lenderApproveDraw(s: State, actor: User, input: { drawId: ID; date: ISODate }): Draw {
  const d = must(s.draws.find((x) => x.id === input.drawId), 'Draw');
  assertAccess(actor, d.entityId); assertRole(actor, 'record lender approval', 'controller', 'executive');
  if (d.status !== 'submitted') fail('bad_status', `Draw #${d.number} is ${d.status.replace('_', ' ')}; only a submitted draw can be marked approved by the lender`);
  d.status = 'lender_approved'; d.lenderApprovedDate = input.date; d.lenderApprovedBy = actor.id;
  audit(s, actor.id, 'draw.lender_approved', `Draw #${d.number}: lender approval recorded for ${input.date}`, { entityId: d.entityId, ref: d.id });
  return d;
}
/** Records the lender's advance: Dr Cash, Cr Construction Loan Payable. Idempotent per draw. */
export function fundDraw(s: State, actor: User, input: { drawId: ID; date: ISODate }): Draw {
  const d = must(s.draws.find((x) => x.id === input.drawId), 'Draw');
  assertAccess(actor, d.entityId); assertRole(actor, 'record draw funding', 'controller');
  if (d.status !== 'lender_approved') fail('bad_status', `Draw #${d.number} is ${d.status.replace('_', ' ')}; the lender's approval must be recorded before funding`);
  const pos = loanPosition(s, d.loanId, d.id), project = must(s.projects.find((p) => p.id === d.projectId), 'Project');
  if (d.loanAmount > pos.available) fail('over_availability', `Funding ${fmt(d.loanAmount)} would exceed remaining loan availability of ${fmt(pos.available)}`);
  if (d.loanAmount > 0) {
    const je = postEntry(s, actor, { entityId: d.entityId, date: input.date, memo: `Construction loan draw #${d.number} — ${pos.loan.lender}`, source: { type: 'loan_draw', id: d.id }, idempotencyKey: `draw:${d.id}`,
      lines: [{ accountNumber: '1000', debit: d.loanAmount, memo: `LOAN DRAW ${d.number} ${project.name}` }, { accountNumber: pos.loan.accountNumber, credit: d.loanAmount, memo: `Draw #${d.number}` }] });
    d.jeId = je.id;
  }
  d.status = 'funded'; d.fundedDate = input.date; d.fundedBy = actor.id;
  audit(s, actor.id, 'draw.fund', `Draw #${d.number} funded ${fmt(d.loanAmount)}`, { entityId: d.entityId, ref: d.id });
  return d;
}
/** Withdraws a draw that has not been funded and frees its invoices for another draw. A funded draw cannot be voided. */
export function voidDraw(s: State, actor: User, input: { drawId: ID; reason: string }): Draw {
  const d = must(s.draws.find((x) => x.id === input.drawId), 'Draw');
  assertAccess(actor, d.entityId); assertRole(actor, 'void draw requests', 'controller', 'executive');
  if (d.status === 'funded') fail('already_funded', 'A funded draw is in the ledger and cannot be voided');
  if (d.status === 'void') fail('bad_status', 'Draw is already void');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  d.note = `${d.note ? d.note + ' — ' : ''}Voided: ${input.reason.trim()} (covered ${d.items.length} invoices, ${fmt(total(d))})`;
  d.status = 'void'; d.items = []; d.loanAmount = 0;
  audit(s, actor.id, 'draw.void', input.reason, { entityId: d.entityId, ref: d.id });
  return d;
}

// ---------------------------------------------------------------- Draw package (all figures derived at call time)
export interface DrawCodeRow { costCode: CostCode; budget: Cents; previous: Cents; current: Cents; retainage: Cents; toDate: Cents; remaining: Cents; actual: Cents }
export interface DrawPackage {
  draw: Draw; project: Project; loan: LoanPosition;
  rows: DrawCodeRow[]; totals: Omit<DrawCodeRow, 'costCode'>;
  /** gross work this draw − retainage withheld + retainage released = net total of the draw */
  gross: Cents; retainageWithheld: Cents; retainageReleased: Cents; total: Cents; loanAmount: Cents; equityAmount: Cents;
  equityRequired: Cents; equityFunded: Cents; equityRemaining: Cents; availabilityAfter: Cents;
  invoices: { bill: Bill; vendor: string; gross: Cents; retainage: Cents; net: Cents; open: Cents; waiver: string; waiverOk: boolean }[];
  sov: { contractNumber: string; costCode: CostCode; scheduled: Cents; previous: Cents; current: Cents; toDate: Cents; pct: number; balance: Cents }[];
  changeOrders: { number: string; contractNumber: string; description: string; status: string; amount: Cents }[];
  waiverGaps: string[];
}
export function drawPackage(s: State, drawId: ID): DrawPackage {
  const draw = must(s.draws.find((d) => d.id === drawId), 'Draw'), project = must(s.projects.find((p) => p.id === draw.projectId), 'Project');
  // "Previous" = every earlier, non-void draw on this project.
  const earlier = new Set(s.draws.filter((d) => d.projectId === draw.projectId && ACTIVE(d) && d.number < draw.number).flatMap((d) => d.items.map((i) => i.billId)));
  const mine = new Set(draw.items.map((i) => i.billId));
  const report = budgetReport(s, project.id);
  const acc = new Map<ID, { previous: Cents; current: Cents; retainage: Cents }>();
  const sovAcc = new Map<string, { previous: Cents; current: Cents }>();
  let gross = 0, retainageWithheld = 0, retainageReleased = 0;
  for (const b of s.bills) {
    const prev = earlier.has(b.id), cur = mine.has(b.id);
    if (!prev && !cur) continue;
    if (b.kind === 'retainage_release') { if (cur) retainageReleased += b.total; continue; }
    const ret = allocate(b.retainageHeld, b.lines.map((l) => l.amount));
    b.lines.forEach((l, i) => {
      if (l.projectId !== project.id || !l.costCodeId) return;
      const r = acc.get(l.costCodeId) ?? { previous: 0, current: 0, retainage: 0 };
      if (cur) { r.current += l.amount; r.retainage += ret[i]; gross += l.amount; retainageWithheld += ret[i]; } else r.previous += l.amount;
      acc.set(l.costCodeId, r);
      if (l.contractId) { const k = `${l.contractId}|${l.costCodeId}`, x = sovAcc.get(k) ?? { previous: 0, current: 0 }; if (cur) x.current += l.amount; else x.previous += l.amount; sovAcc.set(k, x); }
    });
  }
  const rows: DrawCodeRow[] = report.rows.map((r) => { const a = acc.get(r.costCode.id) ?? { previous: 0, current: 0, retainage: 0 };
    return { costCode: r.costCode, budget: r.revisedBudget, previous: a.previous, current: a.current, retainage: a.retainage, toDate: a.previous + a.current, remaining: r.revisedBudget - a.previous - a.current, actual: r.actual }; });
  const keys = ['budget', 'previous', 'current', 'retainage', 'toDate', 'remaining', 'actual'] as const;
  const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((a, r) => a + r[k], 0)])) as Omit<DrawCodeRow, 'costCode'>;
  const loan = loanPosition(s, draw.loanId, draw.id), sum = total(draw);
  // Equity: what the budget needs beyond the loan commitment, and how much of the cost paid so far the loan did not fund.
  const equityRequired = Math.max(0, report.totals.revisedBudget - loan.commitment);
  const equityFunded = Math.max(0, report.totals.paid - (loan.funded - reserveInterest(s, loan.loan.id))); // interest added to the loan paid no invoice
  const contracts = s.contracts.filter((c) => c.projectId === project.id && c.status !== 'draft');
  const sov = contracts.flatMap((c) => c.lines.map((l) => {
    const co = s.changeOrders.filter((x) => x.contractId === c.id && x.costCodeId === l.costCodeId && x.status === 'approved').reduce((a, x) => a + x.amount, 0);
    const x = sovAcc.get(`${c.id}|${l.costCodeId}`) ?? { previous: 0, current: 0 }, scheduled = l.amount + co, toDate = x.previous + x.current;
    return { contractNumber: c.number, costCode: must(s.costCodes.find((cc) => cc.id === l.costCodeId), 'Cost code'), scheduled, previous: x.previous, current: x.current, toDate, pct: scheduled > 0 ? toDate / scheduled : 0, balance: scheduled - toDate };
  })).filter((r) => r.previous || r.current || contracts.length <= 3);
  const invoices = draw.items.map((i) => { const b = must(s.bills.find((x) => x.id === i.billId), 'Bill'), w = billWaiverCheck(s, b);
    return { bill: b, vendor: s.vendors.find((v) => v.id === b.vendorId)?.name ?? '', gross: b.total, retainage: b.retainageHeld, net: i.amount, open: openBalance(b), waiverOk: w.satisfied, waiver: !w.required ? 'Not required' : w.satisfied ? 'Received' : w.missing.includes('requested') ? 'Requested, not received' : 'Missing' }; });
  const changeOrders = s.changeOrders.filter((co) => contracts.some((c) => c.id === co.contractId)).map((co) => ({ number: co.number, contractNumber: contracts.find((c) => c.id === co.contractId)!.number, description: co.description, status: co.status, amount: co.amount }));
  return { draw, project, loan, rows, totals, gross, retainageWithheld, retainageReleased, total: sum, loanAmount: draw.loanAmount, equityAmount: sum - draw.loanAmount,
    equityRequired, equityFunded, equityRemaining: Math.max(0, equityRequired - equityFunded), availabilityAfter: loan.available - (draw.status === 'funded' ? 0 : draw.loanAmount),
    invoices, sov, changeOrders, waiverGaps: draw.status === 'void' ? [] : drawWaiverGaps(s, draw) };
}

/** Cash the project entity holds, for context on the draw screen. */
export const projectCash = (s: State, entityId: ID): Cents => roleBalance(s, [entityId], ['cash']);
/** Draw records vs the ledger: funded draws must equal the construction loan balance for loans funded only through draws. */
/** Funded draws plus interest added to the loan from the interest reserve must equal the loan's ledger balance. */
export function drawTieOut(s: State, loanId: ID): { draws: Cents; interest: Cents; ledger: Cents; difference: Cents } {
  const draws = s.draws.filter((d) => d.loanId === loanId && d.status === 'funded').reduce((a, d) => a + d.loanAmount, 0), interest = reserveInterest(s, loanId), ledger = loanPosition(s, loanId).funded;
  return { draws, interest, ledger, difference: draws + interest - ledger };
}
