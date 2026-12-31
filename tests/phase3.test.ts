// Phase 3, steps 1–3: capitalized construction interest, placing a project in service, fixed assets and depreciation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as assetAgent from '../src/ai/assetAgent';
import { suggestSplit } from '../src/ai/assetAgent';
import { runCommand } from '../src/commands';
import { user } from '../src/domain/core';
import { loanPosition } from '../src/domain/draws';
import { approveTransfer, assetRegister, depreciationPreview, disposeAsset, postDepreciation, postedAccumulated, proposeTransfer, registerAsset, registerTieOut, rejectTransfer, scheduledAccumulated } from '../src/domain/fixedAssets';
import { DAY_BASIS, interestPreview, postInterest } from '../src/domain/interest';
import { accountBalance, balanceSheet, postEntry, roleBalance, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport, projectCipBalance } from '../src/domain/projects';
import { seedState } from '../src/domain/seed';
import type { FixedAsset, State, TransferComponent } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const all = () => s.entities.map((e) => e.id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const payson = () => s.projects.find((p) => p.entityId === 'E-PAYSON')!;
const tiesOut = (st: State = s) => { for (const c of controlChecks(st, st.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); expect(trialBalance(st, st.entities.map((e) => e.id)).balanced).toBe(true); };
const interest = (balance: number, days: number, bps = 825) => Math.round((balance * bps * days) / (10000 * DAY_BASIS));
const lastJe = () => s.journal[s.journal.length - 1];
const sums = (je = lastJe()) => ({ debit: je.lines.reduce((a, l) => a + l.debit, 0), credit: je.lines.reduce((a, l) => a + l.credit, 0) });

describe('capitalized construction interest', () => {
  it('calculates each month from the daily loan balance, the rate and the days', () => {
    const [sep, oct] = s.interestAccruals;
    expect(sep).toMatchObject({ period: '2026-09', rateBps: 825, days: 30, amount: interest(usd(600000), 16), capitalized: 220000, expensed: 0, paidFrom: 'reserve' });   // $600,000 from the 15th: 16 days
    expect(sep.segments).toEqual([{ fromDate: '2026-09-01', toDate: '2026-09-14', days: 14, balance: 0, interest: 0, capitalized: true }, { fromDate: '2026-09-15', toDate: '2026-09-30', days: 16, balance: usd(600000), interest: 220000, capitalized: true }]);
    // October starts from a balance that includes September's interest, then rises with the second draw.
    expect(oct.amount).toBe(interest(usd(600000) + 220000, 14) + interest(usd(1600000) + 220000, 17));
    const nov = interestPreview(s, 'LOAN-PAYSON', '2026-11'), b0 = usd(1600000) + sep.amount + oct.amount;
    expect(nov).toMatchObject({ openingBalance: b0, closingBalance: b0 + usd(1000000), days: 30, amount: interest(b0, 15) + interest(b0 + usd(1000000), 15), expensed: 0, blocker: undefined });
    expect(nov.capitalized).toBe(nov.amount);
  });
  it('posts only when a person runs it, as one balanced entry to Construction in Progress under Financing Costs', () => {
    const n = s.journal.length, p = interestPreview(s, 'LOAN-PAYSON', '2026-11'), before = loanPosition(s, 'LOAN-PAYSON'), cost0 = budgetReport(s, payson().id).rows.find((r) => r.costCode.code === '08-100')!.actual;
    expect(n).toBe(s.journal.length);                                                                      // looking at the calculation posts nothing
    expect(code(() => postInterest(s, U('U-MORGAN'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: p.amount }))).toBe('forbidden_role');
    expect(code(() => postInterest(s, U('U-TAYLOR'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: p.amount }))).toBe('forbidden_entity');
    expect(code(() => postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: p.amount + 1 }))).toBe('stale_preview');
    const a = postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: p.amount });
    const je = lastJe(); expect(s.journal.length).toBe(n + 1); expect(sums(je)).toEqual({ debit: p.amount, credit: p.amount });
    expect(je).toMatchObject({ date: '2026-11-30', source: { type: 'interest', id: a.id } });
    expect(je.lines[0]).toMatchObject({ accountId: 'E-PAYSON:1510', debit: p.amount, projectId: payson().id, costCodeId: 'CC-08-100' });
    expect(je.lines[1]).toMatchObject({ accountId: 'E-PAYSON:2500', credit: p.amount });
    expect(loanPosition(s, 'LOAN-PAYSON')).toMatchObject({ funded: before.funded + p.amount, available: before.available - p.amount });   // reserve interest uses loan availability
    expect(budgetReport(s, payson().id).rows.find((r) => r.costCode.code === '08-100')!.actual).toBe(cost0 + p.amount);
    tiesOut();
  });
  it('cannot post a month twice, out of order, before it has ended, or beyond what the loan has left', () => {
    const post = (period: string, amt?: number) => code(() => postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period, paidFrom: 'reserve', expectedAmount: amt ?? interestPreview(s, 'LOAN-PAYSON', period).amount }));
    expect(post('2026-10')).toBe('already_posted');
    expect(post('2099-01')).toBe('cannot_post');
    expect(post('2026-13')).toBe('bad_period');
    expect(post('2026-08')).toBe('cannot_post');                                                           // September and October are already posted
    expect(code(() => postInterest(s, U('U-RILEY'), { loanId: 'LOAN-GENEVA', period: '2026-11', paidFrom: 'cash', expectedAmount: 1 }))).toBe('cannot_post');   // not a construction loan
    const keep = s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment;
    s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment = loanPosition(s, 'LOAN-PAYSON').funded + 100;
    expect(post('2026-11')).toBe('over_availability');
    s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment = keep;
    const n = s.journal.length; expect(post('2026-11')).toBe('no error'); expect(post('2026-11')).toBe('already_posted'); expect(s.journal.length).toBe(n + 1);
  });
  it('paid from cash, it reduces cash and leaves the loan balance alone', () => {
    const p = interestPreview(s, 'LOAN-PAYSON', '2026-11'), cash0 = roleBalance(s, ['E-PAYSON'], ['cash']), loan0 = loanPosition(s, 'LOAN-PAYSON').funded;
    postInterest(s, U('U-AVERY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'cash', expectedAmount: p.amount });
    expect(roleBalance(s, ['E-PAYSON'], ['cash'])).toBe(cash0 - p.amount); expect(loanPosition(s, 'LOAN-PAYSON').funded).toBe(loan0);
    tiesOut();
  });
  it('capitalizes up to the placed-in-service date and expenses from that day on', () => {
    payson().placedInServiceDate = '2026-11-11'; payson().disposition = 'operating';
    const p = interestPreview(s, 'LOAN-PAYSON', '2026-11');
    expect(p.segments.map((g) => [g.fromDate, g.toDate, g.capitalized])).toEqual([['2026-11-01', '2026-11-10', true], ['2026-11-11', '2026-11-15', false], ['2026-11-16', '2026-11-30', false]]);
    expect(p.capitalized).toBe(p.segments[0].interest); expect(p.expensed).toBe(p.segments[1].interest + p.segments[2].interest); expect(p.capitalized + p.expensed).toBe(p.amount);
    const exp0 = accountBalance(s, 'E-PAYSON:7000');
    postInterest(s, U('U-RILEY'), { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: p.amount });
    expect(lastJe().lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['E-PAYSON:1510', p.capitalized, 0], ['E-PAYSON:7000', p.expensed, 0], ['E-PAYSON:2500', 0, p.amount]]);
    expect(accountBalance(s, 'E-PAYSON:7000') - exp0).toBe(p.expensed);
    tiesOut();
  });
});

describe('placing a project in service', () => {
  const split = (): TransferComponent[] => suggestSplit(s, payson().id).components.map(({ reason: _r, ...c }) => c);
  const propose = (components = split(), date = '2026-12-15') => proposeTransfer(s, U('U-MORGAN'), { projectId: payson().id, date, disposition: 'operating', components, note: '' });
  it('the suggested split equals the Construction in Progress balance, never depreciates land, and changes nothing', () => {
    const before = JSON.stringify(s), sug = suggestSplit(s, payson().id), cip = projectCipBalance(s, payson().id);
    expect(JSON.stringify(s)).toBe(before);
    expect(cip).toBe(roleBalance(s, ['E-PAYSON'], ['cip'])); expect(sug.total).toBe(cip);
    expect(sug.components.reduce((a, c) => a + c.amount, 0)).toBe(cip);
    expect(sug.components.find((c) => c.category === 'land')).toMatchObject({ amount: usd(2100000), usefulLifeMonths: 0 });   // land takes no share of indirect cost
    for (const c of sug.components) { expect(c.reason.length).toBeGreaterThan(10); if (c.category !== 'land') expect(c.usefulLifeMonths).toBeGreaterThan(0); }
    expect(Object.keys(assetAgent).sort()).toEqual(['DEFAULT_LIFE_MONTHS', 'suggestSplit']);              // the agent can suggest; it has no way to propose or post
  });
  it('the transfer must equal the Construction in Progress balance exactly', () => {
    const c = split();
    expect(code(() => propose([{ ...c[0], amount: c[0].amount + 1 }, ...c.slice(1)]))).toBe('not_equal_cip');
    expect(code(() => propose([{ ...c[0], amount: c[0].amount - 1 }, ...c.slice(1)]))).toBe('not_equal_cip');
    expect(code(() => propose([{ ...c[0], usefulLifeMonths: 120 }, ...c.slice(1)]))).toBe('land_not_depreciated');
    expect(code(() => propose([c[0], { ...c[1], usefulLifeMonths: 0 }, ...c.slice(2)]))).toBe('bad_life');
    expect(code(() => propose(c, '2026-08-01'))).toBe('date_before_costs');
    expect(s.serviceTransfers.length).toBe(0);
    expect(propose(c)).toMatchObject({ status: 'pending', total: projectCipBalance(s, payson().id) });
    expect(code(() => propose(c))).toBe('already_pending');
  });
  it('needs a controller who did not propose it; approval moves the cost, creates the assets and keeps the cost history', () => {
    const cip = projectCipBalance(s, payson().id), history = budgetReport(s, payson().id).totals.actual, n = s.journal.length, land0 = accountBalance(s, 'E-PAYSON:1500');
    const mine = proposeTransfer(s, U('U-RILEY'), { projectId: payson().id, date: '2026-12-15', disposition: 'operating', components: split(), note: '' });
    expect(code(() => approveTransfer(s, U('U-RILEY'), { transferId: mine.id }))).toBe('self_approval');
    expect(code(() => rejectTransfer(s, U('U-JORDAN'), { transferId: mine.id, reason: '' }))).toBe('reason_required');
    rejectTransfer(s, U('U-JORDAN'), { transferId: mine.id, reason: 'Proposed by the approver' });
    const t = propose();
    expect(code(() => approveTransfer(s, U('U-MORGAN'), { transferId: t.id }))).toBe('forbidden_role');
    expect(code(() => approveTransfer(s, U('U-JORDAN'), { transferId: t.id }))).toBe('forbidden_role');   // executive is not the controller
    expect(s.journal.length).toBe(n);
    approveTransfer(s, U('U-RILEY'), { transferId: t.id });
    const je = lastJe(); expect(sums(je)).toEqual({ debit: cip, credit: cip }); expect(je.source).toEqual({ type: 'placed_in_service', id: t.id });
    expect(projectCipBalance(s, payson().id)).toBe(0); expect(roleBalance(s, ['E-PAYSON'], ['cip'])).toBe(0);
    expect(accountBalance(s, 'E-PAYSON:1500') - land0).toBe(usd(2100000)); expect(accountBalance(s, 'E-PAYSON:1600')).toBe(cip - usd(2100000));
    const assets = s.fixedAssets.filter((a) => a.transferId === t.id);
    expect(assets.length).toBe(t.components.length); expect(assets.reduce((a, x) => a + x.cost, 0)).toBe(cip);
    expect(assets.find((a) => a.category === 'land')).toMatchObject({ usefulLifeMonths: 0, accountNumber: '1500', inServiceDate: '2026-12-15' });
    expect(budgetReport(s, payson().id).totals.actual).toBe(history);                                      // the project's cost report is unchanged
    expect(payson()).toMatchObject({ placedInServiceDate: '2026-12-15', disposition: 'operating' });
    expect(code(() => approveTransfer(s, U('U-RILEY'), { transferId: t.id }))).toBe('bad_status');
    tiesOut();
  });
  it('is refused if cost changed after it was proposed', () => {
    const t = propose();
    postEntry(s, U('U-RILEY'), { entityId: 'E-PAYSON', date: '2026-12-16', memo: 'Late cost', lines: [{ accountNumber: '1510', debit: 100, projectId: payson().id, costCodeId: 'CC-07-200' }, { accountNumber: '1000', credit: 100 }] });
    expect(code(() => approveTransfer(s, U('U-RILEY'), { transferId: t.id }))).toBe('cip_changed'); expect(t.status).toBe('pending');
  });
  it('a project held for sale goes to inventory and is not depreciated', () => {
    const cip = projectCipBalance(s, payson().id), n = s.fixedAssets.length;
    const t = proposeTransfer(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-15', disposition: 'held_for_sale', components: [], note: 'Listed for sale' });
    approveTransfer(s, U('U-RILEY'), { transferId: t.id });
    expect(accountBalance(s, 'E-PAYSON:1450')).toBe(cip); expect(roleBalance(s, ['E-PAYSON'], ['cip'])).toBe(0); expect(s.fixedAssets.length).toBe(n);
    expect(payson().disposition).toBe('held_for_sale'); tiesOut();
  });
});

describe('fixed asset register and depreciation', () => {
  const asset = (o: Partial<FixedAsset>): FixedAsset => ({ id: 'X', entityId: 'E-VG', name: 'x', category: 'structure', accountNumber: '1600', cost: 100000, inServiceDate: '2026-03-20', usefulLifeMonths: 3, openingAccumulated: 0, openingAsOf: '', status: 'active', ...o });
  it('straight-line by month, starting the month placed in service, ending exactly at cost', () => {
    const a = asset({});
    expect(['2026-02', '2026-03', '2026-04', '2026-05', '2026-06'].map((p) => scheduledAccumulated(a, p))).toEqual([0, 33333, 66666, 100000, 100000]);
    expect(scheduledAccumulated(asset({ category: 'land', usefulLifeMonths: 0 }), '2030-01')).toBe(0);     // land
    // Carried in with depreciation already taken: the rest is spread over the remaining life (120 − 6 = 114 months).
    const b = asset({ cost: usd(1200000), usefulLifeMonths: 120, inServiceDate: '2026-01-10', openingAccumulated: usd(60000), openingAsOf: '2026-06' });
    expect(scheduledAccumulated(b, '2026-06')).toBe(usd(60000)); expect(scheduledAccumulated(b, '2026-07')).toBe(usd(70000)); expect(scheduledAccumulated(b, '2035-12')).toBe(usd(1200000));
  });
  it('the demo register equals the ledger for both stabilized properties', () => {
    expect(registerTieOut(s, all())).toMatchObject([{ subledger: usd(41900000), difference: 0 }, { difference: 0 }]);
    const rows = assetRegister(s, ['E-GENEVA']);
    expect(rows.reduce((a, r) => a + r.asset.cost, 0)).toBe(usd(32000000));
    expect(rows.reduce((a, r) => a + r.accumulated, 0)).toBe(-accountBalance(s, 'E-GENEVA:1690'));
    expect(rows.find((r) => r.asset.category === 'land')).toMatchObject({ accumulated: 0, monthly: 0, netBookValue: usd(6000000) });
    const shell = rows.find((r) => r.asset.category === 'structure')!;                                     // $19.8M left over 444 months
    expect(shell.accumulated).toBe(usd(1000000) + Math.floor((usd(19800000) * 4) / 444)); expect(shell.netBookValue).toBe(shell.asset.cost - shell.accumulated);
    expect(code(() => registerAsset(s, U('U-RILEY'), { entityId: 'E-GENEVA', name: 'Not in the ledger', category: 'structure', cost: 100, inServiceDate: '2026-01-01', usefulLifeMonths: 120, openingAccumulated: 0, openingAsOf: '' }))).toBe('exceeds_ledger');
    expect(code(() => registerAsset(s, U('U-AVERY'), { entityId: 'E-GENEVA', name: 'x', category: 'structure', cost: 100, inServiceDate: '2026-01-01', usefulLifeMonths: 120, openingAccumulated: 0, openingAsOf: '' }))).toBe('forbidden_role');
  });
  it('the monthly run shows every asset before posting, posts one balanced entry per entity, and cannot post a month twice', () => {
    const n = s.journal.length, p = depreciationPreview(s, 'E-GENEVA', '2026-11'), acc0 = -accountBalance(s, 'E-GENEVA:1690');
    expect(p.rows.length).toBe(4); expect(p.blocker).toBeUndefined(); expect(s.journal.length).toBe(n);
    for (const r of p.rows) expect(r.amount).toBe(scheduledAccumulated(r.asset, '2026-11') - scheduledAccumulated(r.asset, '2026-10'));
    expect(code(() => postDepreciation(s, U('U-RILEY'), { entityId: 'E-GENEVA', period: '2026-11', expectedTotal: p.total - 1 }))).toBe('stale_preview');
    expect(code(() => postDepreciation(s, U('U-MORGAN'), { entityId: 'E-GENEVA', period: '2026-11', expectedTotal: p.total }))).toBe('forbidden_role');
    const run = postDepreciation(s, U('U-TAYLOR'), { entityId: 'E-GENEVA', period: '2026-11', expectedTotal: p.total });
    expect(s.journal.length).toBe(n + 1); expect(sums()).toEqual({ debit: p.total, credit: p.total }); expect(lastJe()).toMatchObject({ entityId: 'E-GENEVA', date: '2026-11-30', source: { type: 'depreciation', id: run.id } });
    expect(-accountBalance(s, 'E-GENEVA:1690')).toBe(acc0 + p.total);
    expect(code(() => postDepreciation(s, U('U-RILEY'), { entityId: 'E-GENEVA', period: '2026-11', expectedTotal: p.total }))).toBe('already_posted');
    expect(code(() => postDepreciation(s, U('U-RILEY'), { entityId: 'E-GENEVA', period: '2026-10', expectedTotal: 0 }))).toBe('already_posted');
    expect(code(() => postDepreciation(s, U('U-RILEY'), { entityId: 'E-GENEVA', period: '2099-01', expectedTotal: 1 }))).toBe('cannot_post');   // month not over
    expect(s.journal.length).toBe(n + 1); tiesOut();
  });
  const vgAsset = () => {   // a small building bought by Valley Grove in July and only now added to the register
    postEntry(s, U('U-RILEY'), { entityId: 'E-VG', date: '2026-11-05', memo: 'Storage building purchase', lines: [{ accountNumber: '1600', debit: usd(120000) }, { accountNumber: '1000', credit: usd(120000) }] });
    return registerAsset(s, U('U-RILEY'), { entityId: 'E-VG', name: 'Storage building', category: 'structure', cost: usd(120000), inServiceDate: '2026-07-10', usefulLifeMonths: 120, openingAccumulated: 0, openingAsOf: '' });
  };
  it('months that were skipped are caught up in the next run, and shown as such', () => {
    const a = vgAsset(), p = depreciationPreview(s, 'E-VG', '2026-11');
    expect(p.rows).toMatchObject([{ amount: usd(5000), months: 5, before: 0, after: usd(5000) }]);        // July through November
    postDepreciation(s, U('U-RILEY'), { entityId: 'E-VG', period: '2026-11', expectedTotal: usd(5000) });
    expect(postedAccumulated(s, a.id)).toBe(usd(5000)); tiesOut();
  });
  it('disposal removes cost and accumulated depreciation and records the gain or loss', () => {
    const a = vgAsset();
    expect(code(() => disposeAsset(s, U('U-RILEY'), { assetId: a.id, date: '2026-12-10', proceeds: usd(100000), note: '' }))).toBe('depreciation_behind');
    postDepreciation(s, U('U-RILEY'), { entityId: 'E-VG', period: '2026-11', expectedTotal: usd(5000) });
    expect(code(() => disposeAsset(s, U('U-AVERY'), { assetId: a.id, date: '2026-12-10', proceeds: usd(100000), note: '' }))).toBe('forbidden_role');
    const loss = structuredClone(s), cash0 = roleBalance(s, ['E-VG'], ['cash']);
    disposeAsset(s, U('U-RILEY'), { assetId: a.id, date: '2026-12-10', proceeds: usd(100000), note: 'Sold' });   // net book value $115,000
    expect(sums()).toEqual({ debit: usd(120000), credit: usd(120000) });
    expect(a).toMatchObject({ status: 'disposed', gainLoss: usd(-15000), proceeds: usd(100000) });
    expect(accountBalance(s, 'E-VG:1600')).toBe(0); expect(accountBalance(s, 'E-VG:1690')).toBe(0); expect(accountBalance(s, 'E-VG:7900')).toBe(usd(15000)); expect(roleBalance(s, ['E-VG'], ['cash'])).toBe(cash0 + usd(100000));
    expect(code(() => disposeAsset(s, U('U-RILEY'), { assetId: a.id, date: '2026-12-11', proceeds: 0, note: '' }))).toBe('bad_status');
    expect(depreciationPreview(s, 'E-VG', '2099-01').rows.length).toBe(0);                                 // a disposed asset is never depreciated again
    tiesOut();
    s = loss; disposeAsset(s, U('U-RILEY'), { assetId: a.id, date: '2026-12-10', proceeds: usd(130000), note: '' });
    expect(accountBalance(s, 'E-VG:7900')).toBe(usd(-15000)); expect(s.fixedAssets.find((x) => x.id === a.id)!.gainLoss).toBe(usd(15000)); tiesOut();
  });
  it('the balance sheet still balances for every entity and consolidated', () => {
    for (const id of all()) expect(balanceSheet(s, [id]).difference, id).toBe(0);
    expect(balanceSheet(s, all()).difference).toBe(0); tiesOut();
  });
});

describe('Phase 3 through the server and database', () => {
  const AUTH = { morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003', taylor: '00000000-0000-4000-8000-000000000005' };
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
    await linkAuthUser(db, org, 'U-MORGAN', AUTH.morgan); await linkAuthUser(db, org, 'U-RILEY', AUTH.riley); await linkAuthUser(db, org, 'U-TAYLOR', AUTH.taylor);
  }, 300000);

  it('the demo company survives the round trip with its interest, assets and runs intact', async () => {
    const s1 = await readState(db, org);
    expect(s1.interestAccruals).toEqual(base.interestAccruals.map((a) => ({ ...a, postedAt: expect.any(String) })));
    expect(s1.fixedAssets).toEqual(base.fixedAssets); expect(s1.depreciationRuns.map((r) => [r.period, r.total, r.lines])).toEqual(base.depreciationRuns.map((r) => [r.period, r.total, r.lines]));
    tiesOut(s1);
  });
  it('interest, a transfer and depreciation run as commands, and the stored data still ties out', async () => {
    const s0 = await readState(db, org), pid = s0.projects.find((p) => p.entityId === 'E-PAYSON')!.id, amount = interestPreview(s0, 'LOAN-PAYSON', '2026-11').amount;
    expect(await as('morgan', 'interest.post', { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: amount })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await as('riley', 'interest.post', { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: amount, postedBy: 'U-JORDAN' })).toMatchObject({ ok: false, code: 'bad_input' });
    expect((await as('riley', 'interest.post', { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: amount })).ok).toBe(true);
    expect(await as('riley', 'interest.post', { loanId: 'LOAN-PAYSON', period: '2026-11', paidFrom: 'reserve', expectedAmount: amount })).toMatchObject({ ok: false, code: 'already_posted' });
    const s1 = await readState(db, org), components = suggestSplit(s1, pid).components.map(({ reason: _r, ...c }) => c);
    const t = await as('morgan', 'transfer.propose', { projectId: pid, date: '2026-12-15', disposition: 'operating', components, note: '' });
    if (!t.ok) throw new Error(t.message);
    const transferId = (t.result as { id: string }).id;
    expect(await as('morgan', 'transfer.approve', { transferId })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect((await as('riley', 'transfer.approve', { transferId })).ok).toBe(true);
    const dep = depreciationPreview(await readState(db, org), 'E-FREEDOM', '2026-11').total;
    expect((await as('taylor', 'depreciation.post', { entityId: 'E-FREEDOM', period: '2026-11', expectedTotal: dep })).ok).toBe(true);
    expect(await as('taylor', 'depreciation.post', { entityId: 'E-PAYSON', period: '2026-11', expectedTotal: 1 })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    const s2 = await readState(db, org);
    expect(projectCipBalance(s2, pid)).toBe(0); expect(s2.projects.find((p) => p.id === pid)).toMatchObject({ placedInServiceDate: '2026-12-15', disposition: 'operating' });
    expect(s2.fixedAssets.filter((a) => a.transferId === transferId).length).toBe(components.length);
    tiesOut(s2);
  });
  it('the database itself refuses a second run for a month, edits to posted history, self-approval and depreciating past cost', async () => {
    const run = (await pg.query<{ id: string; entity_id: string; period: string; je_id: string }>(`select id, entity_id, period, je_id from depreciation_runs where org_id = $1 limit 1`, [org])).rows[0];
    await expect(pg.query(`insert into depreciation_runs (org_id, id, entity_id, period, total, je_id, posted_by, posted_at) values ($1, 'DEP-X', $2, $3, 1, 'JE-NONE', 'U-RILEY', now())`, [org, run.entity_id, run.period])).rejects.toThrow();
    await expect(pg.query(`update depreciation_runs set total = 1 where org_id = $1 and id = $2`, [org, run.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from depreciation_run_lines where org_id = $1 and run_id = $2`, [org, run.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update interest_accruals set amount = 1, capitalized = 1 where org_id = $1`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update fixed_assets set cost = cost + 1 where org_id = $1`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from fixed_assets where org_id = $1`, [org])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update fixed_assets set useful_life_months = 12 where org_id = $1 and category = 'land'`, [org])).rejects.toThrow();
    const land = (await pg.query<{ id: string }>(`select id from fixed_assets where org_id = $1 and category = 'land' and entity_id = $2`, [org, run.entity_id])).rows[0];
    await expect(pg.query(`insert into depreciation_run_lines (org_id, run_id, position, asset_id, amount) values ($1, $2, 99, $3, 1)`, [org, run.id, land.id])).rejects.toThrow(/not depreciated/);
    const a = (await pg.query<{ id: string; cost: string }>(`select id, cost from fixed_assets where org_id = $1 and category = 'roof' and entity_id = $2`, [org, run.entity_id])).rows[0];
    await expect(pg.query(`insert into depreciation_run_lines (org_id, run_id, position, asset_id, amount) values ($1, $2, 98, $3, $4)`, [org, run.id, a.id, a.cost])).rejects.toThrow(/unique|exceed/);
    const p = (await pg.query<{ id: string; entity_id: string }>(`select id, entity_id from projects where org_id = $1 and entity_id = 'E-VG'`, [org])).rows[0];
    const ins = (id: string, decided: string | null, status = 'pending') => pg.query(`insert into service_transfers (org_id, id, project_id, entity_id, date, disposition, status, total, proposed_by, decided_by) values ($1, $2, $3, $4, '2026-12-28', 'operating', $6, 100, 'U-MORGAN', $5)`, [org, id, p.id, p.entity_id, decided, status]);
    await expect(ins('PIS-X1', 'U-MORGAN', 'rejected')).rejects.toThrow(/check/);                          // decided by the proposer
    await expect(ins('PIS-X2', 'U-RILEY', 'approved')).rejects.toThrow(/check/);                           // approved without a ledger entry
    await ins('PIS-X3', null); await expect(ins('PIS-X4', null)).rejects.toThrow(/duplicate key/);         // one pending transfer per project
  });
  it('browser roles can read only their own entities and cannot write the new tables', async () => {
    const read = (who: keyof typeof AUTH, sql: string) => pg.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]); await tx.query('set local role authenticated'); return (await tx.query<Record<string, unknown>>(sql)).rows; });
    expect((await read('riley', 'select id from interest_accruals')).length).toBeGreaterThan(0);
    expect((await read('taylor', 'select id from interest_accruals')).length).toBe(0);                     // Taylor has no access to Payson
    expect((await read('taylor', 'select distinct entity_id from fixed_assets order by 1')).map((r) => r.entity_id)).toEqual(['E-FREEDOM', 'E-GENEVA']);
    expect((await read('taylor', `select app_snapshot() -> 'fixed_assets' as a`))[0].a).toSatisfy((a: { entity_id: string }[]) => a.length > 0 && a.every((x) => x.entity_id !== 'E-PAYSON'));
    await expect(read('riley', `update fixed_assets set name = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(read('riley', `delete from depreciation_runs`)).rejects.toThrow(/permission denied/);
    await expect(read('riley', `insert into interest_accrual_segments (org_id, accrual_id, position, from_date, to_date, days, balance, interest, capitalized) values (gen_random_uuid(), 'x', 0, '2026-01-01', '2026-01-02', 2, 0, 0, true)`)).rejects.toThrow(/permission denied/);
  });
  it('command names are the only way in: there is no command that lets an agent post', () => {
    const st = seedState(), riley = user(st, 'U-RILEY');
    expect(code(() => runCommand(st, riley, 'interest.autoPost', {}))).toBe('unknown_command');
    expect(code(() => runCommand(st, riley, 'depreciation.post', { entityId: 'E-GENEVA', period: '2026-11' }))).toBe('bad_input');   // the reviewed total is required
    expect(code(() => runCommand(st, riley, 'transfer.approve', { transferId: 'x', force: true }))).toBe('bad_input');
  });
});
