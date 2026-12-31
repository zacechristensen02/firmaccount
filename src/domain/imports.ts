// Bringing a company's starting data in from CSV: chart of accounts, opening balances, and project budgets.
// Reading a file never changes anything: each `read…` turns text into rows and each `preview…` checks those rows against
// the books and says, row by row, what would happen. The three `import…` functions are commands; each re-checks everything
// and then either does the whole import or none of it. File content is treated as data only: names and descriptions are
// stored as plain text and nothing in a file is ever interpreted as an instruction.
import { assertAccess, assertRole, audit, fail, must } from './core';
import { createAccount, isPeriodClosed, postEntry } from './ledger';
import { fmt, toCents, type Cents } from './money';
import { setBudget } from './projects';
import type { AccountType, ID, ISODate, JournalEntry, State, User } from './types';

export const MAX_ROWS = 500;
/** Minimal CSV reader: commas, double-quoted fields with "" for a quote, CR/LF line ends. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) { if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; continue; }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
function columns(header: string[], want: Record<string, string[]>): { idx: Record<string, number>; missing: string[] } {
  const idx: Record<string, number> = {}, missing: string[] = [], h = header.map(norm);
  for (const [key, names] of Object.entries(want)) { const i = h.findIndex((x) => names.includes(x)); if (i >= 0) idx[key] = i; else missing.push(key); }
  return { idx, missing };
}
/** Amounts as people type them in spreadsheets: $, thousands commas, and (1,234.00) for negatives. Blank is zero. */
function amount(v: string | undefined): Cents | null {
  const t = (v ?? '').trim(); if (t === '' || t === '-') return 0;
  const neg = /^\(.*\)$/.test(t); try { const c = toCents(t.replace(/[()]/g, '')); return neg ? -c : c; } catch { return null; }
}
export interface ReadResult<T> { rows: T[]; /** problems with the file itself (missing columns, too many rows, cells that are not amounts) */ errors: string[] }
function table(text: string, want: Record<string, string[]>, optional: string[] = []): { body: string[][]; idx: Record<string, number>; errors: string[] } {
  const all = parseCsv(text), errors: string[] = [];
  if (all.length === 0) return { body: [], idx: {}, errors: ['The file is empty'] };
  const { idx, missing } = columns(all[0], want), need = missing.filter((m) => !optional.includes(m));
  if (need.length) errors.push(`The first row must name these columns: ${need.map((m) => want[m][0]).join(', ')}. Found: ${all[0].join(', ') || '(nothing)'}`);
  if (all.length - 1 > MAX_ROWS) errors.push(`${all.length - 1} rows; the most that can be imported at once is ${MAX_ROWS}`);
  return { body: need.length ? [] : all.slice(1, MAX_ROWS + 1), idx, errors };
}

// ---------------------------------------------------------------- Chart of accounts
export interface AccountRow { line: number; number: string; name: string; type: AccountType }
const TYPE_OF: Record<string, AccountType> = { '1': 'asset', '2': 'liability', '3': 'equity', '4': 'revenue' };
const TYPES: AccountType[] = ['asset', 'liability', 'equity', 'revenue', 'expense'];
export function readAccounts(text: string): ReadResult<AccountRow> {
  const t = table(text, { number: ['number', 'account', 'accountnumber', 'acct', 'no'], name: ['name', 'description', 'accountname'], type: ['type', 'accounttype'] }, ['type']);
  const rows = t.body.map((r, i): AccountRow => { const number = r[t.idx.number] ?? '', given = t.idx.type !== undefined ? norm(r[t.idx.type] ?? '') : '';
    return { line: i + 2, number, name: r[t.idx.name] ?? '', type: (TYPES.find((x) => x === given || `${x}s` === given) ?? TYPE_OF[number[0]] ?? 'expense') }; });
  return { rows, errors: t.errors };
}
export interface AccountPreview extends AccountRow { status: 'new' | 'exists' | 'error'; message: string }
export function previewAccounts(s: State, entityId: ID, rows: AccountRow[]): AccountPreview[] {
  const seen = new Set<string>();
  return rows.map((r) => {
    const bad = (message: string): AccountPreview => ({ ...r, status: 'error', message });
    if (!/^\d{4}$/.test(r.number)) return bad('Account numbers are four digits');
    if (!r.name.trim()) return bad('The account needs a name');
    if (r.name.length > 120) return bad('The name is longer than 120 characters');
    if ((TYPE_OF[r.number[0]] ?? 'expense') !== r.type) return bad(`Accounts starting with ${r.number[0]} are ${TYPE_OF[r.number[0]] ?? 'expense'} accounts, not ${r.type}`);
    if (seen.has(r.number)) return bad('This account number appears twice in the file'); seen.add(r.number);
    const have = s.accounts.find((a) => a.entityId === entityId && a.number === r.number);
    if (have) return have.name.trim().toLowerCase() === r.name.trim().toLowerCase() ? { ...r, status: 'exists', message: 'Already in the chart; left as it is' } : bad(`Account ${r.number} already exists as "${have.name}". Accounts are not renamed by import.`);
    return { ...r, status: 'new', message: 'Will be added' };
  });
}
const refuse = (what: string, bad: { line: number; message: string }[]) => fail('import_errors', `${what} was not imported. ${bad.length} row${bad.length === 1 ? ' has' : 's have'} a problem; nothing was changed. ${bad.slice(0, 3).map((b) => `Row ${b.line}: ${b.message}`).join(' ')}`);
const checkRows = (rows: unknown, what: string) => { if (!Array.isArray(rows) || rows.length === 0) fail('no_rows', `${what}: there are no rows to import`); if ((rows as unknown[]).length > MAX_ROWS) fail('too_many_rows', `At most ${MAX_ROWS} rows can be imported at once`); };
export function importAccounts(s: State, actor: User, input: { entityId: ID; rows: { number: string; name: string; type: AccountType }[] }): { created: number; skipped: number } {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'import a chart of accounts', 'controller');
  checkRows(input.rows, 'Chart of accounts');
  const p = previewAccounts(s, input.entityId, input.rows.map((r, i) => ({ line: i + 2, number: String(r.number ?? ''), name: String(r.name ?? ''), type: r.type })));
  const bad = p.filter((x) => x.status === 'error'); if (bad.length) refuse('The chart of accounts', bad);
  const fresh = p.filter((x) => x.status === 'new');
  for (const r of fresh) createAccount(s, actor, { entityId: input.entityId, number: r.number, name: r.name, type: r.type });
  audit(s, actor.id, 'import.accounts', `${fresh.length} account${fresh.length === 1 ? '' : 's'} added from a file, ${p.length - fresh.length} already there`, { entityId: input.entityId });
  return { created: fresh.length, skipped: p.length - fresh.length };
}

// ---------------------------------------------------------------- Opening balances
export interface BalanceRow { line: number; accountNumber: string; debit: Cents; credit: Cents }
export function readBalances(text: string): ReadResult<BalanceRow> {
  const t = table(text, { account: ['account', 'number', 'accountnumber', 'acct'], debit: ['debit', 'debits', 'dr'], credit: ['credit', 'credits', 'cr'] }), errors = [...t.errors];
  const rows: BalanceRow[] = [];
  t.body.forEach((r, i) => { const d = amount(r[t.idx.debit]), c = amount(r[t.idx.credit]);
    if (d === null || c === null) { errors.push(`Row ${i + 2}: "${d === null ? r[t.idx.debit] : r[t.idx.credit]}" is not an amount`); return; }
    rows.push({ line: i + 2, accountNumber: (r[t.idx.account] ?? '').split(/\s/)[0], debit: d, credit: c }); });
  return { rows, errors };
}
/** Accounts whose balance is expected to equal a sub-ledger (open bills, open invoices, retainage, the asset register, project cost). */
const CONTROL_ROLES = new Set(['ap', 'ar', 'retainage', 'unapplied_cash', 'land', 'building', 'accum_dep', 'cip', 'debt']);
export interface BalancePreview { rows: (BalanceRow & { name?: string; status: 'ok' | 'error'; message: string; /** allowed, but the person should know */ warning?: string })[]; totalDebit: Cents; totalCredit: Cents; /** reasons the import cannot go ahead that are not about one row */ blockers: string[]; existing?: JournalEntry }
export function previewBalances(s: State, entityId: ID, date: ISODate, rows: BalanceRow[]): BalancePreview {
  const seen = new Set<string>(), blockers: string[] = [];
  const out = rows.map((r) => {
    const a = s.accounts.find((x) => x.entityId === entityId && x.number === r.accountNumber), bad = (message: string) => ({ ...r, name: a?.name, status: 'error' as const, message });
    if (!a) return bad(`This entity has no account ${r.accountNumber || '(blank)'}. Import the chart of accounts first.`);
    if (!a.active) return bad('This account is inactive');
    if (r.debit < 0 || r.credit < 0) return bad('Debits and credits are entered as positive amounts');
    if ((r.debit === 0) === (r.credit === 0)) return bad(r.debit === 0 ? 'The row has no amount' : 'A row has a debit or a credit, not both');
    if (seen.has(r.accountNumber)) return bad('This account appears twice in the file'); seen.add(r.accountNumber);
    return { ...r, name: a.name, status: 'ok' as const, message: '', warning: a.role && CONTROL_ROLES.has(a.role) ? 'Control account: its detail (open bills, invoices, assets, project cost or loan draws) is not imported, so its tie-out on Month-End Close will show a difference until that detail is entered' : undefined };
  });
  const totalDebit = rows.reduce((a, r) => a + r.debit, 0), totalCredit = rows.reduce((a, r) => a + r.credit, 0);
  const existing = s.journal.find((j) => j.entityId === entityId && j.kind === 'opening' && !j.reversedById);
  if (existing) blockers.push(`This entity already has opening balances (${existing.id}, ${existing.date}). Reverse that entry first, or post the difference as a journal entry.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) blockers.push('Enter the date the balances are as of');
  else if (isPeriodClosed(s, entityId, date)) blockers.push(`${date.slice(0, 7)} is closed for this entity`);
  if (rows.length < 2) blockers.push('Opening balances need at least two rows');
  if (totalDebit !== totalCredit) blockers.push(`Debits of ${fmt(totalDebit)} and credits of ${fmt(totalCredit)} differ by ${fmt(Math.abs(totalDebit - totalCredit))}. Opening balances must balance; nothing is plugged.`);
  return { rows: out, totalDebit, totalCredit, blockers, existing };
}
export function importOpeningBalances(s: State, actor: User, input: { entityId: ID; date: ISODate; rows: { accountNumber: string; debit: Cents; credit: Cents }[]; memo?: string }): JournalEntry {
  must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'import opening balances', 'controller');
  checkRows(input.rows, 'Opening balances');
  for (const r of input.rows) if (!Number.isSafeInteger(r.debit) || !Number.isSafeInteger(r.credit)) fail('not_cents', 'Amounts must be whole cents');
  const p = previewBalances(s, input.entityId, input.date, input.rows.map((r, i) => ({ line: i + 2, accountNumber: String(r.accountNumber ?? ''), debit: r.debit, credit: r.credit })));
  const bad = p.rows.filter((x) => x.status === 'error'); if (bad.length) refuse('The opening balances', bad);
  if (p.blockers.length) fail('import_blocked', `The opening balances were not imported; nothing was changed. ${p.blockers.join(' ')}`);
  const je = postEntry(s, actor, { entityId: input.entityId, date: input.date, memo: input.memo?.trim() || 'Opening balances (imported)', kind: 'opening', source: { type: 'opening' },
    lines: p.rows.map((r) => ({ accountNumber: r.accountNumber, ...(r.debit ? { debit: r.debit } : { credit: r.credit }), memo: 'Opening balance' })) });
  audit(s, actor.id, 'import.opening_balances', `${p.rows.length} opening balances imported as ${je.id}: ${fmt(p.totalDebit)}`, { entityId: input.entityId, ref: je.id });
  return je;
}

// ---------------------------------------------------------------- Project budget
export interface BudgetImportRow { line: number; code: string; amount: Cents }
export function readBudget(text: string): ReadResult<BudgetImportRow> {
  const t = table(text, { code: ['costcode', 'code'], amount: ['budget', 'amount', 'original', 'originalbudget'] }), errors = [...t.errors], rows: BudgetImportRow[] = [];
  t.body.forEach((r, i) => { const a = amount(r[t.idx.amount]); if (a === null) { errors.push(`Row ${i + 2}: "${r[t.idx.amount]}" is not an amount`); return; } rows.push({ line: i + 2, code: (r[t.idx.code] ?? '').split(/\s/)[0], amount: a }); });
  return { rows, errors };
}
export interface BudgetPreview extends BudgetImportRow { name?: string; current?: Cents; status: 'new' | 'change' | 'same' | 'error'; message: string }
export function previewBudget(s: State, projectId: ID, rows: BudgetImportRow[]): BudgetPreview[] {
  const seen = new Set<string>();
  return rows.map((r) => {
    const cc = s.costCodes.find((c) => c.code === r.code), line = cc ? s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === cc.id) : undefined;
    const bad = (message: string): BudgetPreview => ({ ...r, name: cc?.name, current: line?.original, status: 'error', message });
    if (!cc) return bad(`There is no cost code ${r.code || '(blank)'}. Cost codes are not created by import.`);
    if (r.amount < 0) return bad('A budget cannot be negative');
    if (seen.has(r.code)) return bad('This cost code appears twice in the file'); seen.add(r.code);
    if (line?.revisions.length) return bad('This line already has budget revisions, so its original budget is locked');
    if (!line) return { ...r, name: cc.name, status: 'new', message: 'Will be added' };
    return line.original === r.amount ? { ...r, name: cc.name, current: line.original, status: 'same', message: 'Already this amount' } : { ...r, name: cc.name, current: line.original, status: 'change', message: `Original budget changes from ${fmt(line.original)}` };
  });
}
export function importBudget(s: State, actor: User, input: { projectId: ID; rows: { code: string; amount: Cents }[] }): { set: number; unchanged: number; total: Cents } {
  const p = must(s.projects.find((x) => x.id === input.projectId), 'Project'); assertAccess(actor, p.entityId); assertRole(actor, 'import a budget', 'pm', 'controller', 'executive');
  checkRows(input.rows, 'Budget');
  for (const r of input.rows) if (!Number.isSafeInteger(r.amount)) fail('not_cents', 'Amounts must be whole cents');
  const pv = previewBudget(s, p.id, input.rows.map((r, i) => ({ line: i + 2, code: String(r.code ?? ''), amount: r.amount })));
  const bad = pv.filter((x) => x.status === 'error'); if (bad.length) refuse('The budget', bad);
  const todo = pv.filter((x) => x.status !== 'same');
  for (const r of todo) setBudget(s, actor, p.id, s.costCodes.find((c) => c.code === r.code)!.id, r.amount);
  audit(s, actor.id, 'import.budget', `${p.name}: ${todo.length} budget line${todo.length === 1 ? '' : 's'} set from a file, ${pv.length - todo.length} unchanged`, { entityId: p.entityId, ref: p.id });
  return { set: todo.length, unchanged: pv.length - todo.length, total: pv.reduce((a, r) => a + r.amount, 0) };
}
