// AP corrections and compliance, steps 1–3: payment voids, vendor credits and back-charges, compliance holds.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/commands';
import { apAging, complianceIssues, creditUnapplied, openBalance, payBill } from '../src/domain/ap';
import { applyCredit, approveCredit, clearedItem, complianceReport, createCredit, rejectCredit, resolveBankReview, setComplianceRule, updateVendorCompliance, voidPayment } from '../src/domain/apCorrections';
import { cashFlow } from '../src/domain/cashflow';
import { user } from '../src/domain/core';
import { accountBalance, roleBalance, trialBalance } from '../src/domain/ledger';
import { controlChecks } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport, contractSummary } from '../src/domain/projects';
import { retainagePosition } from '../src/domain/retainage';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const all = (st: State = s) => st.entities.map((e) => e.id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const bill = (n: string, st: State = s) => st.bills.find((b) => b.invoiceNumber === n)!;
const ASOF = '2026-12-30';
/** Every tie-out, the trial balance, and the cash flow check for each entity and the group. */
function holds(st: State = s) {
  for (const c of controlChecks(st, all(st))) expect(c.difference, c.label).toBe(0);
  expect(trialBalance(st, all(st)).balanced).toBe(true);
  for (const ids of [...all(st).map((id) => [id]), all(st)]) expect(cashFlow(st, ids, '2026-07-01', ASOF).check, ids.join('+')).toBe(0);
  expect(apAging(st, all(st), ASOF).reduce((a, k) => a + k.amount, 0)).toBe(roleBalance(st, all(st), ['ap']));   // aging, with unapplied credits as a negative, equals the ledger
}
const lastJe = () => s.journal[s.journal.length - 1];

describe('payment voids and reissues', () => {
  const payApp1 = () => s.payments.find((p) => p.billId === bill('RB-PAYAPP-01').id)!;
  it('the demo has a lost check that was voided and paid again, with every record kept', () => {
    const b = bill('FRU-F-202612'), ps = s.payments.filter((p) => p.billId === b.id);
    expect(ps.map((p) => [p.reference, !!p.voidedAt])).toEqual([[ps[0].reference, true], ['CHECK-REISSUE', false]]);
    expect(ps[0]).toMatchObject({ voidDate: '2026-12-28', voidedBy: 'U-RILEY', voidReason: 'Check lost in the mail; stop payment placed' });
    expect(b).toMatchObject({ status: 'paid', paid: b.total }); expect(openBalance(b)).toBe(0);
    expect(s.journal.find((j) => j.id === ps[0].jeId)!.reversedById).toBe(ps[0].voidJeId);
    holds();
  });
  it('reverses the payment entry exactly and reopens the bill', () => {
    const p = payApp1(), b = bill('RB-PAYAPP-01'), orig = s.journal.find((j) => j.id === p.jeId)!, n = s.journal.length;
    const cash0 = roleBalance(s, ['E-PAYSON'], ['cash']), ap0 = roleBalance(s, ['E-PAYSON'], ['ap']), paid0 = budgetReport(s, s.projects[0].id).totals.paid;
    expect(code(() => voidPayment(s, U('U-AVERY'), { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount', acknowledgeCleared: true }))).toBe('forbidden_role');
    expect(code(() => voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-20', reason: ' ', acknowledgeCleared: true }))).toBe('reason_required');
    expect(code(() => voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-08-01', reason: 'x', acknowledgeCleared: true }))).toBe('bad_date');
    expect(s.journal.length).toBe(n); expect(b.status).toBe('paid');
    voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount', acknowledgeCleared: true });
    const rev = lastJe(); expect(s.journal.length).toBe(n + 1);
    expect(rev).toMatchObject({ date: '2026-12-20', kind: 'reversing', reversesId: orig.id, source: { type: 'payment_void', id: p.id } });
    expect(rev.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual(orig.lines.map((l) => [l.accountId, l.credit, l.debit]));   // the exact mirror image
    expect(orig.lines.map((l) => [l.debit, l.credit])).toEqual([[p.amount, 0], [0, p.amount]]);                                         // the original is untouched
    expect(b).toMatchObject({ status: 'approved', paid: 0 }); expect(openBalance(b)).toBe(p.amount);
    expect(roleBalance(s, ['E-PAYSON'], ['cash'])).toBe(cash0 + p.amount); expect(roleBalance(s, ['E-PAYSON'], ['ap'])).toBe(ap0 + p.amount);
    expect(budgetReport(s, s.projects[0].id).totals.paid).toBe(paid0 - p.amount);
    holds();
  });
  it('a voided payment cannot be voided again; paying again is a new payment on the reopened bill', () => {
    const p = payApp1(), b = bill('RB-PAYAPP-01'), n = s.payments.length;
    voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount', acknowledgeCleared: true });
    const j = s.journal.length;
    expect(code(() => voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-21', reason: 'again', acknowledgeCleared: true }))).toBe('already_voided'); expect(s.journal.length).toBe(j);
    const again = payBill(s, U('U-RILEY'), { billId: b.id, amount: p.amount, date: '2026-12-22', method: 'ach', bankAccountId: p.bankAccountId, reference: 'ACH-REISSUE' });
    expect(s.payments.length).toBe(n + 1); expect(again.id).not.toBe(p.id); expect(b.status).toBe('paid'); expect(p.voidedAt).toBeTruthy();
    holds();
  });
  it('a payment the bank shows as cleared needs an extra acknowledgement, and its bank item is marked for review', () => {
    const p = payApp1(), item = clearedItem(s, p)!;
    expect(item.matchedLineId).toBeTruthy();
    expect(code(() => voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-20', reason: 'Duplicate' }))).toBe('cleared_payment'); expect(p.voidedAt).toBeUndefined();
    voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-20', reason: 'Duplicate', acknowledgeCleared: true });
    expect(p.voidedAfterClearing).toBe(true); expect(item.needsReview).toMatch(/voided on 2026-12-20.*bank shows it cleared/); expect(item.matchedLineId).toBeTruthy();
    expect(s.audit[s.audit.length - 1].detail).toMatch(/VOIDED AFTER THE BANK SHOWED IT CLEARED/);
    expect(code(() => resolveBankReview(s, U('U-AVERY'), { txnId: item.id, note: 'Refund received' }))).toBe('forbidden_role');
    resolveBankReview(s, U('U-RILEY'), { txnId: item.id, note: 'Refund received from vendor' }); expect(item.needsReview).toBeUndefined();
    // A payment that has not reached the bank needs no acknowledgement.
    const fresh = s.payments.find((x) => x.reference === 'CHECK-REISSUE')!; expect(clearedItem(s, fresh)).toBeUndefined();
    expect(voidPayment(s, U('U-RILEY'), { paymentId: fresh.id, date: '2026-12-30', reason: 'Wrong payee' }).voidedAfterClearing).toBeUndefined();
    holds();
  });
});

describe('vendor credits and back-charges', () => {
  const memo = () => s.vendorCredits.find((c) => c.number === 'SPI-CM-1187')!, back = () => s.vendorCredits.find((c) => c.number === 'BC-PF-001')!;
  const gc = () => s.contracts.find((c) => c.number === 'PF-GC-001')!;
  const credit = (amount: number, number = 'CM-TEST') => createCredit(s, U('U-AVERY'), { entityId: 'E-GENEVA', vendorId: bill('SPI-G-202612').vendorId, number, date: '2026-12-20', description: 'Test credit', kind: 'credit_memo', lines: [{ accountNumber: '6300', amount: usd(amount), description: 'Adjustment' }] });
  it('the demo credit memo is posted and applied against its bill', () => {
    const c = memo(), b = bill('SPI-G-202612'), je = s.journal.find((j) => j.id === c.jeId)!;
    expect(c).toMatchObject({ status: 'approved', total: usd(600), applied: usd(600), retainageReduced: 0 }); expect(creditUnapplied(c)).toBe(0);
    expect(je.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['E-GENEVA:2000', usd(600), 0], ['E-GENEVA:6300', 0, usd(600)]]);
    expect(b.credited).toBe(usd(600)); expect(openBalance(b)).toBe(usd(7400 - 600)); expect(accountBalance(s, 'E-GENEVA:6300')).toBe(usd(7400 * 6 - 600));
    holds();
  });
  it('uses the same approval tiers as bills, and the person who entered it cannot approve', () => {
    const small = credit(600), n = s.journal.length;
    expect(small.requiredRoles).toEqual(['accounting']);
    expect(code(() => approveCredit(s, U('U-AVERY'), { creditId: small.id }))).toBe('cannot_approve');     // separation of duties
    expect(code(() => applyCredit(s, U('U-RILEY'), { creditId: small.id, applications: [{ billId: bill('SPI-G-202612').id, amount: 100 }] }))).toBe('bad_status');
    expect(s.journal.length).toBe(n);
    approveCredit(s, U('U-RILEY'), { creditId: small.id }); expect(small.status).toBe('approved'); expect(s.journal.length).toBe(n + 1);
    const big = credit(30000, 'CM-BIG'); expect(big.requiredRoles).toEqual(['pm', 'controller']);
    approveCredit(s, U('U-MORGAN'), { creditId: big.id }); expect(big.status).toBe('awaiting_approval'); expect(big.jeId).toBeUndefined();
    expect(code(() => approveCredit(s, U('U-MORGAN'), { creditId: big.id }))).toBe('cannot_approve');
    expect(code(() => credit(5, 'cm test'))).toBe('duplicate_credit');
    expect(code(() => rejectCredit(s, U('U-RILEY'), { creditId: small.id, reason: 'no' }))).toBe('bad_status');   // posted credits are not rejected
    rejectCredit(s, U('U-RILEY'), { creditId: big.id, reason: 'Vendor withdrew it' }); expect(big.status).toBe('rejected'); holds();
  });
  it('an application cannot exceed the bill or the credit, and must be the same vendor and entity', () => {
    const c = credit(9000); approveCredit(s, U('U-MORGAN'), { creditId: c.id });                        // $9,000 is in the project-manager tier
    expect(c.status).toBe('approved'); expect(creditUnapplied(c)).toBe(usd(9000));
    const dec = bill('SPI-G-202612'), other = bill('SPI-F-202612'), wrongVendor = bill('GPL-G-202612');
    expect(openBalance(dec)).toBe(usd(6800));
    const apply = (apps: { billId: string; amount: number }[]) => code(() => applyCredit(s, U('U-RILEY'), { creditId: c.id, applications: apps }));
    expect(apply([{ billId: dec.id, amount: usd(6800) + 1 }])).toBe('exceeds_bill');
    expect(apply([{ billId: other.id, amount: 100 }])).toBe('vendor_mismatch');                             // same vendor, different entity
    expect(apply([{ billId: wrongVendor.id, amount: 100 }])).toBe('vendor_mismatch');
    expect(apply([{ billId: dec.id, amount: 100 }, { billId: dec.id, amount: 100 }])).toBe('duplicate_item');
    expect(code(() => applyCredit(s, U('U-MORGAN'), { creditId: c.id, applications: [{ billId: dec.id, amount: 100 }] }))).toBe('forbidden_role');
    expect(c.applied).toBe(0); expect(dec.credited).toBe(usd(600));                                        // nothing changed by the refusals
    expect(apply([{ billId: dec.id, amount: usd(6800) }])).toBe('no error');
    expect(dec).toMatchObject({ status: 'paid', credited: usd(7400) }); expect(openBalance(dec)).toBe(0); expect(creditUnapplied(c)).toBe(usd(2200));
    expect(code(() => payBill(s, U('U-RILEY'), { billId: dec.id, amount: 100, date: '2026-12-22', method: 'ach', bankAccountId: 'BANK-GENEVA', reference: 'x' }))).toBe('not_approved');   // nothing left to pay
    const nov = bill('SPI-G-202611'); expect(openBalance(nov)).toBe(0);
    expect(apply([{ billId: nov.id, amount: 100 }])).toBe('exceeds_bill');
    // The $2,200 left over stays on the vendor and shows in aging as a negative.
    expect(apAging(s, ['E-GENEVA'], ASOF)[0].ids).toContain(c.id); holds();
    const c2 = credit(100, 'CM-SMALL'); approveCredit(s, U('U-RILEY'), { creditId: c2.id });
    expect(code(() => applyCredit(s, U('U-RILEY'), { creditId: c2.id, applications: [{ billId: bill('SPI-G-202612').id, amount: usd(100) }] }))).toBe('exceeds_bill');
  });
  it('a back-charge reduces what is billed on the contract and the retainage held on it', () => {
    const c = back(), before = contractSummary(s, gc().id), ret0 = retainagePosition(s, gc().id), rep0 = budgetReport(s, gc().projectId), n = s.journal.length;
    expect(c).toMatchObject({ status: 'awaiting_approval', kind: 'back_charge', total: usd(12000), contractId: gc().id }); expect(c.approvals.map((a) => a.role)).toEqual(['pm']);
    expect(creditUnapplied(c)).toBe(0); expect(s.journal.some((j) => j.source.id === c.id)).toBe(false);   // nothing posted until the controller approves
    approveCredit(s, U('U-RILEY'), { creditId: c.id });
    expect(s.journal.length).toBe(n + 1);
    expect(lastJe().lines.map((l) => [l.accountId, l.debit, l.credit, l.costCodeId])).toEqual([['E-PAYSON:2000', usd(11400), 0, undefined], ['E-PAYSON:2050', usd(600), 0, undefined], ['E-PAYSON:1510', 0, usd(12000), 'CC-03-100']]);
    const after = contractSummary(s, gc().id), ret1 = retainagePosition(s, gc().id), rep1 = budgetReport(s, gc().projectId);
    expect(after.billed).toBe(before.billed - usd(12000)); expect(after.retainageHeld).toBe(before.retainageHeld - usd(600));
    expect(ret1).toMatchObject({ withheld: ret0.withheld - usd(600), held: ret0.held - usd(600), available: ret0.available - usd(600) });
    expect(rep1.totals.actual).toBe(rep0.totals.actual - usd(12000)); expect(rep1.rows.find((r) => r.costCode.code === '03-100')!.actual).toBe(rep0.rows.find((r) => r.costCode.code === '03-100')!.actual - usd(12000));
    expect(rep1.totals.forecastAtCompletion).toBe(rep0.totals.forecastAtCompletion);                        // the contractor still owes the work: cost falls, remaining commitment rises
    expect(creditUnapplied(c)).toBe(usd(11400));
    applyCredit(s, U('U-RILEY'), { creditId: c.id, applications: [{ billId: bill('RB-PAYAPP-04').id, amount: usd(11400) }] });
    expect(openBalance(bill('RB-PAYAPP-04'))).toBe(usd(1280000 * 0.95) - usd(11400)); holds();
  });
  it('a back-charge must be against one contract of that vendor and cannot exceed what was billed on it', () => {
    const line = (o: object) => ({ accountNumber: '1510', amount: usd(1000), description: 'x', projectId: gc().projectId, costCodeId: 'CC-03-100', contractId: gc().id, ...o });
    const make = (lines: object[], vendorId = gc().vendorId) => code(() => createCredit(s, U('U-AVERY'), { entityId: 'E-PAYSON', vendorId, number: 'BC-T', date: '2026-12-20', description: 'x', kind: 'back_charge', lines: lines as never }));
    expect(make([line({ contractId: undefined })])).toBe('contract_required');
    expect(make([line({}), line({ contractId: s.contracts.find((c) => c.number === 'PF-AE-001')!.id })])).toBe('contract_mismatch');
    expect(make([line({})], bill('SLA-1102').vendorId)).toBe('contract_mismatch');
    expect(make([line({ amount: usd(99000000) })])).toBe('exceeds_billed');
    expect(make([line({})])).toBe('no error');
  });
});

describe('compliance holds', () => {
  const jan = () => bill('CJ-F-202612'), pay = (who: string, extra: object = {}, b = jan()) => code(() => payBill(s, U(who), { billId: b.id, amount: openBalance(b), date: '2026-12-22', method: 'check', bankAccountId: b.entityId === 'E-FREEDOM' ? 'BANK-FREEDOM' : 'BANK-VG', reference: 'CHK', ...extra }));
  it('block refuses payment until it is fixed or a controller overrides with a reason', () => {
    expect(s.complianceRules).toEqual([{ id: 'w9', mode: 'block' }, { id: 'coi', mode: 'warn' }]);
    expect(complianceIssues(s, jan().vendorId, '2026-12-22')).toEqual([{ rule: 'w9', mode: 'block', message: 'No W-9 on file' }]);
    const n = s.payments.length;
    expect(pay('U-RILEY')).toBe('compliance_block'); expect(pay('U-RILEY', { acknowledgeCompliance: true })).toBe('compliance_block');   // an acknowledgement is not enough
    expect(pay('U-RILEY', { complianceOverrideReason: '  ' })).toBe('compliance_block');
    expect(pay('U-AVERY', { complianceOverrideReason: 'Vendor promised it Friday' })).toBe('forbidden_role');                            // only a controller can override
    expect(s.payments.length).toBe(n); expect(jan().status).toBe('approved');
    expect(pay('U-RILEY', { complianceOverrideReason: 'Service would stop; W-9 requested 12/20' })).toBe('no error');
    expect(s.payments[s.payments.length - 1]).toMatchObject({ complianceOverride: 'Service would stop; W-9 requested 12/20' });
    expect(s.audit[s.audit.length - 1].detail).toMatch(/COMPLIANCE HOLD OVERRIDDEN \(No W-9 on file\): Service would stop/); holds();
  });
  it('warn asks for an acknowledgement, which is recorded; off checks nothing; fixing the record clears it', () => {
    expect(code(() => setComplianceRule(s, U('U-AVERY'), { rule: 'w9', mode: 'off' }))).toBe('forbidden_role');
    setComplianceRule(s, U('U-RILEY'), { rule: 'w9', mode: 'warn' });
    expect(pay('U-AVERY')).toBe('compliance_warning');
    const warned = structuredClone(s);
    expect(pay('U-AVERY', { acknowledgeCompliance: true })).toBe('no error');
    expect(s.payments[s.payments.length - 1].complianceAcknowledged).toBe(true); expect(s.audit[s.audit.length - 1].detail).toMatch(/COMPLIANCE WARNING ACKNOWLEDGED \(No W-9 on file\)/);
    s = structuredClone(warned); setComplianceRule(s, U('U-RILEY'), { rule: 'w9', mode: 'off' });
    expect(pay('U-AVERY')).toBe('no error'); expect(s.payments[s.payments.length - 1].complianceAcknowledged).toBeUndefined();
    s = structuredClone(base);
    expect(code(() => updateVendorCompliance(s, U('U-MORGAN'), { vendorId: jan().vendorId, w9OnFile: true }))).toBe('forbidden_role');
    updateVendorCompliance(s, U('U-AVERY'), { vendorId: jan().vendorId, w9OnFile: true });
    expect(pay('U-AVERY')).toBe('no error'); expect(s.payments[s.payments.length - 1].complianceOverride).toBeUndefined();
  });
  it('an insurance certificate is expected only of vendors with a contract, as of the payment date', () => {
    const arch = bill('SLA-1131'), landscaper = bill('GPL-G-202612');
    updateVendorCompliance(s, U('U-AVERY'), { vendorId: arch.vendorId, w9OnFile: true, coiExpires: '2026-12-10' });
    expect(complianceIssues(s, arch.vendorId, '2026-12-09')).toEqual([]);
    expect(complianceIssues(s, arch.vendorId, '2026-12-22')).toEqual([{ rule: 'coi', mode: 'warn', message: 'Insurance certificate expired 2026-12-10' }]);
    expect(pay('U-RILEY', {}, arch)).toBe('compliance_warning');
    setComplianceRule(s, U('U-RILEY'), { rule: 'coi', mode: 'block' }); expect(pay('U-RILEY', {}, arch)).toBe('compliance_block');
    updateVendorCompliance(s, U('U-AVERY'), { vendorId: arch.vendorId, w9OnFile: true });
    expect(complianceIssues(s, arch.vendorId, '2026-12-22')[0].message).toBe('No insurance certificate on file');
    updateVendorCompliance(s, U('U-AVERY'), { vendorId: landscaper.vendorId, w9OnFile: true, coiExpires: '2020-01-01' });
    expect(complianceIssues(s, landscaper.vendorId, '2026-12-22')).toEqual([]);                             // no contract, so no certificate is required
  });
  it('the compliance list shows every vendor with something missing, expired, or expiring within 30 days', () => {
    const rows = complianceReport(s, all(), ASOF), name = (n: string) => rows.find((r) => r.vendor.name.startsWith(n));
    expect(name('Clearview')).toMatchObject({ onHold: true, openPayable: usd(3900), coi: 'not_required' });
    expect(name('Ironwood')).toMatchObject({ onHold: true, openPayable: 0 });
    expect(rows.length).toBe(2); expect(rows[0].vendor.name).toMatch(/Clearview/);                          // on hold with money owed comes first
    const later = complianceReport(s, all(), '2027-01-10');                                                 // the general contractor's certificate runs to 31 January
    expect(later.find((r) => r.vendor.name.startsWith('Ridgeline'))).toMatchObject({ coi: 'expiring', daysToExpiry: 21, onHold: false });
    expect(complianceReport(s, all(), '2027-02-05').find((r) => r.vendor.name.startsWith('Ridgeline'))).toMatchObject({ coi: 'expired' });
  });
});

describe('AP corrections through the server and database', () => {
  const AUTH = { avery: '00000000-0000-4000-8000-000000000001', morgan: '00000000-0000-4000-8000-000000000002', riley: '00000000-0000-4000-8000-000000000003', taylor: '00000000-0000-4000-8000-000000000005' };
  let pg: PGlite, db: Db, org: string;
  const as = (who: keyof typeof AUTH, name: string, input: unknown) => executeCommand(db, { authUserId: AUTH[who] }, name, input);
  const ok = async (who: keyof typeof AUTH, name: string, input: unknown) => { const r = await as(who, name, input); if (!r.ok) throw new Error(`${name}: ${r.message}`); return r.result as Record<string, never>; };
  const sqlFile = (n: string) => readFileSync(new URL(`../db/migrations/${n}`, import.meta.url), 'utf8');
  beforeAll(async () => {
    pg = new PGlite();
    db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (q, p) => tx.query(q, p as unknown[]) as never })) as never };
    await pg.exec(sqlFile('0001_core_ledger.sql')); await pg.exec(sqlFile('0002_subledgers.sql'));
    await pg.exec(`create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role anon nologin; create role authenticated nologin; grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated;`);
    for (const f of ['0003_row_level_security.sql', '0004_snapshot.sql', '0005_phase2_draws_retainage_waivers.sql', '0006_forecast_overrides.sql', '0007_phase3_interest_fixed_assets.sql', '0008_phase3_close_recurring.sql', '0009_ap_corrections_compliance.sql', '0010_commitment_control.sql', '0011_buyout_sov_override.sql', '0012_cash_forecast.sql', '0013_month_end_accruals.sql', '0014_gap_closure.sql', '0015_allocations_stored.sql', '0016_phase4_investor_equity.sql', '0017_phase4_debt.sql', '0018_phase4_leases_cam.sql', '0019_phase4_waterfall.sql', '0020_phase4_operating_budgets.sql', '0021_phase4_portfolio_cash.sql', '0022_phase4_entity_transfers.sql', '0023_phase4_saved_reports.sql']) await pg.exec(sqlFile(f));
    org = await loadDemoOrganization(db);
    for (const [u, a] of [['U-AVERY', AUTH.avery], ['U-MORGAN', AUTH.morgan], ['U-RILEY', AUTH.riley], ['U-TAYLOR', AUTH.taylor]] as const) await linkAuthUser(db, org, u, a);
  }, 300000);

  it('the demo corrections survive the round trip', async () => {
    const s1 = await readState(db, org);
    expect(s1.vendorCredits.map((c) => [c.number, c.status, c.applied, c.applications.length, c.approvals.length])).toEqual(base.vendorCredits.map((c) => [c.number, c.status, c.applied, c.applications.length, c.approvals.length]));
    expect(s1.payments.filter((p) => p.voidedAt).map((p) => [p.id, p.voidDate, p.voidReason, p.voidJeId])).toEqual(base.payments.filter((p) => p.voidedAt).map((p) => [p.id, p.voidDate, p.voidReason, p.voidJeId]));
    expect(s1.complianceRules).toEqual(base.complianceRules); expect(bill('SPI-G-202612', s1).credited).toBe(usd(600)); holds(s1);
  });
  it('a void, a back-charge approval and application, and a compliance override run as commands and still tie out', async () => {
    const s0 = await readState(db, org), p = s0.payments.find((x) => x.billId === bill('RB-PAYAPP-01', s0).id)!, back = s0.vendorCredits.find((c) => c.number === 'BC-PF-001')!, jan = bill('CJ-F-202612', s0);
    expect(await as('avery', 'payment.void', { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount', acknowledgeCleared: true })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await as('riley', 'payment.void', { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount' })).toMatchObject({ ok: false, code: 'cleared_payment' });
    await ok('riley', 'payment.void', { paymentId: p.id, date: '2026-12-20', reason: 'Wrong amount', acknowledgeCleared: true });
    expect(await as('riley', 'payment.void', { paymentId: p.id, date: '2026-12-21', reason: 'again', acknowledgeCleared: true })).toMatchObject({ ok: false, code: 'already_voided' });
    expect(await as('morgan', 'credit.approve', { creditId: back.id })).toMatchObject({ ok: false, code: 'cannot_approve' });
    await ok('riley', 'credit.approve', { creditId: back.id });
    await ok('riley', 'credit.apply', { creditId: back.id, applications: [{ billId: bill('RB-PAYAPP-01', s0).id, amount: 1140000 }] });
    expect(await as('taylor', 'bill.pay', { billId: jan.id, amount: 390000, date: '2026-12-22', method: 'check', bankAccountId: 'BANK-FREEDOM', reference: 'CHK' })).toMatchObject({ ok: false, code: 'compliance_block' });
    expect(await as('taylor', 'bill.pay', { billId: jan.id, amount: 390000, date: '2026-12-22', method: 'check', bankAccountId: 'BANK-FREEDOM', reference: 'CHK', complianceOverrideReason: 'x' })).toMatchObject({ ok: false, code: 'forbidden_role' });
    await ok('riley', 'bill.pay', { billId: jan.id, amount: 390000, date: '2026-12-22', method: 'check', bankAccountId: 'BANK-FREEDOM', reference: 'CHK', complianceOverrideReason: 'W-9 requested' });
    await ok('riley', 'compliance.setRule', { rule: 'coi', mode: 'block' });
    const s1 = await readState(db, org);
    expect(s1.payments.find((x) => x.id === p.id)).toMatchObject({ voidDate: '2026-12-20', voidedAfterClearing: true }); expect(s1.bankTxns.some((t) => t.needsReview)).toBe(true);
    expect(openBalance(bill('RB-PAYAPP-01', s1))).toBe(p.amount - 1140000); expect(s1.complianceRules.find((r) => r.id === 'coi')!.mode).toBe('block');
    expect(s1.payments[s1.payments.length - 1].complianceOverride).toBe('W-9 requested'); holds(s1);
  });
  it('the database itself keeps payments, voids and credits from being rewritten', async () => {
    const v = (await pg.query<Record<string, string>>(`select id from payments where org_id = $1 and voided_at is not null limit 1`, [org])).rows[0];
    await expect(pg.query(`update payments set void_reason = 'changed' where org_id = $1 and id = $2`, [org, v.id])).rejects.toThrow(/already voided/);
    await expect(pg.query(`update payments set amount = amount + 1 where org_id = $1 and voided_at is null`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`delete from payments where org_id = $1`, [org])).rejects.toThrow(/cannot be deleted/);
    await expect(pg.query(`update payments set voided_by = 'U-RILEY' where org_id = $1 and voided_at is null`, [org])).rejects.toThrow(/payments_void_complete/);   // a void needs its reason, date and entry
    const c = (await pg.query<Record<string, string>>(`select id, created_by from vendor_credits where org_id = $1 and number = 'SPI-CM-1187'`, [org])).rows[0];
    const b = (await pg.query<Record<string, string>>(`select id from bills where org_id = $1 and invoice_number = 'SPI-G-202611'`, [org])).rows[0];
    await expect(pg.query(`insert into vendor_credit_applications (org_id, credit_id, position, bill_id, amount, date, applied_by) values ($1, $2, 9, $3, 1, '2026-12-30', 'U-RILEY')`, [org, c.id, b.id])).rejects.toThrow(/exceed the value/);
    await expect(pg.query(`update vendor_credits set total = total + 1 where org_id = $1 and id = $2`, [org, c.id])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update vendor_credits set applied = 0 where org_id = $1 and id = $2`, [org, c.id])).rejects.toThrow(/posted and cannot be changed/);
    await expect(pg.query(`delete from vendor_credit_lines where org_id = $1`, [org])).rejects.toThrow(/cannot be changed/);
    await expect(pg.query(`update vendor_credit_approvals set user_id = $3 where org_id = $1 and credit_id = $2`, [org, c.id, c.created_by])).rejects.toThrow(/cannot approve it/);
    await expect(pg.query(`update bills set credited = total where org_id = $1 and id = $2`, [org, b.id])).rejects.toThrow(/bills_not_over_settled/);
    await expect(pg.query(`insert into compliance_rules (org_id, id, mode) values ($1, 'w9', 'maybe')`, [org])).rejects.toThrow();
    const read = (who: keyof typeof AUTH, sql: string) => pg.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [AUTH[who]]); await tx.query('set local role authenticated'); return (await tx.query<Record<string, unknown>>(sql)).rows; });
    expect((await read('taylor', 'select distinct entity_id from vendor_credits order by 1')).map((r) => r.entity_id)).toEqual(['E-GENEVA']);   // not the Payson back-charge
    expect((await read('taylor', 'select id from compliance_rules')).length).toBe(2);
    await expect(read('riley', `update compliance_rules set mode = 'off'`)).rejects.toThrow(/permission denied/);
    await expect(read('riley', `update payments set void_reason = null`)).rejects.toThrow(/permission denied/);
    await expect(read('riley', `insert into vendor_credit_applications (org_id, credit_id, position, bill_id, amount, date, applied_by) values (gen_random_uuid(), 'x', 0, 'y', 1, '2026-01-01', 'z')`)).rejects.toThrow(/permission denied/);
  });
  it('no command lets a client mark a payment voided, or a credit approved, directly', () => {
    const st = seedState(), riley = user(st, 'U-RILEY');
    expect(code(() => runCommand(st, riley, 'payment.unvoid', {}))).toBe('unknown_command');
    expect(code(() => runCommand(st, riley, 'credit.create', { entityId: 'E-GENEVA', vendorId: st.vendors[0].id, number: 'X', date: '2026-12-01', description: '', kind: 'credit_memo', lines: [], status: 'approved' }))).toBe('bad_input');
    expect(code(() => runCommand(st, riley, 'bill.pay', { billId: 'x', amount: 1, date: '2026-12-01', method: 'ach', bankAccountId: 'y', reference: '', complianceOverride: true }))).toBe('bad_input');
  });
});
