// Retainage release. Withholding happens when a pay application is approved (ap.ts); this module lets that held amount
// out again, by contract, in whole or in part. Approval creates an ordinary payable — Dr Retainage Payable, Cr Accounts
// Payable — so released retainage ages and is paid through the same payment flow as every other bill.
import { postApprovedBill } from './ap';
import { accountByRole, addDays, assertAccess, assertRole, audit, fail, hasRole, must, nextId } from './core';
import { allocate, fmt, pctOf, type Cents } from './money';
import type { Bill, ID, ISODate, RetainageRelease, State, User } from './types';
import { releaseWaiverCheck } from './waivers';

export interface RetainagePosition { contractId: ID; withheld: Cents; released: Cents; pending: Cents; /** withheld − released: still in Retainage Payable */ held: Cents; /** held − pending: what a new request may ask for */ available: Cents; releasedPaid: Cents }
export function retainagePosition(s: State, contractId: ID): RetainagePosition {
  let withheld = 0;
  for (const b of s.bills) {
    if (!b.jeId || !b.retainageHeld) continue;
    const parts = allocate(b.retainageHeld, b.lines.map((l) => l.amount));
    b.lines.forEach((l, i) => { if (l.contractId === contractId) withheld += parts[i]; });
  }
  for (const c of s.vendorCredits) if (c.status === 'approved' && c.contractId === contractId) withheld -= c.retainageReduced;   // a back-charge reduces the retainage base
  const mine = s.retainageReleases.filter((r) => r.contractId === contractId);
  const released = mine.filter((r) => r.status === 'approved').reduce((a, r) => a + r.amount, 0);
  const pending = mine.filter((r) => r.status === 'pending').reduce((a, r) => a + r.amount, 0);
  const releasedPaid = mine.reduce((a, r) => a + (s.bills.find((b) => b.id === r.billId)?.paid ?? 0), 0);
  return { contractId, withheld, released, pending, held: withheld - released, available: withheld - released - pending, releasedPaid };
}

/** Request a release. Give an amount, or `bps` (basis points of what is currently available: 10000 = everything, 5000 = half). */
export function requestRelease(s: State, actor: User, input: { contractId: ID; amount?: Cents; bps?: number; date: ISODate; note: string }): RetainageRelease {
  const c = must(s.contracts.find((x) => x.id === input.contractId), 'Contract');
  assertAccess(actor, c.entityId); assertRole(actor, 'request retainage releases', 'pm', 'accounting', 'controller');
  const pos = retainagePosition(s, c.id);
  if ((input.amount === undefined) === (input.bps === undefined)) fail('bad_input', 'Give either an amount or a percentage, not both');
  if (input.bps !== undefined && (!Number.isInteger(input.bps) || input.bps <= 0 || input.bps > 10000)) fail('bad_input', 'Percentage must be between 0 and 100');
  const amount = input.amount ?? pctOf(pos.available, input.bps!);
  if (!Number.isSafeInteger(amount) || amount <= 0) fail('bad_amount', pos.available <= 0 ? 'No retainage is available to release on this contract' : 'Release amount must be positive');
  if (amount > pos.available) fail('over_release', `Cannot release ${fmt(amount)}: only ${fmt(pos.available)} is available (${fmt(pos.held)} held, ${fmt(pos.pending)} already requested)`);
  const r: RetainageRelease = { id: nextId(s, 'RR'), contractId: c.id, entityId: c.entityId, date: input.date, amount, note: input.note.trim(), status: 'pending', requestedBy: actor.id };
  s.retainageReleases.push(r);
  audit(s, actor.id, 'retainage.request', `${fmt(amount)} on ${c.number}`, { entityId: c.entityId, ref: r.id });
  return r;
}

/** Why this person can or cannot decide a release — shared by the engine and the screen. */
export function releaseBlocker(r: RetainageRelease, actor: User): string | null {
  if (r.status !== 'pending') return `Release is already ${r.status}`;
  if (actor.entityIds !== 'all' && !actor.entityIds.includes(r.entityId)) return 'No access to this entity';
  if (!hasRole(actor, 'controller', 'executive')) return 'Needs controller or executive approval';
  if (r.requestedBy === actor.id) return 'Separation of duties: the person who requested a release cannot approve it';
  return null;
}

export function approveRelease(s: State, actor: User, input: { releaseId: ID; acknowledgeMissingWaiver?: boolean }): RetainageRelease {
  const r = must(s.retainageReleases.find((x) => x.id === input.releaseId), 'Retainage release');
  const blocker = releaseBlocker(r, actor);
  if (blocker) fail('cannot_approve', blocker);
  const c = must(s.contracts.find((x) => x.id === r.contractId), 'Contract');
  const held = retainagePosition(s, c.id).held;
  if (r.amount > held) fail('over_release', `Cannot release ${fmt(r.amount)}: only ${fmt(held)} is held on ${c.number}`);
  const waiver = releaseWaiverCheck(s, c.id);
  if (!waiver.satisfied && !input.acknowledgeMissingWaiver) fail('waiver_missing', `${waiver.missing}. Approve again and acknowledge the missing waiver to proceed.`);
  const n = s.retainageReleases.filter((x) => x.contractId === c.id && x.status === 'approved').length + 1;
  const now = new Date().toISOString();
  const bill: Bill = {
    id: nextId(s, 'BILL'), entityId: c.entityId, vendorId: c.vendorId, invoiceNumber: `RET-${c.number}-${String(n).padStart(2, '0')}`, invoiceDate: r.date, dueDate: addDays(r.date, 30),
    description: `Retainage release #${n} — ${c.number}${r.note ? ` (${r.note})` : ''}`,
    // No project or contract tag on the line: the cost was already counted when the original pay applications posted.
    lines: [{ id: nextId(s, 'BLN'), accountNumber: accountByRole(s, c.entityId, 'retainage').number, amount: r.amount, description: `Retainage released on ${c.number}` }],
    total: r.amount, retainageBps: 0, retainageHeld: 0, status: 'awaiting_approval', createdBy: r.requestedBy, createdAt: now,
    requiredRoles: [actor.roles.includes('controller') ? 'controller' : actor.roles.includes('executive') ? 'executive' : 'admin'], approvals: [], paid: 0, flags: [], kind: 'retainage_release', releaseId: r.id,
  };
  bill.approvals.push({ role: bill.requiredRoles[0], userId: actor.id, at: now });
  s.bills.push(bill);
  postApprovedBill(s, actor, bill); // Dr Retainage Payable 2050, Cr Accounts Payable 2000
  r.status = 'approved'; r.decidedBy = actor.id; r.decidedAt = now; r.billId = bill.id; r.waiverAcknowledged = !waiver.satisfied || undefined;
  audit(s, actor.id, 'retainage.approve', `${fmt(r.amount)} on ${c.number} → payable ${bill.invoiceNumber}${!waiver.satisfied ? ' — APPROVED WITHOUT A LIEN WAIVER ON FILE (acknowledged)' : ''}`, { entityId: c.entityId, ref: r.id });
  return r;
}
export function rejectRelease(s: State, actor: User, releaseId: ID, reason: string): RetainageRelease {
  const r = must(s.retainageReleases.find((x) => x.id === releaseId), 'Retainage release');
  assertAccess(actor, r.entityId); assertRole(actor, 'reject retainage releases', 'controller', 'executive');
  if (r.status !== 'pending') fail('already_decided', `Release is already ${r.status}`);
  if (!reason.trim()) fail('reason_required', 'A reason is required');
  r.status = 'rejected'; r.decidedBy = actor.id; r.decidedAt = new Date().toISOString(); r.note = `${r.note ? r.note + ' — ' : ''}Rejected: ${reason.trim()}`;
  audit(s, actor.id, 'retainage.reject', reason, { entityId: r.entityId, ref: r.id });
  return r;
}
