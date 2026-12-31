// Accounts payable: vendors, bills, duplicate prevention, tiered approvals, posting, and (simulated) payments.
import { poBillCheck } from './purchaseOrders';
import { accountByRole, assertAccess, assertRole, audit, daysBetween, fail, must, nextId } from './core';
import { postEntry, type LineInput } from './ledger';
import { fmt, pctOf, type Cents } from './money';
import { budgetHeadroom, contractSummary } from './projects';
import { billWaiverCheck } from './waivers';
import type { ComplianceMode, ComplianceRule, VendorCredit, Bill, BillLine, ID, ISODate, Payment, Role, State, User, Vendor } from './types';

export function createVendor(s: State, actor: User, input: Omit<Vendor, 'id'>): Vendor {
  assertRole(actor, 'create vendors', 'accounting', 'controller', 'pm');
  const name = input.name.trim();
  if (!name) fail('name_required', 'Vendor name is required');
  if (s.vendors.some((v) => v.name.toLowerCase() === name.toLowerCase())) fail('duplicate_vendor', `Vendor "${name}" already exists`);
  // New vendors always start with unverified bank details; verification is a separate, controller-only step.
  const v: Vendor = { ...input, name, bankVerified: false, id: nextId(s, 'VEN') };
  s.vendors.push(v);
  audit(s, actor.id, 'vendor.create', v.name, { ref: v.id });
  return v;
}
export function verifyVendorBank(s: State, actor: User, vendorId: ID): void {
  assertRole(actor, 'verify vendor bank details', 'controller');
  const v = must(s.vendors.find((x) => x.id === vendorId), 'Vendor');
  v.bankVerified = true;
  audit(s, actor.id, 'vendor.bank_verified', `${v.name} — verified by call-back (recorded by ${actor.name})`, { ref: v.id });
}

export const normalizeInvoiceNumber = (n: string): string => n.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
export const requiredRolesFor = (s: State, total: Cents): Role[] =>
  (s.approvalTiers.find((t) => t.upTo === null || total <= t.upTo) ?? s.approvalTiers[s.approvalTiers.length - 1]).roles;
/** What is left of an approved vendor credit to apply against bills. */
export const creditUnapplied = (c: VendorCredit): Cents => (c.status === 'approved' ? c.total - c.retainageReduced - c.applied : 0);
export interface ComplianceIssue { rule: ComplianceRule['id']; mode: Exclude<ComplianceMode, 'off'>; message: string }
export const ruleMode = (s: State, id: ComplianceRule['id']): ComplianceMode => s.complianceRules.find((r) => r.id === id)?.mode ?? 'warn';
/** Compliance rules a vendor does not meet on a given date. A certificate of insurance is only expected of vendors with a contract. */
export function complianceIssues(s: State, vendorId: ID, asOf: ISODate): ComplianceIssue[] {
  const v = must(s.vendors.find((x) => x.id === vendorId), 'Vendor'), out: ComplianceIssue[] = [];
  const w9 = ruleMode(s, 'w9'), coi = ruleMode(s, 'coi');
  if (w9 !== 'off' && !v.w9OnFile) out.push({ rule: 'w9', mode: w9, message: 'No W-9 on file' });
  if (coi !== 'off' && s.contracts.some((c) => c.vendorId === v.id && c.status !== 'draft')) {
    if (!v.coiExpires) out.push({ rule: 'coi', mode: coi, message: 'No insurance certificate on file' });
    else if (v.coiExpires < asOf) out.push({ rule: 'coi', mode: coi, message: `Insurance certificate expired ${v.coiExpires}` });
  }
  return out;
}
export const openBalance = (b: Bill): Cents => (b.jeId ? b.total - b.retainageHeld - b.paid - (b.credited ?? 0) : 0);

export interface BillInput {
  entityId: ID; vendorId: ID; invoiceNumber: string; invoiceDate: ISODate; dueDate: ISODate; description: string;
  lines: Omit<BillLine, 'id'>[]; retainageBps?: number; sourceText?: string;
}

export function validateLines(s: State, entityId: ID, lines: Omit<BillLine, 'id'>[]): void {
  if (!lines.length) fail('no_lines', 'A bill needs at least one line');
  for (const l of lines) {
    if (!Number.isSafeInteger(l.amount) || l.amount <= 0) fail('bad_amount', 'Each bill line needs a positive amount');
    must(s.accounts.find((a) => a.entityId === entityId && a.number === l.accountNumber), `Account ${l.accountNumber} in this entity`);
    if (l.projectId) {
      const p = must(s.projects.find((x) => x.id === l.projectId), 'Project');
      if (p.entityId !== entityId) fail('entity_mismatch', `Project ${p.name} belongs to a different legal entity than this bill`);
      if (!l.costCodeId) fail('cost_code_required', 'Project costs need a cost code');
    }
    if (l.costCodeId) must(s.costCodes.find((c) => c.id === l.costCodeId), 'Cost code');
    if (l.contractId) {
      const c = must(s.contracts.find((x) => x.id === l.contractId), 'Contract');
      if (c.projectId !== l.projectId) fail('contract_mismatch', 'Contract does not belong to the selected project');
    }
  }
}

/** Controls evaluated on entry and again on submission. These are warnings for reviewers, not blockers. */
export function billFlags(s: State, b: Pick<Bill, 'id' | 'vendorId' | 'lines' | 'total' | 'invoiceDate'>): string[] {
  const flags: string[] = [];
  const v = s.vendors.find((x) => x.id === b.vendorId);
  if (v && !v.w9OnFile) flags.push('Vendor has no W-9 on file');
  if (v?.coiExpires && v.coiExpires < b.invoiceDate) flags.push(`Vendor insurance certificate expired ${v.coiExpires}`);
  if (v && !v.bankVerified) flags.push('Vendor bank details are not verified (ACH/wire blocked)');
  const near = s.bills.find((o) => o.id !== b.id && o.vendorId === b.vendorId && o.total === b.total && o.status !== 'rejected' && Math.abs(daysBetween(o.invoiceDate, b.invoiceDate)) <= 7);
  if (near) flags.push(`Possible duplicate: same vendor and amount as ${near.invoiceNumber} dated ${near.invoiceDate}`);
  const byContract = new Map<ID, Cents>(), byCode = new Map<string, Cents>();
  for (const l of b.lines) {
    if (l.contractId) byContract.set(l.contractId, (byContract.get(l.contractId) ?? 0) + l.amount);
    if (l.projectId && l.costCodeId) byCode.set(`${l.projectId}|${l.costCodeId}`, (byCode.get(`${l.projectId}|${l.costCodeId}`) ?? 0) + l.amount);
  }
  const alreadyPosted = !!s.bills.find((x) => x.id === b.id)?.jeId;
  if (!alreadyPosted) for (const x of sovLineCheck(s, b as Bill)) if (x.over > 0) flags.push(`Overbills schedule-of-values line ${x.contractNumber} ${x.costCode} by ${fmt(x.over)}`);
  if (!alreadyPosted) for (const x of poBillCheck(s, b as Bill)) if (x.over > 0) flags.push(`Bills purchase order ${x.contractNumber} ${x.costCode} for ${fmt(x.over)} more than has been received`);
  for (const [cid, amt] of byContract) {
    const cs = contractSummary(s, cid), billedAfter = cs.billed + (alreadyPosted ? 0 : amt);
    if (billedAfter > cs.revised) flags.push(`Overbilling: contract ${cs.contract.number} would be billed ${fmt(billedAfter)} against a revised value of ${fmt(cs.revised)}`);
  }
  for (const [key, amt] of byCode) {
    const [pid, ccid] = key.split('|');
    const head = budgetHeadroom(s, pid, ccid), cc = s.costCodes.find((c) => c.id === ccid);
    if (head === null) flags.push(`No budget line exists for cost code ${cc?.code} ${cc?.name}`);
    else if (!alreadyPosted && amt > head) flags.push(`Budget overrun: ${cc?.code} ${cc?.name} has ${fmt(head)} of budget remaining; this bill adds ${fmt(amt)}`);
  }
  return flags;
}

export function createBill(s: State, actor: User, input: BillInput): Bill {
  assertAccess(actor, input.entityId); assertRole(actor, 'enter bills', 'accounting', 'pm', 'controller');
  const vendor = must(s.vendors.find((v) => v.id === input.vendorId), 'Vendor');
  const inv = input.invoiceNumber.trim();
  if (!inv) fail('invoice_number_required', 'Invoice number is required');
  // Hard stop: the same vendor invoice number can only exist once (ignoring case, punctuation and leading zeros).
  const dup = s.bills.find((b) => b.vendorId === vendor.id && b.status !== 'rejected' && normalizeInvoiceNumber(b.invoiceNumber) === normalizeInvoiceNumber(inv));
  if (dup) fail('duplicate_invoice', `Duplicate invoice: ${vendor.name} invoice ${dup.invoiceNumber} already exists as ${dup.id} (${dup.status.replace('_', ' ')})`);
  validateLines(s, input.entityId, input.lines);
  const total = input.lines.reduce((a, l) => a + l.amount, 0);
  const retainageBps = input.retainageBps ?? 0;
  if (retainageBps < 0 || retainageBps > 2000) fail('bad_retainage', 'Retainage must be between 0% and 20%');
  const bill: Bill = {
    id: nextId(s, 'BILL'), entityId: input.entityId, vendorId: vendor.id, invoiceNumber: inv, invoiceDate: input.invoiceDate, dueDate: input.dueDate,
    description: input.description.trim(), lines: input.lines.map((l) => ({ ...l, id: nextId(s, 'BLN') })), total,
    retainageBps, retainageHeld: pctOf(total, retainageBps), status: 'needs_review', createdBy: actor.id, createdAt: new Date().toISOString(),
    requiredRoles: requiredRolesFor(s, total), approvals: [], paid: 0, flags: [], sourceText: input.sourceText,
  };
  bill.flags = billFlags(s, bill);
  s.bills.push(bill);
  audit(s, actor.id, 'bill.create', `${vendor.name} ${inv} ${fmt(total)}`, { entityId: bill.entityId, ref: bill.id });
  return bill;
}

export function submitBill(s: State, actor: User, billId: ID): Bill {
  const b = must(s.bills.find((x) => x.id === billId), 'Bill');
  assertAccess(actor, b.entityId); assertRole(actor, 'submit bills', 'accounting', 'pm', 'controller');
  if (b.status !== 'needs_review' && b.status !== 'disputed') fail('bad_status', `Bill is ${b.status}; only bills in review can be submitted`);
  b.requiredRoles = requiredRolesFor(s, b.total); b.approvals = []; b.flags = billFlags(s, b); b.status = 'awaiting_approval';
  audit(s, actor.id, 'bill.submit', `Routed to: ${b.requiredRoles.join(' + ')}`, { entityId: b.entityId, ref: b.id });
  return b;
}

export const pendingRoles = (b: Bill): Role[] => b.requiredRoles.filter((r) => !b.approvals.some((a) => a.role === r));
/** Why this user can or cannot approve — used by both the engine and the UI so they never disagree. */
export function approvalBlocker(b: Bill, actor: User): string | null {
  if (b.status !== 'awaiting_approval') return `Bill is ${b.status.replace('_', ' ')}`;
  if (actor.entityIds !== 'all' && !actor.entityIds.includes(b.entityId)) return 'No access to this entity';
  if (b.createdBy === actor.id) return 'Separation of duties: the person who entered a bill cannot approve it';
  if (b.approvals.some((a) => a.userId === actor.id)) return 'You already approved this bill; another approver is required';
  if (!pendingRoles(b).some((r) => actor.roles.includes(r))) return `Needs ${pendingRoles(b).join(' + ')} approval`;
  return null;
}

export interface SovLineCheck { contractId: ID; contractNumber: string; costCodeId: ID; costCode: string; /** contract line plus approved change orders */ scheduled: Cents; billedBefore: Cents; backCharges: Cents;
  /** scheduled − billed before − back-charges */ remaining: Cents; thisBill: Cents; /** how far this bill goes past the line; zero when it fits */ over: Cents }
/**
 * Each schedule-of-values line a bill draws on, with what is left on it. A line's remaining value is the contract line
 * for that cost code plus approved change orders, less what earlier posted bills took, less approved back-charges.
 * Retainage release bills bill no new work and are not checked.
 */
export function sovLineCheck(s: State, b: Pick<Bill, 'id' | 'lines' | 'kind'>): SovLineCheck[] {
  if (b.kind === 'retainage_release') return [];
  const mine = new Map<string, Cents>();
  for (const l of b.lines) if (l.contractId && l.costCodeId) mine.set(`${l.contractId}|${l.costCodeId}`, (mine.get(`${l.contractId}|${l.costCodeId}`) ?? 0) + l.amount);
  return [...mine].map(([key, thisBill]) => {
    const [contractId, costCodeId] = key.split('|'), c = must(s.contracts.find((x) => x.id === contractId), 'Contract'), cc = s.costCodes.find((x) => x.id === costCodeId);
    const scheduled = c.lines.filter((l) => l.costCodeId === costCodeId).reduce((a, l) => a + l.amount, 0) + s.changeOrders.filter((co) => co.contractId === contractId && co.costCodeId === costCodeId && co.status === 'approved').reduce((a, co) => a + co.amount, 0);
    const on = (lines: { contractId?: ID; costCodeId?: ID; amount: Cents }[]) => lines.filter((l) => l.contractId === contractId && l.costCodeId === costCodeId).reduce((a, l) => a + l.amount, 0);
    const billedBefore = s.bills.filter((o) => o.id !== b.id && o.jeId && o.kind !== 'retainage_release').reduce((a, o) => a + on(o.lines), 0);
    const backCharges = s.vendorCredits.filter((v) => v.status === 'approved').reduce((a, v) => a + on(v.lines), 0);
    const remaining = scheduled - billedBefore - backCharges;
    return { contractId, contractNumber: c.number, costCodeId, costCode: cc ? `${cc.code} ${cc.name}` : costCodeId, scheduled, billedBefore, backCharges, remaining, thisBill, over: Math.max(0, thisBill - remaining) };
  });
}
/** A controller lets a bill that overbills a schedule-of-values line go on to approval. The reason stays on the bill. */
export function overrideSovLine(s: State, actor: User, input: { billId: ID; reason: string }): Bill {
  const b = must(s.bills.find((x) => x.id === input.billId), 'Bill');
  assertAccess(actor, b.entityId); assertRole(actor, 'override a schedule-of-values limit', 'controller');
  if (b.jeId || b.status === 'rejected') fail('bad_status', 'This bill is no longer waiting for approval');
  const over = sovLineCheck(s, b).filter((x) => x.over > 0);
  if (!over.length) fail('nothing_to_override', 'This bill does not overbill any schedule-of-values line');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  b.sovOverrideReason = input.reason.trim(); b.sovOverrideBy = actor.id; b.sovOverrideAt = new Date().toISOString();
  audit(s, actor.id, 'bill.sov_override', `SCHEDULE-OF-VALUES LIMIT OVERRIDDEN (${over.map((x) => `${x.contractNumber} ${x.costCode} over by ${fmt(x.over)}`).join('; ')}): ${b.sovOverrideReason}`, { entityId: b.entityId, ref: b.id });
  return b;
}

export function approveBill(s: State, actor: User, billId: ID): Bill {
  const b = must(s.bills.find((x) => x.id === billId), 'Bill');
  const blocker = approvalBlocker(b, actor);
  if (blocker) fail('cannot_approve', blocker);
  const unreceived = poBillCheck(s, b).filter((x) => x.over > 0);
  if (unreceived.length) fail('po_not_received', `This bill is for ${unreceived.map((x) => `${fmt(x.over)} more than has been received on ${x.contractNumber} ${x.costCode}`).join('; ')}. Record the receipt on the purchase order first.`);
  const over = b.sovOverrideReason ? [] : sovLineCheck(s, b).filter((x) => x.over > 0);
  if (over.length) fail('line_overbilled', `${over.map((x) => `${x.contractNumber} ${x.costCode}: ${fmt(x.thisBill)} billed but only ${fmt(Math.max(0, x.remaining))} is left on the line (over by ${fmt(x.over)})`).join('; ')}. A controller must override with a reason before this bill can be approved.`);
  const role = pendingRoles(b).find((r) => actor.roles.includes(r))!;
  b.approvals.push({ role, userId: actor.id, at: new Date().toISOString() });
  audit(s, actor.id, 'bill.approve', `${role} approval`, { entityId: b.entityId, ref: b.id });
  if (pendingRoles(b).length === 0) postApprovedBill(s, actor, b);
  return b;
}

/** Posts the liability once fully approved: Dr cost/expense lines, Cr A/P (net of retainage), Cr Retainage Payable. */
export function postApprovedBill(s: State, actor: User, b: Bill): void {
  const vendor = must(s.vendors.find((v) => v.id === b.vendorId), 'Vendor');
  const lines: LineInput[] = b.lines.map((l) => ({ accountNumber: l.accountNumber, debit: l.amount, memo: l.description, projectId: l.projectId, costCodeId: l.costCodeId }));
  lines.push({ accountNumber: accountByRole(s, b.entityId, 'ap').number, credit: b.total - b.retainageHeld, memo: vendor.name });
  if (b.retainageHeld > 0) lines.push({ accountNumber: accountByRole(s, b.entityId, 'retainage').number, credit: b.retainageHeld, memo: `Retainage ${b.retainageBps / 100}% — ${vendor.name}` });
  const je = postEntry(s, actor, { entityId: b.entityId, date: b.invoiceDate, memo: `Bill ${b.invoiceNumber} — ${vendor.name}`, lines, source: { type: 'bill', id: b.id }, idempotencyKey: `bill:${b.id}` });
  b.jeId = je.id; b.status = b.total - b.retainageHeld === 0 ? 'paid' : 'approved';
}

export function rejectBill(s: State, actor: User, billId: ID, reason: string, as: 'rejected' | 'disputed' = 'rejected'): Bill {
  const b = must(s.bills.find((x) => x.id === billId), 'Bill');
  assertAccess(actor, b.entityId); assertRole(actor, 'reject bills', 'pm', 'controller', 'executive', 'accounting');
  if (b.jeId) fail('already_posted', 'This bill is posted to the ledger; it cannot be rejected. Record a vendor credit instead.');
  if (!reason.trim()) fail('reason_required', 'A reason is required');
  b.status = as; b.note = reason.trim(); b.approvals = [];
  audit(s, actor.id, `bill.${as}`, reason, { entityId: b.entityId, ref: b.id });
  return b;
}

export function scheduleBill(s: State, actor: User, billId: ID, date: ISODate): Bill {
  const b = must(s.bills.find((x) => x.id === billId), 'Bill');
  assertAccess(actor, b.entityId); assertRole(actor, 'schedule payments', 'accounting', 'controller');
  if (b.status !== 'approved') fail('bad_status', 'Only approved bills can be scheduled');
  b.status = 'scheduled'; b.scheduledFor = date;
  audit(s, actor.id, 'bill.schedule', `Scheduled for ${date}`, { entityId: b.entityId, ref: b.id });
  return b;
}

export interface PaymentInput { billId: ID; amount: Cents; date: ISODate; method: Payment['method']; bankAccountId: ID; reference: string; /** pay although a required lien waiver is not on file */ acknowledgeMissingWaiver?: boolean;
  /** pay although a compliance rule set to "warn" is not met */ acknowledgeCompliance?: boolean; /** controller only: pay although a rule set to "block" is not met */ complianceOverrideReason?: string }
/**
 * Records a payment in the books: Dr A/P, Cr Cash. SIMULATED — no money moves and no bank or payment provider is contacted.
 * Only a signed-in human with a payment role can call this; no AI agent code path reaches it.
 */
export function payBill(s: State, actor: User, input: PaymentInput): Payment {
  const b = must(s.bills.find((x) => x.id === input.billId), 'Bill');
  assertAccess(actor, b.entityId); assertRole(actor, 'record payments', 'accounting', 'controller', 'executive');
  if (b.status !== 'approved' && b.status !== 'scheduled') fail('not_approved', `Bill is ${b.status.replace('_', ' ')}; only approved bills can be paid`);
  const open = openBalance(b);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Payment amount must be positive');
  if (input.amount > open) fail('overpayment', `Payment ${fmt(input.amount)} exceeds the open balance of ${fmt(open)}`);
  const bank = must(s.bankAccounts.find((x) => x.id === input.bankAccountId), 'Bank account');
  if (bank.entityId !== b.entityId) fail('commingling', `Bank account "${bank.name}" belongs to a different legal entity. Use an intercompany transfer instead of paying another entity's bill directly.`);
  if (bank.restricted) fail('restricted_cash', 'Restricted cash accounts cannot be used for vendor payments');
  const vendor = must(s.vendors.find((v) => v.id === b.vendorId), 'Vendor');
  if (input.method !== 'check' && !vendor.bankVerified) fail('bank_unverified', `${vendor.name}'s bank details are not verified. A controller must verify them before ACH or wire payments.`);
  // Compliance holds: a blocking rule needs a controller's override with a reason; a warning needs an acknowledgement.
  const issues = complianceIssues(s, vendor.id, input.date), blocks = issues.filter((i) => i.mode === 'block'), warns = issues.filter((i) => i.mode === 'warn');
  const override = input.complianceOverrideReason?.trim();
  if (blocks.length) {
    if (!override) fail('compliance_block', `${vendor.name} is on a compliance hold: ${blocks.map((i) => i.message).join('; ')}. Fix it on the Vendor Compliance page, or a controller can override with a reason.`);
    assertRole(actor, 'override a compliance hold', 'controller');
  }
  if (warns.length && !input.acknowledgeCompliance && !override) fail('compliance_warning', `${warns.map((i) => i.message).join('; ')}. Fix it, or pay again and acknowledge.`);
  const waiver = billWaiverCheck(s, b);
  if (!waiver.satisfied && !input.acknowledgeMissingWaiver) fail('waiver_missing', `${waiver.missing}. Record the waiver, or pay again and acknowledge that it is missing.`);
  const id = nextId(s, 'PMT');
  const cash = must(s.accounts.find((a) => a.id === bank.accountId), 'Cash account');
  const je = postEntry(s, actor, {
    entityId: b.entityId, date: input.date, memo: `Payment ${input.reference || id} — ${vendor.name} inv ${b.invoiceNumber}`,
    lines: [{ accountNumber: accountByRole(s, b.entityId, 'ap').number, debit: input.amount, memo: vendor.name }, { accountNumber: cash.number, credit: input.amount, memo: `${input.method.toUpperCase()} ${input.reference}` }],
    source: { type: 'bill_payment', id }, idempotencyKey: `payment:${id}`,
  });
  const p: Payment = { id, entityId: b.entityId, billId: b.id, date: input.date, amount: input.amount, method: input.method, reference: input.reference || id, bankAccountId: bank.id, jeId: je.id, createdBy: actor.id, simulated: true, waiverAcknowledged: !waiver.satisfied || undefined,
    complianceAcknowledged: (warns.length > 0 && !blocks.length) || undefined, complianceOverride: blocks.length ? override : undefined };
  s.payments.push(p);
  b.paid += input.amount;
  if (openBalance(b) === 0) b.status = 'paid'; else if (b.status === 'scheduled') b.status = 'approved';
  audit(s, actor.id, 'bill.pay', `${fmt(input.amount)} by ${input.method} (simulated)${!waiver.satisfied ? ' — PAID WITHOUT A LIEN WAIVER ON FILE (acknowledged)' : ''}${blocks.length ? ` — COMPLIANCE HOLD OVERRIDDEN (${blocks.map((i) => i.message).join('; ')}): ${override}` : warns.length ? ` — COMPLIANCE WARNING ACKNOWLEDGED (${warns.map((i) => i.message).join('; ')})` : ''}`, { entityId: b.entityId, ref: p.id });
  return p;
}

export interface AgingBucket { label: string; amount: Cents; ids: ID[] }
const bucketOf = (days: number) => (days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4);
export const AGING_LABELS = ['Current', '1–30 days', '31–60 days', '61–90 days', '90+ days'];
export function apAging(s: State, entityIds: ID[], asOf: ISODate): AgingBucket[] {
  const out = AGING_LABELS.map((label) => ({ label, amount: 0, ids: [] as ID[] }));
  for (const b of s.bills) {
    if (!entityIds.includes(b.entityId) || openBalance(b) <= 0) continue;
    const k = out[bucketOf(daysBetween(b.dueDate, asOf))]; k.amount += openBalance(b); k.ids.push(b.id);
  }
  // Vendor credits not yet applied to a bill reduce what is owed; they sit in Current as a negative.
  for (const c of s.vendorCredits) { const u = creditUnapplied(c); if (entityIds.includes(c.entityId) && u > 0) { out[0].amount -= u; out[0].ids.push(c.id); } }
  return out;
}
export { bucketOf };
