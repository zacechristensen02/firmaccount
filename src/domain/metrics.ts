// Portfolio metrics. Every figure is computed from ledger balances or sub-ledger records at call time —
// nothing here is stored, cached or hardcoded, so the dashboard cannot drift from the books.
import { registerTieOut, transferredOut } from './fixedAssets';
import { reserveInterest } from './interest';
import { openBalance, creditUnapplied } from './ap';
import { invoiceOpen } from './ar';
import { addDays, must } from './core';
import { balanceSheet, balances, flatLines, incomeStatement, roleBalance } from './ledger';
import type { Cents } from './money';
import { budgetReport } from './projects';
import type { AccountRole, ID, ISODate, Loan, State } from './types';

export type Basis = 'book' | 'estimate' | 'derived';
export interface Kpi {
  key: string; label: string; value: Cents | number; format: 'money' | 'ratio' | 'pct' | 'count'; basis: Basis; note: string;
  drill: { kind: 'roles'; roles: AccountRole[] } | { kind: 'types'; types: ('asset' | 'liability' | 'equity')[] } | { kind: 'list'; list: 'bills' | 'invoices' | 'loans' | 'projects' | 'properties' | 'noi' };
}

/** The three most recent complete calendar months before `asOf`. */
export function trailingQuarter(asOf: ISODate): { from: ISODate; to: ISODate } {
  const d = new Date(asOf.slice(0, 7) + '-01T00:00:00Z');
  const to = addDays(d.toISOString().slice(0, 10), -1);
  d.setUTCMonth(d.getUTCMonth() - 3);
  return { from: d.toISOString().slice(0, 10), to };
}
export const loanBalance = (s: State, l: Loan, asOf?: ISODate): Cents =>
  balances(s, [l.entityId], { to: asOf }).find((r) => r.number === l.accountNumber)?.gross ?? 0;

export interface ProjectRollup { projectId: ID; name: string; entityId: ID; budget: Cents; actual: Cents; fac: Cents; variance: Cents; remainingCommitments: Cents; costToComplete: Cents; loanAvailable: Cents }
export function projectRollups(s: State, entityIds: ID[], asOf?: ISODate): ProjectRollup[] {
  return s.projects.filter((p) => entityIds.includes(p.entityId) && p.status !== 'complete').map((p) => {
    const t = budgetReport(s, p.id).totals, loan = s.loans.find((l) => l.id === p.loanId);
    return { projectId: p.id, name: p.name, entityId: p.entityId, budget: t.revisedBudget, actual: t.actual, fac: t.forecastAtCompletion, variance: t.variance,
      remainingCommitments: t.remainingCommitments, costToComplete: t.forecastAtCompletion - t.actual, loanAvailable: loan ? loan.commitment - loanBalance(s, loan, asOf) : 0 };
  });
}

export function kpis(s: State, entityIds: ID[], asOf: ISODate): Kpi[] {
  const bs = balanceSheet(s, entityIds, asOf, true);
  const rb = (roles: AccountRole[]) => roleBalance(s, entityIds, roles, { to: asOf, eliminate: true });
  const cash = rb(['cash']), restricted = rb(['restricted_cash']), debt = rb(['debt']);
  const q = trailingQuarter(asOf);
  const is = incomeStatement(s, entityIds, q.from, q.to);
  const noi = is.noi * 4;
  const loans = s.loans.filter((l) => entityIds.includes(l.entityId));
  const annualDS = loans.reduce((a, l) => a + l.monthlyDebtService * 12, 0);
  const props = s.properties.filter((p) => entityIds.includes(p.entityId));
  const propEntities = props.map((p) => p.entityId);
  const estValue = props.reduce((a, p) => a + p.estMarketValue, 0);
  const bookRE = roleBalance(s, propEntities, ['land', 'building', 'accum_dep'], { to: asOf });
  const cip = rb(['cip']);
  const equityBook = bs.totalEquity;
  const rolls = projectRollups(s, entityIds, asOf);
  const ap = s.bills.filter((b) => entityIds.includes(b.entityId)).reduce((a, b) => a + openBalance(b), 0);
  const ar = s.arInvoices.filter((i) => entityIds.includes(i.entityId)).reduce((a, i) => a + invoiceOpen(i), 0);
  const horizon = addDays(asOf, 730);
  const maturing = loans.filter((l) => l.maturity <= horizon);
  const loanAvail = rolls.reduce((a, r) => a + r.loanAvailable, 0);
  const projEntities = [...new Set(rolls.map((r) => r.entityId))];
  const projCash = roleBalance(s, projEntities, ['cash'], { to: asOf });
  const capitalNeed = Math.max(0, rolls.reduce((a, r) => a + r.costToComplete, 0) - loanAvail - projCash);
  const k = (key: string, label: string, value: number, format: Kpi['format'], basis: Basis, note: string, drill: Kpi['drill']): Kpi => ({ key, label, value, format, basis, note, drill });
  return [
    k('assets', 'Total assets', bs.totalAssets, 'money', 'book', 'Balance sheet total at book value, after intercompany eliminations.', { kind: 'types', types: ['asset'] }),
    k('aum', 'Real estate (est. market value)', estValue + cip, 'money', 'estimate', 'Management estimates for stabilized properties plus development projects at cost. Not posted to the ledger and not an appraisal.', { kind: 'list', list: 'properties' }),
    k('cash', 'Total cash', cash, 'money', 'book', 'Unrestricted operating cash across selected entities.', { kind: 'roles', roles: ['cash'] }),
    k('restricted', 'Restricted cash', restricted, 'money', 'book', 'Lender reserves and escrows; not available for operations.', { kind: 'roles', roles: ['restricted_cash'] }),
    k('liabilities', 'Total liabilities', bs.totalLiabilities, 'money', 'book', 'All liabilities after intercompany eliminations.', { kind: 'types', types: ['liability'] }),
    k('debt', 'Outstanding debt', debt, 'money', 'book', 'Principal balances of construction loans and mortgage notes.', { kind: 'list', list: 'loans' }),
    k('equity', 'Portfolio equity (book)', equityBook, 'money', 'book', 'Total equity on the balance sheet, including earnings not yet closed.', { kind: 'types', types: ['equity'] }),
    k('nav', 'Net asset value (est.)', equityBook + (estValue - bookRE), 'money', 'estimate', 'Book equity adjusted for the difference between estimated market value and book value of stabilized properties.', { kind: 'list', list: 'properties' }),
    k('noi', 'Annual NOI (run-rate)', noi, 'money', 'derived', `Rental revenue less property operating expenses for ${q.from} to ${q.to}, multiplied by 4.`, { kind: 'list', list: 'noi' }),
    k('cashflow', 'Annual cash flow (run-rate)', noi - annualDS, 'money', 'derived', 'Run-rate NOI less 12 months of scheduled debt service. Excludes capital spending and corporate overhead.', { kind: 'list', list: 'noi' }),
    k('ltv', 'Portfolio loan-to-value', estValue + cip > 0 ? debt / (estValue + cip) : 0, 'pct', 'estimate', 'Outstanding debt ÷ (estimated market value of properties + development cost to date).', { kind: 'list', list: 'loans' }),
    k('dscr', 'Debt service coverage', annualDS > 0 ? noi / annualDS : 0, 'ratio', 'derived', 'Run-rate NOI ÷ scheduled annual debt service on permanent loans. Loan-agreement definitions may differ.', { kind: 'list', list: 'loans' }),
    k('ar', 'Accounts receivable', ar, 'money', 'book', 'Open customer and tenant invoices.', { kind: 'list', list: 'invoices' }),
    k('ap', 'Accounts payable', ap, 'money', 'book', 'Approved, unpaid vendor bills (excludes retainage held).', { kind: 'list', list: 'bills' }),
    k('maturities', 'Debt maturing in 24 months', maturing.reduce((a, l) => a + loanBalance(s, l, asOf), 0), 'money', 'book', `${maturing.length} loan(s) maturing on or before ${horizon}.`, { kind: 'list', list: 'loans' }),
    k('projects', 'Active development projects', rolls.length, 'count', 'derived', 'Projects in planning or under construction.', { kind: 'list', list: 'projects' }),
    k('commitments', 'Outstanding commitments', rolls.reduce((a, r) => a + r.remainingCommitments, 0), 'money', 'derived', 'Executed contract value plus approved change orders, less amounts billed against those contracts.', { kind: 'list', list: 'projects' }),
    k('loanavail', 'Construction loan availability', loanAvail, 'money', 'derived', 'Construction loan commitments less principal drawn. Draw eligibility rules are not modeled.', { kind: 'list', list: 'loans' }),
    k('capital', 'Upcoming capital requirement', capitalNeed, 'money', 'derived', 'Cost to complete all active projects, less undrawn loan commitments and cash held by the project entities.', { kind: 'list', list: 'projects' }),
  ];
}

export interface MonthPoint { month: string; revenue: number; expenses: number; cashIn: number; cashOut: number; netCash: number; endingCash: number }
/** Monthly series in whole dollars (for charts only). Opening-balance entries are excluded from flows but included in ending cash. */
export function monthlySeries(s: State, entityIds: ID[], asOf: ISODate): MonthPoint[] {
  const m = new Map<string, MonthPoint>();
  const get = (month: string) => { let p = m.get(month); if (!p) m.set(month, (p = { month, revenue: 0, expenses: 0, cashIn: 0, cashOut: 0, netCash: 0, endingCash: 0 })); return p; };
  let openingCash = 0;
  for (const { je, line, account } of flatLines(s, entityIds, { to: asOf })) {
    const isCash = account.role === 'cash' || account.role === 'restricted_cash';
    if (je.kind === 'opening') { if (isCash) openingCash += line.debit - line.credit; continue; }
    const p = get(je.date.slice(0, 7));
    if (account.type === 'revenue') p.revenue += (line.credit - line.debit) / 100;
    if (account.type === 'expense') p.expenses += (line.debit - line.credit) / 100;
    if (isCash) { p.cashIn += line.debit / 100; p.cashOut += line.credit / 100; }
  }
  const out = [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
  let run = openingCash / 100;
  for (const p of out) { p.netCash = p.cashIn - p.cashOut; run += p.netCash; p.endingCash = run; }
  return out;
}

export function cashByEntity(s: State, entityIds: ID[], asOf: ISODate): { entityId: ID; name: string; cash: Cents; restricted: Cents }[] {
  return entityIds.map((id) => ({ entityId: id, name: must(s.entities.find((e) => e.id === id), 'Entity').name,
    cash: roleBalance(s, [id], ['cash'], { to: asOf }), restricted: roleBalance(s, [id], ['restricted_cash'], { to: asOf }) }));
}

/** Sub-ledger vs general-ledger control account checks. Each `difference` must be zero. */
export function controlChecks(s: State, entityIds: ID[]): { label: string; subledger: Cents; ledger: Cents; difference: Cents }[] {
  const mine = <T extends { entityId: ID }>(xs: T[]) => xs.filter((x) => entityIds.includes(x.entityId));
  const credits = mine(s.vendorCredits).filter((c) => c.status === 'approved');
  const ap = mine(s.bills).reduce((a, b) => a + openBalance(b), 0) - credits.reduce((a, c) => a + creditUnapplied(c), 0);
  const ret = mine(s.bills).reduce((a, b) => a + (b.jeId ? b.retainageHeld : 0), 0) - mine(s.retainageReleases).reduce((a, r) => a + (r.status === 'approved' ? r.amount : 0), 0) - credits.reduce((a, c) => a + c.retainageReduced, 0);
  const ar = mine(s.arInvoices).reduce((a, i) => a + invoiceOpen(i), 0), un = mine(s.receipts).reduce((a, r) => a + r.unapplied, 0);
  const row = (label: string, subledger: Cents, role: AccountRole) => { const ledger = roleBalance(s, entityIds, [role]); return { label, subledger, ledger, difference: subledger - ledger }; };
  const drawRows = s.loans.filter((l) => entityIds.includes(l.entityId) && (s.draws.some((d) => d.loanId === l.id && d.status === 'funded') || reserveInterest(s, l.id) > 0)).map((l) => {
    const sub = s.draws.filter((d) => d.loanId === l.id && d.status === 'funded').reduce((a, d) => a + d.loanAmount, 0) + reserveInterest(s, l.id), ledger = loanBalance(s, l);
    return { label: `Funded draws + reserve interest vs ${l.collateral} loan (${l.accountNumber})`, subledger: sub, ledger, difference: sub - ledger };
  });
  // Cost placed in service has left Construction in Progress but stays in the project's cost report.
  const cipSub = s.projects.filter((p) => entityIds.includes(p.entityId)).reduce((a, p) => a + budgetReport(s, p.id).totals.actual - transferredOut(s, p.id), 0);
  return [row('Open vendor bills, less unapplied vendor credits, vs A/P (2000)', ap, 'ap'), row('Retainage held, net of releases and back-charges, vs Retainage Payable (2050)', ret, 'retainage'),
    row('Open invoices vs A/R (1200)', ar, 'ar'), row('Unapplied receipts vs Unapplied Cash (2150)', un, 'unapplied_cash'),
    row('Project cost reports, less cost placed in service, vs Construction in Progress (1510)', cipSub, 'cip'), ...drawRows, ...registerTieOut(s, entityIds)];
}
