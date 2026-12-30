import { approvalBlocker, openBalance } from '../../domain/ap';
import { invoiceOpen } from '../../domain/ar';
import { reconSummary } from '../../domain/banking';
import { daysBetween, hasRole } from '../../domain/core';
import { controlChecks, projectRollups } from '../../domain/metrics';
import { releaseBlocker } from '../../domain/retainage';
import { fmt } from '../../domain/money';
import type { State, User } from '../../domain/types';
import { Badge, Card, PageHead, Table } from '../components';
import { useCtx } from '../ctx';

interface Item { kind: string; tone: 'warn' | 'bad' | 'info'; text: string; page: string; params?: Record<string, unknown> }

/** Work waiting on this specific user, based on their roles and entity access. */
export function tasksFor(s: State, me: User, scope: string[]): Item[] {
  const out: Item[] = [], vendor = (id: string) => s.vendors.find((v) => v.id === id)?.name;
  for (const b of s.bills.filter((x) => scope.includes(x.entityId))) {
    if (b.status === 'awaiting_approval' && !approvalBlocker(b, me)) out.push({ kind: 'Approve bill', tone: 'warn', text: `${vendor(b.vendorId)} ${b.invoiceNumber} — ${fmt(b.total)}${b.flags.length ? ` · ${b.flags.length} flag(s)` : ''}`, page: 'ap-inbox', params: { bill: b.id } });
    if ((b.status === 'needs_review' || b.status === 'disputed') && hasRole(me, 'accounting', 'controller', 'pm')) out.push({ kind: b.status === 'disputed' ? 'Resolve dispute' : 'Review and submit', tone: 'info', text: `${vendor(b.vendorId)} ${b.invoiceNumber} — ${fmt(b.total)}`, page: 'ap-inbox', params: { bill: b.id } });
    if (b.status === 'scheduled' && hasRole(me, 'accounting', 'controller') && b.scheduledFor) out.push({ kind: 'Scheduled payment', tone: 'info', text: `${vendor(b.vendorId)} ${b.invoiceNumber} — ${fmt(openBalance(b))} on ${b.scheduledFor}`, page: 'ap-inbox', params: { bill: b.id } });
  }
  for (const r of s.retainageReleases.filter((x) => x.status === 'pending' && scope.includes(x.entityId))) if (!releaseBlocker(r, me)) out.push({ kind: 'Approve retainage release', tone: 'warn', text: `${s.contracts.find((c) => c.id === r.contractId)?.number} — ${fmt(r.amount)} · ${r.note}`, page: 'retainage', params: { tab: 'releases' } });
  for (const d of s.draws.filter((x) => scope.includes(x.entityId))) {
    const label = `Draw #${d.number} ${s.projects.find((p) => p.id === d.projectId)?.name} — ${fmt(d.loanAmount)} from loan`;
    if (d.status === 'draft' && hasRole(me, 'controller', 'executive')) out.push({ kind: 'Submit draw', tone: 'warn', text: label, page: 'draws', params: { project: d.projectId, draw: d.id } });
    if (d.status === 'submitted' && hasRole(me, 'controller', 'executive')) out.push({ kind: 'Record lender approval', tone: 'info', text: label, page: 'draws', params: { project: d.projectId, draw: d.id } });
    if (d.status === 'lender_approved' && hasRole(me, 'controller')) out.push({ kind: 'Record draw funding', tone: 'info', text: label, page: 'draws', params: { project: d.projectId, draw: d.id } });
  }
  if (hasRole(me, 'controller', 'executive')) for (const co of s.changeOrders.filter((c) => c.status === 'pending')) { const c = s.contracts.find((x) => x.id === co.contractId)!; if (scope.includes(c.entityId)) out.push({ kind: 'Decide change order', tone: 'warn', text: `${co.number} on ${c.number} — ${fmt(co.amount)} · ${co.description}`, page: 'contracts', params: { contract: c.id } }); }
  if (hasRole(me, 'controller')) for (const v of s.vendors.filter((x) => !x.bankVerified)) out.push({ kind: 'Verify vendor bank details', tone: 'info', text: v.name, page: 'ap-inbox', params: { tab: 'vendors', q: v.name } });
  if (hasRole(me, 'accounting', 'controller')) for (const b of s.bankAccounts.filter((x) => scope.includes(x.entityId))) { const n = reconSummary(s, b.id).unmatchedBank.length; if (n) out.push({ kind: 'Reconcile', tone: 'info', text: `${b.name}: ${n} unmatched bank item${n > 1 ? 's' : ''}`, page: 'reconciliation', params: { bank: b.id } }); }
  return out;
}

export function alertsFor(s: State, scope: string[], asOf: string): Item[] {
  const out: Item[] = [];
  for (const c of controlChecks(s, scope)) if (c.difference !== 0) out.push({ kind: 'Tie-out', tone: 'bad', text: `${c.label} differs by ${fmt(c.difference)}`, page: 'close' });
  for (const r of projectRollups(s, scope, asOf)) if (r.variance < 0) out.push({ kind: 'Budget', tone: 'bad', text: `${r.name} is forecast ${fmt(-r.variance, { cents: false })} over budget`, page: 'budgets', params: { project: r.projectId } });
  for (const c of s.contracts.filter((x) => scope.includes(x.entityId))) { const p = s.changeOrders.filter((co) => co.contractId === c.id && co.status === 'pending'); if (p.length) out.push({ kind: 'Change orders', tone: 'warn', text: `${c.number}: ${p.length} pending, ${fmt(p.reduce((a, x) => a + x.amount, 0), { cents: false })}`, page: 'contracts', params: { contract: c.id } }); }
  for (const l of s.loans.filter((x) => scope.includes(x.entityId))) { const m = Math.round(daysBetween(asOf, l.maturity) / 30.4); if (m <= 18) out.push({ kind: 'Debt maturity', tone: m <= 12 ? 'bad' : 'warn', text: `${l.collateral} loan matures ${l.maturity} (${m} months)`, page: 'debt' }); }
  const late = s.arInvoices.filter((i) => scope.includes(i.entityId) && invoiceOpen(i) > 0 && i.dueDate < asOf);
  const byCust = new Map<string, number>(); for (const i of late) byCust.set(i.customerId, (byCust.get(i.customerId) ?? 0) + invoiceOpen(i));
  for (const [cid, amt] of byCust) out.push({ kind: 'Past-due receivable', tone: 'warn', text: `${s.customers.find((c) => c.id === cid)?.name}: ${fmt(amt)} past due`, page: 'ar', params: { tab: 'aging' } });
  for (const b of s.bills.filter((x) => scope.includes(x.entityId) && openBalance(x) > 0 && x.dueDate < asOf)) out.push({ kind: 'Past-due payable', tone: 'warn', text: `${s.vendors.find((v) => v.id === b.vendorId)?.name} ${b.invoiceNumber}: ${fmt(openBalance(b))} was due ${b.dueDate}`, page: 'ap-inbox', params: { bill: b.id } });
  for (const b of s.bills.filter((x) => scope.includes(x.entityId) && x.flags.length && !['paid', 'rejected'].includes(x.status) && !x.jeId)) out.push({ kind: 'Invoice flags', tone: 'warn', text: `${s.vendors.find((v) => v.id === b.vendorId)?.name} ${b.invoiceNumber}: ${b.flags[0]}`, page: 'ap-inbox', params: { bill: b.id } });
  for (const v of s.vendors) { if (v.coiExpires && v.coiExpires < asOf) out.push({ kind: 'Insurance', tone: 'warn', text: `${v.name}: certificate expired ${v.coiExpires}`, page: 'ap-inbox', params: { tab: 'vendors', q: v.name } }); if (!v.w9OnFile) out.push({ kind: 'W-9', tone: 'warn', text: `${v.name}: no W-9 on file`, page: 'ap-inbox', params: { tab: 'vendors', q: v.name } }); }
  for (const c of s.customers.filter((x) => scope.includes(x.entityId) && x.leaseEnd)) { const m = Math.round(daysBetween(asOf, c.leaseEnd!) / 30.4); if (m <= 12) out.push({ kind: 'Lease expiry', tone: 'warn', text: `${c.name}: lease ends ${c.leaseEnd} (${m} months)`, page: 'rent-roll' }); }
  return out;
}

function List({ items, empty }: { items: Item[]; empty: string }) {
  const { go } = useCtx();
  return <Card><Table rows={items} onRow={(i) => go(i.page, i.params)} empty={empty} cols={[{ header: 'Type', cell: (i) => <Badge tone={i.tone}>{i.kind}</Badge>, width: 200 }, { header: 'Detail', cell: (i) => i.text }]} /></Card>;
}
export function Tasks() {
  const { s, me, scope } = useCtx();
  return <div className="grid"><PageHead title="My Tasks" sub={`Items waiting on ${me.name} (${me.roles.join(', ')}), based on role and entity access. Switch user in the top bar to see another person's queue.`} /><List items={tasksFor(s, me, scope)} empty="Nothing is waiting on you." /></div>;
}
export function Notifications() {
  const { s, scope, asOf } = useCtx();
  return <div className="grid"><PageHead title="Notifications" sub="Conditions detected in the current data. These are recomputed on every view; nothing is emailed or pushed in this build." /><List items={alertsFor(s, scope, asOf)} empty="No alerts." /></div>;
}
