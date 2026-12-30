// Statement of cash flows, indirect method, derived entirely from posted journal lines.
// Cash means operating cash plus restricted cash. Every balance-sheet account is assigned to a section, so the three
// sections always add up to the change in cash; `check` proves it. General accounting practice, not reviewed by a CPA.
import { addDays } from './core';
import type { Cents } from './money';
import type { Account, AccountRole, ID, ISODate, State } from './types';

export interface CashFlowLine { label: string; amount: Cents; note?: string }
export interface CashFlow {
  from?: ISODate; to: ISODate; netIncome: Cents;
  operating: CashFlowLine[]; investing: CashFlowLine[]; financing: CashFlowLine[];
  totalOperating: Cents; totalInvesting: Cents; totalFinancing: Cents; netChange: Cents;
  beginningCash: Cents; endingCash: Cents; /** beginning + net change − ending. Must be zero. */ check: Cents;
  /** Things that changed the balance sheet without cash moving. Shown for information; not part of the totals. */
  nonCash: CashFlowLine[];
}
const CASH: AccountRole[] = ['cash', 'restricted_cash'], PROPERTY: AccountRole[] = ['land', 'cip', 'building', 'accum_dep', 'inventory'], PAYABLES: AccountRole[] = ['ap', 'retainage'];

export function cashFlow(s: State, entityIds: ID[], from: ISODate | undefined, to: ISODate): CashFlow {
  const group = new Set(entityIds), consolidated = entityIds.length > 1, acct = new Map(s.accounts.map((a) => [a.id, a]));
  const inRange = (d: ISODate) => (!from || d >= from) && d <= to;
  // Which invoice a posting or payment belongs to, so unpaid construction cost can be told apart from unpaid operating cost.
  const capitalShare = new Map<ID, [number, number]>();
  const share = (billId: ID): [number, number] => { const b = s.bills.find((x) => x.id === billId); if (!b) return [0, 1];
    if (b.kind === 'retainage_release') return [1, 1];
    const total = b.lines.reduce((a, l) => a + l.amount, 0); return [b.lines.filter((l) => l.accountNumber === '1510').reduce((a, l) => a + l.amount, 0), total || 1]; };
  for (const b of s.bills) if (b.jeId) capitalShare.set(b.jeId, share(b.id));
  for (const p of s.payments) { capitalShare.set(p.jeId, share(p.billId)); if (p.voidJeId) capitalShare.set(p.voidJeId, share(p.billId)); }
  for (const c of s.vendorCredits) if (c.jeId) capitalShare.set(c.jeId, [c.lines.filter((l) => l.accountNumber === '1510').reduce((a, l) => a + l.amount, 0), c.total || 1]);

  // Change over the period by account, in debit-minus-credit terms. Year-end closing entries move no cash and are left out.
  const delta = new Map<string, { a: Account; d: Cents }>(); let begin = 0, end = 0, constructionPayables = 0;
  for (const je of s.journal) {
    if (!group.has(je.entityId) || je.date > to || je.kind === 'closing') continue;
    const before = !!from && je.date < from, cap = capitalShare.get(je.id);
    for (const l of je.lines) {
      const a = acct.get(l.accountId)!;
      if (consolidated && l.counterpartyEntityId && group.has(l.counterpartyEntityId)) continue;        // eliminated within the group
      const d = l.debit - l.credit;
      if (a.role && CASH.includes(a.role)) { end += d; if (before) begin += d; continue; }
      if (before) continue;
      const r = delta.get(a.number) ?? { a, d: 0 }; r.d += d; delta.set(a.number, r);
      if (cap && a.role && PAYABLES.includes(a.role)) constructionPayables += Math.round((-d * cap[0]) / cap[1]);
    }
  }
  const rows = [...delta.values()];
  const sum = (f: (a: Account) => boolean) => rows.filter((r) => f(r.a)).reduce((x, r) => x + r.d, 0);
  const role = (...roles: AccountRole[]) => sum((a) => !!a.role && roles.includes(a.role));
  const netIncome = 0 - sum((a) => a.type === 'revenue' || a.type === 'expense');
  const depreciation = role('depreciation'), disposalLoss = role('disposal');
  const mine = <T extends { entityId: ID }>(xs: T[]) => xs.filter((x) => group.has(x.entityId));
  // Interest added to the loan from the interest reserve: the project's cost and the loan both rose, but no cash moved.
  const reserveInterest = mine(s.interestAccruals).filter((x) => x.paidFrom === 'reserve' && inRange(s.journal.find((j) => j.id === x.jeId)!.date)).reduce((a, x) => a + x.capitalized, 0);
  const reserveExpensed = mine(s.interestAccruals).filter((x) => x.paidFrom === 'reserve' && inRange(s.journal.find((j) => j.id === x.jeId)!.date)).reduce((a, x) => a + x.expensed, 0);
  const proceeds = mine(s.fixedAssets).filter((x) => x.status === 'disposed' && inRange(x.disposedDate!)).reduce((a, x) => a + (x.proceeds ?? 0), 0);
  const payables = -role(...PAYABLES);
  const line = (label: string, amount: Cents, note?: string): CashFlowLine => ({ label, amount: amount + 0, note });   // + 0 turns −0 into 0
  const keep = (xs: CashFlowLine[]) => xs.filter((x, i) => i === 0 || x.amount !== 0);

  const classified = new Set<AccountRole>([...CASH, ...PROPERTY, ...PAYABLES, 'ar', 'unapplied_cash', 'deposits', 'investment', 'debt', 'capital', 'distributions', 'ic_receivable', 'ic_payable', 'retained_earnings']);
  const other = (type: Account['type']) => sum((a) => a.type === type && !(a.role && classified.has(a.role)));
  const operating = keep([
    line('Net income', netIncome),
    line('Depreciation', depreciation, 'Added back: an expense that used no cash'),
    line('Loss (gain) on disposal of assets', disposalLoss, 'Removed here; the cash received is under investing'),
    line('Interest expense added to the loan', reserveExpensed, 'Added back: paid from the interest reserve, not from cash'),
    line('(Increase) decrease in accounts receivable', -role('ar')),
    line('(Increase) decrease in prepaid and other assets', -other('asset')),
    line('Increase (decrease) in accounts payable — operating', payables - constructionPayables),
    line('Increase (decrease) in accrued and other liabilities', -other('liability')),
    line('Increase (decrease) in unapplied customer cash and tenant deposits', -role('unapplied_cash', 'deposits')),
  ]);
  // Property accounts moved by: cost added (cash, payables or reserve interest), depreciation, and disposals.
  const propertyCash = -role(...PROPERTY) - depreciation - disposalLoss + constructionPayables + reserveInterest - proceeds;
  const investing = keep([
    line('Land, development and building costs paid', propertyCash, 'Cost added to Land, Construction in Progress, Buildings and Inventory, less the part not yet paid and interest added to the loan'),
    line('Proceeds from disposal of assets', proceeds),
    line('Investments in subsidiaries', -role('investment')),
  ]);
  const financing = keep([
    line('Loan draws, net of principal repaid', -role('debt') - reserveInterest - reserveExpensed, 'Change in loan balances, less interest added to the loan without cash'),
    line('Capital contributed', -role('capital')),
    line('Distributions paid', -role('distributions')),
    line('Advances from (to) affiliates, net', -role('ic_receivable', 'ic_payable')),
    line('Other equity', -sum((a) => a.type === 'equity' && !(a.role && classified.has(a.role))) - role('retained_earnings')),
  ]);
  const tot = (xs: CashFlowLine[]) => xs.reduce((a, x) => a + x.amount, 0);
  const totalOperating = tot(operating), totalInvesting = tot(investing), totalFinancing = tot(financing), netChange = totalOperating + totalInvesting + totalFinancing;
  const transfers = mine(s.serviceTransfers).filter((t) => t.status === 'approved' && inRange(t.date)).reduce((a, t) => a + t.total, 0);
  const nonCash = [line('Interest added to the loan from the interest reserve', reserveInterest + reserveExpensed), line('Construction cost incurred but not yet paid (change in payables and retainage)', constructionPayables),
    line('Construction in Progress placed in service or moved to inventory', transfers)].filter((x) => x.amount !== 0);
  return { from, to, netIncome, operating, investing, financing, totalOperating, totalInvesting, totalFinancing, netChange, beginningCash: begin, endingCash: end, check: begin + netChange - end, nonCash };
}
/** The day before a period starts, for "beginning balance" labels. */
export const dayBefore = (d: ISODate): ISODate => addDays(d, -1);
