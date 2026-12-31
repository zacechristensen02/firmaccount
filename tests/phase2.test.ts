// Phase 2: retainage release, lien waivers and construction draws.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ask } from '../src/ai/assistant';
import { reviewDraw, suggestDraw } from '../src/ai/drawAgent';
import * as drawAgent from '../src/ai/drawAgent';
import { runCommand } from '../src/commands';
import { apAging, openBalance, payBill } from '../src/domain/ap';
import { user } from '../src/domain/core';
import { createDraw, drawPackage, drawTieOut, eligibility, fundDraw, lenderApproveDraw, loanPosition, submitDraw, updateDraw, voidDraw } from '../src/domain/draws';
import { balanceSheet, roleBalance } from '../src/domain/ledger';
import { controlChecks, kpis } from '../src/domain/metrics';
import { usd } from '../src/domain/money';
import { budgetReport, clearForecastOverride, contractSummary, overrideForecast } from '../src/domain/projects';
import { approveRelease, rejectRelease, requestRelease, retainagePosition } from '../src/domain/retainage';
import { seedState } from '../src/domain/seed';
import type { State } from '../src/domain/types';
import { billWaiverCheck, markWaiverReceived, recordWaiver, releaseWaiverCheck } from '../src/domain/waivers';
import { executeCommand, linkAuthUser, loadDemoOrganization, readState } from '../server/execute';
import type { Db } from '../server/repository';

const base = seedState();
/** Interest for September and October, added to the Payson loan from its interest reserve by the demo data. */
const INT = 1037396;
let s: State;
beforeEach(() => { s = structuredClone(base); });
const U = (id: string) => user(s, id);
const all = () => s.entities.map((e) => e.id);
const code = (fn: () => unknown): string => { try { fn(); return 'no error'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
const gc = () => s.contracts.find((c) => c.number === 'PF-GC-001')!;
const bill = (n: string) => s.bills.find((b) => b.invoiceNumber === n)!;
const payson = () => s.projects.find((p) => p.entityId === 'E-PAYSON')!;
const tiesOut = () => { for (const c of controlChecks(s, all())) expect(c.difference, c.label).toBe(0); expect(balanceSheet(s, all(), '2026-12-31').difference).toBe(0); };

describe('retainage release', () => {
  it('demo position: withheld, released, pending and what is still held', () => {
    expect(retainagePosition(s, gc().id)).toMatchObject({ withheld: usd(218500), released: usd(40000), pending: usd(20000), held: usd(178500), available: usd(158500), releasedPaid: 0 });
    expect(contractSummary(s, gc().id)).toMatchObject({ retainageHeld: usd(218500), retainageReleased: usd(40000), retainageRemaining: usd(178500) });
    expect(roleBalance(s, ['E-PAYSON'], ['retainage'])).toBe(usd(178500));
  });
  it('approval moves the amount from Retainage Payable to Accounts Payable as a payable that ages', () => {
    const ap0 = roleBalance(s, ['E-PAYSON'], ['ap']), ret0 = roleBalance(s, ['E-PAYSON'], ['retainage']);
    const r = requestRelease(s, U('U-MORGAN'), { contractId: gc().id, amount: usd(50000), date: '2026-12-20', note: 'Concrete complete' });
    expect(roleBalance(s, ['E-PAYSON'], ['ap'])).toBe(ap0);                                   // a request posts nothing
    approveRelease(s, U('U-RILEY'), { releaseId: r.id });
    expect(roleBalance(s, ['E-PAYSON'], ['ap'])).toBe(ap0 + usd(50000)); expect(roleBalance(s, ['E-PAYSON'], ['retainage'])).toBe(ret0 - usd(50000));
    const b = s.bills.find((x) => x.id === r.billId)!;
    expect(b).toMatchObject({ kind: 'retainage_release', status: 'approved', total: usd(50000), invoiceNumber: 'RET-PF-GC-001-02', dueDate: '2027-01-19' });
    expect(s.journal.find((j) => j.id === b.jeId)!.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['E-PAYSON:2050', usd(50000), 0], ['E-PAYSON:2000', 0, usd(50000)]]);
    expect(apAging(s, ['E-PAYSON'], '2027-02-15')[1].ids).toContain(b.id);                     // 27 days past due → 1–30 bucket
    tiesOut();
  });
  it('released retainage is paid through the normal payment flow, in part or in full', () => {
    const b = bill('RET-PF-GC-001-01');
    payBill(s, U('U-RILEY'), { billId: b.id, amount: usd(15000), date: '2026-12-22', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'r1' });
    expect(openBalance(b)).toBe(usd(25000)); expect(b.status).toBe('approved');
    payBill(s, U('U-RILEY'), { billId: b.id, amount: usd(25000), date: '2026-12-23', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'r2' });
    expect(b.status).toBe('paid'); expect(retainagePosition(s, gc().id).releasedPaid).toBe(usd(40000));
    tiesOut();
  });
  it('never releases more than is held, counting requests still awaiting approval', () => {
    const req = (amount: number) => code(() => requestRelease(s, U('U-MORGAN'), { contractId: gc().id, amount: usd(amount), date: '2026-12-20', note: 'x' }));
    expect(req(158500.01)).toBe('over_release');
    expect(req(158500)).toBe('no error');
    expect(req(0.01)).toBe('over_release');                                                    // nothing left to request
    expect(code(() => requestRelease(s, U('U-MORGAN'), { contractId: gc().id, amount: 0, date: '2026-12-20', note: 'x' }))).toBe('bad_amount');
  });
  it('releases by percentage of what is available, to the cent', () => {
    const half = requestRelease(s, U('U-MORGAN'), { contractId: gc().id, bps: 5000, date: '2026-12-20', note: 'Half at substantial completion' });
    expect(half.amount).toBe(usd(79250));
    const rest = requestRelease(s, U('U-MORGAN'), { contractId: gc().id, bps: 10000, date: '2026-12-21', note: 'Remainder' });
    expect(rest.amount).toBe(usd(79250)); expect(retainagePosition(s, gc().id).available).toBe(0);
    expect(code(() => requestRelease(s, U('U-MORGAN'), { contractId: gc().id, bps: 5000, amount: 100, date: '2026-12-21', note: 'x' }))).toBe('bad_input');
    expect(code(() => requestRelease(s, U('U-MORGAN'), { contractId: gc().id, bps: 10001, date: '2026-12-21', note: 'x' }))).toBe('bad_input');
  });
  it('needs controller or executive approval from someone other than the requester', () => {
    const pending = s.retainageReleases.find((r) => r.status === 'pending')!;
    expect(code(() => approveRelease(s, U('U-MORGAN'), { releaseId: pending.id }))).toBe('cannot_approve');   // pm, and the requester
    expect(code(() => approveRelease(s, U('U-AVERY'), { releaseId: pending.id }))).toBe('cannot_approve');    // accounting
    const mine = requestRelease(s, U('U-RILEY'), { contractId: gc().id, amount: usd(1000), date: '2026-12-20', note: 'x' });
    expect(code(() => approveRelease(s, U('U-RILEY'), { releaseId: mine.id }))).toBe('cannot_approve');       // own request
    expect(approveRelease(s, U('U-JORDAN'), { releaseId: mine.id }).status).toBe('approved');
    expect(code(() => approveRelease(s, U('U-JORDAN'), { releaseId: mine.id }))).toBe('cannot_approve');      // already decided
  });
  it('a rejected request frees the amount and posts nothing', () => {
    const pending = s.retainageReleases.find((r) => r.status === 'pending')!, n = s.journal.length;
    expect(code(() => rejectRelease(s, U('U-RILEY'), pending.id, ''))).toBe('reason_required');
    rejectRelease(s, U('U-RILEY'), pending.id, 'Punch list not signed off');
    expect(retainagePosition(s, gc().id)).toMatchObject({ pending: 0, available: usd(178500) }); expect(s.journal.length).toBe(n);
  });
  it('does not change project cost, commitments or the forecast', () => {
    const before = JSON.stringify(budgetReport(s, payson().id).totals), cs = contractSummary(s, gc().id);
    approveRelease(s, U('U-RILEY'), { releaseId: s.retainageReleases.find((r) => r.status === 'pending')!.id });
    expect(JSON.stringify(budgetReport(s, payson().id).totals)).toBe(before);
    expect(contractSummary(s, gc().id)).toMatchObject({ billed: cs.billed, remaining: cs.remaining, retainageReleased: usd(60000) });
  });
});

describe('lien waivers', () => {
  it('are required for contractor pay applications, not for consultants or ordinary bills', () => {
    expect(billWaiverCheck(s, bill('RB-PAYAPP-03'))).toMatchObject({ required: true, satisfied: true });
    expect(billWaiverCheck(s, bill('RB-PAYAPP-04'))).toMatchObject({ required: true, satisfied: false });
    expect(billWaiverCheck(s, bill('RB-PAYAPP-04')).missing).toContain('requested');
    expect(billWaiverCheck(s, bill('SLA-1102'))).toMatchObject({ required: false, satisfied: true });         // architect
    expect(billWaiverCheck(s, bill('CTE-88410'))).toMatchObject({ required: false });                          // land closing
  });
  it('a missing waiver warns once and lets an acknowledged payment through, recorded on the payment and in the audit log', () => {
    const b = bill('RB-PAYAPP-04'), pay = (ack?: boolean) => payBill(s, U('U-RILEY'), { billId: b.id, amount: usd(100000), date: '2026-12-22', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'x', acknowledgeMissingWaiver: ack });
    const n = s.journal.length;
    expect(code(() => pay())).toBe('waiver_missing'); expect(s.journal.length).toBe(n);
    const p = pay(true);
    expect(p.waiverAcknowledged).toBe(true); expect(s.audit.at(-1)!.detail).toContain('WITHOUT A LIEN WAIVER');
  });
  it('once the waiver is received no acknowledgement is needed and none is recorded', () => {
    const b = bill('RB-PAYAPP-04'), w = s.lienWaivers.find((x) => x.billId === b.id)!;
    markWaiverReceived(s, U('U-AVERY'), w.id, '2026-12-21');
    expect(code(() => markWaiverReceived(s, U('U-AVERY'), w.id, '2026-12-21'))).toBe('already_received');
    const p = payBill(s, U('U-RILEY'), { billId: b.id, amount: usd(100000), date: '2026-12-22', method: 'ach', bankAccountId: 'BANK-PAYSON', reference: 'x' });
    expect(p.waiverAcknowledged).toBeUndefined();
  });
  it('a retainage release warns when no unconditional or final waiver is on the contract', () => {
    s.lienWaivers = s.lienWaivers.filter((w) => !(w.contractId === gc().id && w.type === 'unconditional'));
    expect(releaseWaiverCheck(s, gc().id).satisfied).toBe(false);
    const pending = s.retainageReleases.find((r) => r.status === 'pending')!;
    expect(code(() => approveRelease(s, U('U-RILEY'), { releaseId: pending.id }))).toBe('waiver_missing');
    expect(pending.status).toBe('pending');
    expect(approveRelease(s, U('U-RILEY'), { releaseId: pending.id, acknowledgeMissingWaiver: true }).waiverAcknowledged).toBe(true);
    recordWaiver(s, U('U-AVERY'), { contractId: gc().id, type: 'conditional', scope: 'final', amount: usd(8963000), throughDate: '2027-08-31', received: true });
    expect(releaseWaiverCheck(s, gc().id).satisfied).toBe(true);
  });
  it('must be linked to a pay application or contract, within an entity the recorder can access', () => {
    expect(code(() => recordWaiver(s, U('U-AVERY'), { type: 'conditional', scope: 'progress', amount: 0, throughDate: '2026-12-01', received: false }))).toBe('waiver_target');
    expect(code(() => recordWaiver(s, U('U-TAYLOR'), { billId: bill('RB-PAYAPP-05').id, type: 'conditional', scope: 'progress', amount: 0, throughDate: '2026-12-01', received: true }))).toBe('forbidden_entity');
    expect(code(() => recordWaiver(s, U('U-JORDAN'), { billId: bill('RB-PAYAPP-05').id, type: 'conditional', scope: 'progress', amount: 0, throughDate: '2026-12-01', received: true }))).toBe('forbidden_role');
  });
});

describe('construction draws', () => {
  const draft = () => s.draws.find((d) => d.status === 'draft')!;
  it('demo draws funded through the workflow equal the loan balance in the ledger', () => {
    expect(s.draws.filter((d) => d.status === 'funded').map((d) => d.loanAmount)).toEqual([usd(600000), usd(1000000), usd(1000000)]);
    expect(drawTieOut(s, 'LOAN-PAYSON')).toEqual({ draws: usd(2600000), interest: INT, ledger: usd(2600000) + INT, difference: 0 });
    expect(s.journal.filter((j) => j.source.type === 'loan_draw').every((j) => !!j.source.id)).toBe(true);       // no manual draw entries remain
    expect(kpis(s, all(), '2026-12-30').find((k) => k.key === 'loanavail')!.value).toBe(usd(6800000) - INT);
    tiesOut();
  });
  it('eligibility: approved, coded to the project, and not already in a draw — with the reason when excluded', () => {
    const e = Object.fromEntries(eligibility(s, payson().id).map((x) => [x.bill.invoiceNumber, x]));
    expect(e['RB-PAYAPP-01']).toMatchObject({ eligible: false, reason: 'Already in draw #1 (funded)' });
    expect(e['RB-PAYAPP-04']).toMatchObject({ eligible: false, reason: 'Already in draw #4 (draft)' });
    expect(e['RB-PAYAPP-05']).toMatchObject({ eligible: false, reason: 'Not approved yet (awaiting approval)' });
    expect(e['CTE-88410']).toMatchObject({ eligible: true, amount: usd(2100000) });                              // land, never drawn
    expect(e['GPL-G-202607']).toBeUndefined();                                                                   // another entity's operating bill
    expect(eligibility(s, payson().id, draft().id).find((x) => x.bill.invoiceNumber === 'RB-PAYAPP-04')!.eligible).toBe(true);   // its own draw does not exclude it
  });
  it('an invoice cannot be in two draws; voiding a draw frees its invoices', () => {
    const mk = () => createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [bill('RB-PAYAPP-04').id], note: '' });
    expect(code(mk)).toBe('not_eligible');
    expect(code(() => createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [bill('CTE-88410').id, bill('CTE-88410').id], note: '' }))).toBe('duplicate_item');
    expect(code(() => createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [bill('CTE-88977').id], note: '' }))).toBe('not_eligible');   // Valley Grove's land
    voidDraw(s, U('U-RILEY'), { drawId: draft().id, reason: 'Rebuilding the package' });
    expect(mk().items).toEqual([{ billId: bill('RB-PAYAPP-04').id, amount: usd(1216000) }]);
  });
  it('a draw nets retainage out of each invoice and splits the total between loan and equity', () => {
    const p = drawPackage(s, draft().id);
    expect(p).toMatchObject({ gross: usd(1339000), retainageWithheld: usd(64000), retainageReleased: usd(40000), total: usd(1315000), loanAmount: usd(1315000), equityAmount: 0 });
    expect(p.gross - p.retainageWithheld + p.retainageReleased).toBe(p.total);
    expect(p.loan).toMatchObject({ commitment: usd(9400000), funded: usd(2600000) + INT, reserved: 0, available: usd(6800000) - INT }); expect(p.availabilityAfter).toBe(usd(5485000) - INT);
    const tilt = p.rows.find((r) => r.costCode.code === '04-300')!, concrete = p.rows.find((r) => r.costCode.code === '04-100')!;
    expect(tilt).toMatchObject({ budget: usd(1900000), previous: 0, current: usd(520000), retainage: usd(26000), remaining: usd(1380000) });
    expect(concrete).toMatchObject({ previous: usd(1000000), current: usd(330000), toDate: usd(1330000), remaining: usd(120000) });
    expect(p.totals.current).toBe(p.gross);
    expect(p.equityRequired).toBe(usd(14020000 - 9400000));
    expect(p.waiverGaps.length).toBe(1); expect(p.invoices.find((i) => i.bill.invoiceNumber === 'RB-PAYAPP-04')!.waiver).toBe('Requested, not received');
    expect(p.sov.find((r) => r.costCode.code === '03-100')).toMatchObject({ scheduled: usd(1195000), previous: usd(1130000), current: 0, balance: usd(65000) });
    expect(p.changeOrders.map((c) => c.number).sort()).toEqual(['CO-01', 'CO-02', 'CO-03']);
  });
  it('cannot exceed remaining loan availability — at creation, on edit, at submission, or at funding', () => {
    const land = bill('CTE-88410').id;
    expect(code(() => createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [land], loanAmount: usd(2100000.01), note: '' }))).toBe('over_request');
    s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment = usd(3000000) + INT;                                       // only $400,000 left
    expect(code(() => createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [land], loanAmount: usd(400000.01), note: '' }))).toBe('over_availability');
    const d = createDraw(s, U('U-MORGAN'), { projectId: payson().id, date: '2026-12-20', billIds: [land], note: '' });
    expect(d.loanAmount).toBe(usd(400000));                                                                       // default = as much as the loan can fund
    expect(code(() => updateDraw(s, U('U-MORGAN'), { drawId: d.id, billIds: [land], loanAmount: usd(500000), date: d.date, note: '' }))).toBe('over_availability');
    expect(code(() => submitDraw(s, U('U-RILEY'), { drawId: draft().id, acknowledgeMissingWaivers: true }))).toBe('over_availability');   // draw #4 asks for $1.315M
    submitDraw(s, U('U-RILEY'), { drawId: d.id }); lenderApproveDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-22' });
    expect(loanPosition(s, 'LOAN-PAYSON')).toMatchObject({ reserved: usd(400000), available: 0 });                // an open draw reserves availability
    s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment = usd(2900000) + INT;                                       // lender cuts the commitment
    expect(code(() => fundDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-23' }))).toBe('over_availability');
  });
  it('submission is an authorized human step and warns about missing waivers', () => {
    const d = draft();
    expect(code(() => submitDraw(s, U('U-MORGAN'), { drawId: d.id, acknowledgeMissingWaivers: true }))).toBe('forbidden_role');
    expect(code(() => submitDraw(s, U('U-AVERY'), { drawId: d.id, acknowledgeMissingWaivers: true }))).toBe('forbidden_role');
    expect(code(() => submitDraw(s, U('U-RILEY'), { drawId: d.id }))).toBe('waiver_missing'); expect(d.status).toBe('draft');
    expect(submitDraw(s, U('U-RILEY'), { drawId: d.id, acknowledgeMissingWaivers: true })).toMatchObject({ status: 'submitted', submittedBy: 'U-RILEY', waiversAcknowledged: true });
    expect(code(() => updateDraw(s, U('U-MORGAN'), { drawId: d.id, billIds: d.items.map((i) => i.billId), loanAmount: 0, date: d.date, note: '' }))).toBe('bad_status');
  });
  it('moves draft → submitted → lender approved → funded in order, and funding posts one balanced entry', () => {
    const d = draft(), cash0 = roleBalance(s, ['E-PAYSON'], ['cash']), debt0 = roleBalance(s, ['E-PAYSON'], ['debt']), n = s.journal.length;
    expect(code(() => fundDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-23' }))).toBe('bad_status');
    expect(code(() => lenderApproveDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-22' }))).toBe('bad_status');
    submitDraw(s, U('U-RILEY'), { drawId: d.id, acknowledgeMissingWaivers: true });
    expect(code(() => fundDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-23' }))).toBe('bad_status');
    lenderApproveDraw(s, U('U-JORDAN'), { drawId: d.id, date: '2026-12-22' });
    expect(s.journal.length).toBe(n);                                                                             // nothing posted until funded
    expect(code(() => fundDraw(s, U('U-JORDAN'), { drawId: d.id, date: '2026-12-23' }))).toBe('forbidden_role'); // controller records funding
    fundDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-23' });
    const je = s.journal.find((j) => j.id === d.jeId)!;
    expect(je.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([['E-PAYSON:1000', usd(1315000), 0], ['E-PAYSON:2500', 0, usd(1315000)]]);
    expect(je.source).toEqual({ type: 'loan_draw', id: d.id });
    expect(roleBalance(s, ['E-PAYSON'], ['cash'])).toBe(cash0 + usd(1315000)); expect(roleBalance(s, ['E-PAYSON'], ['debt'])).toBe(debt0 + usd(1315000));
    expect(code(() => fundDraw(s, U('U-RILEY'), { drawId: d.id, date: '2026-12-23' }))).toBe('bad_status');       // cannot fund twice
    expect(code(() => voidDraw(s, U('U-RILEY'), { drawId: d.id, reason: 'x' }))).toBe('already_funded');
    expect(drawTieOut(s, 'LOAN-PAYSON').difference).toBe(0); tiesOut();
  });
  it('needs a construction loan on the project', () => {
    const vgLand = bill('CTE-88977');
    expect(code(() => createDraw(s, U('U-MORGAN'), { projectId: vgLand.lines[0].projectId!, date: '2026-12-20', billIds: [vgLand.id], note: '' }))).toBe('no_loan');
  });
});

describe('AI construction draw agent', () => {
  const draft = () => s.draws.find((d) => d.status === 'draft')!;
  it('suggests the eligible invoices and explains every exclusion', () => {
    const g = suggestDraw(s, payson().id, '2026-12-30');
    const inc = Object.fromEntries(g.include.map((i) => [i.invoiceNumber, i])), exc = Object.fromEntries(g.exclude.map((i) => [i.invoiceNumber, i]));
    expect(inc['CTE-88410'].why).toContain('already paid, so this reimburses equity');
    expect(exc['RB-PAYAPP-05'].why).toBe('Not approved yet (awaiting approval)');
    expect(exc['RB-PAYAPP-04'].why).toBe('Already in draw #4 (draft)');
    expect(exc['RB-PAYAPP-01']).toBeUndefined();                                   // funded history is not noise
    expect(g.total).toBe(g.include.reduce((a, i) => a + i.amount, 0)); expect(g.suggestedLoanAmount).toBe(g.total);
    expect(suggestDraw(s, payson().id, '2026-07-10').exclude.find((x) => x.invoiceNumber === 'BE-2207')!.why).toContain('after the draw date');
  });
  it('still suggests an invoice whose waiver is missing, says so, and lowers its confidence', () => {
    const g = suggestDraw(s, payson().id, '2026-12-30', draft().id), app4 = g.include.find((i) => i.invoiceNumber === 'RB-PAYAPP-04')!;
    expect(app4.why).toContain('LIEN WAIVER MISSING'); expect(g.notes.join(' ')).toContain('lacks a lien waiver');
    expect(g.confidence).toBeLessThan(suggestDraw(s, payson().id, '2026-12-30').confidence);
  });
  it('caps the suggested loan request at availability and says equity is needed for the rest', () => {
    s.loans.find((l) => l.id === 'LOAN-PAYSON')!.commitment = usd(3000000) + INT;
    const g = suggestDraw(s, payson().id, '2026-12-30');
    expect(g.suggestedLoanAmount).toBe(usd(400000)); expect(g.notes.join(' ')).toContain('would need equity');
  });
  it('review lists missing waivers and mismatches with the project records', () => {
    const r = reviewDraw(s, draft().id, '2026-12-30'), kinds = r.findings.map((f) => f.kind);
    expect(r.missingWaivers.length).toBe(1); expect(r.findings[0]).toMatchObject({ severity: 'high', kind: 'Lien waiver' });
    expect(kinds).toContain('Change orders'); expect(kinds).toContain('Equity');     // CO-02 pending; 100% loan request while equity is still owed
    expect(kinds).not.toContain('Over budget'); expect(kinds).not.toContain('Amount changed');
    setBudgetTo('04-300', 400000);                                                    // tilt-up budget cut below what this draw bills
    bill('RB-PAYAPP-04').retainageHeld = 0;                                           // the invoice changed after it was added
    s.draws.find((d) => d.number === 3)!.items.forEach((i) => { s.bills.find((b) => b.id === i.billId)!.paid = 0; s.bills.find((b) => b.id === i.billId)!.status = 'approved'; });
    const k2 = reviewDraw(s, draft().id, '2026-12-30').findings.map((f) => f.kind);
    expect(k2).toContain('Over budget'); expect(k2).toContain('Amount changed'); expect(k2).toContain('Prior draw unpaid');
    expect(reviewDraw(s, s.draws[0].id, '2026-12-30').findings.filter((f) => f.severity === 'high')).toEqual([]);   // a clean, funded draw
  });
  it('only reads: calling the agent changes nothing, and it exports no way to act', () => {
    const before = JSON.stringify(s);
    suggestDraw(s, payson().id, '2026-12-30'); suggestDraw(s, payson().id, '2026-12-30', draft().id); for (const d of s.draws) reviewDraw(s, d.id, '2026-12-30');
    expect(JSON.stringify(s)).toBe(before);
    expect(Object.keys(drawAgent).sort()).toEqual(['reviewDraw', 'suggestDraw']);
  });
});
function setBudgetTo(code: string, dollars: number) { s.budgetLines.find((b) => b.projectId === payson().id && b.costCodeId === `CC-${code}`)!.original = usd(dollars); }

describe('forecast overrides', () => {
  const row = (code: string) => budgetReport(s, payson().id).rows.find((r) => r.costCode.code === code)!;
  it('replaces the cost to complete for one cost code and keeps the calculated figure beside it', () => {
    const before = row('06-200'), t0 = budgetReport(s, payson().id).totals;
    expect(before).toMatchObject({ overridden: false, calcToComplete: usd(690000), toComplete: usd(690000), forecastAtCompletion: usd(690000), variance: 0 });
    overrideForecast(s, U('U-MORGAN'), { projectId: payson().id, costCodeId: 'CC-06-200', toComplete: usd(735000), reason: 'Switchgear quote came in higher' });
    expect(row('06-200')).toMatchObject({ overridden: true, calcToComplete: usd(690000), calcForecast: usd(690000), toComplete: usd(735000), forecastAtCompletion: usd(735000), variance: usd(-45000), overrideBy: 'U-MORGAN', overrideReason: 'Switchgear quote came in higher' });
    const t1 = budgetReport(s, payson().id).totals;
    expect(t1.calcForecast).toBe(t0.forecastAtCompletion); expect(t1.forecastAtCompletion).toBe(t0.forecastAtCompletion + usd(45000)); expect(t1.variance).toBe(usd(-90000));
    expect([t1.revisedBudget, t1.revisedCommitments, t1.actual, t1.remainingCommitments]).toEqual([t0.revisedBudget, t0.revisedCommitments, t0.actual, t0.remainingCommitments]);
    expect(row('03-100').variance).toBe(usd(-45000));                                 // other cost codes are untouched
    tiesOut();
  });
  it('works on top of actual cost: forecast = incurred + the override', () => {
    overrideForecast(s, U('U-MORGAN'), { projectId: payson().id, costCodeId: 'CC-04-100', toComplete: usd(50000), reason: 'Flatwork scope reduced' });
    expect(row('04-100')).toMatchObject({ actual: usd(1330000), toComplete: usd(50000), forecastAtCompletion: usd(1380000), variance: usd(70000), calcForecast: usd(1450000) });
  });
  it('flows into the dashboard and the assistant', () => {
    overrideForecast(s, U('U-MORGAN'), { projectId: payson().id, costCodeId: 'CC-06-200', toComplete: usd(735000), reason: 'x' });
    expect(ask(s, U('U-RILEY'), 'Which development projects are projected to exceed budget?', undefined, '2026-12-30').headline).toContain('Payson Flex Industrial by $90,000');
  });
  it('needs a reason and a project role; clearing returns to the calculated forecast', () => {
    const go = (who: string, reason = 'r', toComplete = usd(1)) => code(() => overrideForecast(s, U(who), { projectId: payson().id, costCodeId: 'CC-06-200', toComplete, reason }));
    expect(go('U-AVERY')).toBe('forbidden_role'); expect(go('U-TAYLOR')).toBe('forbidden_entity'); expect(go('U-MORGAN', '  ')).toBe('reason_required'); expect(go('U-MORGAN', 'r', -1)).toBe('bad_amount');
    expect(code(() => clearForecastOverride(s, U('U-MORGAN'), { projectId: payson().id, costCodeId: 'CC-06-200' }))).toBe('no_override');
    expect(go('U-MORGAN')).toBe('no error'); expect(row('06-200').overridden).toBe(true);
    clearForecastOverride(s, U('U-RILEY'), { projectId: payson().id, costCodeId: 'CC-06-200' });
    expect(row('06-200')).toMatchObject({ overridden: false, forecastAtCompletion: usd(690000), variance: 0 });
    expect(budgetReport(s, payson().id).totals.variance).toBe(usd(-45000));
  });
});

describe('Phase 2 through the server and database', () => {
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

  it('runs a release and a draw end to end as commands, and the stored data still ties out', async () => {
    const s0 = await readState(db, org), contractId = s0.contracts.find((c) => c.number === 'PF-GC-001')!.id, draw = s0.draws.find((d) => d.status === 'draft')!;
    const rel = await as('morgan', 'retainage.request', { contractId, bps: 5000, date: '2026-12-20', note: 'Half of what is available' });
    if (!rel.ok) throw new Error(rel.message);
    const releaseId = (rel.result as { id: string; amount: number }).id; expect((rel.result as { amount: number }).amount).toBe(7925000);
    expect(await as('morgan', 'retainage.approve', { releaseId })).toMatchObject({ ok: false, code: 'cannot_approve' });
    expect((await as('riley', 'retainage.approve', { releaseId })).ok).toBe(true);
    expect(await as('riley', 'draw.submit', { drawId: draw.id })).toMatchObject({ ok: false, code: 'waiver_missing' });
    expect(await as('morgan', 'draw.submit', { drawId: draw.id, acknowledgeMissingWaivers: true })).toMatchObject({ ok: false, code: 'forbidden_role' });
    expect(await as('taylor', 'draw.submit', { drawId: draw.id, acknowledgeMissingWaivers: true })).toMatchObject({ ok: false, code: 'forbidden_entity' });
    for (const [name, input] of [['draw.submit', { drawId: draw.id, acknowledgeMissingWaivers: true }], ['draw.lenderApprove', { drawId: draw.id, date: '2026-12-22' }], ['draw.fund', { drawId: draw.id, date: '2026-12-23' }]] as const)
      expect((await as('riley', name, input)).ok, name).toBe(true);
    const s1 = await readState(db, org), ids = s1.entities.map((e) => e.id);
    for (const c of controlChecks(s1, ids)) expect(c.difference, c.label).toBe(0);
    expect(drawTieOut(s1, 'LOAN-PAYSON')).toMatchObject({ draws: 391500000, difference: 0 });
    expect(retainagePosition(s1, contractId)).toMatchObject({ released: 11925000, held: 9925000 });
    const row = (await pg.query<Record<string, unknown>>(`select status, loan_amount::int, je_id, waivers_acknowledged from draws where org_id = $1 and id = $2`, [org, draw.id])).rows[0];
    expect(row).toMatchObject({ status: 'funded', loan_amount: 131500000, waivers_acknowledged: true }); expect(row.je_id).toBeTruthy();
  });
  it('the database itself refuses a second draw for the same invoice, an over-release, self-approval, and edits to a funded draw', async () => {
    const d = (await pg.query<{ id: string; bill_id: string }>(`select d.id, i.bill_id from draws d join draw_items i on i.org_id = d.org_id and i.draw_id = d.id where d.org_id = $1 and d.status = 'funded' limit 1`, [org])).rows[0];
    await pg.query(`insert into draws (org_id, id, project_id, entity_id, loan_id, number, date, status, loan_amount, created_by) select org_id, 'DRAW-X', project_id, entity_id, loan_id, 99, '2026-12-28', 'draft', 0, 'U-MORGAN' from draws where org_id = $1 and id = $2`, [org, d.id]);
    await expect(pg.query(`insert into draw_items (org_id, draw_id, position, bill_id, amount) values ($1, 'DRAW-X', 0, $2, 100)`, [org, d.bill_id])).rejects.toThrow(/duplicate key/);
    await expect(pg.query(`update draws set loan_amount = 1 where org_id = $1 and id = $2`, [org, d.id])).rejects.toThrow(/funded and cannot be changed/);
    await expect(pg.query(`delete from draw_items where org_id = $1 and draw_id = $2`, [org, d.id])).rejects.toThrow(/funded draw/);
    await expect(pg.query(`update draws set status = 'submitted' where org_id = $1 and id = 'DRAW-X'`, [org])).rejects.toThrow(/check/);            // no named submitter
    const c = (await pg.query<{ id: string; entity_id: string }>(`select id, entity_id from contracts where org_id = $1 and number = 'PF-GC-001'`, [org])).rows[0];
    const ins = (id: string, amount: number, decided: string | null) => pg.query(`insert into retainage_releases (org_id, id, contract_id, entity_id, date, amount, status, requested_by, decided_by) values ($1, $2, $3, $4, '2026-12-28', $5, 'pending', 'U-MORGAN', $6)`, [org, id, c.id, c.entity_id, amount, decided]);
    await expect(ins('RR-X1', 99999999, null)).rejects.toThrow(/exceeds the amount withheld/);
    await expect(ins('RR-X2', 100, 'U-MORGAN')).rejects.toThrow(/check/);
    await expect(pg.query(`update retainage_releases set status = 'approved', decided_by = 'U-RILEY' where org_id = $1 and status = 'pending'`, [org])).rejects.toThrow(/check/);   // approved needs its payable
  });
  it('a forecast override, and clearing it, survive the database round trip', async () => {
    const pid = (await readState(db, org)).projects.find((p) => p.entityId === 'E-PAYSON')!.id;
    expect((await as('morgan', 'forecast.override', { projectId: pid, costCodeId: 'CC-06-200', toComplete: 73500000, reason: 'Switchgear quote' })).ok).toBe(true);
    expect(budgetReport(await readState(db, org), pid).rows.find((r) => r.costCode.code === '06-200')).toMatchObject({ overridden: true, toComplete: 73500000, overrideBy: 'U-MORGAN' });
    await expect(pg.query(`update budget_lines set forecast_reason = null where org_id = $1 and forecast_to_complete is not null`, [org])).rejects.toThrow(/check/);   // no override without a reason
    expect((await as('riley', 'forecast.clear', { projectId: pid, costCodeId: 'CC-06-200' })).ok).toBe(true);
    expect((await pg.query(`select forecast_to_complete, forecast_reason, forecast_by from budget_lines where org_id = $1 and project_id = $2 and cost_code_id = 'CC-06-200'`, [org, pid])).rows[0]).toEqual({ forecast_to_complete: null, forecast_reason: null, forecast_by: null });
    expect(budgetReport(await readState(db, org), pid).rows.find((r) => r.costCode.code === '06-200')!.overridden).toBe(false);
  });
  it('removing a bank match is saved as removed (a cleared field becomes empty, not left as it was)', async () => {
    const t = (await readState(db, org)).bankTxns.find((x) => x.matchedLineId && x.bankAccountId === 'BANK-PAYSON')!;
    expect((await as('riley', 'bank.unmatch', { txnId: t.id })).ok).toBe(true);
    expect((await pg.query(`select matched_line_id, matched_by, matched_at from bank_transactions where org_id = $1 and id = $2`, [org, t.id])).rows[0]).toEqual({ matched_line_id: null, matched_by: null, matched_at: null });
    expect((await as('riley', 'bank.acceptMatch', { txnId: t.id, lineId: t.matchedLineId })).ok).toBe(true);                        // and it can be matched again
  });
  it('command names are the only way in: the AI layer has no draw or release command', () => {
    const s = seedState(), riley = user(s, 'U-RILEY');
    expect(code(() => runCommand(s, riley, 'draw.autoSubmit', {}))).toBe('unknown_command');
    expect(code(() => runCommand(s, riley, 'draw.fund', { drawId: s.draws[0].id, date: '2026-12-23', loanAmount: 1 }))).toBe('bad_input');   // cannot smuggle an amount in
  });
});
