// Month-end accruals: worksheet arithmetic, approval and posting with automatic reversal, voiding, tie-outs, and the server and database path.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/commands';
import { suggestAccruals } from '../src/ai/accrualAgent';
import { saveSpread } from '../src/domain/cashForecast';
import { ACCRUED_ACCOUNT, accrualChecklist, accrualRegister, accrualTrueUp, approveAccrual, billedThrough, returnAccrual, saveAccrual, staleLines, submitAccrual, voidAccrual, worksheetView } from '../src/domain/accruals';
import { approveBill } from '../src/domain/ap';
import { cashFlow } from '../src/domain/cashflow';
import { inBalanceTest, sourcesAndUses } from '../src/domain/cashForecast';
import { user } from '../src/domain/core';
import { accountBalance, closePeriod, reverseEntry, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport } from '../src/domain/projects';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const pid = (st: State = s) => st.projects.find((p) => p.entityId === 'E-PAYSON')!.id;
const gcId = (st: State = s) => st.contracts.find((c) => c.number === 'PF-GC-001')!.id;
const dec = (st: State = s) => st.accrualWorksheets.find((w) => w.projectId === pid(st) && w.period === '2026-12' && w.status !== 'voided')!;
const gl = (n: string, to?: string) => accountBalance(s, s.accounts.find((a) => a.entityId === 'E-PAYSON' && a.number === n)!.id, to);
const zero = () => { for (const c of controlChecks(s, s.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); const tb = trialBalance(s, s.entities.map((e) => e.id)); expect(tb.totalDebit).toBe(tb.totalCredit); };

describe('the worksheet', () => {
  it('accrues earned less billed on each line and never less than zero', () => {
    const w = dec();
    expect(w).toMatchObject({ status: 'submitted', total: usd(929350) });
    for (const l of w.lines) expect(l.amount).toBe(Math.max(0, l.earned - l.billed));
    expect(w.total).toBe(w.lines.reduce((a, l) => a + l.amount, 0));
    const tilt = w.lines.find((l) => l.costCodeId === 'CC-04-300')!;
    expect(tilt).toMatchObject({ scheduled: usd(1880000), pctBps: 6200, earned: usd(1165600), billed: usd(520000), amount: usd(645600) });
    expect(tilt.billed).toBe(billedThrough(s, gcId(), 'CC-04-300', '2026-12-31'));
    // a line billed ahead of the work entered accrues nothing
    const nov = saveAccrual(s, U('U-MORGAN'), { projectId: pid(), period: '2026-11', lines: [{ contractId: gcId(), costCodeId: 'CC-04-100', pctBps: 9000 }, { contractId: gcId(), costCodeId: 'CC-04-200', pctBps: 7000 }] });
    expect(nov.lines.map((l) => l.amount)).toEqual([0, usd(32000)]);
    expect(worksheetView(s, pid(), '2026-11').rows.find((r) => r.costCode.id === 'CC-04-100')!.overbilled).toBe(usd(52000));
  });
  it('refuses work in place above the contract line, bad input, and a second live worksheet', () => {
    const m = U('U-MORGAN'), save = (lines: unknown[], period = '2026-11') => code(() => saveAccrual(s, m, { projectId: pid(), period, lines: lines as never }));
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', earned: usd(1880001) }])).toBe('over_scheduled');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 10001 }])).toBe('bad_percent');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000, earned: 1 }])).toBe('bad_input');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-08-200', pctBps: 5000 }])).toBe('no_contract_line');
    expect(save([{ costCodeId: 'CC-08-200', amount: usd(100) }])).toBe('description_required');
    expect(save([{ costCodeId: 'CC-08-200', amount: 0, description: 'x' }])).toBe('bad_amount');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000 }, { contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 6000 }])).toBe('duplicate_line');
    expect(save([])).toBe('no_lines');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000 }], '2026-10')).toBe('period_closed');
    expect(save([{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000 }], '2026-12')).toBe('submitted');     // December is waiting for approval
    expect(code(() => saveAccrual(s, U('U-JORDAN'), { projectId: pid(), period: '2026-11', lines: [{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000 }] }))).toBe('forbidden_role');
  });
  it('saving and submitting post nothing', () => {
    const before = JSON.stringify(s.journal);
    const w = saveAccrual(s, U('U-AVERY'), { projectId: pid(), period: '2026-11', lines: [{ contractId: gcId(), costCodeId: 'CC-04-200', pctBps: 7000 }] }); submitAccrual(s, U('U-AVERY'), { worksheetId: w.id });
    expect(JSON.stringify(s.journal)).toBe(before); expect(JSON.stringify(base.journal)).toBe(before);              // the seeded December worksheet posted nothing either
  });
});

describe('approval and posting', () => {
  it('posts the accrual at month-end and its reversal on the first of the next month', () => {
    const cip = gl('1510'), n = s.journal.length, w = approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    expect(w).toMatchObject({ status: 'posted', approvedBy: 'U-RILEY' }); expect(s.journal.length).toBe(n + 2);
    const je = s.journal.find((j) => j.id === w.jeId)!, rev = s.journal.find((j) => j.id === w.reversalJeId)!;
    expect(je).toMatchObject({ date: '2026-12-31', kind: 'adjusting', source: { type: 'accrual', id: w.id }, reversedById: rev.id });
    expect(rev).toMatchObject({ date: '2027-01-01', kind: 'reversing', reversesId: je.id });
    expect(je.lines.filter((l) => l.debit).every((l) => l.accountId.endsWith(':1510') && l.projectId === pid() && l.costCodeId)).toBe(true);
    expect(je.lines.filter((l) => l.credit).map((l) => [l.accountId.split(':')[1], l.credit])).toEqual([[ACCRUED_ACCOUNT, usd(929350)]]);
    expect(je.lines.reduce((a, l) => a + l.debit - l.credit, 0)).toBe(0);
    // month-end balance sheet carries it; the day after it is gone
    expect(gl('1510', '2026-12-31')).toBe(cip + usd(929350)); expect(gl('1510', '2027-01-01')).toBe(cip); expect(gl('1510')).toBe(cip);
    expect(Math.abs(gl(ACCRUED_ACCOUNT, '2026-12-31') - gl(ACCRUED_ACCOUNT, '2026-12-30'))).toBe(usd(929350)); expect(gl(ACCRUED_ACCOUNT, '2027-01-01')).toBe(gl(ACCRUED_ACCOUNT, '2026-12-30'));
    zero();
  });
  it('leaves the job cost report, the forecast and the in-balance test where they were', () => {
    const rep = JSON.stringify(budgetReport(s, pid()).totals), ib = inBalanceTest(s, pid(), '2026-12').result;
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    expect(JSON.stringify(budgetReport(s, pid()).totals)).toBe(rep); expect(inBalanceTest(s, pid(), '2026-12').result).toBe(ib);
    expect(sourcesAndUses(s, pid(), '2026-12').ties.every((x) => x.ok)).toBe(true);
  });
  it('the cash flow check is still zero for December and for January', () => {
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    const all = s.entities.map((e) => e.id);
    expect(cashFlow(s, all, '2026-12-01', '2026-12-31').check).toBe(0); expect(cashFlow(s, all, '2027-01-01', '2027-01-31').check).toBe(0); expect(cashFlow(s, ['E-PAYSON'], '2026-07-01', '2026-12-31').check).toBe(0);
  });
  it('needs a controller or executive who did not prepare it', () => {
    const id = dec().id;
    expect(code(() => approveAccrual(s, U('U-MORGAN'), { worksheetId: id }))).toBe('forbidden_role');
    expect(code(() => approveAccrual(s, U('U-TAYLOR'), { worksheetId: id }))).toBe('forbidden_entity');                     // no access to Payson
    const w = saveAccrual(s, U('U-RILEY'), { projectId: pid(), period: '2026-11', lines: [{ contractId: gcId(), costCodeId: 'CC-04-200', pctBps: 7000 }] }); submitAccrual(s, U('U-RILEY'), { worksheetId: w.id });
    expect(code(() => approveAccrual(s, U('U-RILEY'), { worksheetId: w.id }))).toBe('self_approval');
    expect(code(() => approveAccrual(s, U('U-RILEY'), { worksheetId: id }))).toBe('no error');
    expect(code(() => approveAccrual(s, U('U-JORDAN'), { worksheetId: id }))).toBe('not_submitted');                 // not twice
  });
  it('is refused, not recalculated, when a bill dated in the month has been posted since it was saved', () => {
    const b = s.bills.find((x) => !x.jeId && x.invoiceDate <= '2026-12-31' && x.lines.some((l) => l.contractId === gcId() && l.costCodeId === 'CC-04-200'))!;
    for (const who of ['U-RILEY', 'U-MORGAN', 'U-JORDAN']) { try { approveBill(s, U(who), b.id); } catch { /* not that person's turn */ } }
    expect(s.bills.find((x) => x.id === b.id)!.jeId).toBeTruthy();
    const before = structuredClone(dec());
    expect(staleLines(s, dec()).map((x) => x.line.costCodeId)).toContain('CC-04-200');
    expect(code(() => approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id }))).toBe('stale');
    expect(dec()).toEqual(before);
    expect(worksheetView(s, pid(), '2026-12').staleCount).toBeGreaterThan(0);
    returnAccrual(s, U('U-RILEY'), { worksheetId: dec().id, reason: 'Steel pay application was approved; rework' });
    expect(dec()).toMatchObject({ status: 'draft', returnNote: 'Steel pay application was approved; rework' });
  });
  it('is refused when the month is closed, and both entries post or neither', () => {
    const n = s.journal.length;
    closePeriod(s, U('U-RILEY'), 'E-PAYSON', '2026-12');
    expect(code(() => approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id }))).toBe('period_closed');
    expect(s.journal.length).toBe(n); expect(dec().status).toBe('submitted');
  });
  it('the accrual entry cannot be reversed from the journal; it is voided from the worksheet', () => {
    const w = approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    expect(code(() => reverseEntry(s, U('U-RILEY'), w.jeId!, '2026-12-31', 'x'))).toBe('already_reversed');
    expect(code(() => saveAccrual(s, U('U-MORGAN'), { projectId: pid(), period: '2026-12', lines: [{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5000 }] }))).toBe('already_posted');
  });
});

describe('voiding and the register', () => {
  it('voiding posts reversing entries on the same two dates and leaves every month at zero', () => {
    const before = gl('1510', '2026-12-31'), w = approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id }), n = s.journal.length;
    expect(code(() => voidAccrual(s, U('U-MORGAN'), { worksheetId: w.id, reason: 'x' }))).toBe('forbidden_role');
    expect(code(() => voidAccrual(s, U('U-RILEY'), { worksheetId: w.id, reason: ' ' }))).toBe('reason_required');
    voidAccrual(s, U('U-RILEY'), { worksheetId: w.id, reason: 'Tilt-up percent was overstated' });
    expect(s.journal.length).toBe(n + 2); expect(w).toMatchObject({ status: 'voided', voidReason: 'Tilt-up percent was overstated' });
    expect(s.journal.slice(-2).map((j) => j.date)).toEqual(['2026-12-31', '2027-01-01']);
    expect(gl('1510', '2026-12-31')).toBe(before); expect(gl('1510', '2027-01-01')).toBe(before);
    expect(s.journal.find((j) => j.id === w.jeId)!.lines.length).toBe(6);                                           // the original entry is untouched
    zero();
    // a new worksheet can now be prepared for the month; the voided one stays on file
    saveAccrual(s, U('U-MORGAN'), { projectId: pid(), period: '2026-12', lines: [{ contractId: gcId(), costCodeId: 'CC-04-300', pctBps: 5500 }] });
    expect(worksheetView(s, pid(), '2026-12')).toMatchObject({ worksheet: { status: 'draft' }, voided: [{ id: w.id }] });
  });
  it('the register ties to the ledger on every date', () => {
    const all = s.entities.map((e) => e.id);
    expect(accrualRegister(s, all, '2026-12-31')).toMatchObject({ outstanding: 0, ledger: 0, difference: 0 });
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    expect(accrualRegister(s, all, '2026-12-30')).toMatchObject({ outstanding: 0, ledger: 0 });
    expect(accrualRegister(s, all, '2026-12-31')).toMatchObject({ outstanding: usd(929350), ledger: usd(929350), difference: 0 });
    expect(accrualRegister(s, all, '2027-01-01')).toMatchObject({ outstanding: 0, ledger: 0, difference: 0 });
    voidAccrual(s, U('U-RILEY'), { worksheetId: dec().id, reason: 'redo' });
    expect(accrualRegister(s, all, '2026-12-31')).toMatchObject({ outstanding: 0, ledger: 0, difference: 0 });
  });
  it('lists projects with unbilled contract value and no worksheet for the month, and flags billing posted after an accrual', () => {
    const all = s.entities.map((e) => e.id);
    expect(accrualRegister(s, all, '2026-11-30', '2026-11').missing.map((m) => m.project.id)).toContain(pid());
    expect(accrualRegister(s, all, '2026-12-31', '2026-12').missing.map((m) => m.project.id)).not.toContain(pid());
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    const b = s.bills.find((x) => !x.jeId && x.invoiceDate <= '2026-12-31' && x.lines.some((l) => l.contractId === gcId() && l.costCodeId === 'CC-04-200'))!;
    for (const who of ['U-RILEY', 'U-MORGAN', 'U-JORDAN']) { try { approveBill(s, U(who), b.id); } catch { /* not that person's turn */ } }
    expect(accrualRegister(s, all, '2026-12-31').rows.find((r) => r.worksheet.id === dec().id)!.billedSince).toBeGreaterThan(0);
  });
});

describe('suggestions, true-up and the close checklist', () => {
  const postBill = (cc: string) => { const b = s.bills.find((x) => !x.jeId && x.invoiceDate <= '2026-12-31' && x.lines.some((l) => l.contractId === gcId() && l.costCodeId === cc))!;
    for (const who of ['U-RILEY', 'U-MORGAN', 'U-JORDAN']) { try { approveBill(s, U(who), b.id); } catch { /* not that person's turn */ } } expect(s.bills.find((x) => x.id === b.id)!.jeId).toBeTruthy(); return b; };
  it('suggests work in place from invoices in approval, with reasons, and changes nothing', () => {
    const before = JSON.stringify(s), g = suggestAccruals(s, pid(), '2026-12', '2026-12');
    expect(JSON.stringify(s)).toBe(before);
    const by = (cc: string) => g.lines.find((l) => l.costCodeId === cc);
    expect(by('CC-04-300')).toMatchObject({ earned: usd(1130000), accrual: usd(610000) }); expect(by('CC-04-300')!.reasons[0]).toMatch(/\$610,000\.00 of invoices .* not yet approved/);
    expect(by('CC-04-200')).toMatchObject({ earned: usd(820000), accrual: usd(180000) }); expect(by('CC-03-100')).toMatchObject({ earned: usd(1190000), accrual: usd(60000) });
    expect(by('CC-03-300')).toBeUndefined(); expect(g.notes.join(' ')).toMatch(/03-300 .* more than the contract line of \$370,000\.00/);      // capped, and said so
    expect(by('CC-05-100')).toBeUndefined();                                                                                              // no signal, no suggestion
    for (const l of g.lines) { expect(l.accrual).toBe(l.earned - billedThrough(s, l.contractId, l.costCodeId, '2026-12-31')); expect(l.reasons.length).toBeGreaterThan(0); }
    // a suggestion is accepted by the worksheet exactly as given
    expect(code(() => saveAccrual(s, U('U-MORGAN'), { projectId: pid(), period: '2026-11', lines: suggestAccruals(s, pid(), '2026-12', '2026-12').lines.slice(0, 1).map((l) => ({ contractId: l.contractId, costCodeId: l.costCodeId, earned: l.earned })) }))).toBe('no error');
  });
  it('uses a saved monthly forecast and an earlier accrual as further signals', () => {
    saveSpread(s, U('U-MORGAN'), { projectId: pid(), costCodeId: 'CC-05-100', mode: 'even', startPeriod: '2026-12', endPeriod: '2027-02' }, '2026-12');
    const roof = suggestAccruals(s, pid(), '2026-12', '2026-12').lines.find((l) => l.costCodeId === 'CC-05-100')!;
    expect(roof).toMatchObject({ earned: usd(240000), accrual: usd(240000) }); expect(roof.reasons[0]).toMatch(/saved monthly forecast expects \$240,000\.00/);
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    const jan = suggestAccruals(s, pid(), '2027-01', '2026-12').lines.find((l) => l.costCodeId === 'CC-02-100')!;
    expect(jan).toMatchObject({ earned: usd(236000) }); expect(jan.reasons.join(' ')).toMatch(/2026-12 accrual had \$236,000\.00 of work in place/);
  });
  it('true-up compares each accrued line with the billing that followed', () => {
    const all = s.entities.map((e) => e.id);
    expect(accrualTrueUp(s, all)).toEqual([]);                                             // nothing posted yet
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id });
    let t = accrualTrueUp(s, all)[0];
    expect(t).toMatchObject({ accrued: usd(929350), billed: 0, difference: usd(929350), through: '2027-01-31' }); expect(t.lines.every((l) => l.result === 'not_billed')).toBe(true);
    postBill('CC-04-200');                                                                // the $180,000 steel pay application, dated in December, posted after the accrual
    t = accrualTrueUp(s, all)[0]; const steel = t.lines.find((l) => l.costCode.id === 'CC-04-200')!;
    expect(steel).toMatchObject({ accrued: usd(204800), billedLate: usd(180000), billedAfter: 0, difference: usd(24800), result: 'billed_less' });
    expect(t.billed).toBe(t.lines.reduce((a, l) => a + l.billedLate + l.billedAfter, 0)); expect(t.difference).toBe(t.accrued - t.billed);
    for (const l of t.lines) expect(l.difference).toBe(l.accrued - l.billedLate - l.billedAfter);
  });
  it('the close checklist shows where each project stands and never blocks', () => {
    const all = s.entities.map((e) => e.id), row = (per: string) => accrualChecklist(s, all, per).find((r) => r.project.id === pid())!;
    expect(row('2026-12')).toMatchObject({ status: 'submitted', total: usd(929350) }); expect(row('2026-11')).toMatchObject({ status: 'missing', total: 0 });
    expect(row('2026-01')).toMatchObject({ status: 'not_needed' });                             // before any contract was signed
    approveAccrual(s, U('U-RILEY'), { worksheetId: dec().id }); expect(row('2026-12')).toMatchObject({ status: 'posted', billedSince: false });
    postBill('CC-04-200'); expect(row('2026-12')).toMatchObject({ status: 'posted', billedSince: true });
    expect(code(() => closePeriod(s, U('U-RILEY'), 'E-PAYSON', '2026-11'))).toBe('no error');   // November has no accrual; closing is still allowed
  });
});

describe('accruals through the server and database', () => {
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  const AUTH = { morgan: '00000000-0000-4000-8000-0000000000b1', riley: '00000000-0000-4000-8000-0000000000b2' };
  let pg: PGlite, db: Db, ORG: string;
  const run = (who: string, name: string, input: unknown) => executeCommand(db, { authUserId: who === 'U-RILEY' ? AUTH.riley : AUTH.morgan }, name, input);
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    ORG = await loadDemoOrganization(db);
    await linkAuthUser(db, ORG, 'U-MORGAN', AUTH.morgan); await linkAuthUser(db, ORG, 'U-RILEY', AUTH.riley);
  }, 300000);
  it('the seeded worksheet loads, is approved and posted, then voided, and reads back the same', async () => {
    let st = await readState(db, ORG); const w0 = dec(st);
    expect(w0).toMatchObject({ status: 'submitted', total: usd(929350) }); expect(w0.lines.length).toBe(5);
    expect((await run('U-MORGAN', 'accrual.approve', { worksheetId: w0.id })).ok).toBe(false);
    const r = await run('U-RILEY', 'accrual.approve', { worksheetId: w0.id }); expect(r.ok).toBe(true);
    st = await readState(db, ORG); const w = st.accrualWorksheets.find((x) => x.id === w0.id)!;
    expect(w).toMatchObject({ status: 'posted', approvedBy: 'U-RILEY' });
    expect(st.journal.find((j) => j.id === w.jeId)).toMatchObject({ date: '2026-12-31', source: { type: 'accrual', id: w.id }, reversedById: w.reversalJeId });
    const posted = await pg.query<{ n: number }>(`select count(*)::int n from journal_entries where org_id = $1 and id = any($2) and status = 'posted'`, [ORG, [w.jeId, w.reversalJeId]]); expect(posted.rows[0].n).toBe(2);
    // the database refuses to change a posted worksheet or its lines, and refuses a preparer approving
    await expect(pg.query(`update accrual_worksheets set total = total + 1 where org_id = $1 and id = $2`, [ORG, w.id])).rejects.toThrow(/can only be voided|cannot be changed/);
    await expect(pg.query(`update accrual_lines set amount = amount + 1, earned = earned + 1 where org_id = $1 and worksheet_id = $2 and position = 0`, [ORG, w.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from accrual_worksheets where org_id = $1 and id = $2`, [ORG, w.id])).rejects.toThrow(/cannot be deleted/);
    expect((await run('U-RILEY', 'accrual.void', { worksheetId: w.id, reason: 'Redo with the steel pay application' })).ok).toBe(true);
    st = await readState(db, ORG);
    expect(st.accrualWorksheets.find((x) => x.id === w.id)).toMatchObject({ status: 'voided', voidReason: 'Redo with the steel pay application' });
    expect(accrualRegister(st, st.entities.map((e) => e.id), '2026-12-31')).toMatchObject({ outstanding: 0, ledger: 0, difference: 0 });
  });
  it('a new worksheet is saved, changed and submitted as commands, and the database keeps earned less billed', async () => {
    const st0 = await readState(db, ORG), p = pid(st0), g = gcId(st0);
    expect((await run('U-MORGAN', 'accrual.save', { projectId: p, period: '2026-11', lines: [{ contractId: g, costCodeId: 'CC-04-200', pctBps: 7000 }] })).ok).toBe(true);
    expect((await run('U-MORGAN', 'accrual.save', { projectId: p, period: '2026-11', lines: [{ contractId: g, costCodeId: 'CC-04-200', pctBps: 7500 }, { costCodeId: 'CC-08-200', amount: usd(900), description: 'November counsel' }] })).ok).toBe(true);
    let st = await readState(db, ORG); const w = st.accrualWorksheets.find((x) => x.period === '2026-11')!;
    expect(w).toMatchObject({ status: 'draft', total: usd(80900) }); expect(w.lines.map((l) => l.amount)).toEqual([usd(80000), usd(900)]);
    expect((await run('U-MORGAN', 'accrual.save', { projectId: p, period: '2026-11', lines: [{ contractId: g, costCodeId: 'CC-04-200', pctBps: 7500 }], extra: 1 })).ok).toBe(false);
    await expect(pg.query(`update accrual_lines set amount = amount + 1 where org_id = $1 and worksheet_id = $2 and position = 0`, [ORG, w.id])).rejects.toThrow();
    await expect(pg.query(`insert into accrual_worksheets (org_id, id, project_id, entity_id, period, status, total, prepared_by, prepared_at) values ($1, 'ACW-X', $2, 'E-PAYSON', '2026-11', 'draft', 0, 'U-MORGAN', now())`, [ORG, p])).rejects.toThrow(/accrual_worksheets_one_live/);
    expect((await run('U-MORGAN', 'accrual.submit', { worksheetId: w.id })).ok).toBe(true);
    expect((await run('U-RILEY', 'accrual.return', { worksheetId: w.id, reason: 'Check steel percent' })).ok).toBe(true);
    st = await readState(db, ORG); expect(st.accrualWorksheets.find((x) => x.id === w.id)).toMatchObject({ status: 'draft', returnNote: 'Check steel percent' });
    expect(st.accrualWorksheets.find((x) => x.id === w.id)!.submittedBy).toBeUndefined();
  });
});
