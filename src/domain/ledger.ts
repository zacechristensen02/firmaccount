// Double-entry accounting engine. Every other module posts through postEntry(); nothing else writes journal lines.
import { account, assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { fmt, type Cents } from './money';
import type { Account, AccountType, ID, ISODate, JournalEntry, JournalLine, JournalSource, State, User } from './types';

export interface LineInput {
  accountNumber: string; debit?: Cents; credit?: Cents; memo?: string;
  projectId?: ID; costCodeId?: ID; propertyId?: ID; counterpartyEntityId?: ID;
}
export interface EntryInput {
  entityId: ID; date: ISODate; memo: string; lines: LineInput[];
  kind?: JournalEntry['kind']; source?: { type: JournalSource; id?: ID }; idempotencyKey?: string;
}

export const periodOf = (date: ISODate): string => date.slice(0, 7);
export const isPeriodClosed = (s: State, entityId: ID, date: ISODate): boolean =>
  !!s.closedThrough[entityId] && periodOf(date) <= s.closedThrough[entityId];

/**
 * Posts a balanced journal entry. Callers run inside Store.transact(), which makes the whole operation atomic:
 * if anything here throws, no part of the entry (or of the calling workflow) is kept.
 * Idempotent: a repeated idempotencyKey returns the entry already posted instead of posting twice.
 */
export function postEntry(s: State, actor: User, input: EntryInput, internal: { /** year-end closing entries are dated in a period that is already locked; no command can set this */ allowClosedPeriod?: boolean } = {}): JournalEntry {
  assertAccess(actor, input.entityId);
  must(s.entities.find((e) => e.id === input.entityId), `Entity ${input.entityId}`);
  if (input.idempotencyKey && s.idempotency[input.idempotencyKey]) {
    return must(s.journal.find((j) => j.id === s.idempotency[input.idempotencyKey!]), 'Idempotent entry');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) fail('bad_date', `Invalid date "${input.date}"`);
  if (!internal.allowClosedPeriod && isPeriodClosed(s, input.entityId, input.date))
    fail('period_closed', `Period ${periodOf(input.date)} is closed for this entity (closed through ${s.closedThrough[input.entityId]})`);
  if (!input.memo.trim()) fail('memo_required', 'A journal entry needs a memo');
  if (input.lines.length < 2) fail('too_few_lines', 'A journal entry needs at least two lines');

  let debits = 0, credits = 0;
  const lines: JournalLine[] = input.lines.map((l) => {
    const debit = l.debit ?? 0, credit = l.credit ?? 0;
    if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit)) fail('not_cents', 'Amounts must be whole cents');
    if (debit < 0 || credit < 0) fail('negative_amount', 'Debits and credits must be non-negative');
    if ((debit === 0) === (credit === 0)) fail('one_sided', 'Each line needs exactly one of debit or credit');
    const acct = account(s, input.entityId, l.accountNumber); // throws if the account belongs to another entity
    if (!acct.active) fail('inactive_account', `Account ${acct.number} is inactive`);
    debits += debit; credits += credit;
    return {
      id: nextId(s, 'JL'), accountId: acct.id, debit, credit, memo: l.memo,
      projectId: l.projectId, costCodeId: l.costCodeId, propertyId: l.propertyId, counterpartyEntityId: l.counterpartyEntityId,
    };
  });
  if (debits !== credits) fail('unbalanced', `Entry does not balance: debits ${fmt(debits)} vs credits ${fmt(credits)}`);

  const je: JournalEntry = {
    id: nextId(s, 'JE'), entityId: input.entityId, date: input.date, memo: input.memo.trim(),
    kind: input.kind ?? 'standard', source: input.source ?? { type: 'manual' }, lines,
    postedAt: new Date().toISOString(), postedBy: actor.id, idempotencyKey: input.idempotencyKey,
  };
  s.journal.push(je);
  if (input.idempotencyKey) s.idempotency[input.idempotencyKey] = je.id;
  audit(s, actor.id, 'journal.post', `${je.id} ${fmt(debits)} — ${je.memo}`, { entityId: je.entityId, ref: je.id });
  return je;
}

/** Manual entries are restricted to accounting staff. System postings (bills, payments…) carry their own permission checks. */
export function postManualEntry(s: State, actor: User, input: EntryInput & { autoReverse?: boolean }): JournalEntry {
  assertRole(actor, 'post manual journal entries', 'accounting', 'controller');
  const { autoReverse, ...entry } = input;
  const je = postEntry(s, actor, { ...entry, source: { type: 'manual' } });
  if (autoReverse) postAutoReversal(s, actor, je);
  return je;
}
/**
 * Posts the reversal of an accrual on the first day of the following month, in the same atomic operation as the accrual.
 * The person who marks an entry "auto-reverse" is authorizing both postings; if the reversal cannot post, neither is kept.
 */
export function postAutoReversal(s: State, actor: User, orig: JournalEntry): JournalEntry {
  const [y, m] = orig.date.split('-').map(Number), d = new Date(Date.UTC(y, m, 1));
  const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const rev = postEntry(s, actor, { entityId: orig.entityId, date, memo: `Automatic reversal of ${orig.id}: ${orig.memo}`, kind: 'reversing', source: { type: 'reversal', id: orig.id },
    lines: orig.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo, projectId: l.projectId, costCodeId: l.costCodeId, propertyId: l.propertyId, counterpartyEntityId: l.counterpartyEntityId })) });
  rev.reversesId = orig.id; orig.reversedById = rev.id;
  return rev;
}

/** Posted entries are never edited or deleted. Corrections are made by posting a linked reversing entry. */
export function reverseEntry(s: State, actor: User, jeId: ID, date: ISODate, reason: string): JournalEntry {
  assertRole(actor, 'reverse journal entries', 'controller');
  const orig = must(s.journal.find((j) => j.id === jeId), `Journal entry ${jeId}`);
  if (orig.reversedById) fail('already_reversed', `${jeId} was already reversed by ${orig.reversedById}`);
  if (orig.reversesId) fail('is_reversal', 'A reversing entry cannot itself be reversed; post a new entry instead');
  if (orig.source.type !== 'manual' && orig.source.type !== 'opening')
    fail('system_entry', `${jeId} was created by a ${orig.source.type} workflow; correct it from that workflow so sub-ledgers stay in sync`);
  const rev = postEntry(s, actor, {
    entityId: orig.entityId, date, memo: `Reversal of ${orig.id}: ${reason}`, kind: 'reversing',
    source: { type: 'reversal', id: orig.id },
    lines: orig.lines.map((l) => ({
      accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo,
      projectId: l.projectId, costCodeId: l.costCodeId, counterpartyEntityId: l.counterpartyEntityId,
    })),
  });
  rev.reversesId = orig.id;
  orig.reversedById = rev.id; // link only; amounts, accounts and dates of the original are untouched
  return rev;
}

export function closePeriod(s: State, actor: User, entityId: ID, through: string): void {
  assertAccess(actor, entityId); assertRole(actor, 'close accounting periods', 'controller');
  if (!/^\d{4}-\d{2}$/.test(through)) fail('bad_period', 'Period must be YYYY-MM');
  s.closedThrough[entityId] = through;
  audit(s, actor.id, 'period.close', `Closed through ${through}`, { entityId });
}
export function reopenPeriod(s: State, actor: User, entityId: ID, through: string | null): void {
  assertAccess(actor, entityId); assertRole(actor, 'reopen accounting periods', 'executive');
  if (through) s.closedThrough[entityId] = through; else delete s.closedThrough[entityId];
  audit(s, actor.id, 'period.reopen', through ? `Closed-through moved back to ${through}` : 'All periods reopened', { entityId });
}

// ---------------------------------------------------------------- Reporting (always derived from journal lines)
export interface FlatLine { je: JournalEntry; line: JournalLine; account: Account }
export function flatLines(s: State, entityIds: ID[], opts: { from?: ISODate; to?: ISODate; /** leave out year-end closing entries */ excludeClosing?: boolean } = {}): FlatLine[] {
  const set = new Set(entityIds), acct = new Map(s.accounts.map((a) => [a.id, a]));
  const out: FlatLine[] = [];
  for (const je of s.journal) {
    if (!set.has(je.entityId)) continue;
    if (opts.from && je.date < opts.from) continue;
    if (opts.to && je.date > opts.to) continue;
    if (opts.excludeClosing && je.kind === 'closing') continue;
    for (const line of je.lines) out.push({ je, line, account: acct.get(line.accountId)! });
  }
  return out;
}
const naturalSign = (t: AccountType): 1 | -1 => (t === 'asset' || t === 'expense' ? 1 : -1);
/** Balance in the account's natural direction (assets/expenses debit-positive, others credit-positive). */
export function accountBalance(s: State, accountIdValue: ID, to?: ISODate, from?: ISODate): Cents {
  const a = must(s.accounts.find((x) => x.id === accountIdValue), 'Account');
  let net = 0;
  for (const je of s.journal) {
    if (je.entityId !== a.entityId || (to && je.date > to) || (from && je.date < from)) continue;
    for (const l of je.lines) if (l.accountId === a.id) net += l.debit - l.credit;
  }
  return net * naturalSign(a.type) + 0;
}

export interface BalanceRow {
  number: string; name: string; type: AccountType; role?: Account['role'];
  debit: Cents; credit: Cents; /** natural-direction balance before eliminations */ gross: Cents;
  elimination: Cents; /** natural-direction balance after eliminations */ net: Cents;
}
/**
 * Aggregates balances by account number across entities. With more than one entity and `eliminate`,
 * intercompany / investment / capital lines whose counterparty is inside the group are removed.
 */
export function balances(s: State, entityIds: ID[], opts: { from?: ISODate; to?: ISODate; eliminate?: boolean; excludeClosing?: boolean } = {}): BalanceRow[] {
  const group = new Set(entityIds), rows = new Map<string, BalanceRow>();
  for (const { line, account: a } of flatLines(s, entityIds, opts)) {
    let r = rows.get(a.number);
    if (!r) rows.set(a.number, (r = { number: a.number, name: a.name, type: a.type, role: a.role, debit: 0, credit: 0, gross: 0, elimination: 0, net: 0 }));
    r.debit += line.debit; r.credit += line.credit;
    const signed = (line.debit - line.credit) * naturalSign(a.type);
    r.gross += signed;
    if (opts.eliminate && entityIds.length > 1 && line.counterpartyEntityId && group.has(line.counterpartyEntityId)) r.elimination -= signed;
  }
  const out = [...rows.values()].sort((a, b) => a.number.localeCompare(b.number));
  for (const r of out) r.net = r.gross + r.elimination;
  return out;
}

export interface TrialBalance { rows: BalanceRow[]; totalDebit: Cents; totalCredit: Cents; balanced: boolean }
export function trialBalance(s: State, entityIds: ID[], to?: ISODate): TrialBalance {
  const rows = balances(s, entityIds, { to }).map((r) => {
    const net = r.debit - r.credit; return { ...r, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
  });
  const totalDebit = rows.reduce((a, r) => a + r.debit, 0), totalCredit = rows.reduce((a, r) => a + r.credit, 0);
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export interface IncomeStatement { revenue: BalanceRow[]; expenses: BalanceRow[]; totalRevenue: Cents; totalExpenses: Cents; netIncome: Cents; noi: Cents }
export function incomeStatement(s: State, entityIds: ID[], from: ISODate | undefined, to: ISODate | undefined): IncomeStatement {
  const rows = balances(s, entityIds, { from, to, excludeClosing: true });   // a closed year still reports its revenue and expenses
  const revenue = rows.filter((r) => r.type === 'revenue'), expenses = rows.filter((r) => r.type === 'expense');
  const totalRevenue = revenue.reduce((a, r) => a + r.net, 0), totalExpenses = expenses.reduce((a, r) => a + r.net, 0);
  const noi = revenue.filter((r) => r.role === 'rental_revenue').reduce((a, r) => a + r.net, 0) - expenses.filter((r) => r.role === 'opex').reduce((a, r) => a + r.net, 0);
  return { revenue, expenses, totalRevenue, totalExpenses, netIncome: totalRevenue - totalExpenses, noi };
}

export interface BalanceSheet {
  assets: BalanceRow[]; liabilities: BalanceRow[]; equity: BalanceRow[];
  /** Revenue less expenses not yet closed to Retained Earnings (3200): everything since the last year-end close. */
  unclosedEarnings: Cents;
  totalAssets: Cents; totalLiabilities: Cents; totalEquity: Cents;
  /** totalAssets − (totalLiabilities + totalEquity). Must be 0; a non-zero value means eliminations do not offset. */
  difference: Cents; eliminated: boolean;
}
export function balanceSheet(s: State, entityIds: ID[], to?: ISODate, eliminate = true): BalanceSheet {
  const rows = balances(s, entityIds, { to, eliminate });
  const pick = (t: AccountType) => rows.filter((r) => r.type === t && (r.gross !== 0 || r.elimination !== 0));
  const assets = pick('asset'), liabilities = pick('liability'), equity = pick('equity');
  const tot = (xs: BalanceRow[]) => xs.reduce((a, r) => a + r.net, 0);
  const unclosedEarnings = tot(rows.filter((r) => r.type === 'revenue')) - tot(rows.filter((r) => r.type === 'expense'));
  const totalAssets = tot(assets), totalLiabilities = tot(liabilities), totalEquity = tot(equity) + unclosedEarnings;
  return { assets, liabilities, equity, unclosedEarnings, totalAssets, totalLiabilities, totalEquity,
    difference: totalAssets - totalLiabilities - totalEquity, eliminated: eliminate && entityIds.length > 1 };
}

/** Sum of natural balances for every account carrying one of the given roles. */
export function roleBalance(s: State, entityIds: ID[], roles: NonNullable<Account['role']>[], opts: { to?: ISODate; from?: ISODate; eliminate?: boolean } = {}): Cents {
  return balances(s, entityIds, opts).filter((r) => r.role && roles.includes(r.role)).reduce((a, r) => a + (opts.eliminate ? r.net : r.gross), 0);
}

// ---------------------------------------------------------------- Chart of accounts maintenance
export function createAccount(s: State, actor: User, input: { entityId: ID; number: string; name: string; type: AccountType }): Account {
  assertAccess(actor, input.entityId); assertRole(actor, 'maintain the chart of accounts', 'controller');
  if (!/^\d{4}$/.test(input.number)) fail('bad_number', 'Account numbers are four digits');
  if (!input.name.trim()) fail('name_required', 'Account name is required');
  if (s.accounts.some((a) => a.entityId === input.entityId && a.number === input.number)) fail('duplicate_account', `Account ${input.number} already exists in this entity`);
  const expected: Record<string, AccountType> = { '1': 'asset', '2': 'liability', '3': 'equity', '4': 'revenue' };
  const want = expected[input.number[0]] ?? 'expense';
  if (want !== input.type) fail('type_mismatch', `Accounts starting with ${input.number[0]} must be ${want} accounts`);
  const a: Account = { id: `${input.entityId}:${input.number}`, entityId: input.entityId, number: input.number, name: input.name.trim(), type: input.type, active: true };
  s.accounts.push(a);
  audit(s, actor.id, 'account.create', `${a.number} ${a.name}`, { entityId: a.entityId, ref: a.id });
  return a;
}
export function setAccountActive(s: State, actor: User, id: ID, active: boolean): void {
  const a = must(s.accounts.find((x) => x.id === id), 'Account');
  assertAccess(actor, a.entityId); assertRole(actor, 'maintain the chart of accounts', 'controller');
  if (!active && a.role) fail('system_account', `${a.number} ${a.name} is a system control account and cannot be deactivated`);
  if (!active && accountBalance(s, a.id) !== 0) fail('has_balance', 'Accounts with a balance cannot be deactivated');
  a.active = active;
  audit(s, actor.id, active ? 'account.activate' : 'account.deactivate', `${a.number} ${a.name}`, { entityId: a.entityId, ref: a.id });
}
