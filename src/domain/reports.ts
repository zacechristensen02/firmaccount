// Phase 4, part H: portfolio analytics, saved reports and report packages. Every figure here comes from a function
// another page already uses, so a saved report agrees with that page. A saved report is a definition, not a copy of
// figures: it is rerun on the books as they stand, limited to the entities the reader may see. Nothing here posts.
import { apAging } from './ap';
import { arAging } from './ar';
import { assertAccess, assertRole, audit, canAccess, fail, hasRole, must, nextId } from './core';
import { loanCovenants } from './debt';
import { accountBalance, balanceSheet, incomeStatement, trialBalance } from './ledger';
import { rentRoll } from './leases';
import { loanBalance, projectRollups, trailingQuarter } from './metrics';
import { fmt, type Cents } from './money';
import { budgetVsActual } from './opBudget';
import { entityCashForecast, portfolioCashForecast } from './portfolioCash';
import type { Entity, ID, ISODate, PackageRun, Property, ReportPackage, ReportPeriod, ReportType, SavedReport, State, User } from './types';

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
export const REPORT_TYPES: { type: ReportType; label: string; usesPeriod: boolean }[] = [
  { type: 'income_statement', label: 'Income statement', usesPeriod: true }, { type: 'balance_sheet', label: 'Balance sheet', usesPeriod: false }, { type: 'trial_balance', label: 'Trial balance', usesPeriod: false },
  { type: 'budget_vs_actual', label: 'Operating budget vs actual', usesPeriod: false }, { type: 'rent_roll', label: 'Rent roll', usesPeriod: false }, { type: 'ap_aging', label: 'Payables aging', usesPeriod: false },
  { type: 'ar_aging', label: 'Receivables aging', usesPeriod: false }, { type: 'cash_forecast', label: 'Cash forecast, twelve months', usesPeriod: false }, { type: 'portfolio', label: 'Portfolio analytics', usesPeriod: false }];
export const PERIOD_LABEL: Record<ReportPeriod, string> = { month: 'Month to date', quarter: 'Last three complete months', ytd: 'Year to date' };
export function periodRange(period: ReportPeriod, asOf: ISODate): { from: ISODate; to: ISODate } {
  return period === 'month' ? { from: `${asOf.slice(0, 7)}-01`, to: asOf } : period === 'quarter' ? trailingQuarter(asOf) : { from: `${asOf.slice(0, 4)}-01-01`, to: asOf };
}

// ---------- Portfolio analytics ----------
export interface PropertyStat { entity: Entity; property: Property; sf: number; leasedSf: number; occupancyBps: number; monthlyRent: Cents; waltYears: number; /** last three complete months × 4 */ noiAnnualized: Cents; debt: Cents; debtService: Cents;
  /** in ten-thousandths: 12500 is 1.25x */ dscr?: number; debtYieldBps?: number; /** against management's estimate of value, not an appraisal */ ltvBps?: number; cash: Cents; minimumCash?: Cents; lowestCash: { period: string; amount: Cents }; covenantsFailing: number; covenants: number }
export interface ProjectStat { projectId: ID; name: string; entity: Entity; budget: Cents; actual: Cents; costToComplete: Cents; forecastAtCompletion: Cents; variance: Cents; percentCompleteBps: number; loanAvailable: Cents; cash: Cents }
export interface PortfolioAnalytics { asOf: ISODate; properties: PropertyStat[]; projects: ProjectStat[]; totals: { sf: number; leasedSf: number; occupancyBps: number; monthlyRent: Cents; noiAnnualized: Cents; debt: Cents; dscr?: number; cash: Cents; projectBudget: Cents; costToComplete: Cents; covenantsFailing: number } }
/** One row per operating property and per active project, each figure from the function its own page uses. A read. */
export function portfolioAnalytics(s: State, entityIds: ID[], asOf: ISODate): PortfolioAnalytics {
  const q = trailingQuarter(asOf), cashOf = (e: ID) => sum(s.bankAccounts.filter((b) => b.entityId === e && !b.restricted).map((b) => accountBalance(s, b.accountId, asOf)));
  const building = (e: ID) => s.projects.some((p) => p.entityId === e && p.status !== 'complete');
  const properties = s.properties.filter((p) => entityIds.includes(p.entityId) && !building(p.entityId)).map((property): PropertyStat => {
    const entity = must(s.entities.find((e) => e.id === property.entityId), 'Entity'), rr = rentRoll(s, [entity.id], asOf), noiAnnualized = incomeStatement(s, [entity.id], q.from, q.to).noi * 4;
    const loans = s.loans.filter((l) => l.entityId === entity.id), debt = sum(loans.map((l) => loanBalance(s, l, asOf))), debtService = sum(loans.map((l) => l.monthlyDebtService)) * 12, checks = loans.flatMap((l) => loanCovenants(s, l.id, asOf)), fc = entityCashForecast(s, entity.id, asOf);
    return { entity, property, sf: property.sf, leasedSf: rr.leasedSf, occupancyBps: rr.occupancyBps, monthlyRent: rr.monthlyRent, waltYears: rr.waltYears, noiAnnualized, debt, debtService,
      dscr: debtService > 0 ? Math.round((noiAnnualized * 10000) / debtService) : undefined, debtYieldBps: debt > 0 ? Math.round((noiAnnualized * 10000) / debt) : undefined, ltvBps: debt > 0 && property.estMarketValue > 0 ? Math.round((debt * 10000) / property.estMarketValue) : undefined,
      cash: fc.opening, minimumCash: fc.minimum, lowestCash: fc.lowest, covenants: checks.length, covenantsFailing: checks.filter((c) => c.pass === false).length };
  });
  const projects = projectRollups(s, entityIds, asOf).map((r): ProjectStat => ({ projectId: r.projectId, name: r.name, entity: must(s.entities.find((e) => e.id === r.entityId), 'Entity'), budget: r.budget, actual: r.actual, costToComplete: r.costToComplete, forecastAtCompletion: r.fac, variance: r.variance,
    percentCompleteBps: r.fac > 0 ? Math.round((r.actual * 10000) / r.fac) : 0, loanAvailable: r.loanAvailable, cash: cashOf(r.entityId) }));
  const t = (f: (p: PropertyStat) => number) => sum(properties.map(f)), sf = t((p) => p.sf), leasedSf = t((p) => p.leasedSf), noi = t((p) => p.noiAnnualized), ds = t((p) => p.debtService);
  return { asOf, properties, projects, totals: { sf, leasedSf, occupancyBps: sf > 0 ? Math.round((leasedSf * 10000) / sf) : 0, monthlyRent: t((p) => p.monthlyRent), noiAnnualized: noi, debt: t((p) => p.debt), dscr: ds > 0 ? Math.round((noi * 10000) / ds) : undefined,
    cash: sum(entityIds.map(cashOf)), projectBudget: sum(projects.map((p) => p.budget)), costToComplete: sum(projects.map((p) => p.costToComplete)), covenantsFailing: t((p) => p.covenantsFailing) } };
}
export const times = (v?: number) => (v === undefined ? '' : `${(v / 10000).toFixed(2)}x`);

// ---------- Running a report ----------
/** A number in a cell is an amount in cents; anything else is already text. */
export type Cell = string | number;
export interface ReportTable { title: string; subtitle: string; columns: { label: string; num?: boolean }[]; rows: { cells: Cell[]; kind?: 'section' | 'subtotal' }[]; notes: string[] }
export interface ReportDef { type: ReportType; entityIds: ID[]; period: ReportPeriod }
/** Run a report definition as of a date for a reader. Entities the reader cannot see are left out, and the table says so. */
export function runReport(s: State, def: ReportDef, asOf: ISODate, reader: User): ReportTable {
  const meta = must(REPORT_TYPES.find((r) => r.type === def.type), 'Report type'), visible = s.entities.filter((e) => canAccess(reader, e.id)).map((e) => e.id);
  const ids = def.entityIds.length ? def.entityIds.filter((e) => visible.includes(e)) : visible, hidden = def.entityIds.length - (def.entityIds.length ? ids.length : 0), names = ids.map((e) => s.entities.find((x) => x.id === e)?.name ?? e);
  const notes = hidden > 0 ? [`${hidden} of the ${def.entityIds.length} entities in this report are outside your access and are left out.`] : [];
  const who = def.entityIds.length === 0 ? `All entities you can see (${ids.length})` : names.length <= 3 ? names.join(', ') : `${names.length} entities`, r = periodRange(def.period, asOf);
  const table = (subtitle: string, columns: ReportTable['columns'], rows: ReportTable['rows'], more: string[] = []): ReportTable => ({ title: meta.label, subtitle: `${who} · ${subtitle}`, columns, rows, notes: [...notes, ...more] });
  const section = (label: string, width: number) => ({ cells: [label, ...Array<string>(width - 1).fill('')], kind: 'section' as const }), money = (label: string) => ({ label, num: true });
  if (ids.length === 0) return table(`as of ${asOf}`, [{ label: 'Nothing to show' }], [], ['None of the entities in this report are within your access.']);
  switch (def.type) {
    case 'income_statement': { const is = incomeStatement(s, ids, r.from, r.to), line = (x: { number: string; name: string; net: Cents }) => ({ cells: [`${x.number} ${x.name}`, x.net] });
      return table(`${PERIOD_LABEL[def.period]}, ${r.from} to ${r.to}`, [{ label: 'Account' }, money('Amount')], [section('Revenue', 2), ...is.revenue.map(line), { cells: ['Total revenue', is.totalRevenue], kind: 'subtotal' }, section('Expenses', 2), ...is.expenses.map(line), { cells: ['Total expenses', is.totalExpenses], kind: 'subtotal' },
        { cells: ['Net operating income', is.noi], kind: 'subtotal' }, { cells: ['Net income', is.netIncome], kind: 'subtotal' }], ids.length > 1 ? ['Balances between these entities are eliminated.'] : []); }
    case 'balance_sheet': { const b = balanceSheet(s, ids, asOf), line = (x: { number: string; name: string; net: Cents }) => ({ cells: [`${x.number} ${x.name}`, x.net] });
      return table(`as of ${asOf}`, [{ label: 'Account' }, money('Amount')], [section('Assets', 2), ...b.assets.map(line), { cells: ['Total assets', b.totalAssets], kind: 'subtotal' }, section('Liabilities', 2), ...b.liabilities.map(line), { cells: ['Total liabilities', b.totalLiabilities], kind: 'subtotal' },
        section('Equity', 2), ...b.equity.map(line), { cells: ['Earnings not yet closed', b.unclosedEarnings] }, { cells: ['Total equity', b.totalEquity], kind: 'subtotal' }, { cells: ['Liabilities and equity', b.totalLiabilities + b.totalEquity], kind: 'subtotal' }],
        [...(ids.length > 1 ? ['Balances between these entities are eliminated.'] : []), ...(b.difference !== 0 ? [`Out of balance by ${fmt(b.difference)}.`] : [])]); }
    case 'trial_balance': { const tb = trialBalance(s, ids, asOf);
      return table(`as of ${asOf}`, [{ label: 'Account' }, money('Debit'), money('Credit')], [...tb.rows.filter((x) => x.debit || x.credit).map((x) => ({ cells: [`${x.number} ${x.name}`, x.debit || '', x.credit || ''] as Cell[] })), { cells: ['Total', tb.totalDebit, tb.totalCredit], kind: 'subtotal' }]); }
    case 'budget_vs_actual': { const year = Number(asOf.slice(0, 4)), month = Number(asOf.slice(5, 7)), rows: ReportTable['rows'] = [], none: string[] = [];
      for (const e of ids) { const v = budgetVsActual(s, e, year, month); if (!v.budget) { none.push(s.entities.find((x) => x.id === e)!.name); continue; }
        rows.push(section(`${s.entities.find((x) => x.id === e)!.name} (budget version ${v.budget.version})`, 5), ...v.rows.map((x) => ({ cells: [`${x.account.number} ${x.account.name}${x.flagged ? ' — over budget' : ''}`, x.ytdBudget, x.ytdActual, x.ytdVariance, x.annualBudget] as Cell[] })),
          { cells: ['Net operating income', v.noi.ytdBudget, v.noi.ytdActual, v.noi.ytdVariance, v.noi.annualBudget], kind: 'subtotal' }, { cells: ['Net income', v.net.ytdBudget, v.net.ytdActual, v.net.ytdVariance, v.net.annualBudget], kind: 'subtotal' }); }
      return table(`${year} year to date through ${asOf.slice(0, 7)}`, [{ label: 'Account' }, money('YTD budget'), money('YTD actual'), money('Variance'), money('Annual budget')], rows, [...(none.length ? [`No approved ${year} operating budget: ${none.join(', ')}.`] : []), 'Variance is favorable when positive.']); }
    case 'rent_roll': { const rr = rentRoll(s, ids, asOf);
      return table(`as of ${asOf} · ${rr.leasedSf.toLocaleString('en-US')} of ${rr.buildingSf.toLocaleString('en-US')} SF leased (${pct(rr.occupancyBps)})`, [{ label: 'Tenant' }, { label: 'Property' }, { label: 'Suite' }, { label: 'SF', num: true }, money('Monthly rent'), money('Monthly estimate'), { label: 'Lease ends' }],
        [...rr.rows.map((x) => ({ cells: [x.tenant, x.property.name, x.lease.suite, x.lease.sf.toLocaleString('en-US'), x.rent, x.cam, x.lease.endDate] as Cell[] })), { cells: ['Total', '', '', rr.leasedSf.toLocaleString('en-US'), rr.monthlyRent, rr.monthlyCam, ''], kind: 'subtotal' }]); }
    case 'ap_aging': case 'ar_aging': { const a = def.type === 'ap_aging' ? apAging(s, ids, asOf) : arAging(s, ids, asOf);
      return table(`as of ${asOf}`, [{ label: 'Age' }, { label: 'Items', num: true }, money('Open amount')], [...a.map((x) => ({ cells: [x.label, String(x.ids.length), x.amount] as Cell[] })), { cells: ['Total', String(sum(a.map((x) => x.ids.length))), sum(a.map((x) => x.amount))], kind: 'subtotal' }]); }
    case 'cash_forecast': { const f = portfolioCashForecast(s, ids, asOf), cols = [{ label: `${fmt(f.opening)} to start` }, ...f.periods.map(money), money('Total')];
      return table(`twelve months after ${asOf}`, cols, [...f.lines.filter((l) => l.total !== 0).map((l) => ({ cells: [l.label, ...l.months, l.total] as Cell[] })), { cells: ['Net cash flow', ...f.net, sum(f.net)], kind: 'subtotal' }, { cells: ['Ending cash', ...f.ending, ''], kind: 'subtotal' }],
        ['A projection from records on file; cash is not moved between entities.', ...(f.shortEntities ? [`${f.shortEntities} of ${f.entities.length} entities end a month below their minimum cash.`] : [])]); }
    case 'portfolio': { const a = portfolioAnalytics(s, ids, asOf);
      return table(`as of ${asOf}`, [{ label: 'Property or project' }, { label: 'Occupancy', num: true }, money('Monthly rent'), money('NOI, annualized'), money('Debt'), { label: 'Coverage', num: true }, money('Cash'), money('Cost to complete')],
        [section('Operating properties', 8), ...a.properties.map((p) => ({ cells: [p.property.name, pct(p.occupancyBps), p.monthlyRent, p.noiAnnualized, p.debt, times(p.dscr), p.cash, ''] as Cell[] })), { cells: ['Total', pct(a.totals.occupancyBps), a.totals.monthlyRent, a.totals.noiAnnualized, a.totals.debt, times(a.totals.dscr), sum(a.properties.map((p) => p.cash)), ''], kind: 'subtotal' },
          section('Projects under construction', 8), ...a.projects.map((p) => ({ cells: [`${p.name} (${pct(p.percentCompleteBps)} of forecast cost incurred)`, '', '', '', '', '', p.cash, p.costToComplete] as Cell[] }))],
        ['NOI is the last three complete months times four. Coverage is that NOI over twelve scheduled loan payments.']); }
  }
}
/** A short fingerprint of a set of tables, so a later run can be compared with what was produced. Not a security feature. */
export function fingerprint(tables: ReportTable[]): string {
  const text = JSON.stringify(tables.map((t) => [t.title, t.subtitle, t.rows.map((r) => r.cells)])); let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
export const runPackage = (s: State, p: ReportPackage, asOf: ISODate, reader: User): { report: SavedReport; table: ReportTable }[] => p.reportIds.map((id) => must(s.savedReports.find((r) => r.id === id), 'Saved report')).map((report) => ({ report, table: runReport(s, report, asOf, reader) }));

// ---------- Saved definitions ----------
const PERIODS: ReportPeriod[] = ['month', 'quarter', 'ytd'];
export function saveReport(s: State, actor: User, input: { name: string; type: ReportType; entityIds: ID[]; period: ReportPeriod }): SavedReport {
  const name = input.name?.trim(); if (!name) fail('name_required', 'Give the report a name'); if (name.length > 80) fail('too_long', 'Keep the name under 80 characters');
  if (!REPORT_TYPES.some((r) => r.type === input.type)) fail('bad_input', 'Unknown report'); if (!PERIODS.includes(input.period)) fail('bad_input', 'Unknown period');
  if (!Array.isArray(input.entityIds) || input.entityIds.some((e) => typeof e !== 'string') || new Set(input.entityIds).size !== input.entityIds.length) fail('bad_input', 'Choose each entity once');
  for (const e of input.entityIds) { must(s.entities.find((x) => x.id === e), 'Entity'); assertAccess(actor, e); }
  if (s.savedReports.some((r) => r.status === 'active' && r.name.toLowerCase() === name.toLowerCase())) fail('duplicate_name', `There is already a saved report called "${name}"`);
  const r: SavedReport = { id: nextId(s, 'RPT'), name, type: input.type, entityIds: [...input.entityIds], period: input.period, status: 'active', createdBy: actor.id, createdAt: new Date().toISOString() };
  s.savedReports.push(r); audit(s, actor.id, 'report.save', `Saved report "${name}" (${REPORT_TYPES.find((x) => x.type === r.type)!.label})`, { ref: r.id }); return r;
}
export function removeReport(s: State, actor: User, input: { reportId: ID }): SavedReport {
  const r = must(s.savedReports.find((x) => x.id === input.reportId), 'Saved report'); if (r.status !== 'active') fail('not_active', 'This report was already removed');
  if (r.createdBy !== actor.id && !hasRole(actor, 'controller')) fail('forbidden_role', 'A saved report is removed by the person who saved it or a controller');
  const used = s.reportPackages.find((p) => p.status === 'active' && p.reportIds.includes(r.id)); if (used) fail('in_use', `"${r.name}" is part of the package "${used.name}". Take it out of the package first.`);
  r.status = 'removed'; r.removedBy = actor.id; r.removedAt = new Date().toISOString(); audit(s, actor.id, 'report.remove', `Saved report "${r.name}" removed`, { ref: r.id }); return r;
}
/** Create a package, or replace the name and contents of one (packageId). */
export function savePackage(s: State, actor: User, input: { packageId?: ID; name: string; reportIds: ID[] }): ReportPackage {
  assertRole(actor, 'set up report packages', 'accounting', 'controller', 'executive');
  const name = input.name?.trim(); if (!name) fail('name_required', 'Give the package a name'); if (name.length > 80) fail('too_long', 'Keep the name under 80 characters');
  if (!Array.isArray(input.reportIds) || input.reportIds.length === 0) fail('no_reports', 'A package needs at least one saved report'); if (input.reportIds.length > 20) fail('too_many', 'A package holds up to 20 reports');
  if (new Set(input.reportIds).size !== input.reportIds.length) fail('bad_input', 'A report appears twice');
  for (const id of input.reportIds) { const r = s.savedReports.find((x) => x.id === id); if (!r || r.status !== 'active') fail('unknown_report', 'One of the reports is not a saved report'); }
  if (s.reportPackages.some((p) => p.status === 'active' && p.id !== input.packageId && p.name.toLowerCase() === name.toLowerCase())) fail('duplicate_name', `There is already a package called "${name}"`);
  if (input.packageId) { const p = must(s.reportPackages.find((x) => x.id === input.packageId), 'Package'); if (p.status !== 'active') fail('not_active', 'This package was removed');
    p.name = name; p.reportIds = [...input.reportIds]; audit(s, actor.id, 'package.save', `Package "${name}" changed: ${p.reportIds.length} reports`, { ref: p.id }); return p; }
  const p: ReportPackage = { id: nextId(s, 'PKG'), name, reportIds: [...input.reportIds], status: 'active', createdBy: actor.id, createdAt: new Date().toISOString() };
  s.reportPackages.push(p); audit(s, actor.id, 'package.save', `Package "${name}" set up with ${p.reportIds.length} reports`, { ref: p.id }); return p;
}
export function removePackage(s: State, actor: User, input: { packageId: ID }): ReportPackage {
  assertRole(actor, 'remove report packages', 'accounting', 'controller', 'executive');
  const p = must(s.reportPackages.find((x) => x.id === input.packageId), 'Package'); if (p.status !== 'active') fail('not_active', 'This package was already removed');
  p.status = 'removed'; p.removedBy = actor.id; p.removedAt = new Date().toISOString(); audit(s, actor.id, 'package.remove', `Package "${p.name}" removed`, { ref: p.id }); return p;
}
/** Record that a package was produced as of a date. Stores who, when and a fingerprint of what they saw, not the figures. */
export function recordPackage(s: State, actor: User, input: { packageId: ID; asOf: ISODate; note?: string }): PackageRun {
  assertRole(actor, 'record report packages', 'accounting', 'controller', 'executive');
  const p = must(s.reportPackages.find((x) => x.id === input.packageId), 'Package'); if (p.status !== 'active') fail('not_active', 'This package was removed');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOf) || Number.isNaN(Date.parse(input.asOf))) fail('bad_date', `Invalid date "${input.asOf}"`);
  const tables = runPackage(s, p, input.asOf, actor).map((x) => x.table);
  const run: PackageRun = { id: nextId(s, 'RUN'), packageId: p.id, asOf: input.asOf, reportCount: tables.length, fingerprint: fingerprint(tables), note: input.note?.trim() || undefined, producedBy: actor.id, producedAt: new Date().toISOString() };
  s.packageRuns.push(run); audit(s, actor.id, 'package.record', `Package "${p.name}" produced as of ${run.asOf}: ${run.reportCount} reports, fingerprint ${run.fingerprint}`, { ref: run.id }); return run;
}
