// A cash-basis income statement derived from the accrual ledger: revenue when collected, expense when paid.
// Pure read. It is a management report worked out from payments, receipts and entries that moved cash; it is not a
// separate set of books and not a tax return. Capital cost (Construction in Progress, fixed assets) is not income or
// expense on either basis and does not appear.
import { allocatedOut } from './allocations';
import { incomeStatement } from './ledger';
import { allocate, type Cents } from './money';
import type { Account, ID, ISODate, JournalEntry, State } from './types';

export interface CashBasisRow { number: string; name: string; type: 'revenue' | 'expense'; /** cash basis */ cash: Cents; /** accrual basis, same period */ accrual: Cents }
export interface CashBasisBridge { label: string; /** income recorded on the accrual basis from this kind of entry */ accrual: Cents; /** the cash that moved for it in the period */ cash: Cents }
export interface CashBasisStatement {
  from?: ISODate; to?: ISODate; rows: CashBasisRow[]; /** customer cash received and not yet applied to an invoice; counted as collected */ unappliedReceipts: Cents;
  totalRevenue: Cents; totalExpenses: Cents; netIncome: Cents; accrualNetIncome: Cents; /** accrualNetIncome − netIncome */ difference: Cents;
  bridge: CashBasisBridge[]; /** the bridge's accrual column must add up to accrual net income */ ties: { label: string; statement: Cents; ledger: Cents; ok: boolean }[];
}
const NON_CASH_SOURCES = new Set(['bill', 'vendor_credit', 'payment_void', 'bill_payment', 'ar_invoice', 'ar_receipt']);
export function cashBasisIncome(s: State, entityIds: ID[], from: ISODate | undefined, to: ISODate | undefined): CashBasisStatement {
  const inPeriod = (d: ISODate) => (!from || d >= from) && (!to || d <= to), mine = (e: ID) => entityIds.includes(e);
  const acct = new Map<ID, Account>(s.accounts.map((a) => [a.id, a])), byNumber = (entityId: ID, n: string) => s.accounts.find((a) => a.entityId === entityId && a.number === n);
  const isPL = (a?: Account): a is Account => !!a && (a.type === 'revenue' || a.type === 'expense');
  const cashIds = new Set<ID>([...s.bankAccounts.map((b) => b.accountId), ...s.accounts.filter((a) => a.role === 'cash' || a.role === 'restricted_cash').map((a) => a.id)]);
  const cash = new Map<string, Cents>(), meta = new Map<string, Account>(), add = (a: Account, amount: Cents) => { cash.set(a.number, (cash.get(a.number) ?? 0) + amount); meta.set(a.number, a); };
  const bridge = { bills: { accrual: 0, cash: 0 }, invoices: { accrual: 0, cash: 0 }, direct: { accrual: 0, cash: 0 }, noncash: { accrual: 0, cash: 0 } };
  const signed = (a: Account, debit: Cents, credit: Cents) => (a.type === 'revenue' ? credit - debit : debit - credit), toIncome = (a: Account, v: Cents) => (a.type === 'revenue' ? v : -v);

  // 1. Vendor bills: expense when paid. Each payment is spread over the bill's lines; only income-statement lines count.
  //    Cost moved to another entity is that entity's cost, so it is taken out of the line first.
  for (const p of s.payments) {
    if (!mine(p.entityId)) continue;
    const b = s.bills.find((x) => x.id === p.billId); if (!b || b.kind === 'retainage_release') continue;
    const weights = b.lines.map((l) => l.amount), keep = b.lines.map((l) => (l.amount > 0 ? (l.amount - allocatedOut(s, l.id)) / l.amount : 1));
    const apply = (sign: 1 | -1) => allocate(p.amount, weights).forEach((part, i) => { const a = byNumber(b.entityId, b.lines[i].accountNumber); if (isPL(a)) { const v = sign * Math.round(part * keep[i]); add(a, v); bridge.bills.cash += toIncome(a, v); } });
    if (inPeriod(p.date)) apply(1);
    if (p.voidDate && inPeriod(p.voidDate)) apply(-1);
  }
  // 2. Customer invoices: revenue when collected. Each application is spread over the invoice's lines.
  let unapplied = 0;
  for (const r of s.receipts) {
    if (!mine(r.entityId) || !inPeriod(r.date)) continue;
    for (const ap of r.applications) { const inv = s.arInvoices.find((x) => x.id === ap.invoiceId); if (!inv) continue;
      allocate(ap.amount, inv.lines.map((l) => l.amount)).forEach((part, i) => { const a = byNumber(inv.entityId, inv.lines[i].accountNumber); if (isPL(a)) { add(a, part); bridge.invoices.cash += toIncome(a, part); } }); }
    unapplied += r.unapplied; bridge.invoices.cash += r.unapplied;
  }
  // 3. Every other entry: if it moved cash, its income and expense lines count as they stand; if it did not, they do not.
  const movedCash = (j: JournalEntry) => j.lines.some((l) => cashIds.has(l.accountId));
  for (const j of s.journal) {
    if (!mine(j.entityId) || !inPeriod(j.date) || j.kind === 'closing') continue;
    const fromBills = j.source.type === 'bill' || j.source.type === 'vendor_credit' || j.source.type === 'payment_void' || j.source.type === 'bill_payment', fromInvoices = j.source.type === 'ar_invoice' || j.source.type === 'ar_receipt';
    const direct = !NON_CASH_SOURCES.has(j.source.type) && movedCash(j);
    for (const l of j.lines) { const a = acct.get(l.accountId); if (!isPL(a)) continue;
      const v = signed(a, l.debit, l.credit), inc = toIncome(a, v);
      if (fromBills) bridge.bills.accrual += inc; else if (fromInvoices) bridge.invoices.accrual += inc;
      else if (direct) { bridge.direct.accrual += inc; bridge.direct.cash += inc; add(a, v); } else bridge.noncash.accrual += inc; }
  }
  const acc = incomeStatement(s, entityIds, from, to), accrualRows = [...acc.revenue, ...acc.expenses], accrualBy = new Map(accrualRows.map((r) => [r.number, r.net]));
  const numbers = new Set<string>([...cash.keys(), ...accrualBy.keys()]);
  const rows: CashBasisRow[] = [...numbers].map((n) => { const a = meta.get(n), r = accrualRows.find((x) => x.number === n); return { number: n, name: a?.name ?? r?.name ?? n, type: (a?.type ?? r?.type) as 'revenue' | 'expense', cash: cash.get(n) ?? 0, accrual: accrualBy.get(n) ?? 0 }; })
    .filter((r) => r.cash !== 0 || r.accrual !== 0).sort((x, y) => (x.type === y.type ? x.number.localeCompare(y.number) : x.type === 'revenue' ? -1 : 1));
  const totalRevenue = rows.filter((r) => r.type === 'revenue').reduce((a, r) => a + r.cash, 0) + unapplied, totalExpenses = rows.filter((r) => r.type === 'expense').reduce((a, r) => a + r.cash, 0), netIncome = totalRevenue - totalExpenses;
  const list: CashBasisBridge[] = [
    { label: 'Vendor bills: expense recorded when approved; cash when paid', ...bridge.bills }, { label: 'Customer invoices: revenue recorded when invoiced; cash when collected', ...bridge.invoices },
    { label: 'Entries that moved cash directly (bank charges, interest paid, and the like)', ...bridge.direct }, { label: 'Entries with no cash (depreciation, accruals, allocations between entities, reclassifications)', ...bridge.noncash }];
  const sumA = list.reduce((a, x) => a + x.accrual, 0), sumC = list.reduce((a, x) => a + x.cash, 0);
  return { from, to, rows, unappliedReceipts: unapplied, totalRevenue, totalExpenses, netIncome, accrualNetIncome: acc.netIncome, difference: acc.netIncome - netIncome, bridge: list,
    ties: [{ label: 'Accrual column of the bridge = accrual net income', statement: sumA, ledger: acc.netIncome, ok: sumA === acc.netIncome }, { label: 'Cash column of the bridge = cash-basis net income', statement: sumC, ledger: netIncome, ok: sumC === netIncome }] };
}
