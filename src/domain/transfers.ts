// Phase 4, part G: capital between an entity and the entities that own it. A contribution brings cash in from the
// owners; a distribution sends it out to them; both are split by recorded ownership. A request posts nothing. Approval
// by a second person posts one entry in the entity and one in each owner, so the owners' investment accounts and the
// entity's equity move together and the consolidation still eliminates them. Simulated: recording a transfer moves no
// money. Nothing here can be started by an AI agent. Common practice (owners carry the investment at cost); not
// reviewed by a CPA, and not a judgment on whether an operating agreement or loan permits the transfer.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { accountBalance, isPeriodClosed, periodOf, postEntry } from './ledger';
import { allocate, fmt, type Cents } from './money';
import type { BankAccount, Entity, EntityTransfer, ID, ISODate, State, User } from './types';

export const INVESTMENT_ACCOUNT = '1800', CAPITAL = '3000', DISTRIBUTIONS = '3100';
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const entity = (s: State, id: ID): Entity => must(s.entities.find((e) => e.id === id), 'Entity');
const transfer = (s: State, id: ID): EntityTransfer => must(s.entityTransfers.find((t) => t.id === id), 'Transfer');
/** The bank account an entity pays from and receives into: its first unrestricted account. */
export const operatingBank = (s: State, entityId: ID): BankAccount | undefined => s.bankAccounts.find((b) => b.entityId === entityId && !b.restricted);
const cashNumber = (s: State, b: BankAccount) => must(s.accounts.find((a) => a.id === b.accountId), 'Cash account').number;
/** The owners of an entity that are themselves entities in these books, when together they own all of it. */
export function ownerEntities(s: State, entityId: ID): { owner: Entity; bps: number }[] | null {
  const e = entity(s, entityId); if (e.owners.length === 0 || e.owners.some((o) => !o.ownerEntityId) || sum(e.owners.map((o) => o.bps)) !== 10000) return null;
  return e.owners.map((o) => ({ owner: entity(s, o.ownerEntityId!), bps: o.bps }));
}
export const splitByOwnership = (s: State, entityId: ID, total: Cents) => { const o = ownerEntities(s, entityId); if (!o) return null; const parts = allocate(total, o.map((x) => x.bps)); return o.map((x, i) => ({ ownerEntityId: x.owner.id, bps: x.bps, amount: parts[i] })); };

export interface TransferInput { entityId: ID; kind: EntityTransfer['kind']; date: ISODate; total: Cents; memo: string }
/** Request a contribution from, or a distribution to, an entity's owner entities. Posts nothing. */
export function requestTransfer(s: State, actor: User, input: TransferInput): EntityTransfer {
  const e = entity(s, input.entityId); assertAccess(actor, e.id); assertRole(actor, 'request transfers between entities', 'accounting', 'controller');
  if (input.kind !== 'contribution' && input.kind !== 'distribution') fail('bad_input', 'A transfer is a contribution from the owners or a distribution to them');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!Number.isSafeInteger(input.total) || input.total <= 0) fail('bad_amount', 'The transfer must be for more than zero');
  if (!input.memo?.trim()) fail('memo_required', 'Say what the transfer is for');
  const lines = splitByOwnership(s, e.id, input.total);
  if (!lines) fail('no_owner_entities', `${e.name} is not wholly owned by entities in these books, so this page cannot move its capital. Outside investors are handled under Capital Calls and Distributions.`);
  if (lines!.some((l) => l.amount <= 0)) fail('bad_amount', 'The amount is too small to split among the owners');
  const t: EntityTransfer = { id: nextId(s, 'XFR'), entityId: e.id, number: s.entityTransfers.filter((x) => x.entityId === e.id).length + 1, kind: input.kind, date: input.date, total: input.total, memo: input.memo.trim(), lines: lines!,
    status: 'requested', requestedBy: actor.id, requestedAt: new Date().toISOString(), simulated: true };
  s.entityTransfers.push(t); audit(s, actor.id, 'transfer.request', `${e.name}: ${t.kind} #${t.number} of ${fmt(t.total)} requested for ${t.date}: ${t.memo}`, { entityId: e.id, ref: t.id });
  return t;
}
export interface TransferCheck { ok: boolean; problems: string[]; /** who pays, and what they hold on the date */ payers: { entity: Entity; bank?: BankAccount; needs: Cents; holds: Cents }[] }
/** Whether a requested transfer could be posted on a date: bank accounts, cash in the paying entities, open periods. A read. */
export function transferCheck(s: State, t: EntityTransfer, date: ISODate = t.date): TransferCheck {
  const sub = entity(s, t.entityId), problems: string[] = [], current = splitByOwnership(s, t.entityId, t.total);
  const key = (ls: EntityTransfer['lines']) => ls.map((l) => `${l.ownerEntityId}:${l.bps}:${l.amount}`).join('|');
  if (!current || key(current) !== key(t.lines)) problems.push('Ownership on record changed after this was requested');
  const payers = (t.kind === 'contribution' ? t.lines.map((l) => ({ entity: entity(s, l.ownerEntityId), needs: l.amount })) : [{ entity: sub, needs: t.total }]).map((p) => { const bank = operatingBank(s, p.entity.id); return { ...p, bank, holds: bank ? accountBalance(s, bank.accountId, date) : 0 }; });
  for (const e of [sub, ...t.lines.map((l) => entity(s, l.ownerEntityId))]) { if (!operatingBank(s, e.id)) problems.push(`${e.name} has no unrestricted bank account`); if (isPeriodClosed(s, e.id, date)) problems.push(`${periodOf(date)} is closed for ${e.name}`);
    for (const n of e.id === sub.id ? [CAPITAL, DISTRIBUTIONS] : [INVESTMENT_ACCOUNT]) if (!s.accounts.some((a) => a.entityId === e.id && a.number === n)) problems.push(`${e.name} has no account ${n}`); }
  for (const p of payers) if (p.bank && p.holds < p.needs) problems.push(`${p.entity.name} holds ${fmt(p.holds)} on ${date} and would pay ${fmt(p.needs)}`);
  return { ok: problems.length === 0, problems, payers };
}
/**
 * Approve (and post) or reject a requested transfer. A controller or executive who did not request it, with access to
 * every entity involved. Checked in full before anything posts, so it posts in every entity or in none.
 */
export function decideTransfer(s: State, actor: User, input: { transferId: ID; approve: boolean; note?: string; date?: ISODate }): EntityTransfer {
  const t = transfer(s, input.transferId), sub = entity(s, t.entityId); assertAccess(actor, sub.id); assertRole(actor, 'approve transfers between entities', 'controller', 'executive');
  if (t.status !== 'requested') fail('not_requested', `This transfer is ${t.status}`);
  if (t.requestedBy === actor.id) fail('self_approval', 'The person who requested a transfer cannot decide it');
  const now = new Date().toISOString();
  if (!input.approve) { if (!input.note?.trim()) fail('reason_required', 'Say why the transfer is being rejected');
    t.status = 'rejected'; t.decidedBy = actor.id; t.decidedAt = now; t.decisionNote = input.note!.trim(); audit(s, actor.id, 'transfer.reject', `${sub.name}: ${t.kind} #${t.number} rejected: ${t.decisionNote}`, { entityId: sub.id, ref: t.id }); return t; }
  const date = input.date ?? t.date; if (!isDate(date)) fail('bad_date', `Invalid date "${date}"`);
  for (const l of t.lines) assertAccess(actor, l.ownerEntityId);
  const check = transferCheck(s, t, date); if (!check.ok) fail('cannot_post', check.problems.join('; '));
  t.jeIds = post(s, actor, t, date, false); t.status = 'posted'; t.decidedBy = actor.id; t.decidedAt = now; t.decisionNote = input.note?.trim() || undefined; t.postDate = date;
  audit(s, actor.id, 'transfer.approve', `${sub.name}: ${t.kind} #${t.number} of ${fmt(t.total)} approved and posted on ${date} (${t.jeIds.join(', ')}); simulated, no money moved`, { entityId: sub.id, ref: t.id });
  return t;
}
/** The entries of a transfer, or their exact opposite for a void. The entity's entry first, then one per owner. */
function post(s: State, actor: User, t: EntityTransfer, date: ISODate, reverse: boolean): ID[] {
  const sub = entity(s, t.entityId), contribution = t.kind === 'contribution', inSub = contribution !== reverse;        // true when cash moves into the entity
  const label = `${contribution ? 'Capital contribution' : 'Distribution'} #${t.number}`, memo = (who: string) => `${reverse ? 'Void of ' : ''}${label}, ${who}: ${t.memo}`, source = { type: 'entity_transfer' as const, id: t.id }, kind = reverse ? 'reversing' as const : undefined;
  const subCash = cashNumber(s, operatingBank(s, sub.id)!), equityAcct = contribution ? CAPITAL : DISTRIBUTIONS, dr = (n: Cents) => ({ debit: n }), cr = (n: Cents) => ({ credit: n });
  const ids = [postEntry(s, actor, { entityId: sub.id, date, memo: memo(sub.name), source, kind, lines: [
    ...t.lines.map((l) => ({ accountNumber: equityAcct, ...(inSub ? cr(l.amount) : dr(l.amount)), memo: entity(s, l.ownerEntityId).name, counterpartyEntityId: l.ownerEntityId })),
    { accountNumber: subCash, ...(inSub ? dr(t.total) : cr(t.total)), memo: label }] }).id];
  for (const l of t.lines) { const cash = cashNumber(s, operatingBank(s, l.ownerEntityId)!);
    ids.push(postEntry(s, actor, { entityId: l.ownerEntityId, date, memo: memo(sub.name), source, kind, lines: [
      { accountNumber: INVESTMENT_ACCOUNT, ...(inSub ? dr(l.amount) : cr(l.amount)), memo: `Investment in ${sub.name}`, counterpartyEntityId: sub.id }, { accountNumber: cash, ...(inSub ? cr(l.amount) : dr(l.amount)), memo: label }] }).id); }
  return ids;
}
/** Withdraw a request, or reverse a posted transfer with the opposite entries in every entity. */
export function voidTransfer(s: State, actor: User, input: { transferId: ID; date: ISODate; reason: string }): EntityTransfer {
  const t = transfer(s, input.transferId), sub = entity(s, t.entityId); assertAccess(actor, sub.id);
  if (t.status !== 'requested' && t.status !== 'posted') fail('not_open', `This transfer is ${t.status}`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the transfer is being voided');
  if (t.status === 'requested') { assertRole(actor, 'withdraw transfer requests', 'accounting', 'controller'); }
  else {
    assertRole(actor, 'void posted transfers', 'controller'); if (!isDate(input.date) || input.date < t.postDate!) fail('bad_date', 'Enter a date on or after the day the transfer was posted');
    for (const l of t.lines) assertAccess(actor, l.ownerEntityId);
    const back = t.kind === 'contribution' ? [{ id: sub.id, needs: t.total }] : t.lines.map((l) => ({ id: l.ownerEntityId, needs: l.amount }));               // who gives the cash back
    for (const e of [sub.id, ...t.lines.map((l) => l.ownerEntityId)]) if (isPeriodClosed(s, e, input.date)) fail('period_closed', `${periodOf(input.date)} is closed for ${entity(s, e).name}`);
    for (const p of back) { const holds = accountBalance(s, operatingBank(s, p.id)!.accountId, input.date); if (holds < p.needs) fail('insufficient_cash', `${entity(s, p.id).name} holds ${fmt(holds)} on ${input.date} and would return ${fmt(p.needs)}`); }
    t.voidJeIds = post(s, actor, t, input.date, true);
  }
  t.status = 'void'; t.voidedBy = actor.id; t.voidReason = input.reason.trim();
  audit(s, actor.id, 'transfer.void', `${sub.name}: ${t.kind} #${t.number} of ${fmt(t.total)} voided${t.voidJeIds ? ` (${t.voidJeIds.join(', ')})` : ''}: ${t.voidReason}`, { entityId: sub.id, ref: t.id });
  return t;
}

export interface TransferTie { label: string; register: Cents; ledger: Cents; difference: Cents }
/** Posted transfers against the entries they made: the entity's equity side, and the owners' investment side. */
export function transferTieOut(s: State, entityIds: ID[]): TransferTie[] {
  const out: TransferTie[] = [];
  for (const e of s.entities.filter((x) => entityIds.includes(x.id))) {
    const mine = s.entityTransfers.filter((t) => t.entityId === e.id && t.status === 'posted'); if (!s.entityTransfers.some((t) => t.entityId === e.id && (t.status === 'posted' || t.status === 'void'))) continue;
    const net = sum(mine.map((t) => (t.kind === 'contribution' ? t.total : -t.total))), entries = s.journal.filter((j) => j.source.type === 'entity_transfer' && s.entityTransfers.some((t) => t.id === j.source.id && t.entityId === e.id));
    const on = (inSub: boolean) => sum(entries.filter((j) => (j.entityId === e.id) === inSub).flatMap((j) => j.lines.filter((l) => { const n = l.accountId.split(':')[1]; return inSub ? n === CAPITAL || n === DISTRIBUTIONS : n === INVESTMENT_ACCOUNT; }).map((l) => (inSub ? l.credit - l.debit : l.debit - l.credit))));
    out.push({ label: `${e.name}: transfers posted vs its entries on Contributed Capital and Distributions`, register: net, ledger: on(true), difference: net - on(true) });
    out.push({ label: `${e.name}: transfers posted vs its owners' entries on Investments (${INVESTMENT_ACCOUNT})`, register: net, ledger: on(false), difference: net - on(false) });
  }
  return out;
}
