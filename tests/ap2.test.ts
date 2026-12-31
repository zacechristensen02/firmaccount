// AP corrections and compliance, steps 4–5: the lender-layout draw form and 1099 working totals. Both are read-only.
import { beforeEach, describe, expect, it } from 'vitest';
import { payBill } from '../src/domain/ap';
import { approveCredit, voidPayment } from '../src/domain/apCorrections';
import { user } from '../src/domain/core';
import { createDraw, drawPackage } from '../src/domain/draws';
import * as lenderForm from '../src/domain/lenderForm';
import { lenderApplication, vendor1099Totals } from '../src/domain/lenderForm';
import { usd } from '../src/domain/money';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';

const base = seedState();
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const all = () => s.entities.map((e) => e.id);
const bill = (n: string) => s.bills.find((b) => b.invoiceNumber === n)!;
const payson = () => s.projects.find((p) => p.entityId === 'E-PAYSON')!;
/** The form's own arithmetic, and its agreement with the draw package the rest of the app uses. */
function consistent(drawId: string) {
  const f = lenderApplication(s, drawId), p = drawPackage(s, drawId), m = f.summary;
  for (const t of f.ties) expect(t.ok, `draw #${f.draw.number}: ${t.label} ${t.form} vs ${t.drawPackage}`).toBe(true);
  expect(m.currentDue).toBe(p.total); expect(f.totals.previous + f.totals.current + f.totals.stored).toBe(p.totals.previous + p.gross); expect(f.loanAmount + f.equityAmount).toBe(p.total);
  for (const r of f.rows) { expect(r.completed).toBe(r.previous + r.current + r.stored); expect(r.balance).toBe(r.scheduled - r.completed); expect(r.stored).toBeGreaterThanOrEqual(0); }
  for (const k of ['scheduled', 'previous', 'current', 'stored', 'completed', 'balance', 'retainage'] as const) expect(f.totals[k], k).toBe(f.rows.reduce((a, r) => a + r[k], 0));
  expect(m.scheduled).toBe(m.originalScheduled + m.changeOrders); expect(m.completed).toBe(f.totals.completed);
  expect(m.retainageHeld).toBe(m.retainageOnWork - m.retainageReleased); expect(m.earnedLessRetainage).toBe(m.completed - m.retainageHeld);
  expect(m.currentDue).toBe(m.earnedLessRetainage - m.previousApplications); expect(m.balanceToFinish).toBe(m.scheduled - m.earnedLessRetainage);
  return f;
}

describe('draw request in the lender layout', () => {
  it('ties to the draw package for every draw in the demo', () => {
    expect(s.draws.length).toBe(4);
    for (const d of s.draws) consistent(d.id);
  });
  it('shows the December draw by schedule-of-values line, with retainage withheld and released', () => {
    const f = consistent(s.draws.find((d) => d.status === 'draft')!.id), m = f.summary;
    expect(m.currentDue).toBe(usd(1315000));                                                               // pay app #4 net of 5% + architect + $40,000 retainage release
    expect(f.totals.current + f.totals.stored).toBe(usd(1280000 + 59000)); expect(f.totals.stored).toBe(usd(120000)); expect(m.retainageReleased).toBe(usd(40000));   // $120,000 of pay app #4 is steel stored off site
    expect(f.rows.find((r) => r.item === '04-200' && r.section.startsWith('PF-GC-001'))).toMatchObject({ stored: usd(120000) });
    expect(m.retainageOnWork).toBe(usd((830000 + 1120000 + 1140000 + 1280000) * 0.05));                    // 5% of pay applications 1–4
    const gc = f.rows.filter((r) => r.section.startsWith('PF-GC-001'));
    expect(gc.reduce((a, r) => a + r.scheduled, 0)).toBe(usd(8850000 + 95000 + 18000)); expect(m.changeOrders).toBe(usd(113000));   // contract plus approved change orders; the pending one is left out
    expect(gc.find((r) => r.item === '04-300')).toMatchObject({ scheduled: usd(1880000), previous: 0, current: usd(520000), completed: usd(520000), balance: usd(1360000), retainage: usd(26000) });
    expect(gc.find((r) => r.item === '03-100')).toMatchObject({ scheduled: usd(1100000 + 95000), previous: usd(1130000), current: 0, retainage: usd(56500) });
    expect(f.rows.find((r) => r.section.startsWith('PF-AE-001'))).toMatchObject({ scheduled: usd(295000), previous: usd(162250), current: usd(59000), retainage: 0 });
    expect(f.rows.every((r) => r.pct === (r.scheduled ? r.completed / r.scheduled : 0))).toBe(true);
  });
  it('costs that are not under a contract get their own section, valued from the budget', () => {
    const d = createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-28', billIds: [bill('CTE-88410').id, bill('HC-11902').id], loanAmount: 0, note: '' });
    const f = consistent(d.id), other = f.rows.filter((r) => r.section === 'Project costs not under a contract');
    expect(other.map((r) => [r.item, r.scheduled, r.current])).toEqual([['01-100', usd(2100000), usd(2100000)], ['08-200', usd(95000), usd(31400)]]);
    for (const x of s.draws) consistent(x.id);
  });
  it('is a read-only view: it changes nothing, and still ties after a void and a back-charge', () => {
    const before = JSON.stringify(s); for (const d of s.draws) lenderApplication(s, d.id); expect(JSON.stringify(s)).toBe(before);
    expect(Object.keys(lenderForm).sort()).toEqual(['lenderApplication', 'vendor1099Totals']);
    voidPayment(s, U('U-RILEY'), { paymentId: s.payments.find((p) => p.billId === bill('RB-PAYAPP-02').id)!.id, date: '2026-12-20', reason: 'x', acknowledgeCleared: true });
    approveCredit(s, U('U-RILEY'), { creditId: s.vendorCredits.find((c) => c.number === 'BC-PF-001')!.id });
    for (const d of s.draws) consistent(d.id);
  });
});

describe('1099 working totals', () => {
  const row = (vendor: string, entityId: string, year = 2026, opts = {}) => vendor1099Totals(s, all(), year, opts).find((r) => r.vendor.startsWith(vendor) && r.entityId === entityId);
  it('totals payments to 1099 vendors by vendor and paying entity for the year, and flags a missing W-9', () => {
    const rows = vendor1099Totals(s, all(), 2026);
    expect(rows.map((r) => [r.vendor.split(' ')[0], r.entityId, r.payments, r.paid, r.w9OnFile])).toEqual([
      ['Bedrock', 'E-PAYSON', 1, usd(42500), true], ['Bedrock', 'E-VG', 1, usd(48000), true], ['Clearview', 'E-FREEDOM', 5, usd(19500), false],
      ['Granite', 'E-GENEVA', 5, usd(21000), true], ['Hartwell', 'E-PAYSON', 1, usd(31400), true]]);
    expect(rows.every((r) => r.is1099)).toBe(true);
    expect(vendor1099Totals(s, all(), 2025)).toEqual([]); expect(vendor1099Totals(s, ['E-GENEVA'], 2026).map((r) => r.vendor)).toEqual(['Granite Peak Landscaping']);
    const total = rows.reduce((a, r) => a + r.paid, 0), ids = new Set(s.vendors.filter((v) => v.is1099).map((v) => v.id));
    expect(total).toBe(s.payments.filter((p) => !p.voidedAt && ids.has(s.bills.find((b) => b.id === p.billId)!.vendorId)).reduce((a, p) => a + p.amount, 0));
  });
  it('leaves voided payments out, and counts a reissue in the year it is paid', () => {
    const b = bill('GPL-G-202611'), p = s.payments.find((x) => x.billId === b.id)!;
    voidPayment(s, U('U-RILEY'), { paymentId: p.id, date: '2026-12-29', reason: 'Lost', acknowledgeCleared: true });
    expect(row('Granite', 'E-GENEVA')).toMatchObject({ payments: 4, paid: usd(16800), voidedPayments: 1, voided: usd(4200) });
    payBill(s, U('U-RILEY'), { billId: b.id, amount: usd(4200), date: '2027-01-04', method: 'check', bankAccountId: 'BANK-GENEVA', reference: 'REISSUE' });
    expect(row('Granite', 'E-GENEVA')).toMatchObject({ payments: 4, paid: usd(16800) }); expect(row('Granite', 'E-GENEVA', 2027)).toMatchObject({ payments: 1, paid: usd(4200), voidedPayments: 0 });
  });
  it('can list every vendor, where the demo lost check shows as voided and its reissue as paid', () => {
    expect(row('Front Range', 'E-FREEDOM')).toBeUndefined();                                               // a utility is not a 1099 vendor
    expect(row('Front Range', 'E-FREEDOM', 2026, { all: true })).toMatchObject({ is1099: false, payments: 6, paid: usd(6200 * 6), voidedPayments: 1, voided: usd(6200) });
    expect(row('Sentinel', 'E-GENEVA', 2026, { all: true })!.paid).toBe(usd(7400 * 5));                    // the applied credit memo is not a payment
  });
});
