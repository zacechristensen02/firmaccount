// Phase 3, steps 4–6: statement of cash flows, year-end close, recurring and auto-reversing entries.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { suggestSplit } from '../src/ai/assetAgent';
import { runCommand } from '../src/commands';
import { cashFlow } from '../src/domain/cashflow';
import { addDays, user } from '../src/domain/core';
import { approveTransfer, disposeAsset, postDepreciation, depreciationPreview, proposeTransfer, registerAsset } from '../src/domain/fixedAssets';
import { interestPreview, postInterest } from '../src/domain/interest';
import { accountBalance, balanceSheet, closePeriod, incomeStatement, postEntry, postManualEntry, reverseEntry, roleBalance, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { createTemplate, dueOccurrences, occurrenceDate, postedOccurrences, postRecurring, setTemplateActive, skipRecurring } from '../src/domain/recurring';
import { seedState } from '../src/domain/seed';
import type { ID, RecurringTemplate, State } from '../src/domain/types';
import { closeYear, decideReopen, requestReopen, yearClosePreview } from '../src/domain/yearEnd';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const all = () => s.entities.map((e) => e.id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const tiesOut = (st: State = s) => { for (const c of controlChecks(st, st.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); expect(trialBalance(st, st.entities.map((e) => e.id)).balanced).toBe(true); };
const ASOF = '2026-12-30';
const cash = (ids: ID[], to?: string) => roleBalance(s, ids, ['cash', 'restricted_cash'], { to, eliminate: ids.length > 1 });
const RANGES: [string | undefined, string][] = [[undefined, ASOF], ['2026-07-01', '2026-09-30'], ['2026-10-01', ASOF], ['2026-11-01', '2026-11-30'], ['2026-06-30', '2026-06-30'], ['2027-01-01', '2027-03-31']];
/** Every entity alone, and the whole group consolidated, over every range: the statement must reconcile to the ledger's cash. */
function reconciles() {
  for (const ids of [...all().map((id) => [id]), all(), ['E-HOLD', 'E-GENEVA', 'E-DEP']]) for (const [from, to] of RANGES) {
    const cf = cashFlow(s, ids, from, to), label = `${ids.join('+')} ${from ?? 'start'}..${to}`;
    expect(cf.check, label).toBe(0);
    expect(cf.endingCash, label).toBe(cash(ids, to));
    expect(cf.beginningCash, label).toBe(from ? cash(ids, addDays(from, -1)) : 0);
    expect(cf.totalOperating + cf.totalInvesting + cf.totalFinancing, label).toBe(cf.endingCash - cf.beginningCash);
  }
}
const amt = (lines: { label: string; amount: number }[], starts: string) => lines.find((l) => l.label.startsWith(starts))?.amount ?? 0;

describe('statement of cash flows', () => {
  it('reconciles to the change in cash for every entity and consolidated, over any range', () => { reconciles(); });
  it('starts from the income statement and adds back depreciation', () => {
    for (const id of all()) expect(cashFlow(s, [id], '2026-07-01', ASOF).netIncome, id).toBe(incomeStatement(s, [id], '2026-07-01', ASOF).netIncome);
    const cf = cashFlow(s, ['E-GENEVA'], '2026-07-01', ASOF);
    expect(amt(cf.operating, 'Depreciation')).toBe(s.depreciationRuns.filter((r) => r.entityId === 'E-GENEVA').reduce((a, r) => a + r.total, 0));
    expect(amt(cf.financing, 'Loan draws')).toBe(usd(-19400 * 6)); expect(amt(cf.financing, 'Distributions')).toBe(usd(-150000));   // six mortgage principal payments; the Q3 distribution
    expect(cf.totalInvesting).toBe(0);
  });
  it('shows construction cost when it is paid, and keeps interest added to the loan out of the cash sections', () => {
    const cf = cashFlow(s, ['E-PAYSON'], undefined, ASOF), paid = s.payments.filter((p) => p.entityId === 'E-PAYSON').reduce((a, p) => a + p.amount, 0);
    expect(amt(cf.investing, 'Land, development')).toBe(-paid);                                           // every Payson invoice is construction cost
    expect(amt(cf.financing, 'Loan draws')).toBe(usd(2600000));                                           // the three funded draws, not the $2,610,373.96 balance
    expect(amt(cf.nonCash, 'Interest added to the loan')).toBe(1037396);
    expect(amt(cf.operating, 'Increase (decrease) in accounts payable')).toBe(0);
    expect(amt(cf.financing, 'Capital contributed')).toBe(usd(4600000));
  });
  it('still reconciles after interest paid in cash, a transfer to service, depreciation, a disposal and an intercompany advance', () => {
    postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'cash', expectedAmount: interestPreview(s, 'LOAN-PAYSON', '2026-11').amount });
    const pid = s.projects.find((p) => p.entityId === 'E-PAYSON')!.id;
    const t = proposeTransfer(s, U('U-MORGAN'), { projectId: pid, date: '2026-12-15', disposition: 'operating', components: suggestSplit(s, pid).components.map(({ reason: _r, ...c }) => c), note: '' });
    approveTransfer(s, U('U-RILEY'), { transferId: t.id });
    postDepreciation(s, U('U-RILEY'), { entityId: 'E-GENEVA', period: '2026-11', expectedTotal: depreciationPreview(s, 'E-GENEVA', '2026-11').total });
    postEntry(s, U('U-RILEY'), { entityId: 'E-VG', date: '2026-11-05', memo: 'Storage building purchase', lines: [{ accountNumber: '1600', debit: usd(120000) }, { accountNumber: '1000', credit: usd(120000) }] });
    const a = registerAsset(s, U('U-RILEY'), { entityId: 'E-VG', name: 'Storage building', category: 'structure', cost: usd(120000), inServiceDate: '2026-11-05', usefulLifeMonths: 120, openingAccumulated: 0, openingAsOf: '' });
    postDepreciation(s, U('U-RILEY'), { entityId: 'E-VG', period: '2026-11', expectedTotal: usd(1000) });
    disposeAsset(s, U('U-RILEY'), { assetId: a.id, date: '2026-12-10', proceeds: usd(100000), note: '' });
    runCommand(s, U('U-RILEY'), 'intercompany.transfer', { fromEntityId: 'E-HOLD', toEntityId: 'E-DEV', amount: usd(40000), date: '2026-12-12', memo: 'Advance' });
    reconciles(); tiesOut();
    const vg = cashFlow(s, ['E-VG'], '2026-12-01', ASOF);
    expect(amt(vg.investing, 'Proceeds from disposal')).toBe(usd(100000)); expect(amt(vg.operating, 'Loss (gain)')).toBe(usd(19000));   // $119,000 book value sold for $100,000
    expect(amt(cashFlow(s, ['E-PAYSON'], '2026-12-01', ASOF).nonCash, 'Construction in Progress placed')).toBe(t.total);
    expect(amt(cashFlow(s, ['E-HOLD'], '2026-12-01', ASOF).financing, 'Advances')).toBe(usd(-40000)); expect(amt(cashFlow(s, all(), '2026-12-01', ASOF).financing, 'Advances')).toBe(0);   // eliminated on consolidation
  });
});

/** Gives Duke Management a small 2025 so there is a finished fiscal year to close. */
function with2025() {
  delete s.closedThrough['E-MGMT'];
  postEntry(s, U('U-RILEY'), { entityId: 'E-MGMT', date: '2025-06-15', memo: '2025 management fees', lines: [{ accountNumber: '1000', debit: usd(50000) }, { accountNumber: '4300', credit: usd(50000) }] });
  postEntry(s, U('U-RILEY'), { entityId: 'E-MGMT', date: '2025-09-15', memo: '2025 overhead', lines: [{ accountNumber: '6600', debit: usd(20000) }, { accountNumber: '1000', credit: usd(20000) }] });
  closePeriod(s, U('U-RILEY'), 'E-MGMT', '2026-10');
}
describe('year-end close', () => {
  it('cannot close a year that has not ended, has open periods, follows an unclosed year, or fails a tie-out', () => {
    expect(yearClosePreview(s, 'E-MGMT', 2099).blockers.join(' ')).toMatch(/has not ended/);
    with2025();
    expect(yearClosePreview(s, 'E-MGMT', 2025)).toMatchObject({ revenue: usd(50000), expenses: usd(20000), netIncome: usd(30000), blockers: [] });
    expect(yearClosePreview(s, 'E-MGMT', 2026).blockers.join(' ')).toMatch(/Fiscal year 2025 still has revenue or expense/);
    expect(code(() => closeYear(s, U('U-AVERY'), { entityId: 'E-MGMT', fiscalYear: 2025 }))).toBe('forbidden_role');
    const open = structuredClone(s); delete open.closedThrough['E-MGMT'];
    expect(yearClosePreview(open, 'E-MGMT', 2025).blockers.join(' ')).toMatch(/Periods are still open/); expect(code(() => closeYear(open, user(open, 'U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 }))).toBe('cannot_close');
    const off = structuredClone(s); off.receipts.find((r) => r.entityId === 'E-MGMT')!.unapplied += 1;
    expect(yearClosePreview(off, 'E-MGMT', 2025).blockers.join(' ')).toMatch(/Tie-out check fails: Unapplied receipts/); expect(code(() => closeYear(off, user(off, 'U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 }))).toBe('cannot_close');
    expect(s.yearCloses.length).toBe(0);
  });
  it('closes revenue and expense to retained earnings with one balanced entry, and the statements still hold', () => {
    with2025();
    const before = balanceSheet(s, ['E-MGMT']), is2025 = incomeStatement(s, ['E-MGMT'], '2025-01-01', '2025-12-31'), is2026 = incomeStatement(s, ['E-MGMT'], '2026-01-01', ASOF), n = s.journal.length, cf = cashFlow(s, ['E-MGMT'], undefined, ASOF);
    const c = closeYear(s, U('U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 });
    const je = s.journal[s.journal.length - 1]; expect(s.journal.length).toBe(n + 1);
    expect(je).toMatchObject({ id: c.jeId, date: '2025-12-31', kind: 'closing', source: { type: 'year_end_close', id: c.id } });
    expect(je.lines.reduce((a, l) => a + l.debit, 0)).toBe(je.lines.reduce((a, l) => a + l.credit, 0));
    expect(accountBalance(s, 'E-MGMT:4300', '2025-12-31')).toBe(0); expect(accountBalance(s, 'E-MGMT:6600', '2025-12-31')).toBe(0);   // revenue and expense are zero at year end
    expect(accountBalance(s, 'E-MGMT:3200')).toBe(usd(30000)); expect(c.netIncome).toBe(usd(30000));
    const after = balanceSheet(s, ['E-MGMT']);
    expect(after.difference).toBe(0); expect(after.totalEquity).toBe(before.totalEquity); expect(after.totalAssets).toBe(before.totalAssets);
    expect(after.unclosedEarnings).toBe(before.unclosedEarnings - usd(30000));                             // only 2026 is left as earnings not yet closed
    expect(after.unclosedEarnings).toBe(is2026.netIncome);
    expect(after.equity.find((r) => r.number === '3200')!.net).toBe(usd(30000));
    expect(incomeStatement(s, ['E-MGMT'], '2025-01-01', '2025-12-31')).toEqual(is2025);                    // a closed year still reports what it earned
    expect(cashFlow(s, ['E-MGMT'], undefined, ASOF)).toEqual(cf); expect(balanceSheet(s, all()).difference).toBe(0);
    expect(code(() => closeYear(s, U('U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 }))).toBe('already_closed');
    expect(code(() => reverseEntry(s, U('U-RILEY'), c.jeId, '2026-12-01', 'undo'))).toBe('system_entry'); // the only way back is the reopen workflow
    reconciles(); tiesOut();
  });
  it('reopening reverses the closing entry and needs an executive who did not ask for it', () => {
    with2025();
    const c = closeYear(s, U('U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 }), n = s.journal.length;
    expect(code(() => decideReopen(s, U('U-JORDAN'), { closeId: c.id, approve: true }))).toBe('bad_status');   // nothing has been requested
    expect(code(() => requestReopen(s, U('U-RILEY'), { closeId: c.id, reason: ' ' }))).toBe('reason_required');
    expect(code(() => requestReopen(s, U('U-AVERY'), { closeId: c.id, reason: 'x' }))).toBe('forbidden_role');
    requestReopen(s, U('U-RILEY'), { closeId: c.id, reason: 'Late 2025 invoice found' });
    expect(code(() => decideReopen(s, U('U-RILEY'), { closeId: c.id, approve: true }))).toBe('forbidden_role');   // a controller is not an executive
    expect(decideReopen(s, U('U-JORDAN'), { closeId: c.id, approve: false })).toMatchObject({ status: 'closed' }); expect(c.reopenRequestedBy).toBeUndefined(); expect(s.journal.length).toBe(n);
    requestReopen(s, U('U-JORDAN'), { closeId: c.id, reason: 'Late 2025 invoice found' });
    expect(code(() => decideReopen(s, U('U-JORDAN'), { closeId: c.id, approve: true }))).toBe('self_approval');
    decideReopen(s, U('U-SAM'), { closeId: c.id, approve: false }); requestReopen(s, U('U-RILEY'), { closeId: c.id, reason: 'Late 2025 invoice found' });
    decideReopen(s, U('U-JORDAN'), { closeId: c.id, approve: true });
    const rev = s.journal[s.journal.length - 1]; expect(s.journal.length).toBe(n + 1);
    expect(c).toMatchObject({ status: 'reopened', reopenedBy: 'U-JORDAN', reversalJeId: rev.id }); expect(rev).toMatchObject({ kind: 'closing', reversesId: c.jeId, date: '2025-12-31' });
    expect(accountBalance(s, 'E-MGMT:3200')).toBe(0); expect(accountBalance(s, 'E-MGMT:4300', '2025-12-31')).toBe(usd(50000)); expect(accountBalance(s, 'E-MGMT:6600', '2025-12-31')).toBe(usd(20000));
    expect(balanceSheet(s, ['E-MGMT']).difference).toBe(0); tiesOut();
    expect(closeYear(s, U('U-RILEY'), { entityId: 'E-MGMT', fiscalYear: 2025 })).toMatchObject({ status: 'closed', netIncome: usd(30000) });   // and it can be closed again
    expect(s.yearCloses.length).toBe(2);
  });
  it('no command can post a closing entry or reach a closed period by another route', () => {
    with2025();
    const je = runCommand(s, U('U-RILEY'), 'journal.postManual', { entityId: 'E-MGMT', date: '2026-12-01', memo: 'x', kind: 'closing', lines: [{ accountNumber: '6600', debit: 100 }, { accountNumber: '1000', credit: 100 }] }) as { kind: string };
    expect(je.kind).toBe('standard');
    expect(code(() => runCommand(s, U('U-RILEY'), 'journal.postManual', { entityId: 'E-MGMT', date: '2025-12-31', memo: 'x', lines: [{ accountNumber: '6600', debit: 100 }, { accountNumber: '1000', credit: 100 }] }))).toBe('period_closed');
    expect(code(() => runCommand(s, U('U-RILEY'), 'journal.postManual', { entityId: 'E-MGMT', date: '2026-12-01', memo: 'x', allowClosedPeriod: true, lines: [] }))).toBe('bad_input');
  });
});

describe('recurring and auto-reversing entries', () => {
  const lines = (n: number) => [{ accountNumber: '6500', debit: usd(n), credit: 0 }, { accountNumber: '2100', debit: 0, credit: usd(n) }];
  const tpl = (o: Partial<Parameters<typeof createTemplate>[2]> = {}): RecurringTemplate => createTemplate(s, U('U-AVERY'), { entityId: 'E-DEV', name: 'Audit fee accrual', memo: 'Accrue audit fee', frequency: 'monthly', dayOfMonth: 20, startPeriod: '2026-11', autoReverse: false, lines: lines(900), ...o });
  it('the demo property tax accrual is a template whose months were each posted from it', () => {
    const taxes = s.recurringTemplates.filter((t) => t.name === 'Property tax accrual');
    expect(taxes.map((t) => t.entityId).sort()).toEqual(['E-FREEDOM', 'E-GENEVA']);
    for (const t of taxes) { const posted = postedOccurrences(s, t); expect(posted.length).toBe(6); expect(posted.every((j) => j.date.endsWith('-28') && j.kind === 'adjusting')).toBe(true); }
    expect(accountBalance(s, 'E-GENEVA:6200')).toBe(usd(17650 * 6));
    expect(dueOccurrences(s, all()).map((o) => [o.template.name, o.period, o.date, o.ready])).toEqual([['Unbilled software subscriptions', '2026-12', '2026-12-15', true]]);
  });
  it('a template only lists what is due; an entry exists once a person posts it, and only once', () => {
    const t = tpl(), n = s.journal.length;
    expect(dueOccurrences(s, ['E-DEV']).map((o) => o.period)).toEqual(['2026-11', '2026-12']); expect(s.journal.length).toBe(n);
    expect(code(() => postRecurring(s, U('U-MORGAN'), { templateId: t.id, period: '2026-11' }))).toBe('forbidden_role');
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-10' }))).toBe('not_an_occurrence');
    const je = postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-11' });
    expect(je).toMatchObject({ date: '2026-11-20', memo: 'Accrue audit fee — 2026-11', source: { type: 'recurring', id: t.id } }); expect(s.journal.length).toBe(n + 1);
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-11' }))).toBe('already_posted');
    expect(dueOccurrences(s, ['E-DEV']).map((o) => o.period)).toEqual(['2026-12']);
    // The reviewer can change the amount for one occurrence; the template keeps its own.
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-12', lines: [lines(950)[0], lines(900)[1]] }))).toBe('unbalanced');
    postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-12', lines: lines(950) });
    expect(accountBalance(s, 'E-DEV:6500')).toBe(usd(1850)); expect(t.lines[0].debit).toBe(usd(900)); tiesOut();
  });
  it('follows its frequency and day, waits for its date, and can be skipped or paused', () => {
    const q = tpl({ name: 'Quarterly', frequency: 'quarterly', startPeriod: '2026-07', dayOfMonth: 31 });
    expect(dueOccurrences(s, ['E-DEV']).filter((o) => o.template.id === q.id).map((o) => o.date)).toEqual(['2026-07-31', '2026-10-31']);
    expect(occurrenceDate(q, '2027-02')).toBe('2027-02-28'); expect(occurrenceDate(q, '2028-02')).toBe('2028-02-29');
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: q.id, period: '2026-08' }))).toBe('not_an_occurrence');
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: q.id, period: '2026-07' }))).toBe('period_closed');   // July is locked
    const y = tpl({ name: 'Annual', frequency: 'annual', startPeriod: '2099-01' });
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: y.id, period: '2099-01' }))).toBe('not_due');
    expect(code(() => skipRecurring(s, U('U-RILEY'), { templateId: q.id, period: '2026-07', reason: '' }))).toBe('reason_required');
    skipRecurring(s, U('U-RILEY'), { templateId: q.id, period: '2026-07', reason: 'Before go-live' });
    expect(dueOccurrences(s, ['E-DEV']).filter((o) => o.template.id === q.id).map((o) => o.period)).toEqual(['2026-10']);
    expect(code(() => postRecurring(s, U('U-RILEY'), { templateId: q.id, period: '2026-07' }))).toBe('skipped');
    setTemplateActive(s, U('U-RILEY'), { templateId: q.id, active: false });
    expect(dueOccurrences(s, ['E-DEV']).some((o) => o.template.id === q.id)).toBe(false);
    expect(code(() => tpl({ lines: [lines(1)[0], lines(2)[1]] }))).toBe('unbalanced'); expect(code(() => tpl({ dayOfMonth: 0 }))).toBe('bad_input'); expect(code(() => tpl({ startPeriod: '2026-13' }))).toBe('bad_period');
  });
  it('an accrual marked auto-reverse posts its reversal on the first day of the next month', () => {
    const t = s.recurringTemplates.find((x) => x.autoReverse)!, n = s.journal.length;
    const je = postRecurring(s, U('U-RILEY'), { templateId: t.id, period: '2026-12' }), rev = s.journal[s.journal.length - 1];
    expect(s.journal.length).toBe(n + 2);
    expect(rev).toMatchObject({ date: '2027-01-01', kind: 'reversing', reversesId: je.id }); expect(je.reversedById).toBe(rev.id);
    expect(rev.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual(je.lines.map((l) => [l.accountId, l.credit, l.debit]));
    expect(accountBalance(s, 'E-MGMT:2100', '2026-12-31') - accountBalance(base, 'E-MGMT:2100', '2026-12-31')).toBe(usd(1850));   // accrued at year end
    expect(accountBalance(s, 'E-MGMT:2100', '2027-01-01')).toBe(accountBalance(base, 'E-MGMT:2100', '2027-01-01'));                  // gone the next morning
    const m = postManualEntry(s, U('U-RILEY'), { entityId: 'E-DEV', date: '2026-12-31', memo: 'Accrued bonus', kind: 'adjusting', autoReverse: true, lines: [{ accountNumber: '6600', debit: usd(5000) }, { accountNumber: '2100', credit: usd(5000) }] });
    expect(s.journal.length).toBe(n + 4); expect(s.journal[s.journal.length - 1]).toMatchObject({ date: '2027-01-01', reversesId: m.id });
    expect(code(() => reverseEntry(s, U('U-RILEY'), m.id, '2027-01-05', 'again'))).toBe('already_reversed'); tiesOut();
  });
});

describe('Steps 4–6 through the server and database', () => {
  const AUTH = { riley: '00000000-0000-4000-8000-000000000003', jordan: '00000000-0000-4000-8000-000000000004', taylor: '00000000-0000-4000-8000-000000000005' };
  let pg: PGlite, db: Db, org: string;
  const as = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    org = await loadDemoOrganization(db);
    await linkAuthUser(db, org, 'U-JORDAN', AUTH.jordan); await linkAuthUser(db, org, 'U-RILEY', AUTH.riley); await linkAuthUser(db, org, 'U-TAYLOR', AUTH.taylor);
  }, 300000);
  const ok = async (who: keyof typeof AUTH, name: string, input: unknown) => { const r = await as(who, name, input); if (!r.ok) throw new Error(`${name}: ${r.message}`); return r.result as Record<string, never>; };

  it('templates and their postings survive the round trip; an auto-reversing occurrence posts both entries', async () => {
    const s0 = await readState(db, org);
    expect(s0.recurringTemplates.map((t) => ({ ...t, createdAt: '' }))).toEqual(base.recurringTemplates.map((t) => ({ ...t, createdAt: '' })));
    const t = s0.recurringTemplates.find((x) => x.autoReverse)!;
    await ok('taylor', 'recurring.post', { templateId: t.id, period: '2026-12' });
    expect(await as('taylor', 'recurring.post', { templateId: t.id, period: '2026-12' })).toMatchObject({ ok: false, code: 'already_posted' });
    const s1 = await readState(db, org), rev = s1.journal[s1.journal.length - 1];
    expect(rev).toMatchObject({ date: '2027-01-01', kind: 'reversing' }); expect(s1.journal.find((j) => j.id === rev.reversesId)!.reversedById).toBe(rev.id);
    expect(dueOccurrences(s1, s1.entities.map((e) => e.id)).length).toBe(0); tiesOut(s1);
  });
  it('a year is closed and reopened by command, and the database accepts the closing entry in a locked period', async () => {
    await ok('jordan', 'period.reopen', { entityId: 'E-MGMT' });
    await ok('riley', 'journal.postManual', { entityId: 'E-MGMT', date: '2025-06-15', memo: '2025 management fees', lines: [{ accountNumber: '1000', debit: 5000000 }, { accountNumber: '4300', credit: 5000000 }] });
    await ok('riley', 'journal.postManual', { entityId: 'E-MGMT', date: '2025-09-15', memo: '2025 overhead', lines: [{ accountNumber: '6600', debit: 2000000 }, { accountNumber: '1000', credit: 2000000 }] });
    await ok('riley', 'period.close', { entityId: 'E-MGMT', through: '2026-10' });
    expect(await as('riley', 'journal.postManual', { entityId: 'E-MGMT', date: '2025-12-31', memo: 'late', lines: [{ accountNumber: '6600', debit: 1 }, { accountNumber: '1000', credit: 1 }] })).toMatchObject({ ok: false, code: 'period_closed' });
    expect(await as('taylor', 'year.close', { entityId: 'E-MGMT', fiscalYear: 2025 })).toMatchObject({ ok: false, code: 'forbidden_role' });
    const c = await ok('riley', 'year.close', { entityId: 'E-MGMT', fiscalYear: 2025 }) as unknown as { id: string; jeId: string };
    const s1 = await readState(db, org);
    expect(s1.yearCloses).toMatchObject([{ id: c.id, status: 'closed', netIncome: 3000000, fiscalYear: 2025 }]);
    expect(s1.journal.find((j) => j.id === c.jeId)).toMatchObject({ kind: 'closing', date: '2025-12-31' }); expect(accountBalance(s1, 'E-MGMT:3200')).toBe(3000000);
    expect(balanceSheet(s1, ['E-MGMT']).difference).toBe(0); expect(cashFlow(s1, ['E-MGMT'], undefined, ASOF).check).toBe(0); tiesOut(s1);
    await ok('riley', 'year.requestReopen', { closeId: c.id, reason: 'Late invoice' });
    expect(await as('riley', 'year.decideReopen', { closeId: c.id, approve: true })).toMatchObject({ ok: false, code: 'forbidden_role' });
    await ok('jordan', 'year.decideReopen', { closeId: c.id, approve: false });
    expect((await pg.query(`select status, reopen_reason, reopen_requested_by from year_closes where org_id = $1 and id = $2`, [org, c.id])).rows[0]).toEqual({ status: 'closed', reopen_reason: null, reopen_requested_by: null });
    await ok('riley', 'year.requestReopen', { closeId: c.id, reason: 'Late invoice' }); await ok('jordan', 'year.decideReopen', { closeId: c.id, approve: true });
    const s2 = await readState(db, org);
    expect(s2.yearCloses[0]).toMatchObject({ status: 'reopened', reopenedBy: 'U-JORDAN' }); expect(accountBalance(s2, 'E-MGMT:3200')).toBe(0); tiesOut(s2);
    await ok('riley', 'year.close', { entityId: 'E-MGMT', fiscalYear: 2025 });
  });
  it('the database itself keeps closing entries to year-end closes, one active close per year, and reopened closes frozen', async () => {
    const e = (await pg.query<Record<string, string>>(`select id, je_id from year_closes where org_id = $1 and status = 'closed'`, [org])).rows[0];
    const draft = (id: string, kind: string, source: string, date: string) => pg.query(`insert into journal_entries (org_id, id, entity_id, date, memo, kind, source_type, posted_at, posted_by) values ($1, $2, 'E-MGMT', $5, 'x', $3, $4, now(), 'U-RILEY')`, [org, id, kind, source, date]);
    await expect(draft('JE-X1', 'closing', 'manual', '2025-12-31')).rejects.toThrow(/journal_entries_closing_source/);          // a closing entry must come from a year-end close
    await expect(draft('JE-X2', 'closing', 'year_end_close', '2025-06-30')).rejects.toThrow(/journal_entries_closing_date/);    // and be dated 31 December
    await draft('JE-X3', 'standard', 'manual', '2025-12-31');
    await pg.query(`insert into journal_lines (org_id, entry_id, entity_id, position, id, account_id, debit, credit) values ($1, 'JE-X3', 'E-MGMT', 0, 'JL-X1', 'E-MGMT:6600', 5, 0), ($1, 'JE-X3', 'E-MGMT', 1, 'JL-X2', 'E-MGMT:1000', 0, 5)`, [org]);
    await expect(pg.query(`update journal_entries set status = 'posted' where org_id = $1 and id = 'JE-X3'`, [org])).rejects.toThrow(/Period is closed/);   // ordinary entries still cannot reach a locked month
    await expect(pg.query(`insert into year_closes (org_id, id, entity_id, fiscal_year, status, net_income, je_id, closed_by, closed_at) values ($1, 'YEC-X', 'E-MGMT', 2025, 'closed', 0, $2, 'U-RILEY', now())`, [org, e.je_id])).rejects.toThrow(/duplicate key/);
    await expect(pg.query(`update year_closes set net_income = 1 where org_id = $1 and id = $2`, [org, e.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update year_closes set status = 'reopened', reopened_by = 'U-JORDAN', reopened_at = now() where org_id = $1 and id = $2`, [org, e.id])).rejects.toThrow(/check/);   // no reversing entry
    await expect(pg.query(`update year_closes set status = 'closed' where org_id = $1 and status = 'reopened'`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from year_closes where org_id = $1`, [org])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update recurring_template_lines set debit = debit + 1 where org_id = $1 and debit > 0`, [org])).rejects.toThrow(/cannot be changed/);
    const read = (who: keyof typeof AUTH, sql: string) => pg.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]); await tx.query('set local role authenticated'); return (await tx.query<Record<string, unknown>>(sql)).rows; });
    expect((await read('taylor', 'select distinct entity_id from recurring_templates order by 1')).map((r) => r.entity_id)).toEqual(['E-FREEDOM', 'E-GENEVA', 'E-MGMT']);
    expect((await read('taylor', 'select id from year_closes')).length).toBeGreaterThan(0);
    await expect(read('riley', `update year_closes set status = 'reopened'`)).rejects.toThrow(/permission denied/);
    await expect(read('riley', `update recurring_templates set active = false`)).rejects.toThrow(/permission denied/);
  });
});
