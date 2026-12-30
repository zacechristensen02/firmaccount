// Corrections to payables: voiding a payment, vendor credits and back-charges, and vendor compliance records.
// Nothing here edits or deletes a posted entry. A void posts a reversing entry; a credit posts its own entry.
import { accountByRole, assertAccess, assertRole, audit, fail, must, nextId, today } from './core';
import { complianceIssues, creditUnapplied, normalizeInvoiceNumber, openBalance, requiredRolesFor, ruleMode, validateLines, type ComplianceIssue } from './ap';
import { postEntry, type LineInput } from './ledger';
import { fmt, pctOf, type Cents } from './money';
import { retainagePosition } from './retainage';
import type { ComplianceMode, ComplianceRule, CreditLine, ID, ISODate, Payment, Role, State, User, Vendor, VendorCredit } from './types';

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

// ---------------------------------------------------------------- Payment voids
/** The bank item, if any, that the payment's cash line was matched to in reconciliation. */
export function clearedItem(s: State, p: Payment) {
  const bank = s.bankAccounts.find((b) => b.id === p.bankAccountId), je = s.journal.find((j) => j.id === p.jeId);
  const line = je?.lines.find((l) => l.accountId === bank?.accountId);
  return line ? s.bankTxns.find((t) => t.matchedLineId === line.id) : undefined;
}
/**
 * Voids a payment: posts the exact reverse of its entry (Dr Cash, Cr Accounts Payable) and reopens the bill.
 * The original payment and entry stay in the record. To pay again, record a new payment on the reopened bill.
 */
export function voidPayment(s: State, actor: User, input: { paymentId: ID; date: ISODate; reason: string; acknowledgeCleared?: boolean }): Payment {
  const p = must(s.payments.find((x) => x.id === input.paymentId), 'Payment');
  assertAccess(actor, p.entityId); assertRole(actor, 'void payments', 'controller');
  if (p.voidedAt) fail('already_voided', `Payment ${p.reference} was already voided on ${p.voidDate}`);
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  if (!isDate(input.date) || input.date < p.date) fail('bad_date', 'The void date must be on or after the payment date');
  const bill = must(s.bills.find((b) => b.id === p.billId), 'Bill'), orig = must(s.journal.find((j) => j.id === p.jeId), 'Payment entry'), cleared = clearedItem(s, p);
  if (cleared && !input.acknowledgeCleared) fail('cleared_payment', `The bank shows this payment cleared on ${cleared.date}. Voiding it will not bring the money back. Void again and acknowledge to proceed.`);
  const rev = postEntry(s, actor, { entityId: p.entityId, date: input.date, memo: `Void of payment ${p.reference}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'payment_void', id: p.id }, idempotencyKey: `void:${p.id}`,
    lines: orig.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo })) });
  rev.reversesId = orig.id; orig.reversedById = rev.id;
  p.voidedBy = actor.id; p.voidedAt = new Date().toISOString(); p.voidDate = input.date; p.voidReason = input.reason.trim(); p.voidJeId = rev.id; p.voidedAfterClearing = cleared ? true : undefined;
  bill.paid -= p.amount; if (bill.status === 'paid') bill.status = 'approved';
  if (cleared) cleared.needsReview = `Payment ${p.reference} was voided on ${input.date} (${input.reason.trim()}), but the bank shows it cleared.`;
  audit(s, actor.id, 'payment.void', `${fmt(p.amount)} ${p.reference}: ${input.reason.trim()}${cleared ? ' — VOIDED AFTER THE BANK SHOWED IT CLEARED (acknowledged)' : ''}`, { entityId: p.entityId, ref: p.id });
  return p;
}
/** Clears the "needs review" mark on a bank item once someone has dealt with it. */
export function resolveBankReview(s: State, actor: User, input: { txnId: ID; note: string }): void {
  const t = must(s.bankTxns.find((x) => x.id === input.txnId), 'Bank transaction'), bank = must(s.bankAccounts.find((b) => b.id === t.bankAccountId), 'Bank account');
  assertAccess(actor, bank.entityId); assertRole(actor, 'resolve bank review items', 'controller');
  if (!t.needsReview) fail('bad_status', 'This item is not marked for review');
  if (!input.note.trim()) fail('reason_required', 'Say how it was resolved');
  audit(s, actor.id, 'bank.review_resolved', `${t.needsReview} Resolved: ${input.note.trim()}`, { entityId: bank.entityId, ref: t.id });
  t.needsReview = undefined;
}

// ---------------------------------------------------------------- Vendor credits and back-charges
export interface CreditInput { entityId: ID; vendorId: ID; number: string; date: ISODate; description: string; kind: VendorCredit['kind']; lines: CreditLine[] }
/** For a back-charge, the share that comes out of retainage held: the contract's retainage rate, limited to what is still held and unrequested. */
function retainageShare(s: State, contractId: ID | undefined, total: Cents): Cents {
  if (!contractId) return 0;
  const c = must(s.contracts.find((x) => x.id === contractId), 'Contract');
  return Math.max(0, Math.min(pctOf(total, c.retainageBps), retainagePosition(s, contractId).available));
}
export function createCredit(s: State, actor: User, input: CreditInput): VendorCredit {
  assertAccess(actor, input.entityId); assertRole(actor, 'enter vendor credits', 'accounting', 'pm', 'controller');
  const vendor = must(s.vendors.find((v) => v.id === input.vendorId), 'Vendor'), number = input.number.trim();
  if (!number) fail('number_required', 'A credit number is required');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (input.kind !== 'credit_memo' && input.kind !== 'back_charge') fail('bad_input', 'Choose credit memo or back-charge');
  if (s.vendorCredits.some((c) => c.vendorId === vendor.id && c.status !== 'rejected' && normalizeInvoiceNumber(c.number) === normalizeInvoiceNumber(number))) fail('duplicate_credit', `${vendor.name} credit ${number} already exists`);
  const lines = input.lines.map((l) => ({ accountNumber: l.accountNumber, amount: l.amount, description: l.description ?? '', projectId: l.projectId, costCodeId: l.costCodeId, contractId: l.contractId }));
  validateLines(s, input.entityId, lines);
  let contractId: ID | undefined;
  for (const l of lines) if (l.contractId) { const c = must(s.contracts.find((x) => x.id === l.contractId), 'Contract'); if (c.vendorId !== vendor.id || c.entityId !== input.entityId) fail('contract_mismatch', `Contract ${c.number} belongs to a different vendor or entity`); }
  const total = lines.reduce((a, l) => a + l.amount, 0);
  if (input.kind === 'back_charge') {
    const ids = new Set(lines.map((l) => l.contractId));
    if (ids.size !== 1 || !lines[0].contractId) fail('contract_required', 'Every line of a back-charge must be coded to the same contract');
    contractId = lines[0].contractId;
    const billed = billedOnContract(s, contractId!);
    if (total > billed) fail('exceeds_billed', `A back-charge of ${fmt(total)} is more than the ${fmt(billed)} billed on the contract so far`);
  }
  const c: VendorCredit = { id: nextId(s, 'VCR'), entityId: input.entityId, vendorId: vendor.id, number, date: input.date, description: input.description.trim(), kind: input.kind, contractId, lines, total,
    retainageReduced: retainageShare(s, contractId, total), status: 'awaiting_approval', requiredRoles: requiredRolesFor(s, total), approvals: [], createdBy: actor.id, createdAt: new Date().toISOString(), applications: [], applied: 0 };
  s.vendorCredits.push(c);
  audit(s, actor.id, 'credit.create', `${vendor.name} ${input.kind === 'back_charge' ? 'back-charge' : 'credit memo'} ${number} ${fmt(total)} — routed to ${c.requiredRoles.join(' + ')}`, { entityId: c.entityId, ref: c.id });
  return c;
}
/** Net amount billed on a contract: invoices less approved credits and back-charges coded to it. */
export function billedOnContract(s: State, contractId: ID): Cents {
  let n = 0;
  for (const b of s.bills) if (b.jeId) for (const l of b.lines) if (l.contractId === contractId) n += l.amount;
  return n - contractCredits(s, contractId);
}
export const contractCredits = (s: State, contractId: ID): Cents => s.vendorCredits.filter((c) => c.status === 'approved').reduce((a, c) => a + c.lines.filter((l) => l.contractId === contractId).reduce((x, l) => x + l.amount, 0), 0);
const pending = (c: VendorCredit): Role[] => c.requiredRoles.filter((r) => !c.approvals.some((a) => a.role === r));
export const creditPendingRoles = pending;
/** Same rules as a bill: the amount tiers decide who approves, and the person who entered it cannot. */
export function creditApprovalBlocker(c: VendorCredit, actor: User): string | null {
  if (c.status !== 'awaiting_approval') return `Credit is ${c.status.replace('_', ' ')}`;
  if (actor.entityIds !== 'all' && !actor.entityIds.includes(c.entityId)) return 'No access to this entity';
  if (c.createdBy === actor.id) return 'Separation of duties: the person who entered a credit cannot approve it';
  if (c.approvals.some((a) => a.userId === actor.id)) return 'You already approved this credit; another approver is required';
  if (!pending(c).some((r) => actor.roles.includes(r))) return `Needs ${pending(c).join(' + ')} approval`;
  return null;
}
export function approveCredit(s: State, actor: User, input: { creditId: ID }): VendorCredit {
  const c = must(s.vendorCredits.find((x) => x.id === input.creditId), 'Vendor credit');
  const blocker = creditApprovalBlocker(c, actor); if (blocker) fail('cannot_approve', blocker);
  const role = pending(c).find((r) => actor.roles.includes(r))!;
  c.approvals.push({ role, userId: actor.id, at: new Date().toISOString() });
  audit(s, actor.id, 'credit.approve', `${role} approval`, { entityId: c.entityId, ref: c.id });
  if (pending(c).length) return c;
  const vendor = must(s.vendors.find((v) => v.id === c.vendorId), 'Vendor');
  c.retainageReduced = retainageShare(s, c.contractId, c.total);                 // what is held may have changed since it was entered
  const lines: LineInput[] = [{ accountNumber: accountByRole(s, c.entityId, 'ap').number, debit: c.total - c.retainageReduced, memo: vendor.name }];
  if (c.retainageReduced) lines.push({ accountNumber: accountByRole(s, c.entityId, 'retainage').number, debit: c.retainageReduced, memo: `Retainage on back-charge — ${vendor.name}` });
  for (const l of c.lines) lines.push({ accountNumber: l.accountNumber, credit: l.amount, memo: l.description, projectId: l.projectId, costCodeId: l.costCodeId });
  const je = postEntry(s, actor, { entityId: c.entityId, date: c.date, memo: `${c.kind === 'back_charge' ? 'Back-charge' : 'Vendor credit'} ${c.number} — ${vendor.name}`, lines, source: { type: 'vendor_credit', id: c.id }, idempotencyKey: `credit:${c.id}` });
  c.jeId = je.id; c.status = 'approved';
  return c;
}
export function rejectCredit(s: State, actor: User, input: { creditId: ID; reason: string }): VendorCredit {
  const c = must(s.vendorCredits.find((x) => x.id === input.creditId), 'Vendor credit');
  assertAccess(actor, c.entityId); assertRole(actor, 'reject vendor credits', 'pm', 'controller', 'executive', 'accounting');
  if (c.status !== 'awaiting_approval') fail('bad_status', `Credit is ${c.status.replace('_', ' ')}; only a credit awaiting approval can be rejected`);
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  c.status = 'rejected'; c.note = input.reason.trim(); c.approvals = [];
  audit(s, actor.id, 'credit.reject', input.reason, { entityId: c.entityId, ref: c.id });
  return c;
}
/** Uses an approved credit against open bills of the same vendor and entity. No ledger entry: both sides are already in Accounts Payable. */
export function applyCredit(s: State, actor: User, input: { creditId: ID; applications: { billId: ID; amount: Cents }[] }): VendorCredit {
  const c = must(s.vendorCredits.find((x) => x.id === input.creditId), 'Vendor credit');
  assertAccess(actor, c.entityId); assertRole(actor, 'apply vendor credits', 'accounting', 'controller');
  if (c.status !== 'approved') fail('bad_status', 'Only an approved credit can be applied');
  if (!input.applications.length) fail('no_items', 'Choose at least one bill');
  if (new Set(input.applications.map((a) => a.billId)).size !== input.applications.length) fail('duplicate_item', 'A bill is listed twice');
  const sum = input.applications.reduce((a, x) => a + x.amount, 0);
  for (const a of input.applications) {                                           // validate everything before changing anything
    const b = must(s.bills.find((x) => x.id === a.billId), 'Bill');
    if (!Number.isSafeInteger(a.amount) || a.amount <= 0) fail('bad_amount', 'Each amount must be more than zero');
    if (b.vendorId !== c.vendorId || b.entityId !== c.entityId) fail('vendor_mismatch', `${b.invoiceNumber} belongs to a different vendor or entity`);
    if (a.amount > openBalance(b)) fail('exceeds_bill', `${fmt(a.amount)} is more than the ${fmt(openBalance(b))} still open on ${b.invoiceNumber}`);
  }
  if (sum > creditUnapplied(c)) fail('exceeds_credit', `${fmt(sum)} is more than the ${fmt(creditUnapplied(c))} left on credit ${c.number}`);
  for (const a of input.applications) {
    const b = s.bills.find((x) => x.id === a.billId)!;
    b.credited = (b.credited ?? 0) + a.amount; if (openBalance(b) === 0) b.status = 'paid';
    c.applications.push({ billId: b.id, amount: a.amount, date: today(), appliedBy: actor.id });
  }
  c.applied += sum;
  audit(s, actor.id, 'credit.apply', `${fmt(sum)} of ${c.number} applied to ${input.applications.length} bill${input.applications.length > 1 ? 's' : ''}`, { entityId: c.entityId, ref: c.id });
  return c;
}

// ---------------------------------------------------------------- Compliance
export function updateVendorCompliance(s: State, actor: User, input: { vendorId: ID; w9OnFile: boolean; coiExpires?: ISODate }): Vendor {
  const v = must(s.vendors.find((x) => x.id === input.vendorId), 'Vendor');
  assertRole(actor, 'update vendor compliance records', 'accounting', 'controller');
  if (input.coiExpires && !isDate(input.coiExpires)) fail('bad_date', `Invalid date "${input.coiExpires}"`);
  const before = `W-9 ${v.w9OnFile ? 'on file' : 'missing'}, insurance ${v.coiExpires ?? 'none'}`;
  v.w9OnFile = input.w9OnFile; v.coiExpires = input.coiExpires || undefined;
  audit(s, actor.id, 'vendor.compliance', `${v.name}: ${before} → W-9 ${v.w9OnFile ? 'on file' : 'missing'}, insurance ${v.coiExpires ?? 'none'}`, { ref: v.id });
  return v;
}
export function setComplianceRule(s: State, actor: User, input: { rule: ComplianceRule['id']; mode: ComplianceMode }): void {
  assertRole(actor, 'change compliance rules', 'controller');
  if (input.rule !== 'w9' && input.rule !== 'coi') fail('bad_input', 'Unknown rule');
  if (!['off', 'warn', 'block'].includes(input.mode)) fail('bad_input', 'Mode is off, warn or block');
  const r = s.complianceRules.find((x) => x.id === input.rule), was = ruleMode(s, input.rule);
  if (r) r.mode = input.mode; else s.complianceRules.push({ id: input.rule, mode: input.mode });
  audit(s, actor.id, 'compliance.rule', `${input.rule === 'w9' ? 'W-9 on file' : 'Insurance certificate'}: ${was} → ${input.mode}`);
}
export interface ComplianceRow { vendor: Vendor; hasContract: boolean; coi: 'ok' | 'expiring' | 'expired' | 'missing' | 'not_required'; daysToExpiry?: number; issues: ComplianceIssue[]; onHold: boolean; openPayable: Cents }
/** Every vendor with something missing, expired, or expiring within `horizonDays`. */
export function complianceReport(s: State, entityIds: ID[], asOf: ISODate, horizonDays = 30): ComplianceRow[] {
  const rows: ComplianceRow[] = [];
  for (const vendor of s.vendors) {
    const hasContract = s.contracts.some((c) => c.vendorId === vendor.id && c.status !== 'draft');
    const days = vendor.coiExpires ? Math.round((Date.parse(vendor.coiExpires) - Date.parse(asOf)) / 86400000) : undefined;
    const coi: ComplianceRow['coi'] = !hasContract ? 'not_required' : days === undefined ? 'missing' : days < 0 ? 'expired' : days <= horizonDays ? 'expiring' : 'ok';
    const issues = complianceIssues(s, vendor.id, asOf);
    if (vendor.w9OnFile && (coi === 'ok' || coi === 'not_required')) continue;
    rows.push({ vendor, hasContract, coi, daysToExpiry: days, issues, onHold: issues.some((i) => i.mode === 'block'),
      openPayable: s.bills.filter((b) => b.vendorId === vendor.id && entityIds.includes(b.entityId)).reduce((a, b) => a + openBalance(b), 0) });
  }
  return rows.sort((a, b) => Number(b.onHold) - Number(a.onHold) || b.openPayable - a.openPayable);
}
