// Phase 4, part C: leases and the rent roll, billing a month from leases, and CAM/NNN reconciliation.
import { useState } from 'react';
import { invoiceOpen } from '../../domain/ar';
import { DEFAULT_RECOVERABLE, baseRentFor, billingPreview, camStale, recoverablePool, rentRoll } from '../../domain/leases';
import { fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const Note = () => <p className="muted small" style={{ margin: 0 }}>Lease terms here are what a person entered, not a reading of the lease document. Rent uses one yearly percentage increase on the anniversary; expense recovery uses one fixed share of one pool. Base years, caps, gross-ups, administrative fees, percentage rent and straight-line rent are not modeled. Not reviewed by a CPA or counsel.</p>;
function useProperty() {
  const { s, scope, params } = useCtx(); const props = s.properties.filter((p) => scope.includes(p.entityId));
  const [id, setId] = useState<ID>((params.property as ID) ?? props[0]?.id ?? ''); const prop = props.find((p) => p.id === id) ?? props[0];
  return { prop, picker: <select value={prop?.id} onChange={(e) => setId(e.target.value)} aria-label="Property">{props.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select> };
}

export function LeaseRentRoll() {
  const { s, scope, asOf, toast, go } = useCtx(); const rr = rentRoll(s, scope, asOf);
  const open = (cid: ID) => s.arInvoices.filter((i) => i.customerId === cid).reduce((a, i) => a + invoiceOpen(i), 0);
  return (
    <div className="grid">
      <PageHead title="Rent Roll" sub={`Leases in force on ${asOf}, with the rent in effect this month. From the lease records.`}><CopyCsv toast={toast} header={['Property', 'Suite', 'Tenant', 'SF', 'Start', 'End', 'Monthly base rent', 'Annual rent per SF', 'Monthly expense estimate', 'Recovery', 'Share %', 'Next increase', 'Rent after increase', 'Deposit', 'Open balance']}
        rows={rr.rows.map((r) => [r.property.name, r.lease.suite, r.tenant, r.lease.sf, r.lease.startDate, r.lease.endDate, r.rent / 100, r.rentPerSfYear / 100, r.cam / 100, r.lease.recovery, r.lease.proRataBps / 100, r.nextIncrease?.date ?? '', r.nextIncrease ? r.nextIncrease.rent / 100 : '', r.lease.securityDeposit / 100, open(r.lease.customerId) / 100])} /></PageHead>
      <div className="kpis">{([['Leased area', `${rr.leasedSf.toLocaleString('en-US')} of ${rr.buildingSf.toLocaleString('en-US')} SF`], ['Occupancy', `${rr.occupancyBps / 100}%`], ['Monthly base rent', fmt(rr.monthlyRent, { cents: false })], ['Monthly expense estimates', fmt(rr.monthlyCam, { cents: false })], ['Weighted lease term left', `${rr.waltYears} years`]] as const).map(([l, v]) => <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{v}</div></div>)}</div>
      <Card><div className="table-wrap"><table><thead><tr><th>Property</th><th>Suite</th><th>Tenant</th><th className="num">SF</th><th>Term</th><th className="num">Monthly base rent</th><th className="num">Per SF a year</th><th className="num">Expense estimate</th><th>Next increase</th><th className="num">Open balance</th></tr></thead>
        <tbody>{rr.rows.length === 0 && <tr><td colSpan={10} className="muted">No leases in force in this scope.</td></tr>}
          {rr.rows.map((r) => <tr key={r.lease.id} className="clickable" onClick={() => go('leases', { property: r.property.id })}><td>{r.property.name}</td><td>{r.lease.suite}</td><td>{r.tenant}</td><td className="num">{r.lease.sf.toLocaleString('en-US')}</td>
            <td className="small">{r.lease.startDate} to {r.lease.endDate} {r.monthsLeft <= 12 && <Badge tone="warn">{r.monthsLeft} mo left</Badge>}</td><td className="num">{fmt(r.rent)}</td><td className="num">{fmt(r.rentPerSfYear)}</td><td className="num">{r.lease.recovery === 'nnn' ? fmt(r.cam) : <span className="muted small">gross</span>}</td>
            <td className="small">{r.nextIncrease ? `${r.nextIncrease.date}: ${fmt(r.nextIncrease.rent)}` : '—'}</td><td className="num">{open(r.lease.customerId) ? fmt(open(r.lease.customerId)) : ''}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan={3}>Total</td><td className="num">{rr.leasedSf.toLocaleString('en-US')}</td><td /><td className="num">{fmt(rr.monthlyRent)}</td><td /><td className="num">{fmt(rr.monthlyCam)}</td><td /><td className="num">{fmt(rr.rows.reduce((a, r) => a + open(r.lease.customerId), 0))}</td></tr></tfoot></table></div></Card>
      <Note />
    </div>
  );
}

export function Leases() {
  const { s, run, asOf, toast, go, params } = useCtx(); const can = useCan(); const { prop, picker } = useProperty();
  const [tab, setTab] = useState<'leases' | 'billing'>((params.tab as 'leases') ?? 'leases'); const [period, setPeriod] = useState(asOf.slice(0, 7) < '2027-01' ? '2027-01' : asOf.slice(0, 7));
  const [f, setF] = useState({ customerId: '', suite: '', sf: '', start: '', end: '', rent: '', esc: '3', free: '0', recovery: 'nnn', cam: '', deposit: '' }); const [end, setEnd] = useState<Record<string, { date: string; reason: string }>>({});
  if (!prop) return <div className="grid"><PageHead title="Leases" /><Card pad><p className="muted">No property in this scope.</p></Card></div>;
  const leases = s.leases.filter((l) => l.propertyId === prop.id).sort((a, b) => a.suite.localeCompare(b.suite, undefined, { numeric: true })), tenants = s.customers.filter((c) => c.type === 'tenant' && c.propertyId === prop.id), name = (id: ID) => s.customers.find((c) => c.id === id)?.name ?? '';
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(period), pv = ok ? billingPreview(s, prop.id, period) : undefined;
  const sf = Number(f.sf), rent = parse(f.rent), cam = f.recovery === 'gross' ? 0 : f.cam.trim() ? parse(f.cam) : 0, dep = f.deposit.trim() ? parse(f.deposit) : 0, esc = Number(f.esc), free = Number(f.free);
  const okF = !!f.customerId && !!f.suite.trim() && Number.isInteger(sf) && sf > 0 && !!f.start && !!f.end && rent !== null && rent > 0 && cam !== null && dep !== null && esc >= 0 && Number.isInteger(free) && free >= 0;
  const STATUS = { to_bill: ['to bill', 'warn'], billed: ['billed', 'ok'], invoiced_by_hand: ['already invoiced by hand', 'info'], nothing_due: ['nothing due', undefined] } as const;
  return (
    <div className="grid">
      <PageHead title="Leases" sub="Each tenant's lease: space, term, rent and how operating expenses are recovered. Billing a month creates that month's invoices from the leases.">{picker}</PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['leases', `Leases (${leases.filter((l) => l.status === 'active').length} active)`], ['billing', `Bill a month${pv && pv.count ? ` (${pv.count} to bill)` : ''}`]]} />
      {tab === 'leases' && <>
        <Card title={prop.name}><div className="table-wrap"><table><thead><tr><th>Suite</th><th>Tenant</th><th className="num">SF</th><th>Term</th><th className="num">First-year rent</th><th className="num">Rent this month</th><th className="num">Yearly increase</th><th>Recovery</th><th className="num">Estimate</th><th className="num">Deposit</th><th>End early</th></tr></thead>
          <tbody>{leases.length === 0 && <tr><td colSpan={11} className="muted">No leases recorded for this property.</td></tr>}
            {leases.map((l) => { const e = end[l.id] ?? { date: '', reason: '' }; return <tr key={l.id}><td>{l.suite}</td><td>{name(l.customerId)} {l.status === 'ended' && <Badge>ended</Badge>}</td><td className="num">{l.sf.toLocaleString('en-US')}</td><td className="small">{l.startDate} to {l.endDate}{l.endReason && <div className="muted">{l.endReason}</div>}</td>
              <td className="num">{fmt(l.baseRent)}</td><td className="num">{fmt(baseRentFor(l, asOf.slice(0, 7)))}{l.freeRentMonths > 0 && <div className="muted small">{l.freeRentMonths} mo free</div>}</td><td className="num">{l.escalationBps / 100}%</td>
              <td>{l.recovery === 'nnn' ? <>NNN <span className="muted small">{l.proRataBps / 100}%</span></> : 'Gross'}</td><td className="num">{l.recovery === 'nnn' ? fmt(l.camEstimate) : ''}</td><td className="num">{l.securityDeposit ? fmt(l.securityDeposit) : ''}</td>
              <td>{l.status === 'active' && <div className="row"><input type="date" value={e.date} min={l.startDate} max={l.endDate} onChange={(ev) => setEnd({ ...end, [l.id]: { ...e, date: ev.target.value } })} aria-label={`End date for suite ${l.suite}`} /><input value={e.reason} onChange={(ev) => setEnd({ ...end, [l.id]: { ...e, reason: ev.target.value } })} placeholder="Reason" style={{ width: 120 }} aria-label="Reason for ending" />
                <button className="btn sm" disabled={!can('controller', 'executive') || !e.date || !e.reason.trim()} title={can('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('lease.end', { leaseId: l.id, endDate: e.date, reason: e.reason }, 'Lease ended')}>End</button></div>}</td></tr>; })}</tbody></table></div>
          <p className="muted small" style={{ padding: '0 14px 10px' }}>A lease's terms are not edited once recorded. To change them, end the lease on the date the change takes effect and record a new one from the next day. The security deposit is recorded for reference; receiving it is posted through a journal entry to Tenant Security Deposits.</p></Card>
        <Card title="Record a lease" pad>
          {tenants.length === 0 && <div className="note warn">This property has no tenants yet. Add the tenant under Tenants first.</div>}
          <div className="form-grid">
            <Field label="Tenant"><select value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })} aria-label="Tenant"><option value="">Choose a tenant</option>{tenants.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Suite"><input value={f.suite} onChange={(e) => setF({ ...f, suite: e.target.value })} aria-label="Suite" /></Field>
            <Field label={`Square feet (building ${prop.sf.toLocaleString('en-US')})`}><input value={f.sf} onChange={(e) => setF({ ...f, sf: e.target.value })} inputMode="numeric" aria-label="Square feet" /></Field>
            <Field label="Start"><input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} aria-label="Lease start" /></Field>
            <Field label="End"><input type="date" value={f.end} min={f.start} onChange={(e) => setF({ ...f, end: e.target.value })} aria-label="Lease end" /></Field>
            <Field label="Monthly base rent, first year"><input value={f.rent} onChange={(e) => setF({ ...f, rent: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Monthly base rent" /></Field>
            <Field label="Yearly increase, %"><input value={f.esc} onChange={(e) => setF({ ...f, esc: e.target.value })} inputMode="decimal" aria-label="Yearly increase percent" /></Field>
            <Field label="Free rent, months"><input value={f.free} onChange={(e) => setF({ ...f, free: e.target.value })} inputMode="numeric" aria-label="Free rent months" /></Field>
            <Field label="Expenses"><select value={f.recovery} onChange={(e) => setF({ ...f, recovery: e.target.value })} aria-label="Recovery"><option value="nnn">NNN: tenant pays its share</option><option value="gross">Gross: included in rent</option></select></Field>
            {f.recovery === 'nnn' && <Field label="Monthly expense estimate"><input value={f.cam} onChange={(e) => setF({ ...f, cam: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Monthly expense estimate" /></Field>}
            <Field label="Security deposit"><input value={f.deposit} onChange={(e) => setF({ ...f, deposit: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Security deposit" /></Field>
            <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!can('accounting', 'controller', 'pm') || !okF} onClick={() => run('lease.create', { customerId: f.customerId, suite: f.suite, sf, startDate: f.start, endDate: f.end, baseRent: rent!, escalationBps: Math.round(esc * 100), freeRentMonths: free, recovery: f.recovery, camEstimate: cam!, securityDeposit: dep! }, 'Lease recorded. Nothing is posted.').then((r) => { if (r !== undefined) setF({ ...f, suite: '', sf: '', rent: '', cam: '', deposit: '' }); })}>Record lease</button></div>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>The tenant's share of expenses defaults to the suite's area divided by the building's{sf > 0 ? ` (${Math.round((sf * 10000) / prop.sf) / 100}%)` : ''}. A lease cannot reuse a suite for the same dates, and leases cannot add up to more than the building or more than 100% of expenses.</p>
        </Card></>}
      {tab === 'billing' && pv && <Card title={`Bill ${period} — ${prop.name}`} right={<span className="row"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Month to bill" />
          <CopyCsv toast={toast} header={['Suite', 'Tenant', 'Base rent', 'Expense estimate', 'Credit used', 'Invoice total', 'Status', 'Invoice']} rows={pv.rows.map((r) => [r.lease.suite, r.tenant, r.rent / 100, r.cam / 100, r.credit / 100, r.total / 100, STATUS[r.status][0], r.invoiceId ?? ''])} /></span>}>
        {pv.periodClosed && <div className="note warn" style={{ margin: 10 }}>{period} is closed for this entity; it cannot be billed.</div>}
        <div className="table-wrap"><table><thead><tr><th>Suite</th><th>Tenant</th><th className="num">Base rent</th><th className="num">Expense estimate</th><th className="num">Invoice total</th><th>Status</th></tr></thead>
          <tbody>{pv.rows.length === 0 && <tr><td colSpan={6} className="muted">No lease is in force at this property in {period}.</td></tr>}
            {pv.rows.map((r) => <tr key={r.lease.id}><td>{r.lease.suite}</td><td>{r.tenant}</td><td className="num">{fmt(r.rent)}</td><td className="num">{fmt(r.cam)}{r.credit > 0 && <div className="muted small">after {fmt(r.credit)} reconciliation credit</div>}</td><td className="num"><strong>{fmt(r.total)}</strong></td>
              <td><Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge> {r.invoiceId && <button className="link" onClick={() => go('ar', { q: r.invoiceId })}>{r.invoiceId}</button>}</td></tr>)}</tbody>
          <tfoot><tr><td colSpan={4}>To bill now</td><td className="num">{fmt(pv.toBill)}</td><td /></tr></tfoot></table></div>
        <div className="row" style={{ padding: '8px 14px' }}><button className="btn primary" disabled={!can('accounting', 'controller') || pv.count === 0 || pv.periodClosed} title={can('accounting', 'controller') ? '' : 'Accounting or controller'} onClick={() => run('lease.billMonth', { propertyId: prop.id, period }, `${pv.count} invoice${pv.count === 1 ? '' : 's'} created for ${fmt(pv.toBill)}`)}>Create {pv.count} invoice{pv.count === 1 ? '' : 's'} for {fmt(pv.toBill)}</button>
          <span className="muted small">Each invoice is dated the first of the month, due the tenth, and posts Dr Accounts Receivable, Cr rental and reimbursement revenue. All of them are created together or none.</span></div>
        <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>A lease is billed once for a month. A tenant already invoiced for rent in the month by hand is skipped, so nothing is billed twice. Invoices are not sent to tenants from here: there is no email or document delivery. Late fees and charges other than rent and the expense estimate are not billed.</p>
      </Card>}
      <Note />
    </div>
  );
}

export function CamReconciliationPage() {
  const { s, me, run, asOf, toast, go } = useCtx(); const can = useCan(); const { prop, picker } = useProperty();
  const year = asOf.slice(0, 4); const [from, setFrom] = useState(`${year}-01-01`); const [to, setTo] = useState(`${year}-12-31`); const [accts, setAccts] = useState<string[]>(DEFAULT_RECOVERABLE);
  if (!prop) return <div className="grid"><PageHead title="CAM and NNN Reconciliation" /><Card pad><p className="muted">No property in this scope.</p></Card></div>;
  const recs = s.camReconciliations.filter((r) => r.propertyId === prop.id && r.status !== 'discarded').slice().reverse(), expense = s.accounts.filter((a) => a.entityId === prop.entityId && a.type === 'expense' && a.active).sort((a, b) => a.number.localeCompare(b.number));
  const okDates = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && to > from, pool = okDates ? recoverablePool(s, prop.entityId, from, to, accts) : [], name = (id: ID) => s.customers.find((c) => c.id === id)?.name ?? '', who = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '', suite = (id: ID) => s.leases.find((l) => l.id === id)?.suite ?? '';
  return (
    <div className="grid">
      <PageHead title="CAM and NNN Reconciliation" sub="Compare what recoverable expenses actually cost with the estimates tenants were billed. Approving a reconciliation invoices tenants who owe and carries credits forward against later estimates.">{picker}</PageHead>
      {recs.map((r) => { const stale = r.status === 'draft' && camStale(s, r), owed = r.lines.reduce((a, l) => a + Math.max(0, l.balance), 0), credit = r.lines.reduce((a, l) => a + Math.max(0, -l.balance), 0), mine = r.preparedBy === me.id;
        return <Card key={r.id} title={<>{r.fromDate} to {r.toDate} <Badge tone={r.status === 'approved' ? 'ok' : 'warn'}>{r.status === 'approved' ? 'approved' : 'draft, nothing posted'}</Badge></>} right={<CopyCsv toast={toast} header={['Suite', 'Tenant', 'Share %', 'Days occupied', 'Share of expenses', 'Estimates billed', 'Owed by tenant (credit)', 'Invoice', 'Credit not yet used']} rows={r.lines.map((l) => [suite(l.leaseId), name(l.customerId), l.proRataBps / 100, l.occupiedDays, l.share / 100, l.billed / 100, l.balance / 100, l.invoiceId ?? '', l.creditRemaining / 100])} />}>
          <div style={{ padding: '8px 14px 0' }} className="small">Recoverable expenses {fmt(r.pool)} on accounts {r.accounts.join(', ')}. Prepared by {who(r.preparedBy)}{r.approvedBy ? `; approved by ${who(r.approvedBy)}` : ''}.</div>
          {stale && <div className="note warn" style={{ margin: 10 }}><strong>Out of date.</strong> An expense, an invoice or a lease has changed since this was prepared. It cannot be approved as it stands; prepare it again below.</div>}
          <div className="table-wrap"><table><thead><tr><th>Suite</th><th>Tenant</th><th className="num">Share</th><th className="num">Days occupied</th><th className="num">Share of expenses</th><th className="num">Estimates billed</th><th className="num">Owed by tenant</th><th>Outcome</th></tr></thead>
            <tbody>{r.lines.map((l) => <tr key={l.leaseId}><td>{suite(l.leaseId)}</td><td>{name(l.customerId)}</td><td className="num">{l.proRataBps / 100}%</td><td className="num">{l.occupiedDays}</td><td className="num">{fmt(l.share)}</td><td className="num">{fmt(l.billed)}</td><td className="num">{l.balance < 0 ? <span className="neg">{fmt(l.balance)}</span> : fmt(l.balance)}</td>
              <td className="small">{l.invoiceId ? <>invoiced <button className="link" onClick={() => go('ar', { q: l.invoiceId })}>{l.invoiceId}</button></> : l.balance < 0 ? (r.status === 'approved' ? `credit; ${fmt(l.creditRemaining)} still to come off later estimates` : 'credit against later estimates') : l.balance > 0 ? 'will be invoiced' : 'even'}</td></tr>)}</tbody>
            <tfoot><tr><td colSpan={4}>Total</td><td className="num">{fmt(r.lines.reduce((a, l) => a + l.share, 0))}</td><td className="num">{fmt(r.lines.reduce((a, l) => a + l.billed, 0))}</td><td className="num">{fmt(r.lines.reduce((a, l) => a + l.balance, 0))}</td><td className="small">{fmt(r.pool - r.lines.reduce((a, l) => a + l.share, 0))} of the expenses is not recovered (vacancy or shares under 100%)</td></tr></tfoot></table></div>
          {r.status === 'draft' && <div className="row" style={{ padding: '8px 14px' }}>
            <button className="btn primary" disabled={!can('controller') || mine || stale || asOf < r.toDate} title={!can('controller') ? 'Controller' : mine ? 'The person who prepared it cannot approve it' : stale ? 'Prepare it again first' : asOf < r.toDate ? 'The period has not ended' : ''} onClick={() => run('cam.approve', { reconciliationId: r.id, date: asOf }, `Reconciliation approved: ${fmt(owed)} invoiced, ${fmt(credit)} of credits carried forward`)}>Approve: invoice {fmt(owed)}, carry {fmt(credit)} of credits</button>
            <button className="btn" disabled={!can('accounting', 'controller')} onClick={() => run('cam.discard', { reconciliationId: r.id }, 'Draft discarded')}>Discard draft</button>
            <span className="muted small">Approval posts an invoice dated {asOf} for each tenant that owes. Credits are not posted now; they reduce that tenant's next expense estimates until used.</span></div>}
        </Card>; })}
      <Card title="Prepare a reconciliation" pad>
        <div className="form-grid"><Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Period from" /></Field><Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Period to" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!can('accounting', 'controller') || !okDates || accts.length === 0} title={can('accounting', 'controller') ? '' : 'Accounting or controller'} onClick={() => run('cam.prepare', { propertyId: prop.id, fromDate: from, toDate: to, accounts: accts }, 'Reconciliation prepared as a draft. Nothing is posted.')}>Prepare draft</button></div></div>
        <div className="small" style={{ marginTop: 6 }}><strong>Recoverable expense accounts</strong> ({fmt(pool.reduce((a, x) => a + x.amount, 0))} in this period):
          <div className="row" style={{ flexWrap: 'wrap', gap: 10, marginTop: 4 }}>{expense.map((a) => <label key={a.number} className="small"><input type="checkbox" checked={accts.includes(a.number)} onChange={(e) => setAccts(e.target.checked ? [...accts, a.number].sort() : accts.filter((x) => x !== a.number))} /> {a.number} {a.name}{accts.includes(a.number) ? ` ${fmt(pool.find((x) => x.number === a.number)?.amount ?? 0)}` : ''}</label>)}</div></div>
        <p className="muted small" style={{ marginBottom: 0 }}>The expenses come from the ledger for the whole entity, so this works for an entity that owns one property. Each NNN tenant's share is the expenses times its percentage times the part of the period it occupied. Estimates billed are the reimbursement lines on that tenant's invoices dated in the period. Preparing again replaces an earlier draft. Once approved, a reconciliation is not changed or reversed from this page; a later correction is a journal entry or a new invoice.</p>
      </Card>
      <Note />
    </div>
  );
}
