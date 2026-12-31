// Phase 4, part A: investor equity. Investors and their commitments to an entity, capital calls and the receipts against
// them, distributions, and a capital account for each investor. Calls and proposed distributions post nothing; a receipt
// posts Dr cash / Cr Contributed Capital and a paid distribution posts Dr Distributions / Cr cash. Payments are simulated:
// recording one here moves no money. Nothing in this module can be started by an AI agent; every step is a person's command.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { accountBalance, incomeStatement, postEntry } from './ledger';
import { allocate, fmt, type Cents } from './money';
import { waterfallAllocation, waterfallStale, waterfallTerms } from './waterfall';
import type { CapitalCall, CapitalReceipt, Distribution, EquityCommitment, ID, ISODate, Investor, State, User } from './types';

export const CAPITAL_ACCOUNT = '3000', DISTRIBUTIONS_ACCOUNT = '3100';
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const investor = (s: State, id: ID): Investor => must(s.investors.find((i) => i.id === id), 'Investor');
const glBalance = (s: State, entityId: ID, number: string, to?: ISODate): Cents => { const a = s.accounts.find((x) => x.entityId === entityId && x.number === number); return a ? accountBalance(s, a.id, to) : 0; };
const stakes = (s: State, entityId: ID): EquityCommitment[] => s.equityCommitments.filter((c) => c.entityId === entityId);

// ---------------------------------------------------------------- Investors and commitments
export function createInvestor(s: State, actor: User, input: { name: string; kind: Investor['kind']; contact?: string }): Investor {
  assertRole(actor, 'add investors', 'controller', 'executive');
  const name = input.name?.trim(); if (!name) fail('name_required', 'The investor needs a name');
  if (!['individual', 'trust', 'fund', 'sponsor'].includes(input.kind)) fail('bad_input', 'Choose what kind of investor this is');
  if (s.investors.some((i) => i.name.toLowerCase() === name.toLowerCase())) fail('duplicate_investor', `An investor named "${name}" already exists`);
  const i: Investor = { id: nextId(s, 'INV'), name, kind: input.kind, contact: input.contact?.trim() || undefined, fictional: true, createdBy: actor.id, createdAt: new Date().toISOString() };
  s.investors.push(i); audit(s, actor.id, 'investor.create', `${i.name} (${i.kind})`, { ref: i.id });
  return i;
}
/** Contributions received through capital calls. */
export const contributedByCalls = (s: State, entityId: ID, investorId: ID, to?: ISODate): Cents => s.capitalReceipts.filter((r) => r.entityId === entityId && r.investorId === investorId && (!to || r.date <= to)).reduce((a, r) => a + r.amount, 0);
export const distributedTo = (s: State, entityId: ID, investorId: ID, to?: ISODate): Cents => s.distributions.filter((d) => d.entityId === entityId && d.status === 'paid' && (!to || d.payDate! <= to)).reduce((a, d) => a + (d.lines.find((l) => l.investorId === investorId)?.amount ?? 0), 0);
/** Capital in the ledger that did not come through a capital call here (opening balances, earlier journal entries). */
export function capitalOutsideCalls(s: State, entityId: ID): Cents { return glBalance(s, entityId, CAPITAL_ACCOUNT) - s.capitalReceipts.filter((r) => r.entityId === entityId).reduce((a, r) => a + r.amount, 0); }
export interface CommitInput { entityId: ID; investorId: ID; committed: Cents; ownershipBps: number; date: ISODate; openingContributed?: Cents }
/** Set (or change) an investor's commitment and ownership share in an entity. Records only: nothing is posted. */
export function setCommitment(s: State, actor: User, input: CommitInput): EquityCommitment {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'set investor commitments', 'controller', 'executive');
  const inv = investor(s, input.investorId), opening = input.openingContributed ?? 0;
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!Number.isSafeInteger(input.committed) || input.committed < 0) fail('bad_amount', 'The commitment must be zero or more');
  if (!Number.isInteger(input.ownershipBps) || input.ownershipBps < 0 || input.ownershipBps > 10000) fail('bad_percent', 'Ownership is between 0% and 100%');
  if (!Number.isSafeInteger(opening) || opening < 0) fail('bad_amount', 'Capital already contributed must be zero or more');
  const others = stakes(s, input.entityId).filter((c) => c.investorId !== inv.id);
  if (others.reduce((a, c) => a + c.ownershipBps, 0) + input.ownershipBps > 10000) fail('over_100', `Ownership in this entity would add up to more than 100% (others hold ${others.reduce((a, c) => a + c.ownershipBps, 0) / 100}%)`);
  const funded = opening + contributedByCalls(s, input.entityId, inv.id), openCalls = s.capitalCalls.filter((c) => c.entityId === input.entityId && (c.status === 'issued' || c.status === 'draft')).reduce((a, c) => a + (c.lines.find((l) => l.investorId === inv.id)?.amount ?? 0) - (c.lines.find((l) => l.investorId === inv.id)?.received ?? 0), 0);
  if (input.committed < funded + openCalls) fail('below_funded', `${inv.name} has already contributed or been called for ${fmt(funded + openCalls)}; the commitment cannot be less`);
  const unassigned = capitalOutsideCalls(s, input.entityId) - others.reduce((a, c) => a + c.openingContributed, 0);
  if (opening > unassigned) fail('over_ledger', `Only ${fmt(Math.max(0, unassigned))} of capital in the ledger is not yet assigned to an investor`);
  let c = stakes(s, input.entityId).find((x) => x.investorId === inv.id);
  const now = new Date().toISOString(), entity = s.entities.find((e) => e.id === input.entityId)!.name;
  if (c) { audit(s, actor.id, 'equity.commitment', `${inv.name} in ${entity}: commitment ${fmt(c.committed)} → ${fmt(input.committed)}, ownership ${c.ownershipBps / 100}% → ${input.ownershipBps / 100}%`, { entityId: input.entityId, ref: c.id });
    c.committed = input.committed; c.ownershipBps = input.ownershipBps; c.date = input.date; c.openingContributed = opening; c.updatedBy = actor.id; c.updatedAt = now; }
  else { c = { id: nextId(s, 'EQC'), entityId: input.entityId, investorId: inv.id, committed: input.committed, ownershipBps: input.ownershipBps, date: input.date, openingContributed: opening, updatedBy: actor.id, updatedAt: now };
    s.equityCommitments.push(c); audit(s, actor.id, 'equity.commitment', `${inv.name} in ${entity}: commitment ${fmt(input.committed)}, ownership ${input.ownershipBps / 100}%`, { entityId: input.entityId, ref: c.id }); }
  return c;
}
export interface StakeRow { commitment: EquityCommitment; investor: Investor; contributed: Cents; /** called and not yet received */ calledOpen: Cents; unfunded: Cents; distributed: Cents }
export function entityStakes(s: State, entityId: ID): { rows: StakeRow[]; committed: Cents; contributed: Cents; unfunded: Cents; ownershipBps: number; /** capital in the ledger not assigned to any investor */ unassignedCapital: Cents } {
  const rows = stakes(s, entityId).map((c): StakeRow => { const contributed = c.openingContributed + contributedByCalls(s, entityId, c.investorId);
    const calledOpen = s.capitalCalls.filter((x) => x.entityId === entityId && x.status === 'issued').reduce((a, x) => { const l = x.lines.find((y) => y.investorId === c.investorId); return a + (l ? l.amount - l.received : 0); }, 0);
    return { commitment: c, investor: investor(s, c.investorId), contributed, calledOpen, unfunded: c.committed - contributed, distributed: distributedTo(s, entityId, c.investorId) }; }).sort((a, b) => b.commitment.ownershipBps - a.commitment.ownershipBps || a.investor.name.localeCompare(b.investor.name));
  const sum = (f: (r: StakeRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  return { rows, committed: sum((r) => r.commitment.committed), contributed: sum((r) => r.contributed), unfunded: sum((r) => r.unfunded), ownershipBps: sum((r) => r.commitment.ownershipBps),
    unassignedCapital: capitalOutsideCalls(s, entityId) - sum((r) => r.commitment.openingContributed) };
}

// ---------------------------------------------------------------- Capital calls
export interface CallInput { entityId: ID; date: ISODate; dueDate: ISODate; purpose: string; total: Cents; /** leave out to split the total by unfunded commitment */ lines?: { investorId: ID; amount: Cents }[] }
/** The default split of a call: in proportion to each investor's unfunded commitment. */
export function proRataCall(s: State, entityId: ID, total: Cents): { investorId: ID; amount: Cents }[] {
  const st = entityStakes(s, entityId).rows.filter((r) => r.unfunded - r.calledOpen > 0), parts = allocate(total, st.map((r) => r.unfunded - r.calledOpen));
  return st.map((r, i) => ({ investorId: r.investor.id, amount: parts[i] })).filter((l) => l.amount > 0);
}
export function createCapitalCall(s: State, actor: User, input: CallInput): CapitalCall {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'prepare capital calls', 'controller', 'executive');
  if (!isDate(input.date) || !isDate(input.dueDate) || input.dueDate < input.date) fail('bad_date', 'Enter the call date and a due date on or after it');
  if (!input.purpose?.trim()) fail('purpose_required', 'Say what the capital is for');
  if (!Number.isSafeInteger(input.total) || input.total <= 0) fail('bad_amount', 'The call must be for more than zero');
  const st = entityStakes(s, input.entityId);
  if (st.rows.length === 0) fail('no_investors', 'This entity has no investor commitments yet');
  const lines = input.lines ?? proRataCall(s, input.entityId, input.total);
  if (lines.reduce((a, l) => a + l.amount, 0) !== input.total) fail('lines_total', `The investor amounts add up to ${fmt(lines.reduce((a, l) => a + l.amount, 0))}, not ${fmt(input.total)}${input.lines ? '' : '. Unfunded commitments are not large enough for this call.'}`);
  const seen = new Set<ID>();
  for (const l of lines) {
    const r = st.rows.find((x) => x.investor.id === l.investorId); if (!r) fail('not_an_investor', 'One of the investors has no commitment to this entity');
    if (seen.has(l.investorId)) fail('duplicate_line', 'An investor appears twice'); seen.add(l.investorId);
    if (!Number.isSafeInteger(l.amount) || l.amount <= 0) fail('bad_amount', 'Each investor amount must be more than zero');
    if (l.amount > r!.unfunded - r!.calledOpen) fail('over_commitment', `${r!.investor.name} has ${fmt(r!.unfunded - r!.calledOpen)} of commitment left to call; ${fmt(l.amount)} is more than that`);
  }
  const c: CapitalCall = { id: nextId(s, 'CALL'), entityId: input.entityId, number: s.capitalCalls.filter((x) => x.entityId === input.entityId).length + 1, date: input.date, dueDate: input.dueDate, purpose: input.purpose.trim(), total: input.total,
    lines: lines.map((l) => ({ investorId: l.investorId, amount: l.amount, received: 0 })), status: 'draft', createdBy: actor.id, createdAt: new Date().toISOString() };
  s.capitalCalls.push(c); audit(s, actor.id, 'capital_call.create', `Call #${c.number} for ${fmt(c.total)}: ${c.purpose}`, { entityId: c.entityId, ref: c.id });
  return c;
}
const call = (s: State, id: ID): CapitalCall => must(s.capitalCalls.find((c) => c.id === id), 'Capital call');
/** Issuing a call is the decision to ask investors for money. An executive who did not prepare it issues it. */
export function issueCapitalCall(s: State, actor: User, input: { callId: ID }): CapitalCall {
  const c = call(s, input.callId); assertAccess(actor, c.entityId); assertRole(actor, 'issue capital calls', 'executive');
  if (c.status !== 'draft') fail('not_draft', `This call is ${c.status}`);
  if (c.createdBy === actor.id) fail('self_approval', 'The person who prepared a capital call cannot issue it');
  c.status = 'issued'; c.issuedBy = actor.id; c.issuedAt = new Date().toISOString();
  audit(s, actor.id, 'capital_call.issue', `Call #${c.number} for ${fmt(c.total)} issued; due ${c.dueDate}`, { entityId: c.entityId, ref: c.id });
  return c;
}
export function voidCapitalCall(s: State, actor: User, input: { callId: ID; reason: string }): CapitalCall {
  const c = call(s, input.callId); assertAccess(actor, c.entityId); assertRole(actor, 'void capital calls', 'controller', 'executive');
  if (c.status !== 'draft' && c.status !== 'issued') fail('not_open', `This call is ${c.status}`);
  if (c.lines.some((l) => l.received > 0)) fail('has_receipts', 'Money has been received against this call, so it cannot be voided. It closes when the rest is received.');
  if (!input.reason?.trim()) fail('reason_required', 'Say why the call is being voided');
  c.status = 'void'; c.voidedBy = actor.id; c.voidReason = input.reason.trim();
  audit(s, actor.id, 'capital_call.void', `Call #${c.number} voided: ${c.voidReason}`, { entityId: c.entityId, ref: c.id });
  return c;
}
export interface ReceiveCallInput { callId: ID; investorId: ID; amount: Cents; date: ISODate; bankAccountId: ID; reference: string }
/** Record money received from an investor against an issued call. Posts Dr cash, Cr Contributed Capital. */
export function receiveCapital(s: State, actor: User, input: ReceiveCallInput): CapitalReceipt {
  const c = call(s, input.callId); assertAccess(actor, c.entityId); assertRole(actor, 'record capital received', 'accounting', 'controller');
  if (c.status !== 'issued') fail('not_issued', c.status === 'draft' ? 'This call has not been issued yet' : `This call is ${c.status}`);
  const line = c.lines.find((l) => l.investorId === input.investorId); if (!line) fail('not_on_call', 'That investor is not on this call');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Enter the amount received');
  if (input.amount > line!.amount - line!.received) fail('over_call', `${fmt(line!.amount - line!.received)} is still due from this investor on this call; ${fmt(input.amount)} is more than that`);
  const bank = must(s.bankAccounts.find((b) => b.id === input.bankAccountId), 'Bank account');
  if (bank.entityId !== c.entityId) fail('commingling', 'Capital must be deposited to a bank account of the entity that called it');
  const inv = investor(s, input.investorId), id = nextId(s, 'CRC'), cash = must(s.accounts.find((a) => a.id === bank.accountId), 'Cash account');
  const je = postEntry(s, actor, { entityId: c.entityId, date: input.date, memo: `Capital received from ${inv.name}, call #${c.number}${input.reference?.trim() ? ` (${input.reference.trim()})` : ''}`, source: { type: 'capital_receipt', id },
    lines: [{ accountNumber: cash.number, debit: input.amount, memo: inv.name }, { accountNumber: CAPITAL_ACCOUNT, credit: input.amount, memo: inv.name }] });
  const r: CapitalReceipt = { id, callId: c.id, investorId: inv.id, entityId: c.entityId, date: input.date, amount: input.amount, bankAccountId: bank.id, reference: input.reference?.trim() ?? '', jeId: je.id, recordedBy: actor.id, simulated: true };
  s.capitalReceipts.push(r); line!.received += input.amount;
  if (c.lines.every((l) => l.received === l.amount)) c.status = 'closed';
  audit(s, actor.id, 'capital_call.receive', `${fmt(input.amount)} from ${inv.name} on call #${c.number} (${je.id})${c.status === 'closed' ? '; call fully received' : ''}`, { entityId: c.entityId, ref: r.id });
  return r;
}

// ---------------------------------------------------------------- Distributions
export interface DistributionInput { entityId: ID; date: ISODate; kind: Distribution['kind']; total: Cents; memo: string }
/** Cash in the entity's unrestricted bank accounts, from the ledger. */
export const unrestrictedCash = (s: State, entityId: ID): Cents => s.bankAccounts.filter((b) => b.entityId === entityId && !b.restricted).reduce((a, b) => a + accountBalance(s, b.accountId), 0);
export const KIND_LABEL: Record<Distribution['kind'], string> = { profit: 'profit', return_of_capital: 'return of capital', waterfall: 'waterfall' };
/** Propose a distribution: split by ownership share, or tier by tier when the entity has waterfall terms. Posts nothing and pays nothing. */
export function proposeDistribution(s: State, actor: User, input: DistributionInput): Distribution {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'propose distributions', 'controller', 'executive');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  const terms = waterfallTerms(s, input.entityId);
  if (terms && input.kind !== 'waterfall') fail('use_waterfall', 'This entity has waterfall terms, so its distributions are divided by the waterfall');
  if (!terms && input.kind === 'waterfall') fail('no_waterfall', 'This entity has no waterfall terms; a distribution is of profit or a return of capital');
  if (!terms && input.kind !== 'profit' && input.kind !== 'return_of_capital') fail('bad_input', 'A distribution is of profit or a return of capital');
  if (!Number.isSafeInteger(input.total) || input.total <= 0) fail('bad_amount', 'The distribution must be for more than zero');
  if (!input.memo?.trim()) fail('memo_required', 'Say what the distribution is for');
  if (terms) return proposeByWaterfall(s, actor, input);
  const st = entityStakes(s, input.entityId), owners = st.rows.filter((r) => r.commitment.ownershipBps > 0);
  if (st.ownershipBps !== 10000) fail('ownership_incomplete', `Recorded ownership in this entity adds up to ${st.ownershipBps / 100}%, not 100%. A distribution is split by ownership, so every owner has to be on record first.`);
  const parts = allocate(input.total, owners.map((r) => r.commitment.ownershipBps));
  const d: Distribution = { id: nextId(s, 'DST'), entityId: input.entityId, number: s.distributions.filter((x) => x.entityId === input.entityId).length + 1, date: input.date, kind: input.kind, memo: input.memo.trim(), total: input.total,
    lines: owners.map((r, i) => ({ investorId: r.investor.id, amount: parts[i] })), status: 'proposed', proposedBy: actor.id, proposedAt: new Date().toISOString(), simulated: true };
  if (input.kind === 'return_of_capital') for (const l of d.lines) { const r = owners.find((x) => x.investor.id === l.investorId)!, left = r.contributed - returnedCapital(s, input.entityId, l.investorId);
    if (l.amount > left) fail('over_capital', `${r.investor.name} has ${fmt(left)} of contributed capital not yet returned; ${fmt(l.amount)} is more than that. Use a distribution of profit for the excess.`); }
  s.distributions.push(d); audit(s, actor.id, 'distribution.propose', `Distribution #${d.number} of ${fmt(d.total)} (${KIND_LABEL[d.kind]}): ${d.memo}`, { entityId: d.entityId, ref: d.id });
  return d;
}
/** Each waterfall distribution is divided from the ones paid before it, so one is open at a time and they go in date order. */
function proposeByWaterfall(s: State, actor: User, input: DistributionInput): Distribution {
  const mine = s.distributions.filter((x) => x.entityId === input.entityId), open = mine.find((x) => x.status === 'proposed' || x.status === 'approved');
  if (open) fail('distribution_open', `Distribution #${open.number} is ${open.status === 'proposed' ? 'awaiting approval' : 'approved and not paid'}. A waterfall distribution is divided from the ones before it, so that one has to be paid, rejected or withdrawn first.`);
  const last = mine.filter((x) => x.status === 'paid').map((x) => x.payDate!).sort().pop();
  if (last && input.date < last) fail('out_of_order', `A distribution was paid on ${last}; this one cannot be dated before it`);
  const a = waterfallAllocation(s, input.entityId, input.date, input.total);
  const d: Distribution = { id: nextId(s, 'DST'), entityId: input.entityId, number: mine.length + 1, date: input.date, kind: 'waterfall', memo: input.memo.trim(), total: input.total, tierPref: a.tierPref, tierCapital: a.tierCapital, tierCatchUp: a.tierCatchUp, tierResidual: a.tierResidual,
    lines: a.lines.map((l) => ({ ...l })), status: 'proposed', proposedBy: actor.id, proposedAt: new Date().toISOString(), simulated: true };
  s.distributions.push(d);
  audit(s, actor.id, 'distribution.propose', `Distribution #${d.number} of ${fmt(d.total)} by waterfall (preferred return ${fmt(a.tierPref)}, capital ${fmt(a.tierCapital)}, catch-up ${fmt(a.tierCatchUp)}, remainder ${fmt(a.tierResidual)}): ${d.memo}`, { entityId: d.entityId, ref: d.id });
  return d;
}
const assertFresh = (s: State, d: Distribution) => { if (waterfallStale(s, d)) fail('stale_distribution', `Capital, distributions or the waterfall terms changed after distribution #${d.number} was divided. Withdraw it and propose it again.`); };
export const returnedCapital = (s: State, entityId: ID, investorId: ID): Cents => s.distributions.filter((d) => d.entityId === entityId && (d.status === 'paid' || d.status === 'approved' || d.status === 'proposed')).reduce((a, d) => { const l = d.lines.find((x) => x.investorId === investorId); return a + (!l ? 0 : d.kind === 'return_of_capital' ? l.amount : l.capital ?? 0); }, 0);
const dist = (s: State, id: ID): Distribution => must(s.distributions.find((d) => d.id === id), 'Distribution');
export function decideDistribution(s: State, actor: User, input: { distributionId: ID; approve: boolean; note?: string }): Distribution {
  const d = dist(s, input.distributionId); assertAccess(actor, d.entityId); assertRole(actor, 'approve distributions', 'executive');
  if (d.status !== 'proposed') fail('not_proposed', `This distribution is ${d.status}`);
  if (d.proposedBy === actor.id) fail('self_approval', 'The person who proposed a distribution cannot decide it');
  if (!input.approve && !input.note?.trim()) fail('reason_required', 'Say why the distribution is being rejected');
  if (input.approve && d.kind === 'waterfall') assertFresh(s, d);
  d.status = input.approve ? 'approved' : 'rejected'; d.approvedBy = actor.id; d.approvedAt = new Date().toISOString(); d.decisionNote = input.note?.trim() || undefined;
  audit(s, actor.id, input.approve ? 'distribution.approve' : 'distribution.reject', `Distribution #${d.number} of ${fmt(d.total)} ${d.status}${d.decisionNote ? `: ${d.decisionNote}` : ''}`, { entityId: d.entityId, ref: d.id });
  return d;
}
/** Record an approved distribution as paid. Posts Dr Distributions, Cr cash. Refused when the bank account does not hold the money. */
export function payDistribution(s: State, actor: User, input: { distributionId: ID; date: ISODate; bankAccountId: ID }): Distribution {
  const d = dist(s, input.distributionId); assertAccess(actor, d.entityId); assertRole(actor, 'record distributions paid', 'controller');
  if (d.status !== 'approved') fail('not_approved', d.status === 'proposed' ? 'This distribution has not been approved yet' : `This distribution is ${d.status}`);
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (d.kind === 'waterfall') { if (input.date < d.date) fail('bad_date', `This distribution was divided as of ${d.date}; it cannot be paid before that`); assertFresh(s, d); }
  const bank = must(s.bankAccounts.find((b) => b.id === input.bankAccountId), 'Bank account');
  if (bank.entityId !== d.entityId) fail('commingling', 'A distribution is paid from a bank account of the entity making it');
  if (bank.restricted) fail('restricted_cash', 'Distributions are not paid from a restricted account');
  const balance = accountBalance(s, bank.accountId, input.date);
  if (balance < d.total) fail('insufficient_cash', `${bank.name} holds ${fmt(balance)} on ${input.date}; the distribution is ${fmt(d.total)}`);
  const cash = must(s.accounts.find((a) => a.id === bank.accountId), 'Cash account');
  const je = postEntry(s, actor, { entityId: d.entityId, date: input.date, memo: `Distribution #${d.number} (${KIND_LABEL[d.kind]}): ${d.memo}`, source: { type: 'distribution', id: d.id },
    lines: [...d.lines.map((l) => ({ accountNumber: DISTRIBUTIONS_ACCOUNT, debit: l.amount, memo: investor(s, l.investorId).name })), { accountNumber: cash.number, credit: d.total, memo: `Distribution #${d.number}` }] });
  d.status = 'paid'; d.paidBy = actor.id; d.paidAt = new Date().toISOString(); d.payDate = input.date; d.bankAccountId = bank.id; d.jeId = je.id;
  audit(s, actor.id, 'distribution.pay', `Distribution #${d.number} of ${fmt(d.total)} recorded as paid (${je.id}); simulated, no money moved`, { entityId: d.entityId, ref: d.id });
  return d;
}
/** Withdraw a distribution that has not been paid, or reverse one that has (posting the opposite entry). */
export function voidDistribution(s: State, actor: User, input: { distributionId: ID; date: ISODate; reason: string }): Distribution {
  const d = dist(s, input.distributionId); assertAccess(actor, d.entityId); assertRole(actor, 'void distributions', 'controller');
  if (d.status === 'void' || d.status === 'rejected') fail('not_open', `This distribution is ${d.status}`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the distribution is being voided');
  if (d.status === 'paid' && waterfallTerms(s, d.entityId)) { const after = s.distributions.find((x) => x.entityId === d.entityId && x.id !== d.id && x.kind === 'waterfall' && (x.status === 'paid' || x.status === 'approved' || x.status === 'proposed') && x.date >= d.payDate!);
    if (after) fail('not_latest', `Distribution #${after.number} was divided after this one was paid. Void or withdraw that one first.`); }
  if (d.status === 'paid') {
    if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
    const je = must(s.journal.find((j) => j.id === d.jeId), 'Entry');
    const v = postEntry(s, actor, { entityId: d.entityId, date: input.date, memo: `Void of distribution #${d.number}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'distribution', id: d.id },
      lines: je.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo })) });
    d.voidJeId = v.id;
  }
  d.status = 'void'; d.voidedBy = actor.id; d.voidReason = input.reason.trim();
  audit(s, actor.id, 'distribution.void', `Distribution #${d.number} of ${fmt(d.total)} voided${d.voidJeId ? ` (${d.voidJeId})` : ''}: ${d.voidReason}`, { entityId: d.entityId, ref: d.id });
  return d;
}

// ---------------------------------------------------------------- Capital accounts and tie-outs
export interface CapitalAccount { investor: Investor; commitment: EquityCommitment; opening: Cents; contributions: Cents; distributions: Cents; /** ownership share of the entity's net income to date; a book figure, not a tax allocation */ shareOfIncome: Cents; ending: Cents; unfunded: Cents;
  activity: { date: ISODate; label: string; amount: Cents; jeId?: ID }[] }
export function capitalAccounts(s: State, entityId: ID, asOf?: ISODate): CapitalAccount[] {
  const income = incomeStatement(s, [entityId], undefined, asOf).netIncome, st = stakes(s, entityId);
  return st.map((c) => {
    const contributions = contributedByCalls(s, entityId, c.investorId, asOf), distributions = distributedTo(s, entityId, c.investorId, asOf), shareOfIncome = Math.round((income * c.ownershipBps) / 10000);
    const activity = [...s.capitalReceipts.filter((r) => r.entityId === entityId && r.investorId === c.investorId && (!asOf || r.date <= asOf)).map((r) => ({ date: r.date, label: `Contribution, call #${s.capitalCalls.find((x) => x.id === r.callId)?.number}`, amount: r.amount, jeId: r.jeId })),
      ...s.distributions.filter((d) => d.entityId === entityId && d.status === 'paid' && (!asOf || d.payDate! <= asOf)).map((d) => ({ date: d.payDate!, label: `Distribution #${d.number} (${KIND_LABEL[d.kind]})`, amount: -(d.lines.find((l) => l.investorId === c.investorId)?.amount ?? 0), jeId: d.jeId }))].filter((a) => a.amount !== 0).sort((a, b) => a.date.localeCompare(b.date));
    return { investor: investor(s, c.investorId), commitment: c, opening: c.openingContributed, contributions, distributions, shareOfIncome, ending: c.openingContributed + contributions - distributions + shareOfIncome, unfunded: c.committed - c.openingContributed - contributedByCalls(s, entityId, c.investorId), activity };
  }).sort((a, b) => b.commitment.ownershipBps - a.commitment.ownershipBps || a.investor.name.localeCompare(b.investor.name));
}
export interface EquityTie { label: string; register: Cents; ledger: Cents; difference: Cents }
/** The investor records against the ledger, for the entities given. */
export function equityTieOut(s: State, entityIds: ID[]): EquityTie[] {
  const out: EquityTie[] = [];
  for (const e of s.entities.filter((x) => entityIds.includes(x.id))) {
    if (!s.equityCommitments.some((c) => c.entityId === e.id) && !s.capitalReceipts.some((r) => r.entityId === e.id) && !s.distributions.some((d) => d.entityId === e.id)) continue;
    const acct = (n: string) => s.accounts.find((a) => a.entityId === e.id && a.number === n)?.id;
    const fromEntries = (type: string, n: string, sign: 1 | -1) => s.journal.filter((j) => j.entityId === e.id && j.source.type === type).reduce((a, j) => a + j.lines.filter((l) => l.accountId === acct(n)).reduce((x, l) => x + sign * (l.credit - l.debit), 0), 0);
    const receipts = s.capitalReceipts.filter((r) => r.entityId === e.id).reduce((a, r) => a + r.amount, 0), paid = s.distributions.filter((d) => d.entityId === e.id && d.status === 'paid').reduce((a, d) => a + d.total, 0);
    const st = entityStakes(s, e.id);
    out.push({ label: `${e.name}: capital received on calls vs entries on Contributed Capital (${CAPITAL_ACCOUNT})`, register: receipts, ledger: fromEntries('capital_receipt', CAPITAL_ACCOUNT, 1), difference: receipts - fromEntries('capital_receipt', CAPITAL_ACCOUNT, 1) });
    out.push({ label: `${e.name}: distributions paid vs entries on Distributions (${DISTRIBUTIONS_ACCOUNT})`, register: paid, ledger: fromEntries('distribution', DISTRIBUTIONS_ACCOUNT, -1), difference: paid - fromEntries('distribution', DISTRIBUTIONS_ACCOUNT, -1) });
    out.push({ label: `${e.name}: capital by investor vs Contributed Capital (${CAPITAL_ACCOUNT})`, register: st.contributed, ledger: glBalance(s, e.id, CAPITAL_ACCOUNT), difference: st.contributed - glBalance(s, e.id, CAPITAL_ACCOUNT) });
  }
  return out;
}
