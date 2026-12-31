// Phase 4, part C: leases, monthly billing from leases, and CAM/NNN reconciliation.
// A lease is a record. Billing a month creates ordinary AR invoices (which post Dr receivable, Cr revenue) through the
// same function every other invoice uses. A reconciliation compares recoverable expenses in the ledger with the estimates
// billed; approving it invoices tenants who owe and carries credits forward against later estimates. This follows common
// practice and reads the lease terms entered here, not the lease documents. Nothing can be started by an AI agent.
import { createInvoice } from './ar';
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { isPeriod, periodEnd, periodStart } from './interest';
import { isPeriodClosed } from './ledger';
import { fmt, type Cents } from './money';
import type { CamLine, CamReconciliation, ID, ISODate, Lease, LeaseBilling, Property, State, User } from './types';

export const RENT_ACCOUNT = '4000', CAM_ACCOUNT = '4100', DEFAULT_RECOVERABLE = ['6000', '6100', '6200', '6300', '6400'];
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const days = (a: ISODate, b: ISODate) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;          // inclusive
const later = (a: ISODate, b: ISODate) => (a > b ? a : b), earlier = (a: ISODate, b: ISODate) => (a < b ? a : b);
const property = (s: State, id: ID): Property => must(s.properties.find((p) => p.id === id), 'Property');
const lease = (s: State, id: ID): Lease => must(s.leases.find((l) => l.id === id), 'Lease');

// ---------------------------------------------------------------- Leases
export interface LeaseInput { customerId: ID; suite: string; sf: number; startDate: ISODate; endDate: ISODate; baseRent: Cents; escalationBps: number; freeRentMonths: number; recovery: 'nnn' | 'gross'; /** defaults to the suite's share of the building's area */ proRataBps?: number; camEstimate: Cents; securityDeposit: Cents; note?: string }
export function createLease(s: State, actor: User, input: LeaseInput): Lease {
  const c = must(s.customers.find((x) => x.id === input.customerId), 'Tenant'); assertAccess(actor, c.entityId); assertRole(actor, 'record leases', 'accounting', 'controller', 'pm');
  if (c.type !== 'tenant' || !c.propertyId) fail('not_a_tenant', `${c.name} is not a tenant of a property`);
  const p = property(s, c.propertyId!), int = (v: unknown) => Number.isSafeInteger(v);
  if (!input.suite?.trim()) fail('suite_required', 'Say which suite or space is leased');
  if (!isDate(input.startDate) || !isDate(input.endDate) || input.endDate <= input.startDate) fail('bad_date', 'The lease needs a start date and a later end date');
  if (!int(input.sf) || input.sf <= 0 || input.sf > p.sf) fail('bad_area', `The leased area must be between 1 and the building's ${p.sf.toLocaleString('en-US')} square feet`);
  if (!int(input.baseRent) || input.baseRent <= 0) fail('bad_amount', 'Base rent must be more than zero');
  if (!int(input.escalationBps) || input.escalationBps < 0 || input.escalationBps > 2000) fail('bad_percent', 'The yearly increase is between 0% and 20%');
  if (!int(input.freeRentMonths) || input.freeRentMonths < 0 || input.freeRentMonths > 24) fail('bad_input', 'Free rent is between 0 and 24 months');
  if (input.recovery !== 'nnn' && input.recovery !== 'gross') fail('bad_input', 'A lease is NNN or gross');
  if (!int(input.camEstimate) || input.camEstimate < 0 || !int(input.securityDeposit) || input.securityDeposit < 0) fail('bad_amount', 'The estimate and the deposit must be zero or more');
  if (input.recovery === 'gross' && input.camEstimate !== 0) fail('gross_has_no_cam', 'A gross lease has no expense estimate; the tenant does not reimburse operating expenses');
  const proRataBps = input.recovery === 'gross' ? 0 : input.proRataBps ?? Math.round((input.sf * 10000) / p.sf);
  if (!int(proRataBps) || proRataBps < 0 || proRataBps > 10000) fail('bad_percent', 'The share of expenses is between 0% and 100%');
  const overlap = s.leases.filter((l) => l.propertyId === p.id && l.status === 'active' && l.startDate <= input.endDate && input.startDate <= l.endDate);
  if (overlap.some((l) => l.suite.toLowerCase() === input.suite.trim().toLowerCase())) fail('suite_taken', `Suite ${input.suite.trim()} is already leased for part of that term`);
  if (overlap.reduce((a, l) => a + l.sf, 0) + input.sf > p.sf) fail('over_building', `Leases for that term would add up to more than the building's ${p.sf.toLocaleString('en-US')} square feet`);
  if (overlap.reduce((a, l) => a + l.proRataBps, 0) + proRataBps > 10000) fail('over_100', 'Tenants\' shares of expenses for that term would add up to more than 100%');
  const l: Lease = { id: nextId(s, 'LSE'), customerId: c.id, entityId: c.entityId, propertyId: p.id, suite: input.suite.trim(), sf: input.sf, startDate: input.startDate, endDate: input.endDate, baseRent: input.baseRent, escalationBps: input.escalationBps, freeRentMonths: input.freeRentMonths,
    recovery: input.recovery, proRataBps, camEstimate: input.camEstimate, securityDeposit: input.securityDeposit, note: input.note?.trim() || undefined, status: 'active', createdBy: actor.id, createdAt: new Date().toISOString() };
  s.leases.push(l); c.monthlyRent = baseRentFor(l, input.startDate.slice(0, 7), true); c.leaseEnd = l.endDate;                   // the tenant record follows the lease
  audit(s, actor.id, 'lease.create', `${c.name}, suite ${l.suite}, ${l.sf.toLocaleString('en-US')} SF, ${l.startDate} to ${l.endDate}, ${fmt(l.baseRent)} a month`, { entityId: l.entityId, ref: l.id });
  return l;
}
export function endLease(s: State, actor: User, input: { leaseId: ID; endDate: ISODate; reason: string }): Lease {
  const l = lease(s, input.leaseId); assertAccess(actor, l.entityId); assertRole(actor, 'end leases', 'controller', 'executive');
  if (l.status !== 'active') fail('not_active', 'This lease has already ended');
  if (!isDate(input.endDate) || input.endDate < l.startDate || input.endDate > l.endDate) fail('bad_date', `The end date must be between ${l.startDate} and ${l.endDate}`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the lease is ending early');
  const lastBilled = s.leaseBillings.filter((b) => b.leaseId === l.id).map((b) => b.period).sort().pop();
  if (lastBilled && periodStart(lastBilled) > input.endDate) fail('billed_after', `${lastBilled} has already been billed on this lease; it cannot end before then`);
  l.endDate = input.endDate; l.status = 'ended'; l.endedBy = actor.id; l.endReason = input.reason.trim();
  const c = s.customers.find((x) => x.id === l.customerId); if (c) c.leaseEnd = l.endDate;
  audit(s, actor.id, 'lease.endDate', `Lease ${l.id} ended ${l.endDate}: ${l.endReason}`, { entityId: l.entityId, ref: l.id });
  return l;
}
/** Whole lease years completed by the first day of the month. */
const leaseYear = (l: Lease, period: string): number => { const [y, m] = period.split('-').map(Number), [sy, sm] = l.startDate.split('-').map(Number); return Math.max(0, Math.floor(((y - sy) * 12 + (m - sm)) / 12)); };
/** Base rent for a month: the first-year rent raised on each anniversary, nothing during free rent, and by the day in a first or last part-month. */
export function baseRentFor(l: Lease, period: string, ignoreFreeRent = false): Cents {
  const first = periodStart(period), last = periodEnd(period), from = later(first, l.startDate), to = earlier(last, l.endDate);
  if (from > to) return 0;
  const [y, m] = period.split('-').map(Number), [sy, sm] = l.startDate.split('-').map(Number), monthIndex = (y - sy) * 12 + (m - sm);
  if (!ignoreFreeRent && monthIndex < l.freeRentMonths) return 0;
  let rent = l.baseRent; for (let i = 0; i < leaseYear(l, period); i++) rent = Math.round((rent * (10000 + l.escalationBps)) / 10000);
  return Math.round((rent * days(from, to)) / days(first, last));
}
export const camEstimateFor = (l: Lease, period: string): Cents => { const first = periodStart(period), last = periodEnd(period), from = later(first, l.startDate), to = earlier(last, l.endDate); return l.recovery !== 'nnn' || from > to ? 0 : Math.round((l.camEstimate * days(from, to)) / days(first, last)); };

export interface RentRollRow { lease: Lease; tenant: string; property: Property; rent: Cents; cam: Cents; rentPerSfYear: Cents; monthsLeft: number; nextIncrease?: { date: ISODate; rent: Cents } }
export interface RentRoll { rows: RentRollRow[]; leasedSf: number; buildingSf: number; occupancyBps: number; monthlyRent: Cents; monthlyCam: Cents; /** base rent weighted years to expiry */ waltYears: number }
/** Leases in force on a date, with the rent in effect that month. */
export function rentRoll(s: State, entityIds: ID[], asOf: ISODate): RentRoll {
  const period = asOf.slice(0, 7), props = s.properties.filter((p) => entityIds.includes(p.entityId));
  const rows = s.leases.filter((l) => entityIds.includes(l.entityId) && l.startDate <= asOf && l.endDate >= asOf).map((l): RentRollRow => {
    const rent = baseRentFor(l, period), [sy, sm, sd] = l.startDate.split('-').map(Number), nextY = sy + leaseYear(l, period) + 1, date = `${nextY}-${String(sm).padStart(2, '0')}-${String(sd).padStart(2, '0')}`;
    return { lease: l, tenant: s.customers.find((c) => c.id === l.customerId)?.name ?? '', property: property(s, l.propertyId), rent, cam: camEstimateFor(l, period), rentPerSfYear: Math.round((rent * 12) / l.sf), monthsLeft: Math.max(0, Math.round(days(asOf, l.endDate) / 30.4)),
      nextIncrease: l.escalationBps > 0 && date <= l.endDate ? { date, rent: baseRentFor({ ...l, freeRentMonths: 0 }, date.slice(0, 7)) } : undefined };
  }).sort((a, b) => a.property.name.localeCompare(b.property.name) || a.lease.suite.localeCompare(b.lease.suite, undefined, { numeric: true }));
  const leasedSf = rows.reduce((a, r) => a + r.lease.sf, 0), buildingSf = props.reduce((a, p) => a + p.sf, 0), monthlyRent = rows.reduce((a, r) => a + r.rent, 0);
  const full = rows.reduce((a, r) => a + baseRentFor(r.lease, period, true), 0), walt = full > 0 ? rows.reduce((a, r) => a + (baseRentFor(r.lease, period, true) * days(asOf, r.lease.endDate)) / 365.25, 0) / full : 0;
  return { rows, leasedSf, buildingSf, occupancyBps: buildingSf > 0 ? Math.round((leasedSf * 10000) / buildingSf) : 0, monthlyRent, monthlyCam: rows.reduce((a, r) => a + r.cam, 0), waltYears: Math.round(walt * 10) / 10 };
}

// ---------------------------------------------------------------- Monthly billing
const creditFor = (s: State, leaseId: ID): Cents => s.camReconciliations.filter((r) => r.status === 'approved').reduce((a, r) => a + (r.lines.find((l) => l.leaseId === leaseId)?.creditRemaining ?? 0), 0);
export interface BillingRow { lease: Lease; tenant: string; rent: Cents; cam: Cents; /** reconciliation credit that would be used against the estimate */ credit: Cents; total: Cents; status: 'to_bill' | 'billed' | 'invoiced_by_hand' | 'nothing_due'; invoiceId?: ID }
export interface BillingPreview { property: Property; period: string; rows: BillingRow[]; toBill: Cents; count: number; periodClosed: boolean }
/** What billing a month would create, lease by lease. Read-only. */
export function billingPreview(s: State, propertyId: ID, period: string): BillingPreview {
  const p = property(s, propertyId), first = periodStart(period), last = periodEnd(period);
  const rows = s.leases.filter((l) => l.propertyId === p.id && l.startDate <= last && l.endDate >= first).map((l): BillingRow => {
    const rent = baseRentFor(l, period), camFull = camEstimateFor(l, period), credit = Math.min(creditFor(s, l.id), camFull), cam = camFull - credit, total = rent + cam;
    const done = s.leaseBillings.find((b) => b.leaseId === l.id && b.period === period), tenant = s.customers.find((c) => c.id === l.customerId)?.name ?? '';
    const byHand = !done && s.arInvoices.find((i) => i.customerId === l.customerId && i.date >= first && i.date <= last && i.lines.some((x) => x.accountNumber === RENT_ACCOUNT));
    return { lease: l, tenant, rent, cam, credit, total, status: done ? 'billed' : byHand ? 'invoiced_by_hand' : total === 0 ? 'nothing_due' : 'to_bill', invoiceId: done?.invoiceId ?? (byHand ? byHand.id : undefined) };
  }).sort((a, b) => a.lease.suite.localeCompare(b.lease.suite, undefined, { numeric: true }));
  const todo = rows.filter((r) => r.status === 'to_bill');
  return { property: p, period, rows, toBill: todo.reduce((a, r) => a + r.total, 0), count: todo.length, periodClosed: isPeriodClosed(s, p.entityId, first) };
}
/** Create the month's invoices for every lease on a property that has not been billed for it. All of them or none. */
export function billMonth(s: State, actor: User, input: { propertyId: ID; period: string }): LeaseBilling[] {
  const p = property(s, input.propertyId); assertAccess(actor, p.entityId); assertRole(actor, 'bill rent', 'accounting', 'controller');
  if (!isPeriod(input.period)) fail('bad_period', `"${input.period}" is not a month (YYYY-MM)`);
  const pv = billingPreview(s, p.id, input.period), todo = pv.rows.filter((r) => r.status === 'to_bill');
  if (todo.length === 0) fail('nothing_to_bill', `Every lease at ${p.name} is already billed for ${input.period}, or has nothing due`);
  const out: LeaseBilling[] = [], first = periodStart(input.period);
  for (const r of todo) {
    const lines = [...(r.rent > 0 ? [{ accountNumber: RENT_ACCOUNT, amount: r.rent, description: `Base rent, suite ${r.lease.suite}` }] : []), ...(r.cam > 0 ? [{ accountNumber: CAM_ACCOUNT, amount: r.cam, description: `CAM / NNN estimate${r.credit ? ` (after ${fmt(r.credit)} reconciliation credit)` : ''}` }] : [])];
    const inv = createInvoice(s, actor, { customerId: r.lease.customerId, date: first, dueDate: `${input.period}-10`, description: `${input.period} rent, suite ${r.lease.suite}`, lines });
    let left = r.credit;                                                                                                    // use up the credit, oldest reconciliation first
    for (const rec of s.camReconciliations.filter((x) => x.status === 'approved')) { const l = rec.lines.find((x) => x.leaseId === r.lease.id); if (!l || left <= 0) continue; const use = Math.min(left, l.creditRemaining); l.creditRemaining -= use; left -= use; }
    const b: LeaseBilling = { id: nextId(s, 'LBL'), leaseId: r.lease.id, entityId: p.entityId, period: input.period, invoiceId: inv.id, baseRent: r.rent, cam: r.cam, creditApplied: r.credit, billedBy: actor.id };
    s.leaseBillings.push(b); out.push(b);
  }
  audit(s, actor.id, 'lease.bill_month', `${p.name} ${input.period}: ${out.length} invoice${out.length === 1 ? '' : 's'} for ${fmt(pv.toBill)}`, { entityId: p.entityId, ref: p.id });
  return out;
}

// ---------------------------------------------------------------- CAM / NNN reconciliation
const trueUpInvoices = (s: State): Set<ID> => new Set(s.camReconciliations.flatMap((r) => r.lines.map((l) => l.invoiceId).filter((x): x is ID => !!x)));
/** Recoverable expenses for the entity and period, by account, from the ledger. */
export function recoverablePool(s: State, entityId: ID, from: ISODate, to: ISODate, accounts: string[]): { number: string; name: string; amount: Cents }[] {
  return accounts.map((n) => { const a = s.accounts.find((x) => x.entityId === entityId && x.number === n); let amount = 0;
    if (a) for (const j of s.journal) if (j.entityId === entityId && j.date >= from && j.date <= to && j.kind !== 'closing') for (const l of j.lines) if (l.accountId === a.id) amount += l.debit - l.credit;
    return { number: n, name: a?.name ?? n, amount }; });
}
function camLines(s: State, p: Property, from: ISODate, to: ISODate, pool: Cents): CamLine[] {
  const skip = trueUpInvoices(s), total = days(from, to);
  return s.leases.filter((l) => l.propertyId === p.id && l.recovery === 'nnn' && l.startDate <= to && l.endDate >= from).map((l): CamLine => {
    const occupiedDays = days(later(from, l.startDate), earlier(to, l.endDate)), share = Math.round((((pool * l.proRataBps) / 10000) * occupiedDays) / total);
    let billed = 0; for (const i of s.arInvoices) if (i.customerId === l.customerId && i.date >= from && i.date <= to && !skip.has(i.id)) for (const x of i.lines) if (x.accountNumber === CAM_ACCOUNT) billed += x.amount;
    billed += s.leaseBillings.filter((b) => b.leaseId === l.id && periodStart(b.period) >= from && periodStart(b.period) <= to).reduce((a, b) => a + b.creditApplied, 0);   // a credit used counts as estimate billed
    return { leaseId: l.id, customerId: l.customerId, proRataBps: l.proRataBps, occupiedDays, share, billed, balance: share - billed, creditRemaining: 0 };
  });
}
export interface PrepareCamInput { propertyId: ID; fromDate: ISODate; toDate: ISODate; /** expense accounts treated as recoverable; defaults to the property operating accounts */ accounts?: string[] }
/** Work out a reconciliation and save it as a draft. Posts nothing. Replaces an earlier draft for the same property and period. */
export function prepareCam(s: State, actor: User, input: PrepareCamInput): CamReconciliation {
  const p = property(s, input.propertyId); assertAccess(actor, p.entityId); assertRole(actor, 'prepare reconciliations', 'accounting', 'controller');
  if (!isDate(input.fromDate) || !isDate(input.toDate) || input.toDate <= input.fromDate || days(input.fromDate, input.toDate) > 366) fail('bad_date', 'Enter a period of up to one year');
  if (s.properties.filter((x) => x.entityId === p.entityId).length > 1) fail('multi_property', 'This entity owns more than one property, so its expenses cannot be assigned to one building here');
  const accounts = [...new Set((input.accounts ?? DEFAULT_RECOVERABLE).map(String))];
  if (accounts.length === 0) fail('no_accounts', 'Choose at least one recoverable expense account');
  for (const n of accounts) { const a = s.accounts.find((x) => x.entityId === p.entityId && x.number === n); if (!a || a.type !== 'expense') fail('not_expense', `${n} is not an expense account of this entity`); }
  const clash = s.camReconciliations.find((r) => r.propertyId === p.id && r.status === 'approved' && r.fromDate <= input.toDate && input.fromDate <= r.toDate);
  if (clash) fail('already_reconciled', `${clash.fromDate} to ${clash.toDate} is already reconciled and approved for this property`);
  const pool = recoverablePool(s, p.entityId, input.fromDate, input.toDate, accounts).reduce((a, x) => a + x.amount, 0), lines = camLines(s, p, input.fromDate, input.toDate, pool);
  if (lines.length === 0) fail('no_nnn_leases', 'No NNN lease was in force at this property in that period');
  for (const r of s.camReconciliations) if (r.propertyId === p.id && r.status === 'draft') r.status = 'discarded';
  const rec: CamReconciliation = { id: nextId(s, 'CAM'), propertyId: p.id, entityId: p.entityId, fromDate: input.fromDate, toDate: input.toDate, accounts, pool, lines, status: 'draft', preparedBy: actor.id, preparedAt: new Date().toISOString() };
  s.camReconciliations.push(rec);
  audit(s, actor.id, 'cam.prepare', `${p.name} ${rec.fromDate} to ${rec.toDate}: recoverable expenses ${fmt(pool)}, ${lines.length} tenant${lines.length === 1 ? '' : 's'} (draft)`, { entityId: p.entityId, ref: rec.id });
  return rec;
}
/** Lines whose figures no longer match the books (an expense, an invoice or a lease changed after the draft was prepared). */
export function camStale(s: State, rec: CamReconciliation): boolean {
  const p = property(s, rec.propertyId), pool = recoverablePool(s, rec.entityId, rec.fromDate, rec.toDate, rec.accounts).reduce((a, x) => a + x.amount, 0), now = camLines(s, p, rec.fromDate, rec.toDate, pool);
  return pool !== rec.pool || now.length !== rec.lines.length || now.some((l, i) => l.leaseId !== rec.lines[i].leaseId || l.share !== rec.lines[i].share || l.billed !== rec.lines[i].billed);
}
/** Approve a draft: invoice each tenant that owes, and hold each credit to come off that tenant's later estimates. */
export function approveCam(s: State, actor: User, input: { reconciliationId: ID; date: ISODate }): CamReconciliation {
  const rec = must(s.camReconciliations.find((r) => r.id === input.reconciliationId), 'Reconciliation'), p = property(s, rec.propertyId);
  assertAccess(actor, rec.entityId); assertRole(actor, 'approve reconciliations', 'controller');
  if (rec.status !== 'draft') fail('not_draft', `This reconciliation is ${rec.status}`);
  if (rec.preparedBy === actor.id) fail('self_approval', 'The person who prepared a reconciliation cannot approve it');
  if (!isDate(input.date) || input.date < rec.toDate) fail('bad_date', `The approval date must be on or after ${rec.toDate}, the end of the period`);
  if (camStale(s, rec)) fail('stale', 'Expenses, billing or leases have changed since this reconciliation was prepared. Prepare it again so it is worked out on current figures.');
  for (const l of rec.lines) {
    if (l.balance > 0) { const ls = lease(s, l.leaseId);
      l.invoiceId = createInvoice(s, actor, { customerId: l.customerId, date: input.date, dueDate: new Date(Date.parse(input.date) + 30 * 86400000).toISOString().slice(0, 10), description: `CAM / NNN reconciliation ${rec.fromDate} to ${rec.toDate}, suite ${ls.suite}`,
        lines: [{ accountNumber: CAM_ACCOUNT, amount: l.balance, description: `Reconciliation: share ${fmt(l.share)} less estimates billed ${fmt(l.billed)}` }] }).id; }
    else if (l.balance < 0) l.creditRemaining = -l.balance;
  }
  rec.status = 'approved'; rec.approvedBy = actor.id; rec.approvedAt = new Date().toISOString();
  const owed = rec.lines.reduce((a, l) => a + Math.max(0, l.balance), 0), credits = rec.lines.reduce((a, l) => a + Math.max(0, -l.balance), 0);
  audit(s, actor.id, 'cam.approve', `${p.name} ${rec.fromDate} to ${rec.toDate}: ${fmt(owed)} invoiced to tenants, ${fmt(credits)} of credits to come off later estimates`, { entityId: rec.entityId, ref: rec.id });
  return rec;
}
export function discardCam(s: State, actor: User, input: { reconciliationId: ID }): CamReconciliation {
  const rec = must(s.camReconciliations.find((r) => r.id === input.reconciliationId), 'Reconciliation'); assertAccess(actor, rec.entityId); assertRole(actor, 'discard reconciliations', 'accounting', 'controller');
  if (rec.status !== 'draft') fail('not_draft', `Only a draft can be discarded; this one is ${rec.status}`);
  rec.status = 'discarded'; audit(s, actor.id, 'cam.discard', `Draft reconciliation ${rec.id} discarded`, { entityId: rec.entityId, ref: rec.id });
  return rec;
}
