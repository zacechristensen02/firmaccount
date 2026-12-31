// Purchase orders are contracts of type "po". This module adds the third leg of the match: what has been received.
// A bill on a purchase order line cannot be approved for more than has been received on that line.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { fmt, type Cents } from './money';
import type { Bill, Contract, CostCode, ID, ISODate, PoReceipt, State, User } from './types';

const po = (s: State, id: ID): Contract => { const c = must(s.contracts.find((x) => x.id === id), 'Purchase order'); if (c.type !== 'po') fail('not_a_po', `${c.number} is a contract, not a purchase order`); return c; };
const ordered = (s: State, c: Contract, costCodeId: ID): Cents => c.lines.filter((l) => l.costCodeId === costCodeId).reduce((a, l) => a + l.amount, 0) + s.changeOrders.filter((co) => co.contractId === c.id && co.costCodeId === costCodeId && co.status === 'approved').reduce((a, co) => a + co.amount, 0);
export const receivedOnPo = (s: State, contractId: ID, costCodeId: ID): Cents => s.poReceipts.filter((r) => r.contractId === contractId && r.costCodeId === costCodeId).reduce((a, r) => a + r.amount, 0);
const billedOn = (s: State, contractId: ID, costCodeId: ID, posted: boolean, exceptBillId?: ID): Cents => {
  let n = 0;
  for (const b of s.bills) if (b.id !== exceptBillId && !!b.jeId === posted && b.kind !== 'retainage_release' && (posted || (b.status !== 'rejected' && (b.status as string) !== 'void'))) for (const l of b.lines) if (l.contractId === contractId && l.costCodeId === costCodeId) n += l.amount;
  if (posted) for (const v of s.vendorCredits) if (v.status === 'approved') for (const l of v.lines) if (l.contractId === contractId && l.costCodeId === costCodeId) n -= l.amount;
  return n;
};

export interface ReceiveInput { contractId: ID; costCodeId: ID; date: ISODate; /** value received; negative corrects an earlier receipt and needs a note */ amount: Cents; note?: string }
export function receiveOnPo(s: State, actor: User, input: ReceiveInput): PoReceipt {
  const c = po(s, input.contractId);
  assertAccess(actor, c.entityId); assertRole(actor, 'record receipts', 'pm', 'accounting', 'controller');
  if (c.status !== 'executed') fail('not_open', `Purchase order ${c.number} is ${c.status}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) fail('bad_date', `Invalid date "${input.date}"`);
  if (!Number.isSafeInteger(input.amount) || input.amount === 0) fail('bad_amount', 'Enter the value received');
  const ord = ordered(s, c, input.costCodeId), had = receivedOnPo(s, c.id, input.costCodeId), now = had + input.amount;
  if (ord <= 0) fail('no_po_line', `Purchase order ${c.number} has nothing ordered on that cost code`);
  if (now > ord) fail('over_ordered', `That would make ${fmt(now)} received against ${fmt(ord)} ordered. Raise a change order on the purchase order first.`);
  if (input.amount < 0) {
    if (!input.note?.trim()) fail('note_required', 'Say why the receipt is being corrected');
    const billed = billedOn(s, c.id, input.costCodeId, true);
    if (now < billed) fail('below_billed', `${fmt(billed)} has already been billed and approved on this line; received cannot go below that`);
  }
  const r: PoReceipt = { id: nextId(s, 'RCV'), contractId: c.id, entityId: c.entityId, costCodeId: input.costCodeId, date: input.date, amount: input.amount, note: input.note?.trim() || undefined, receivedBy: actor.id, receivedAt: new Date().toISOString() };
  s.poReceipts.push(r);
  audit(s, actor.id, 'po.receive', `${c.number}: ${fmt(input.amount)} received (${fmt(now)} of ${fmt(ord)} ordered)${r.note ? `: ${r.note}` : ''}`, { entityId: c.entityId, ref: r.id });
  return r;
}

export interface PoMatchRow { contract: Contract; vendor?: string; costCode: CostCode; ordered: Cents; received: Cents; /** posted bills less approved credits */ billed: Cents; /** bills entered and not yet approved */ inApproval: Cents;
  /** received and not yet billed: a candidate for the month-end accrual */ receivedNotBilled: Cents; /** ordered and not yet received */ openOrder: Cents; status: 'nothing_received' | 'part_received' | 'received_not_billed' | 'matched' }
/** Ordered, received and billed, side by side, for every purchase order line in scope. */
export function poMatch(s: State, entityIds: ID[], projectId?: ID): PoMatchRow[] {
  const rows: PoMatchRow[] = [];
  for (const c of s.contracts) {
    if (c.type !== 'po' || c.status === 'draft' || !entityIds.includes(c.entityId) || (projectId && c.projectId !== projectId)) continue;
    for (const ccId of [...new Set([...c.lines.map((l) => l.costCodeId), ...s.changeOrders.filter((co) => co.contractId === c.id && co.status === 'approved').map((co) => co.costCodeId)])]) {
      const ord = ordered(s, c, ccId), received = receivedOnPo(s, c.id, ccId), billed = billedOn(s, c.id, ccId, true);
      rows.push({ contract: c, vendor: s.vendors.find((v) => v.id === c.vendorId)?.name, costCode: must(s.costCodes.find((x) => x.id === ccId), 'Cost code'), ordered: ord, received, billed, inApproval: billedOn(s, c.id, ccId, false),
        receivedNotBilled: Math.max(0, received - billed), openOrder: Math.max(0, ord - received), status: received === 0 ? 'nothing_received' : received > billed ? 'received_not_billed' : received < ord ? 'part_received' : 'matched' });
    }
  }
  return rows.sort((a, b) => a.contract.number.localeCompare(b.contract.number) || a.costCode.code.localeCompare(b.costCode.code));
}
export interface PoBillCheck { contractId: ID; contractNumber: string; costCodeId: ID; costCode: string; ordered: Cents; received: Cents; billedBefore: Cents; thisBill: Cents; /** this bill beyond what has been received and not yet billed */ over: Cents }
/** For a bill's lines on purchase orders: is each one covered by what has been received? */
export function poBillCheck(s: State, b: Pick<Bill, 'id' | 'lines' | 'kind'>): PoBillCheck[] {
  if (b.kind === 'retainage_release') return [];
  const mine = new Map<string, Cents>();
  for (const l of b.lines) if (l.contractId && l.costCodeId && s.contracts.find((c) => c.id === l.contractId)?.type === 'po') mine.set(`${l.contractId}|${l.costCodeId}`, (mine.get(`${l.contractId}|${l.costCodeId}`) ?? 0) + l.amount);
  return [...mine].map(([key, thisBill]) => {
    const [contractId, costCodeId] = key.split('|'), c = must(s.contracts.find((x) => x.id === contractId), 'Purchase order'), cc = s.costCodes.find((x) => x.id === costCodeId);
    const received = receivedOnPo(s, contractId, costCodeId), billedBefore = billedOn(s, contractId, costCodeId, true, b.id);
    return { contractId, contractNumber: c.number, costCodeId, costCode: cc ? `${cc.code} ${cc.name}` : costCodeId, ordered: ordered(s, c, costCodeId), received, billedBefore, thisBill, over: Math.max(0, billedBefore + thisBill - received) };
  });
}
