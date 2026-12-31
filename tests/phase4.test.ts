// Phase 4, part A: investors and commitments, capital calls and receipts, distributions, capital accounts, tie-outs.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cashFlow } from '../src/domain/cashflow';
import { user } from '../src/domain/core';
import { capitalAccounts, createCapitalCall, createInvestor, decideDistribution, entityStakes, equityTieOut, issueCapitalCall, payDistribution, proRataCall, proposeDistribution, receiveCapital, setCommitment, unrestrictedCash, voidCapitalCall, voidDistribution } from '../src/domain/equity';
import { accountBalance, incomeStatement, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState(), DEP = 'E-DEP';
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const inv = (n: string, st: State = s) => st.investors.find((i) => i.name.startsWith(n))!.id;
const gl = (e: string, n: string) => accountBalance(s, s.accounts.find((a) => a.entityId === e && a.number === n)!.id);
const call1 = (st: State = s) => st.capitalCalls.find((c) => c.entityId === DEP && c.number === 1)!;
const dist1 = (st: State = s) => st.distributions.find((d) => d.entityId === DEP && d.number === 1)!;
const zero = () => { for (const c of controlChecks(s, s.entities.map((e) => e.id))) expect(c.difference, c.label).toBe(0); const tb = trialBalance(s, s.entities.map((e) => e.id)); expect(tb.balanced).toBe(true);
  for (const t of equityTieOut(s, s.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0); };

describe('investors and commitments', () => {
  it('the demo assigns all of the vehicle\'s capital to its investors and posts nothing', () => {
    const st = entityStakes(s, DEP);
    expect(st).toMatchObject({ committed: usd(8000000), contributed: usd(5135000), unfunded: usd(2865000), ownershipBps: 10000, unassignedCapital: 0 });
    expect(st.contributed).toBe(gl(DEP, '3000')); expect(st.rows.map((r) => r.calledOpen)).toEqual([usd(250000), usd(150000), usd(100000)]);
    expect(base.journal.some((j) => j.source.type === 'capital_receipt' || j.source.type === 'distribution')).toBe(false); zero();
  });
  it('ownership cannot pass 100%, a commitment cannot drop below what is funded or called, and assigned capital cannot exceed the ledger', () => {
    const r = U('U-RILEY'), n = createInvestor(s, r, { name: 'New LP (fictional)', kind: 'fund' }).id, set = (o: Partial<Parameters<typeof setCommitment>[2]>) => code(() => setCommitment(s, r, { entityId: DEP, investorId: n, committed: usd(100000), ownershipBps: 0, date: '2026-12-30', ...o }));
    expect(set({ ownershipBps: 1 })).toBe('over_100'); expect(set({ openingContributed: 1 })).toBe('over_ledger'); expect(set({})).toBe('no error');
    expect(code(() => setCommitment(s, r, { entityId: DEP, investorId: inv('Aspen'), committed: usd(2800000), ownershipBps: 5000, date: '2026-12-30', openingContributed: usd(2567500) }))).toBe('below_funded');   // 2,567,500 in plus 250,000 called
    expect(code(() => createInvestor(s, r, { name: 'new lp (FICTIONAL)', kind: 'fund' }))).toBe('duplicate_investor'); expect(code(() => createInvestor(s, U('U-AVERY'), { name: 'X', kind: 'fund' }))).toBe('forbidden_role');
    expect(code(() => setCommitment(s, U('U-TAYLOR'), { entityId: DEP, investorId: n, committed: 1, ownershipBps: 0, date: '2026-12-30' }))).toBe('forbidden_entity');
  });
});

describe('capital calls', () => {
  it('splits by unfunded commitment, cannot exceed it, and is issued by an executive who did not prepare it', () => {
    expect(proRataCall(s, DEP, usd(473000)).map((l) => l.amount).reduce((a, x) => a + x, 0)).toBe(usd(473000));
    expect(call1()).toMatchObject({ status: 'issued', total: usd(500000) }); expect(call1().lines.map((l) => l.amount)).toEqual([usd(250000), usd(150000), usd(100000)]);
    const r = U('U-RILEY'), mk = (total: number, lines?: { investorId: string; amount: number }[]) => code(() => createCapitalCall(s, r, { entityId: DEP, date: '2026-12-30', dueDate: '2027-01-15', purpose: 'x', total, lines }));
    expect(mk(usd(2365001))).toBe('over_commitment'); expect(mk(usd(2365000))).toBe('no error'); voidCapitalCall(s, r, { callId: s.capitalCalls[s.capitalCalls.length - 1].id, reason: 'test' });                                         // 2,865,000 unfunded less 500,000 already called
    expect(mk(usd(100), [{ investorId: inv('Aspen'), amount: usd(50) }])).toBe('lines_total'); expect(mk(usd(1182501), [{ investorId: inv('Aspen'), amount: usd(1182501) }])).toBe('over_commitment');
    const c = createCapitalCall(s, U('U-JORDAN'), { entityId: DEP, date: '2026-12-30', dueDate: '2027-01-15', purpose: 'Second call', total: usd(200000) });
    expect(c).toMatchObject({ status: 'draft', number: 3 }); expect(code(() => issueCapitalCall(s, U('U-JORDAN'), { callId: c.id }))).toBe('self_approval'); expect(code(() => issueCapitalCall(s, r, { callId: c.id }))).toBe('forbidden_role');
    expect(code(() => receiveCapital(s, U('U-AVERY'), { callId: c.id, investorId: inv('Aspen'), amount: 100, date: '2026-12-30', bankAccountId: 'BANK-DEP', reference: '' }))).toBe('not_issued');
    voidCapitalCall(s, r, { callId: c.id, reason: 'Not needed' }); expect(c.status).toBe('void'); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
  });
  it('a receipt posts cash and contributed capital, reduces what is unfunded, and closes the call when everything is in', () => {
    const a = U('U-AVERY'), cash = gl(DEP, '1000'), cap = gl(DEP, '3000'), rec = (who: string, amount: number, over: object = {}) => receiveCapital(s, a, { callId: call1().id, investorId: inv(who), amount, date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: 'wire', ...over });
    const r1 = rec('Aspen', usd(100000)), je = s.journal.find((j) => j.id === r1.jeId)!;
    expect(je).toMatchObject({ entityId: DEP, date: '2026-12-29', source: { type: 'capital_receipt', id: r1.id } }); expect(je.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit])).toEqual([['1000', usd(100000), 0], ['3000', 0, usd(100000)]]);
    expect(gl(DEP, '1000')).toBe(cash + usd(100000)); expect(gl(DEP, '3000')).toBe(cap + usd(100000)); expect(call1().status).toBe('issued');
    expect(code(() => rec('Aspen', usd(150001)))).toBe('over_call'); expect(code(() => rec('Aspen', 100, { bankAccountId: 'BANK-DEV' }))).toBe('commingling');
    expect(code(() => voidCapitalCall(s, U('U-RILEY'), { callId: call1().id, reason: 'x' }))).toBe('has_receipts');
    rec('Aspen', usd(150000)); rec('Harmon', usd(150000)); rec('Sponsor', usd(100000));
    expect(call1().status).toBe('closed'); expect(entityStakes(s, DEP)).toMatchObject({ contributed: usd(5635000), unfunded: usd(2365000), unassignedCapital: 0 });
    expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').check).toBe(0); expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').financing.find((l) => l.label === 'Capital contributed')!.amount).toBe(usd(500000)); zero();
    expect(code(() => rec('Aspen', 100))).toBe('not_issued');
  });
});

describe('distributions', () => {
  it('is split by ownership, needs an executive who did not propose it, and posts only when paid', () => {
    const d = dist1(); expect(d).toMatchObject({ status: 'proposed', total: usd(120000) }); expect(d.lines.map((l) => l.amount)).toEqual([usd(60000), usd(36000), usd(24000)]);
    expect(code(() => payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' }))).toBe('not_approved');
    expect(code(() => decideDistribution(s, U('U-RILEY'), { distributionId: d.id, approve: true }))).toBe('forbidden_role');
    const own = proposeDistribution(s, U('U-JORDAN'), { entityId: DEP, date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'x' }); expect(code(() => decideDistribution(s, U('U-JORDAN'), { distributionId: own.id, approve: true }))).toBe('self_approval');
    decideDistribution(s, U('U-JORDAN'), { distributionId: d.id, approve: true }); expect(JSON.stringify(s.journal)).toBe(JSON.stringify(base.journal));
    const cash = gl(DEP, '1000'); payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const je = s.journal.find((j) => j.id === d.jeId)!; expect(je.source).toEqual({ type: 'distribution', id: d.id });
    expect(je.lines.map((l) => [l.accountId.split(':')[1], l.debit, l.credit])).toEqual([['3100', usd(60000), 0], ['3100', usd(36000), 0], ['3100', usd(24000), 0], ['1000', 0, usd(120000)]]);
    expect(gl(DEP, '1000')).toBe(cash - usd(120000)); expect(d).toMatchObject({ status: 'paid', simulated: true });
    expect(cashFlow(s, [DEP], '2026-12-01', '2026-12-31').check).toBe(0); zero();
    expect(incomeStatement(s, [DEP], undefined, undefined).netIncome).toBe(incomeStatement(base, [DEP], undefined, undefined).netIncome);          // a distribution is not an expense
  });
  it('is refused when the bank account does not hold the cash, when ownership is not 100%, and for a return of more capital than was put in', () => {
    const r = U('U-RILEY'), j = U('U-JORDAN'), big = proposeDistribution(s, r, { entityId: DEP, date: '2026-12-30', kind: 'profit', total: unrestrictedCash(s, DEP) + 1, memo: 'Too much' });
    decideDistribution(s, j, { distributionId: big.id, approve: true }); expect(code(() => payDistribution(s, r, { distributionId: big.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' }))).toBe('insufficient_cash');
    expect(code(() => payDistribution(s, r, { distributionId: big.id, date: '2026-12-30', bankAccountId: 'BANK-DEV' }))).toBe('commingling');
    expect(code(() => proposeDistribution(s, r, { entityId: 'E-GENEVA', date: '2026-12-30', kind: 'profit', total: usd(1000), memo: 'x' }))).toBe('ownership_incomplete');   // Geneva's owners are entities, not investors on record
    expect(code(() => proposeDistribution(s, r, { entityId: DEP, date: '2026-12-30', kind: 'return_of_capital', total: usd(5135001), memo: 'x' }))).toBe('over_capital');
    expect(code(() => decideDistribution(s, j, { distributionId: dist1().id, approve: false }))).toBe('reason_required');
    decideDistribution(s, j, { distributionId: dist1().id, approve: false, note: 'Hold cash for Valley Grove' }); expect(dist1()).toMatchObject({ status: 'rejected', decisionNote: 'Hold cash for Valley Grove' });
  });
  it('voiding a paid distribution posts the opposite entry and leaves the original alone', () => {
    const d = dist1(), cash = gl(DEP, '1000'); decideDistribution(s, U('U-JORDAN'), { distributionId: d.id, approve: true }); payDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const n = s.journal.length; voidDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-31', reason: 'Paid in error' });
    expect(s.journal.length).toBe(n + 1); expect(d).toMatchObject({ status: 'void', voidReason: 'Paid in error' }); expect(gl(DEP, '1000')).toBe(cash); expect(gl(DEP, '3100')).toBe(0); zero();
    expect(code(() => voidDistribution(s, U('U-RILEY'), { distributionId: d.id, date: '2026-12-31', reason: 'again' }))).toBe('not_open');
  });
});

describe('capital accounts', () => {
  it('opening plus contributions less distributions plus the share of income, per investor', () => {
    receiveCapital(s, U('U-AVERY'), { callId: call1().id, investorId: inv('Aspen'), amount: usd(250000), date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: '' });
    decideDistribution(s, U('U-JORDAN'), { distributionId: dist1().id, approve: true }); payDistribution(s, U('U-RILEY'), { distributionId: dist1().id, date: '2026-12-30', bankAccountId: 'BANK-DEP' });
    const acc = capitalAccounts(s, DEP), aspen = acc.find((a) => a.investor.name.startsWith('Aspen'))!, income = incomeStatement(s, [DEP], undefined, undefined).netIncome;
    expect(aspen).toMatchObject({ opening: usd(2567500), contributions: usd(250000), distributions: usd(60000), shareOfIncome: Math.round(income * 0.5), unfunded: usd(4000000 - 2567500 - 250000) });
    for (const a of acc) expect(a.ending).toBe(a.opening + a.contributions - a.distributions + a.shareOfIncome);
    expect(aspen.activity.map((x) => x.amount)).toEqual([usd(250000), -usd(60000)]);
    // together the capital accounts are the entity's equity: contributed capital, less distributions, plus earnings
    expect(acc.reduce((x, a) => x + a.ending, 0)).toBe(gl(DEP, '3000') + gl(DEP, '3100') + income);
    expect(capitalAccounts(s, DEP, '2026-12-28').find((a) => a.investor.name.startsWith('Aspen'))!).toMatchObject({ contributions: 0, distributions: 0 });
  });
});

describe('investor equity through the server and database', () => {
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  const AUTH = { avery: '00000000-0000-4000-8000-0000000000d1', riley: '00000000-0000-4000-8000-0000000000d2', jordan: '00000000-0000-4000-8000-0000000000d3' };
  let pg: PGlite, db: Db, ORG: string;
  const run = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql']) await pg.exec(sqlFile(f));
    ORG = await loadDemoOrganization(db);
    await linkAuthUser(db, ORG, 'U-AVERY', AUTH.avery); await linkAuthUser(db, ORG, 'U-RILEY', AUTH.riley); await linkAuthUser(db, ORG, 'U-JORDAN', AUTH.jordan);
  }, 300000);
  it('a call is received in full and a distribution approved and paid, as commands, and reads back the same', async () => {
    let st = await readState(db, ORG); const c = call1(st), d = dist1(st);
    expect(st.investors.length).toBe(3); expect(entityStakes(st, DEP)).toMatchObject({ committed: usd(8000000), unassignedCapital: 0 });
    expect((await run('avery', 'capitalCall.receive', { callId: c.id, investorId: inv('Aspen', st), amount: usd(250001), date: '2026-12-29', bankAccountId: 'BANK-DEP' })).ok).toBe(false);
    for (const [who, amt] of [['Aspen', 250000], ['Harmon', 150000], ['Sponsor', 100000]] as const) expect((await run('avery', 'capitalCall.receive', { callId: c.id, investorId: inv(who, st), amount: usd(amt), date: '2026-12-29', bankAccountId: 'BANK-DEP', reference: 'wire' })).ok).toBe(true);
    expect((await run('riley', 'distribution.decide', { distributionId: d.id, approve: true })).ok).toBe(false);
    expect((await run('jordan', 'distribution.decide', { distributionId: d.id, approve: true })).ok).toBe(true);
    expect((await run('riley', 'distribution.pay', { distributionId: d.id, date: '2026-12-30', bankAccountId: 'BANK-DEP' })).ok).toBe(true);
    st = await readState(db, ORG);
    expect(call1(st)).toMatchObject({ status: 'closed' }); expect(call1(st).lines.map((l) => l.received)).toEqual([usd(250000), usd(150000), usd(100000)]); expect(st.capitalReceipts.length).toBe(3);
    expect(dist1(st)).toMatchObject({ status: 'paid', payDate: '2026-12-30' });
    for (const t of equityTieOut(st, st.entities.map((e) => e.id))) expect(t.difference, t.label).toBe(0);
    expect(capitalAccounts(st, DEP).reduce((a, x) => a + x.contributions, 0)).toBe(usd(500000));
  });
  it('the database refuses changes that the engine would never make', async () => {
    const st = await readState(db, ORG), c = call1(st), d = dist1(st);
    await expect(pg.query(`update capital_receipts set amount = amount + 1 where org_id = $1`, [ORG])).rejects.toThrow(/cannot be changed or deleted/);
    await expect(pg.query(`update capital_call_lines set received = received - 1 where org_id = $1 and call_id = $2 and position = 0`, [ORG, c.id])).rejects.toThrow();
    await expect(pg.query(`update distributions set total = total + 1 where org_id = $1 and id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from distributions where org_id = $1 and id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update distribution_lines set amount = amount + 1 where org_id = $1 and distribution_id = $2`, [ORG, d.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update equity_commitments set ownership_bps = 9000 where org_id = $1 and investor_id = $2`, [ORG, inv('Aspen', st)])).rejects.toThrow(/more than 100/);
    await expect(pg.query(`update capital_calls set issued_by = created_by where org_id = $1 and id = $2`, [ORG, c.id])).rejects.toThrow();
  });
});
