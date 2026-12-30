// Banking, reconciliation and intercompany transfers.
// Reconciliation never edits a posted journal line: a match is stored on the bank transaction only.
import { account, accountByRole, addDays, assertAccess, assertRole, audit, daysBetween, fail, must, nextId } from './core';
import { postEntry } from './ledger';
import { fmt, toCents, type Cents } from './money';
import type { BankAccount, BankTxn, ID, ISODate, JournalEntry, JournalLine, State, User } from './types';

export interface CashLine { je: JournalEntry; line: JournalLine; signed: Cents; reconciled: boolean }
export function cashLines(s: State, bankAccountId: ID): CashLine[] {
  const bank = must(s.bankAccounts.find((b) => b.id === bankAccountId), 'Bank account');
  const matched = new Set(s.bankTxns.filter((t) => t.bankAccountId === bankAccountId && t.matchedLineId).map((t) => t.matchedLineId));
  const out: CashLine[] = [];
  for (const je of s.journal) if (je.entityId === bank.entityId)
    for (const line of je.lines) if (line.accountId === bank.accountId) out.push({ je, line, signed: line.debit - line.credit, reconciled: matched.has(line.id) });
  return out;
}

export function addBankTxn(s: State, actor: User, input: { bankAccountId: ID; date: ISODate; amount: Cents; description: string; source: BankTxn['source']; simulatedFromLineId?: ID }): BankTxn {
  const bank = must(s.bankAccounts.find((b) => b.id === input.bankAccountId), 'Bank account');
  assertAccess(actor, bank.entityId); assertRole(actor, 'import bank transactions', 'accounting', 'controller');
  if (!Number.isSafeInteger(input.amount) || input.amount === 0) fail('bad_amount', 'Bank transaction amount cannot be zero');
  // Import-level duplicate prevention: identical date + amount + description on the same account is rejected.
  if (s.bankTxns.some((t) => t.bankAccountId === bank.id && t.date === input.date && t.amount === input.amount && t.description === input.description))
    fail('duplicate_bank_txn', `Duplicate bank transaction skipped: ${input.date} ${fmt(input.amount)} ${input.description}`);
  const t: BankTxn = { id: nextId(s, 'BTX'), ...input };
  s.bankTxns.push(t);
  return t;
}

/** CSV columns: date (YYYY-MM-DD), description, amount (negative = money out). Header row optional. */
export function importCsv(s: State, actor: User, bankAccountId: ID, text: string): { imported: number; skipped: string[] } {
  let imported = 0; const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    // Split on commas outside double quotes. Exactly three fields are required, so an unquoted "1,200.00" is rejected rather than misread.
    const f = (raw.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((x) => x.replace(/,$/, '').trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
    if (f.length && f[f.length - 1] === '' && !raw.endsWith(',')) f.pop();
    if (f.length !== 3 || !/^\d{4}-\d{2}-\d{2}$/.test(f[0])) { if (!/^date/i.test(raw)) skipped.push(`Unreadable row (need date, description, amount): ${raw}`); continue; }
    try {
      const amt = /^\(.*\)$/.test(f[2]) ? -toCents(f[2].replace(/[()]/g, '')) : toCents(f[2]);
      addBankTxn(s, actor, { bankAccountId, date: f[0], description: f[1], amount: amt, source: 'csv' }); imported++;
    } catch (e) { skipped.push((e as Error).message); }
  }
  audit(s, actor.id, 'bank.import_csv', `${imported} imported, ${skipped.length} skipped`, { ref: bankAccountId });
  return { imported, skipped };
}

/** The text a bank statement would plausibly show for a ledger cash movement. Used only by the simulated feed and the demo seed. */
export function feedDescription(c: CashLine): string {
  const stripped = (c.line.memo ?? '').replace(/^(ACH|CHECK|WIRE)\b\s*\S*/i, '').trim();
  const who = (stripped.length >= 4 ? stripped : c.je.memo.replace(/^(Payment|Receipt) \S+ — /, '')).slice(0, 44).toUpperCase();
  return `${c.signed < 0 ? 'DEBIT' : 'CREDIT'} ${who} [SIMULATED ${c.line.id}]`;
}

/**
 * SIMULATED bank feed. No bank is connected, so this fabricates the transactions a bank would report
 * for ledger cash movements that have not cleared yet, dated 1–2 days after the book date.
 */
export function simulateFeed(s: State, actor: User, bankAccountId: ID): number {
  const fed = new Set(s.bankTxns.filter((t) => t.bankAccountId === bankAccountId).flatMap((t) => [t.simulatedFromLineId, t.matchedLineId]));
  let n = 0;
  for (const c of cashLines(s, bankAccountId)) {
    if (c.reconciled || fed.has(c.line.id)) continue;
    addBankTxn(s, actor, { bankAccountId, date: addDays(c.je.date, 1 + (n % 2)), amount: c.signed, description: feedDescription(c), source: 'simulated_feed', simulatedFromLineId: c.line.id });
    n++;
  }
  audit(s, actor.id, 'bank.simulate_feed', `${n} simulated transactions`, { ref: bankAccountId });
  return n;
}

export interface MatchSuggestion { txn: BankTxn; candidate: CashLine; confidence: number; reasons: string[] }
/** AI reconciliation agent (rule-based in this build): proposes matches with a confidence score and the reasons behind it. */
export function suggestMatches(s: State, bankAccountId: ID): MatchSuggestion[] {
  const lines = cashLines(s, bankAccountId).filter((c) => !c.reconciled);
  const used = new Set<ID>(), out: MatchSuggestion[] = [];
  for (const txn of s.bankTxns.filter((t) => t.bankAccountId === bankAccountId && !t.matchedLineId).sort((a, b) => a.date.localeCompare(b.date))) {
    let best: MatchSuggestion | null = null;
    const sameAmount = lines.filter((c) => c.signed === txn.amount && !used.has(c.line.id));
    for (const c of sameAmount) {
      const reasons = [`Exact amount match (${fmt(txn.amount, { parens: false })})`]; let conf = 0.55;
      const gap = Math.abs(daysBetween(c.je.date, txn.date));
      if (gap <= 3) { conf += 0.25; reasons.push(`Bank date is ${gap} day${gap === 1 ? '' : 's'} from the book date`); }
      else if (gap <= 10) { conf += 0.1; reasons.push(`Bank date is ${gap} days from the book date`); }
      else reasons.push(`Dates are ${gap} days apart — review`);
      const words = (c.line.memo + ' ' + c.je.memo).toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 4);
      const hit = words.find((w) => txn.description.toUpperCase().includes(w));
      if (hit) { conf += 0.15; reasons.push(`Description contains "${hit}" from the ledger memo`); }
      if (sameAmount.length > 1) { conf -= 0.15; reasons.push(`${sameAmount.length} ledger lines share this amount — verify the right one`); }
      conf = Math.max(0.05, Math.min(0.99, conf));
      if (!best || conf > best.confidence) best = { txn, candidate: c, confidence: conf, reasons };
    }
    if (best) { used.add(best.candidate.line.id); out.push(best); }
  }
  return out;
}

export function acceptMatch(s: State, actor: User, txnId: ID, lineId: ID): BankTxn {
  const txn = must(s.bankTxns.find((t) => t.id === txnId), 'Bank transaction');
  const bank = must(s.bankAccounts.find((b) => b.id === txn.bankAccountId), 'Bank account');
  assertAccess(actor, bank.entityId); assertRole(actor, 'reconcile bank transactions', 'accounting', 'controller');
  if (txn.matchedLineId) fail('already_matched', 'Bank transaction is already matched');
  const c = must(cashLines(s, bank.id).find((x) => x.line.id === lineId), 'Ledger cash line on this bank account');
  if (c.reconciled) fail('already_reconciled', 'That ledger line is already reconciled to another bank transaction');
  if (c.signed !== txn.amount) fail('amount_mismatch', `Amounts differ: bank ${fmt(txn.amount)} vs ledger ${fmt(c.signed)}`);
  txn.matchedLineId = lineId; txn.matchedBy = actor.id; txn.matchedAt = new Date().toISOString();
  audit(s, actor.id, 'bank.match', `${txn.id} ↔ ${c.je.id}/${lineId}`, { entityId: bank.entityId, ref: txn.id });
  return txn;
}
export function unmatch(s: State, actor: User, txnId: ID): void {
  const txn = must(s.bankTxns.find((t) => t.id === txnId), 'Bank transaction');
  const bank = must(s.bankAccounts.find((b) => b.id === txn.bankAccountId), 'Bank account');
  assertAccess(actor, bank.entityId); assertRole(actor, 'undo reconciliation matches', 'controller');
  txn.matchedLineId = undefined; txn.matchedBy = undefined; txn.matchedAt = undefined; txn.needsReview = undefined;
  audit(s, actor.id, 'bank.unmatch', txn.id, { entityId: bank.entityId, ref: txn.id });
}
/** For bank-only items (fees, interest): posts the missing entry and matches it in one atomic step. */
export function categorizeTxn(s: State, actor: User, txnId: ID, accountNumber: string, memo: string): BankTxn {
  const txn = must(s.bankTxns.find((t) => t.id === txnId), 'Bank transaction');
  const bank = must(s.bankAccounts.find((b) => b.id === txn.bankAccountId), 'Bank account');
  assertAccess(actor, bank.entityId); assertRole(actor, 'categorize bank transactions', 'accounting', 'controller');
  if (txn.matchedLineId) fail('already_matched', 'Bank transaction is already matched');
  const cash = must(s.accounts.find((a) => a.id === bank.accountId), 'Cash account'), abs = Math.abs(txn.amount);
  const je = postEntry(s, actor, {
    entityId: bank.entityId, date: txn.date, memo: memo || txn.description, source: { type: 'bank', id: txn.id }, idempotencyKey: `banktxn:${txn.id}`,
    lines: txn.amount < 0 ? [{ accountNumber, debit: abs }, { accountNumber: cash.number, credit: abs }] : [{ accountNumber: cash.number, debit: abs }, { accountNumber, credit: abs }],
  });
  return acceptMatch(s, actor, txnId, je.lines.find((l) => l.accountId === cash.id)!.id);
}

export interface ReconSummary { bookBalance: Cents; bankBalance: Cents; outstanding: CashLine[]; outstandingTotal: Cents; unmatchedBank: BankTxn[]; unmatchedBankTotal: Cents; difference: Cents }
/** Book balance − uncleared ledger items = bank balance − unmatched bank items. `difference` should be 0. */
export function reconSummary(s: State, bankAccountId: ID): ReconSummary {
  const lines = cashLines(s, bankAccountId), txns = s.bankTxns.filter((t) => t.bankAccountId === bankAccountId);
  const outstanding = lines.filter((l) => !l.reconciled), unmatchedBank = txns.filter((t) => !t.matchedLineId);
  const bookBalance = lines.reduce((a, l) => a + l.signed, 0), bankBalance = txns.reduce((a, t) => a + t.amount, 0);
  const outstandingTotal = outstanding.reduce((a, l) => a + l.signed, 0), unmatchedBankTotal = unmatchedBank.reduce((a, t) => a + t.amount, 0);
  return { bookBalance, bankBalance, outstanding, outstandingTotal, unmatchedBank, unmatchedBankTotal, difference: bookBalance - outstandingTotal - (bankBalance - unmatchedBankTotal) };
}

export function createBankAccount(s: State, actor: User, input: { entityId: ID; name: string; institution: string; last4: string; restricted: boolean }): BankAccount {
  assertAccess(actor, input.entityId); assertRole(actor, 'add bank accounts', 'controller');
  const gl = accountByRole(s, input.entityId, input.restricted ? 'restricted_cash' : 'cash');
  if (s.bankAccounts.some((b) => b.accountId === gl.id)) fail('gl_in_use', `GL account ${gl.number} is already linked to a bank account in this entity. Additional cash GL accounts are a planned feature.`);
  const b: BankAccount = { id: nextId(s, 'BANK'), ...input, accountId: gl.id };
  s.bankAccounts.push(b);
  audit(s, actor.id, 'bank.create_account', b.name, { entityId: b.entityId, ref: b.id });
  return b;
}

// ---------------------------------------------------------------- Intercompany
/**
 * Moves cash between two legal entities as an intercompany loan. Posts one balanced entry in EACH entity's own ledger
 * (Due from / Due to), tagged with the counterparty so consolidation can eliminate both sides.
 */
export function intercompanyTransfer(s: State, actor: User, input: { fromEntityId: ID; toEntityId: ID; amount: Cents; date: ISODate; memo: string }): { from: JournalEntry; to: JournalEntry } {
  assertAccess(actor, input.fromEntityId); assertAccess(actor, input.toEntityId);
  assertRole(actor, 'post intercompany transfers', 'controller', 'executive');
  if (input.fromEntityId === input.toEntityId) fail('same_entity', 'Intercompany transfers need two different entities');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Transfer amount must be positive');
  const id = nextId(s, 'ICT'), a = input.amount;
  const from = postEntry(s, actor, { entityId: input.fromEntityId, date: input.date, memo: `${id} Intercompany advance — ${input.memo}`, source: { type: 'intercompany', id }, idempotencyKey: `ict:${id}:from`,
    lines: [{ accountNumber: account(s, input.fromEntityId, '1300').number, debit: a, counterpartyEntityId: input.toEntityId }, { accountNumber: '1000', credit: a, memo: `Transfer to ${input.toEntityId}` }] });
  const to = postEntry(s, actor, { entityId: input.toEntityId, date: input.date, memo: `${id} Intercompany advance — ${input.memo}`, source: { type: 'intercompany', id }, idempotencyKey: `ict:${id}:to`,
    lines: [{ accountNumber: '1000', debit: a, memo: `Transfer from ${input.fromEntityId}` }, { accountNumber: account(s, input.toEntityId, '2300').number, credit: a, counterpartyEntityId: input.fromEntityId }] });
  return { from, to };
}
/** Net intercompany position per entity pair; every pair should net to zero across the two ledgers. */
export function intercompanyBalances(s: State): { a: ID; b: ID; receivable: Cents; payable: Cents; inBalance: boolean }[] {
  const m = new Map<string, { a: ID; b: ID; receivable: Cents; payable: Cents }>();
  for (const je of s.journal) for (const l of je.lines) {
    if (!l.counterpartyEntityId) continue;
    const num = l.accountId.split(':')[1];
    if (num !== '1300' && num !== '2300') continue;
    const [a, b] = num === '1300' ? [je.entityId, l.counterpartyEntityId] : [l.counterpartyEntityId, je.entityId];
    const k = `${a}>${b}`, r = m.get(k) ?? { a, b, receivable: 0, payable: 0 };
    if (num === '1300') r.receivable += l.debit - l.credit; else r.payable += l.credit - l.debit;
    m.set(k, r);
  }
  return [...m.values()].map((r) => ({ ...r, inBalance: r.receivable === r.payable }));
}
