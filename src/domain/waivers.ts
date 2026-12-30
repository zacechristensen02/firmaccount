// Lien waiver tracking (status only — no documents are stored in this build).
// A missing waiver never blocks an action outright: the engine refuses once with code `waiver_missing`, and the person
// may repeat the action with an explicit acknowledgement, which is recorded on the payment / release / draw and in the audit log.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import type { Bill, ID, ISODate, LienWaiver, State, User } from './types';

export interface WaiverCheck { required: boolean; satisfied: boolean; /** what is missing, in plain words; empty when nothing is */ missing: string }
const NOT_REQUIRED: WaiverCheck = { required: false, satisfied: true, missing: '' };

/** Pay applications against a general-contractor or subcontractor agreement need a received waiver for that invoice. */
export function billWaiverCheck(s: State, b: Pick<Bill, 'id' | 'lines' | 'kind' | 'invoiceNumber'>): WaiverCheck {
  if (b.kind === 'retainage_release') return NOT_REQUIRED; // checked when the release was approved
  const lienable = b.lines.some((l) => { const c = s.contracts.find((x) => x.id === l.contractId); return !!c && (c.type === 'gc' || c.type === 'subcontract'); });
  if (!lienable) return NOT_REQUIRED;
  const got = s.lienWaivers.some((w) => w.billId === b.id && w.status === 'received');
  const asked = s.lienWaivers.some((w) => w.billId === b.id && w.status === 'requested');
  return { required: true, satisfied: got, missing: got ? '' : `No lien waiver has been received for ${b.invoiceNumber}${asked ? ' (one has been requested)' : ''}` };
}
/** Releasing retainage needs a received unconditional waiver, or a conditional final waiver, on the contract. */
export function releaseWaiverCheck(s: State, contractId: ID): WaiverCheck {
  const c = must(s.contracts.find((x) => x.id === contractId), 'Contract');
  if (c.type !== 'gc' && c.type !== 'subcontract') return NOT_REQUIRED;
  const got = s.lienWaivers.some((w) => w.contractId === contractId && w.status === 'received' && (w.type === 'unconditional' || w.scope === 'final'));
  return { required: true, satisfied: got, missing: got ? '' : `No unconditional or final lien waiver has been received on contract ${c.number}` };
}

export interface WaiverInput { billId?: ID; contractId?: ID; type: LienWaiver['type']; scope: LienWaiver['scope']; amount: number; throughDate: ISODate; received: boolean; note?: string }
export function recordWaiver(s: State, actor: User, input: WaiverInput): LienWaiver {
  assertRole(actor, 'record lien waivers', 'accounting', 'pm', 'controller');
  const bill = input.billId ? must(s.bills.find((b) => b.id === input.billId), 'Bill') : undefined;
  const contractId = input.contractId ?? bill?.lines.find((l) => l.contractId)?.contractId;
  const contract = contractId ? must(s.contracts.find((c) => c.id === contractId), 'Contract') : undefined;
  if (!bill && !contract) fail('waiver_target', 'A lien waiver must be linked to a pay application or a contract');
  if (bill && contract && bill.vendorId !== contract.vendorId) fail('waiver_target', 'That pay application and contract belong to different vendors');
  if (input.type !== 'conditional' && input.type !== 'unconditional') fail('bad_input', 'Waiver type must be conditional or unconditional');
  if (input.scope !== 'progress' && input.scope !== 'final') fail('bad_input', 'Waiver scope must be progress or final');
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) fail('bad_amount', 'Waiver amount must be zero or more');
  const entityId = (bill ?? contract)!.entityId;
  assertAccess(actor, entityId);
  const w: LienWaiver = { id: nextId(s, 'LW'), entityId, vendorId: (bill ?? contract)!.vendorId, billId: bill?.id, contractId: contract?.id, type: input.type, scope: input.scope,
    amount: input.amount, throughDate: input.throughDate, status: input.received ? 'received' : 'requested', receivedDate: input.received ? input.throughDate : undefined, note: input.note?.trim() || undefined, recordedBy: actor.id };
  s.lienWaivers.push(w);
  audit(s, actor.id, 'waiver.record', `${w.type} ${w.scope} waiver ${w.status}${bill ? ` for ${bill.invoiceNumber}` : ''}${contract ? ` on ${contract.number}` : ''}`, { entityId, ref: w.id });
  return w;
}
export function markWaiverReceived(s: State, actor: User, waiverId: ID, date: ISODate): LienWaiver {
  const w = must(s.lienWaivers.find((x) => x.id === waiverId), 'Lien waiver');
  assertAccess(actor, w.entityId); assertRole(actor, 'record lien waivers', 'accounting', 'pm', 'controller');
  if (w.status === 'received') fail('already_received', 'That waiver is already marked received');
  w.status = 'received'; w.receivedDate = date;
  audit(s, actor.id, 'waiver.received', `${w.type} ${w.scope} waiver received ${date}`, { entityId: w.entityId, ref: w.id });
  return w;
}
