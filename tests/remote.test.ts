// Database mode, end to end without Supabase: the browser-side store (RemoteAppStore) is driven through a Backend that
// reads app_snapshot() as the `authenticated` role under row-level security and sends commands to executeCommand —
// the same two calls src/data/supabase.ts makes over the network. Also checks demo mode goes through the same commands.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands';
import { LocalAppStore, RemoteAppStore, type Backend } from '../src/data/appStore';
import { balanceSheet, trialBalance } from '../src/domain/ledger';
import { controlChecks, kpis } from '../src/domain/metrics';
import { budgetReport } from '../src/domain/projects';
import { MemoryAdapter } from '../src/domain/store';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
const AUTH = { riley: '00000000-0000-4000-8000-000000000003', taylor: '00000000-0000-4000-8000-000000000005', jordan: '00000000-0000-4000-8000-000000000004', stranger: '00000000-0000-4000-8000-000000000099' };
let pg: PGlite, db: Db, org: string;

function backendFor(who: keyof typeof AUTH): Backend {
  return {
    snapshot: () => pg.transaction(async (tx) => {
      await tx.query('set local role authenticated');
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]);
      return (await tx.query<{ s: never }>('select app_snapshot() as s')).rows[0].s;
    }),
    command: (name, input) => executeCommand(db, { authUserId: AUTH[who] }, name, JSON.parse(JSON.stringify(input))), // JSON round trip = what the network does
  };
}
async function storeFor(who: keyof typeof AUTH) { const s = new RemoteAppStore(backendFor(who)); await s.refresh(); return s; }

beforeAll(async () => {
  pg = new PGlite();
  db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (s, p) => tx.query(s, p as unknown[]) as never })) as never };
  await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
  await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
  await pg.exec(sqlFile('0003_row_level_security.sql')); await pg.exec(sqlFile('0004_snapshot.sql')); await pg.exec(sqlFile('0005_phase2_draws_retainage_waivers.sql')); await pg.exec(sqlFile('0006_forecast_overrides.sql')); await pg.exec(sqlFile('0007_phase3_interest_fixed_assets.sql')); await pg.exec(sqlFile('0008_phase3_close_recurring.sql')); await pg.exec(sqlFile('0009_ap_corrections_compliance.sql')); await pg.exec(sqlFile('0010_commitment_control.sql')); await pg.exec(sqlFile('0011_buyout_sov_override.sql')); await pg.exec(sqlFile('0012_cash_forecast.sql')); await pg.exec(sqlFile('0013_month_end_accruals.sql')); await pg.exec(sqlFile('0014_gap_closure.sql')); await pg.exec(sqlFile('0015_allocations_stored.sql')); await pg.exec(sqlFile('0016_phase4_investor_equity.sql')); await pg.exec(sqlFile('0017_phase4_debt.sql')); await pg.exec(sqlFile('0018_phase4_leases_cam.sql')); await pg.exec(sqlFile('0019_phase4_waterfall.sql')); await pg.exec(sqlFile('0020_phase4_operating_budgets.sql')); await pg.exec(sqlFile('0021_phase4_portfolio_cash.sql')); await pg.exec(sqlFile('0022_phase4_entity_transfers.sql')); await pg.exec(sqlFile('0023_phase4_saved_reports.sql'));
  org = await loadDemoOrganization(db);
  await linkAuthUser(db, org, 'U-RILEY', AUTH.riley); await linkAuthUser(db, org, 'U-TAYLOR', AUTH.taylor); await linkAuthUser(db, org, 'U-JORDAN', AUTH.jordan);
}, 300000);

describe('database mode in the browser', () => {
  it('a user with full access gets exactly the state the server holds', async () => {
    const store = await storeFor('riley'), mine = store.getState(), server = await readState(db, org);
    expect(mine.currentUserId).toBe('U-RILEY');
    for (const k of ['entities', 'accounts', 'journal', 'bills', 'payments', 'arInvoices', 'receipts', 'bankTxns', 'contracts', 'changeOrders', 'budgetLines', 'vendors', 'audit', 'approvalTiers', 'closedThrough', 'seq', 'draws', 'lienWaivers', 'retainageReleases'] as const)
      expect(mine[k], k).toEqual(server[k]);
    const ids = mine.entities.map((e) => e.id);
    expect(balanceSheet(mine, ids, '2026-12-31').difference).toBe(0);
    for (const c of controlChecks(mine, ids)) expect(c.difference, c.label).toBe(0);
  });
  it('a restricted user receives only their entities, and every screen calculation still works on that subset', async () => {
    const s = (await storeFor('taylor')).getState(), ids = s.entities.map((e) => e.id);
    expect(ids.sort()).toEqual(['E-FREEDOM', 'E-GENEVA', 'E-MGMT']);
    expect(new Set(s.journal.map((j) => j.entityId))).toEqual(new Set(ids));
    expect(s.projects).toEqual([]); expect(s.contracts).toEqual([]); expect(s.bills.every((b) => ids.includes(b.entityId))).toBe(true);
    expect(s.users.length).toBe(6);                                   // colleagues' names are visible…
    expect(JSON.stringify(s)).not.toContain('auth_user_id');          // …their sign-in ids are not
    expect(JSON.stringify(s)).not.toContain(AUTH.riley);
    for (const id of ids) expect(trialBalance(s, [id]).balanced).toBe(true);
    expect(kpis(s, ids, '2026-12-30').find((k) => k.key === 'projects')!.value).toBe(0);
    for (const c of controlChecks(s, ids)) expect(c.difference, c.label).toBe(0);
  });
  it('commands go to the server and the store reloads; refusals leave it untouched', async () => {
    const store = await storeFor('taylor'); let notified = 0; store.subscribe(() => notified++);
    const before = store.getState().journal.length;
    const lines = [{ accountNumber: '6600', debit: 2500 }, { accountNumber: '1000', credit: 2500 }];
    expect(await store.run('journal.postManual', { entityId: 'E-PAYSON', date: '2026-12-10', memo: 'not mine', lines })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    expect(store.getState().journal.length).toBe(before); expect(notified).toBe(0);
    const ok = await store.run('journal.postManual', { entityId: 'E-GENEVA', date: '2026-12-10', memo: 'Bank charge', lines });
    expect(ok.ok).toBe(true); expect(notified).toBe(1);
    expect(store.getState().journal.length).toBe(before + 1);
    expect(store.getState().journal.at(-1)).toMatchObject({ memo: 'Bank charge', postedBy: 'U-TAYLOR', entityId: 'E-GENEVA' });
  });
  it('one person\'s change is visible to another after they reload, within what each may see', async () => {
    const riley = await storeFor('riley'), jordan = await storeFor('jordan');
    const app5 = riley.getState().bills.find((b) => b.invoiceNumber === 'RB-PAYAPP-05')!;
    expect(app5.status).toBe('awaiting_approval');
    expect((await jordan.run('bill.approve', { billId: app5.id })).ok).toBe(true);
    expect(riley.getState().bills.find((b) => b.id === app5.id)!.status).toBe('awaiting_approval');   // not live-pushed (no realtime yet)
    await riley.refresh();
    expect(riley.getState().bills.find((b) => b.id === app5.id)!.status).toBe('approved');
    const tilt = budgetReport(riley.getState(), riley.getState().projects[0].id).rows.find((r) => r.costCode.code === '04-300')!;
    expect(tilt.actual).toBe(113000000);                                // 520,000 + 610,000 now incurred
  });
  it('someone who is not linked to an organization is stopped before the app opens', async () => {
    await expect(storeFor('stranger')).rejects.toThrow(/not linked/);
  });
  it('a network failure is reported, not thrown', async () => {
    const store = new RemoteAppStore({ ...backendFor('riley'), command: () => Promise.reject(new Error('offline')) }); await store.refresh();
    expect(await store.run('bill.approve', { billId: 'x' })).toMatchObject({ ok: false, code: 'network' });
  });
});

describe('demo mode uses the same commands', () => {
  it('runs the invoice workflow through named commands in the browser store', async () => {
    const store = new LocalAppStore(new MemoryAdapter());
    const gc = store.getState().contracts.find((c) => c.number === 'PF-GC-001')!;
    store.switchUser('U-AVERY');
    const made = await store.run('bill.create', { entityId: 'E-PAYSON', vendorId: gc.vendorId, invoiceNumber: 'RB-PAYAPP-06', invoiceDate: '2026-12-28', dueDate: '2027-01-27', description: 'Pay app 6', retainageBps: 500, submit: true, sourceText: undefined,
      lines: [{ accountNumber: '1510', amount: 41200000, description: 'Tilt-up', projectId: gc.projectId, costCodeId: 'CC-04-300', contractId: gc.id }] });
    if (!made.ok) throw new Error(made.message);
    const billId = (made.result as { id: string }).id;
    expect(await store.run('bill.approve', { billId })).toMatchObject({ ok: false, code: 'cannot_approve' });
    store.switchUser('U-JORDAN'); expect((await store.run('bill.approve', { billId })).ok).toBe(true);
    store.switchUser('U-RILEY'); expect((await store.run('bill.pay', { billId, amount: 39140000, date: '2026-12-29', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'A1', acknowledgeMissingWaiver: true })).ok).toBe(true);
    expect(store.getState().bills.find((b) => b.id === billId)!.status).toBe('paid');
    expect(await store.run('bills.deleteAll', {})).toMatchObject({ ok: false, code: 'unknown_command' });
    expect(await store.run('bill.approve', { billId, asUser: 'U-JORDAN' })).toMatchObject({ ok: false, code: 'bad_input' });
  });
  it('every command name the screens use exists in the command list', () => {
    const used = new Set<string>();
    for (const f of ['admin', 'assistant', 'banking', 'development', 'ledger', 'payables', 'phase2', 'receivables'])
      for (const m of readFileSync(new URL(`../src/ui/pages/${f}.tsx`, import.meta.url), 'utf8').matchAll(/\brun(?:<[^>]*>)?\('([a-zA-Z.]+)'/g)) used.add(m[1]);
    expect(used.size).toBeGreaterThan(40);
    for (const name of used) expect(Object.keys(COMMANDS), name).toContain(name);
  });
});
