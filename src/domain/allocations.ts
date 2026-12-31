// Two small sub-ledgers on top of posted bills:
//  1. Cross-entity allocation: part of a bill one entity paid belongs to another entity. Posts balanced intercompany
//     entries in both entities; reversed only by posting the opposite entries.
//  2. Stored materials: what part of a draw invoice is materials stored and not yet installed. Records only; no posting.
import { account, assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { postEntry } from './ledger';
import { fmt, type Cents } from './money';
import type { Bill, BillAllocation, BillLine, ID, ISODate, State, StoredEntry, User } from './types';

const DUE_FROM = '1300', DUE_TO = '2300';
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const billLine = (s: State, billId: ID, lineId: ID): { b: Bill; l: BillLine } => { const b = must(s.bills.find((x) => x.id === billId), 'Bill'); return { b, l: must(b.lines.find((x) => x.id === lineId), 'Bill line') }; };
/** How much of a bill line has been moved to other entities and not reversed. */
export const allocatedOut = (s: State, lineId: ID): Cents => s.billAllocations.filter((a) => a.lineId === lineId && a.status === 'posted').reduce((x, a) => x + a.amount, 0);

export interface AllocateInput { billId: ID; lineId: ID; toEntityId: ID; amount: Cents; /** account in the other entity; defaults to the same account number */ toAccountNumber?: string; date: ISODate; memo: string }
export function allocateBillLine(s: State, actor: User, input: AllocateInput): BillAllocation {
  const { b, l } = billLine(s, input.billId, input.lineId);
  assertAccess(actor, b.entityId); assertAccess(actor, input.toEntityId); assertRole(actor, 'allocate bills between entities', 'controller');
  must(s.entities.find((e) => e.id === input.toEntityId), 'Entity');
  if (input.toEntityId === b.entityId) fail('same_entity', 'Choose a different entity from the one that owns the bill');
  if (!b.jeId) fail('not_posted', 'Only an approved, posted bill can be allocated');
  if (b.kind === 'retainage_release') fail('not_allowed', 'A retainage release cannot be allocated');
  if (l.projectId || l.contractId) fail('project_line', 'Lines charged to a project or contract cannot be allocated to another entity; they belong to the project\'s entity');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!input.memo?.trim()) fail('memo_required', 'Say why this cost belongs to the other entity');
  const left = l.amount - allocatedOut(s, l.id);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Enter an amount above zero');
  if (input.amount > left) fail('over_allocated', `Only ${fmt(left)} of this line is left to allocate`);
  const toAccount = account(s, input.toEntityId, input.toAccountNumber ?? l.accountNumber);          // throws if that entity has no such account
  const vendor = s.vendors.find((v) => v.id === b.vendorId)?.name ?? '', id = nextId(s, 'ALC'), memo = `${vendor} ${b.invoiceNumber}: ${input.memo.trim()}`;
  const from = postEntry(s, actor, { entityId: b.entityId, date: input.date, memo: `Allocated to ${s.entities.find((e) => e.id === input.toEntityId)?.name}: ${memo}`, source: { type: 'bill_allocation', id },
    lines: [{ accountNumber: DUE_FROM, debit: input.amount, counterpartyEntityId: input.toEntityId, memo }, { accountNumber: l.accountNumber, credit: input.amount, memo }] });
  const to = postEntry(s, actor, { entityId: input.toEntityId, date: input.date, memo: `Allocated from ${s.entities.find((e) => e.id === b.entityId)?.name}: ${memo}`, source: { type: 'bill_allocation', id },
    lines: [{ accountNumber: toAccount.number, debit: input.amount, memo }, { accountNumber: DUE_TO, credit: input.amount, counterpartyEntityId: b.entityId, memo }] });
  const a: BillAllocation = { id, billId: b.id, lineId: l.id, entityId: b.entityId, toEntityId: input.toEntityId, amount: input.amount, toAccountNumber: toAccount.number, date: input.date, memo: input.memo.trim(), status: 'posted', jeFromId: from.id, jeToId: to.id, createdBy: actor.id, createdAt: new Date().toISOString() };
  s.billAllocations.push(a);
  audit(s, actor.id, 'bill.allocate', `${fmt(input.amount)} of ${memo} moved from ${b.entityId} to ${input.toEntityId} (${from.id}, ${to.id})`, { entityId: b.entityId, ref: a.id });
  return a;
}
export function reverseAllocation(s: State, actor: User, input: { allocationId: ID; date: ISODate; reason: string }): BillAllocation {
  const a = must(s.billAllocations.find((x) => x.id === input.allocationId), 'Allocation');
  assertAccess(actor, a.entityId); assertAccess(actor, a.toEntityId); assertRole(actor, 'reverse allocations', 'controller');
  if (a.status !== 'posted') fail('already_reversed', 'This allocation has already been reversed');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the allocation is being reversed');
  const flip = (jeId: ID, entityId: ID) => { const j = must(s.journal.find((x) => x.id === jeId), 'Entry');
    return postEntry(s, actor, { entityId, date: input.date, memo: `Reversal of allocation ${a.id}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'bill_allocation', id: a.id },
      lines: j.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo, counterpartyEntityId: l.counterpartyEntityId })) }); };
  const r1 = flip(a.jeFromId, a.entityId), r2 = flip(a.jeToId, a.toEntityId);
  a.status = 'reversed'; a.reversedBy = actor.id; a.reversedAt = new Date().toISOString(); a.reverseReason = input.reason.trim(); a.reverseDate = input.date; a.revFromId = r1.id; a.revToId = r2.id;
  audit(s, actor.id, 'bill.allocation_reversed', `Allocation ${a.id} of ${fmt(a.amount)} reversed (${r1.id}, ${r2.id}): ${a.reverseReason}`, { entityId: a.entityId, ref: a.id });
  return a;
}
export interface AllocationRow { allocation: BillAllocation; vendor: string; invoiceNumber: string; fromEntity: string; toEntity: string; account: string }
export function allocationList(s: State, entityIds: ID[]): AllocationRow[] {
  const ent = (id: ID) => s.entities.find((e) => e.id === id)?.name ?? id;
  return s.billAllocations.filter((a) => entityIds.includes(a.entityId) || entityIds.includes(a.toEntityId)).map((a) => { const b = s.bills.find((x) => x.id === a.billId);
    return { allocation: a, vendor: s.vendors.find((v) => v.id === b?.vendorId)?.name ?? '', invoiceNumber: b?.invoiceNumber ?? '', fromEntity: ent(a.entityId), toEntity: ent(a.toEntityId), account: a.toAccountNumber }; }).reverse();
}

// ---------------------------------------------------------------- Stored materials
/** Stored and not yet installed on a bill line, optionally as of a date. */
export const storedBalance = (s: State, lineId: ID, asOf?: ISODate): Cents => s.storedEntries.filter((e) => e.lineId === lineId && (!asOf || e.date <= asOf)).reduce((a, e) => a + e.amount, 0);
export interface StoredInput { billId: ID; lineId: ID; date: ISODate; /** positive: materials stored; negative: materials installed (or a correction) */ amount: Cents; location?: string; note?: string }
export function recordStored(s: State, actor: User, input: StoredInput): StoredEntry {
  const { b, l } = billLine(s, input.billId, input.lineId);
  assertAccess(actor, b.entityId); assertRole(actor, 'record stored materials', 'pm', 'accounting', 'controller');
  if (!l.projectId || !l.costCodeId) fail('not_project_cost', 'Stored materials are recorded on project cost lines');
  if (b.status === 'rejected') fail('rejected_bill', 'This bill was rejected');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!Number.isSafeInteger(input.amount) || input.amount === 0) fail('bad_amount', 'Enter the value stored, or a negative value for materials now installed');
  const now = storedBalance(s, l.id) + input.amount;
  if (now > l.amount) fail('over_line', `That would make ${fmt(now)} stored on a line of ${fmt(l.amount)}`);
  if (now < 0) fail('below_zero', `Only ${fmt(storedBalance(s, l.id))} is stored on this line`);
  if (input.amount > 0 && !input.location?.trim()) fail('location_required', 'Say where the materials are stored');
  const e: StoredEntry = { id: nextId(s, 'STM'), billId: b.id, lineId: l.id, entityId: b.entityId, projectId: l.projectId!, date: input.date, amount: input.amount, location: input.location?.trim() || undefined, note: input.note?.trim() || undefined, recordedBy: actor.id, recordedAt: new Date().toISOString() };
  s.storedEntries.push(e);
  audit(s, actor.id, 'stored.record', `${b.invoiceNumber}: ${input.amount > 0 ? `${fmt(input.amount)} of materials stored at ${e.location}` : `${fmt(-input.amount)} of stored materials installed`} (${fmt(now)} still stored)`, { entityId: b.entityId, ref: e.id });
  return e;
}
export interface StoredRow { bill: Bill; line: BillLine; vendor: string; costCode: string; stored: Cents; location?: string }
/** Project cost lines of the invoices in a draw and in earlier draws, with what is stored on each as of the draw date. */
export function storedForDraw(s: State, drawId: ID): StoredRow[] {
  const d = must(s.draws.find((x) => x.id === drawId), 'Draw'), ids = new Set(s.draws.filter((x) => x.projectId === d.projectId && x.status !== 'void' && x.number <= d.number).flatMap((x) => x.items.map((i) => i.billId)));
  const out: StoredRow[] = [];
  for (const b of s.bills) if (ids.has(b.id) && b.kind !== 'retainage_release') for (const l of b.lines) if (l.projectId === d.projectId && l.costCodeId) {
    const cc = s.costCodes.find((c) => c.id === l.costCodeId), last = [...s.storedEntries].reverse().find((e) => e.lineId === l.id && e.location);
    out.push({ bill: b, line: l, vendor: s.vendors.find((v) => v.id === b.vendorId)?.name ?? '', costCode: cc ? `${cc.code} ${cc.name}` : '', stored: Math.max(0, storedBalance(s, l.id, d.date)), location: last?.location });
  }
  return out;
}
