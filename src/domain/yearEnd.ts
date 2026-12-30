// Year-end close: revenue and expense accounts are closed to Retained Earnings (3200) with one posted closing entry per
// entity per fiscal year (the calendar year). Reopening reverses that entry and needs an executive who did not ask for it.
import { accountId, assertAccess, assertRole, audit, fail, must, nextId, today } from './core';
import { balances, postEntry, type LineInput } from './ledger';
import { controlChecks } from './metrics';
import { fmt, type Cents } from './money';
import type { ID, State, User, YearClose } from './types';

export interface YearClosePreview {
  entityId: ID; fiscalYear: number; rows: { number: string; name: string; type: 'revenue' | 'expense'; balance: Cents }[];
  revenue: Cents; expenses: Cents; netIncome: Cents; /** the close in force for this year, if any */ active?: YearClose; blockers: string[];
}
const activeClose = (s: State, entityId: ID, year: number) => s.yearCloses.find((c) => c.entityId === entityId && c.fiscalYear === year && c.status !== 'reopened');
const plRows = (s: State, entityId: ID, to: string) => balances(s, [entityId], { to }).filter((r) => (r.type === 'revenue' || r.type === 'expense') && r.gross !== 0);

export function yearClosePreview(s: State, entityId: ID, fiscalYear: number): YearClosePreview {
  if (!Number.isSafeInteger(fiscalYear) || fiscalYear < 1990 || fiscalYear > 2200) fail('bad_year', 'Enter a four-digit fiscal year');
  const end = `${fiscalYear}-12-31`, active = activeClose(s, entityId, fiscalYear);
  const rows = plRows(s, entityId, end).map((r) => ({ number: r.number, name: r.name, type: r.type as 'revenue' | 'expense', balance: r.gross }));
  const revenue = rows.filter((r) => r.type === 'revenue').reduce((a, r) => a + r.balance, 0), expenses = rows.filter((r) => r.type === 'expense').reduce((a, r) => a + r.balance, 0);
  const blockers: string[] = [];
  if (active) blockers.push(`Fiscal year ${fiscalYear} is already closed (${active.jeId})`);
  else {
    if (end >= today()) blockers.push(`Fiscal year ${fiscalYear} has not ended`);
    const closed = s.closedThrough[entityId];
    if (!closed || closed < `${fiscalYear}-12`) blockers.push(`Periods are still open: months are closed ${closed ? `through ${closed}` : 'for nothing yet'}, and every month through ${fiscalYear}-12 must be closed first`);
    if (plRows(s, entityId, `${fiscalYear - 1}-12-31`).length) blockers.push(`Fiscal year ${fiscalYear - 1} still has revenue or expense that was never closed; close it first`);
    for (const c of controlChecks(s, [entityId])) if (c.difference !== 0) blockers.push(`Tie-out check fails: ${c.label} (off by ${fmt(Math.abs(c.difference))})`);
    if (!rows.length && !blockers.length) blockers.push('There is no revenue or expense to close');
  }
  return { entityId, fiscalYear, rows, revenue, expenses, netIncome: revenue - expenses, active, blockers };
}

export function closeYear(s: State, actor: User, input: { entityId: ID; fiscalYear: number }): YearClose {
  assertAccess(actor, input.entityId); assertRole(actor, 'close a fiscal year', 'controller');
  const p = yearClosePreview(s, input.entityId, input.fiscalYear);
  if (p.blockers.length) fail(p.active ? 'already_closed' : 'cannot_close', `Fiscal year ${input.fiscalYear} cannot be closed: ${p.blockers.join('; ')}`);
  if (!s.accounts.some((a) => a.id === accountId(input.entityId, '3200')))   // entities created before this account existed
    s.accounts.push({ id: accountId(input.entityId, '3200'), entityId: input.entityId, number: '3200', name: 'Retained Earnings', type: 'equity', role: 'retained_earnings', active: true });
  const id = nextId(s, 'YEC'), lines: LineInput[] = p.rows.map((r) => {
    const debitSide = (r.type === 'revenue') === (r.balance > 0), amt = Math.abs(r.balance);   // remove the balance: revenue is debited, expense credited
    return { accountNumber: r.number, ...(debitSide ? { debit: amt } : { credit: amt }), memo: `Close ${r.name}` };
  });
  if (p.netIncome !== 0) lines.push({ accountNumber: '3200', ...(p.netIncome > 0 ? { credit: p.netIncome } : { debit: -p.netIncome }), memo: `Net ${p.netIncome > 0 ? 'income' : 'loss'} for ${input.fiscalYear}` });
  const je = postEntry(s, actor, { entityId: input.entityId, date: `${input.fiscalYear}-12-31`, memo: `Year-end close ${input.fiscalYear}`, kind: 'closing', source: { type: 'year_end_close', id }, idempotencyKey: `yearclose:${id}`, lines }, { allowClosedPeriod: true });
  const c: YearClose = { id, entityId: input.entityId, fiscalYear: input.fiscalYear, status: 'closed', netIncome: p.netIncome, jeId: je.id, closedBy: actor.id, closedAt: new Date().toISOString() };
  s.yearCloses.push(c);
  audit(s, actor.id, 'year.close', `Fiscal year ${c.fiscalYear}: net ${c.netIncome >= 0 ? 'income' : 'loss'} ${fmt(Math.abs(c.netIncome))} closed to Retained Earnings (${je.id})`, { entityId: c.entityId, ref: c.id });
  return c;
}
export function requestReopen(s: State, actor: User, input: { closeId: ID; reason: string }): YearClose {
  const c = must(s.yearCloses.find((x) => x.id === input.closeId), 'Year-end close');
  assertAccess(actor, c.entityId); assertRole(actor, 'ask for a fiscal year to be reopened', 'controller', 'executive');
  if (c.status !== 'closed') fail('bad_status', c.status === 'reopened' ? 'That close has already been reopened' : 'A reopen request is already waiting for a decision');
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  const later = s.yearCloses.find((x) => x.entityId === c.entityId && x.fiscalYear > c.fiscalYear && x.status !== 'reopened');
  if (later) fail('later_year_closed', `Fiscal year ${later.fiscalYear} is closed; reopen it first`);
  c.status = 'reopen_requested'; c.reopenReason = input.reason.trim(); c.reopenRequestedBy = actor.id;
  audit(s, actor.id, 'year.reopen_request', `Fiscal year ${c.fiscalYear}: ${c.reopenReason}`, { entityId: c.entityId, ref: c.id });
  return c;
}
/** An executive other than the requester approves (the closing entry is reversed) or declines (the year stays closed). */
export function decideReopen(s: State, actor: User, input: { closeId: ID; approve: boolean }): YearClose {
  const c = must(s.yearCloses.find((x) => x.id === input.closeId), 'Year-end close');
  assertAccess(actor, c.entityId); assertRole(actor, 'decide whether a fiscal year is reopened', 'executive');
  if (c.status !== 'reopen_requested') fail('bad_status', 'There is no reopen request waiting on this year');
  if (c.reopenRequestedBy === actor.id) fail('self_approval', 'The person who asked for the year to be reopened cannot approve it');
  if (!input.approve) {
    audit(s, actor.id, 'year.reopen_declined', `Fiscal year ${c.fiscalYear} stays closed (request: ${c.reopenReason})`, { entityId: c.entityId, ref: c.id });
    c.status = 'closed'; delete c.reopenReason; delete c.reopenRequestedBy;
    return c;
  }
  const orig = must(s.journal.find((j) => j.id === c.jeId), 'Closing entry');
  const rev = postEntry(s, actor, { entityId: c.entityId, date: orig.date, memo: `Reopen fiscal year ${c.fiscalYear}: ${c.reopenReason}`, kind: 'closing', source: { type: 'year_end_close', id: c.id }, idempotencyKey: `yearreopen:${c.id}`,
    lines: orig.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo })) }, { allowClosedPeriod: true });
  rev.reversesId = orig.id; orig.reversedById = rev.id;
  c.status = 'reopened'; c.reopenedBy = actor.id; c.reopenedAt = new Date().toISOString(); c.reversalJeId = rev.id;
  audit(s, actor.id, 'year.reopen', `Fiscal year ${c.fiscalYear} reopened; closing entry ${orig.id} reversed by ${rev.id}`, { entityId: c.entityId, ref: c.id });
  return c;
}
