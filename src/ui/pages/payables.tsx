import { AllocationPanel } from './apx';
import { poBillCheck } from '../../domain/purchaseOrders';
import { useMemo, useState } from 'react';
import { extractInvoice, recommend, type Extraction } from '../../ai/classifier';
import { AGING_LABELS, apAging, approvalBlocker, bucketOf, openBalance, pendingRoles, creditUnapplied } from '../../domain/ap';
import { addDays, daysBetween } from '../../domain/core';
import { billWaiverCheck } from '../../domain/waivers';
import { fmt, toCents } from '../../domain/money';
import type { Bill, BillStatus, ID, Payment } from '../../domain/types';
import { Badge, Card, Confidence, CopyCsv, Field, Modal, Money, PageHead, Status, Table, Tabs } from '../components';
import { useCtx } from '../ctx';
import { complianceReady, CompliancePrompt, PaymentRow, VendorCredits } from './apx';
import { SovPanel, sovBlocked } from './commit';
const poBlocked = (s: Parameters<typeof poBillCheck>[0], b: Parameters<typeof poBillCheck>[1] & { jeId?: string; status: string }): boolean => !b.jeId && b.status !== 'rejected' && poBillCheck(s, b).some((x) => x.over > 0);
import { JeView } from './ledger';

const STATUSES: BillStatus[] = ['received', 'processing', 'needs_review', 'awaiting_approval', 'approved', 'scheduled', 'paid', 'disputed', 'rejected'];

export function Payables() {
  const { s, scope, params, toast, asOf } = useCtx();
  const [tab, setTab] = useState<'inbox' | 'credits' | 'aging' | 'vendors'>((params.tab as 'inbox') ?? 'inbox');
  const [status, setStatus] = useState<BillStatus | 'all' | 'open'>('all'); const [q, setQ] = useState((params.q as string) ?? '');
  const [open, setOpen] = useState<ID | null>((params.bill as ID) ?? null); const [creating, setCreating] = useState(false);
  const vendor = (id: ID) => s.vendors.find((v) => v.id === id)?.name ?? '';
  const ent = (id: ID) => s.entities.find((e) => e.id === id)?.name ?? '';
  const mine = useMemo(() => s.bills.filter((b) => scope.includes(b.entityId)), [s.bills, scope]);
  const rows = mine.filter((b) => (status === 'all' || (status === 'open' ? openBalance(b) > 0 : b.status === status)) && (!q || (vendor(b.vendorId) + b.invoiceNumber + b.description + b.id).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.id.localeCompare(a.id));
  const count = (st: BillStatus) => mine.filter((b) => b.status === st).length;
  return (
    <div className="grid">
      <PageHead title="Accounts Payable" sub="Invoice inbox, coding, approvals and payments. A bill reaches the ledger only when every required approval is recorded.">
        <button className="btn primary" onClick={() => setCreating(true)}>New bill</button>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['inbox', 'Invoice inbox'], ['credits', `Credits and back-charges${s.vendorCredits.some((c) => scope.includes(c.entityId) && c.status === 'awaiting_approval') ? ' (awaiting approval)' : ''}`], ['aging', 'AP aging'], ['vendors', 'Vendors']]} />
      {tab === 'credits' && <VendorCredits />}
      {tab === 'inbox' && <>
        <div className="row">
          <button className={`btn sm ${status === 'all' ? 'primary' : ''}`} onClick={() => setStatus('all')}>All {mine.length}</button>
          {STATUSES.map((st) => <button key={st} className={`btn sm ${status === st ? 'primary' : ''}`} onClick={() => setStatus(st)} disabled={count(st) === 0 && status !== st} title={st === 'received' || st === 'processing' ? 'Used by automated intake (email / OCR), which is not connected in this build' : undefined}>{st.replace('_', ' ')} {count(st)}</button>)}
          <input placeholder="Search vendor, invoice number, description" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} />
          <CopyCsv toast={toast} header={['Bill', 'Vendor', 'Invoice', 'Entity', 'Invoice date', 'Due', 'Status', 'Total', 'Open']} rows={rows.map((b) => [b.id, vendor(b.vendorId), b.invoiceNumber, ent(b.entityId), b.invoiceDate, b.dueDate, b.status, b.total / 100, openBalance(b) / 100])} />
        </div>
        <Card>
          <Table rows={rows} onRow={(b) => setOpen(b.id)} rowKey={(b) => b.id} empty="No bills match these filters." cols={[
            { header: 'Vendor', cell: (b) => vendor(b.vendorId) }, { header: 'Invoice', cell: (b) => <span className="mono">{b.invoiceNumber}</span> }, { header: 'Entity', cell: (b) => ent(b.entityId) },
            { header: 'Description', cell: (b) => <>{b.description} {b.flags.length > 0 && <Badge tone="warn">{b.flags.length} flag{b.flags.length > 1 ? 's' : ''}</Badge>}</> },
            { header: 'Invoice date', cell: (b) => b.invoiceDate }, { header: 'Due', cell: (b) => <span className={openBalance(b) > 0 && b.dueDate < asOf ? 'neg' : ''}>{b.dueDate}</span> },
            { header: 'Status', cell: (b) => <><Status s={b.status} />{b.status === 'awaiting_approval' && <span className="muted small"> needs {pendingRoles(b).join(' + ')}</span>}{b.status === 'approved' && b.paid > 0 && <span className="muted small"> part paid</span>}</> },
            { header: 'Total', num: true, cell: (b) => fmt(b.total), foot: fmt(rows.reduce((a, b) => a + b.total, 0)) }, { header: 'Open', num: true, cell: (b) => (openBalance(b) ? fmt(openBalance(b)) : '—'), foot: fmt(rows.reduce((a, b) => a + openBalance(b), 0)) },
          ]} />
        </Card></>}
      {tab === 'aging' && <Aging onOpen={setOpen} />}
      {tab === 'vendors' && <Vendors q={q} />}
      {open && <BillModal id={open} onClose={() => setOpen(null)} />}
      {creating && <BillForm onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpen(id); }} />}
    </div>
  );
}

function Aging({ onOpen }: { onOpen: (id: ID) => void }) {
  const { s, scope, asOf } = useCtx();
  const buckets = apAging(s, scope, asOf);
  const byVendor = new Map<ID, number[]>();
  for (const b of s.bills) { if (!scope.includes(b.entityId) || openBalance(b) <= 0) continue; const r = byVendor.get(b.vendorId) ?? [0, 0, 0, 0, 0]; r[bucketOf(daysBetween(b.dueDate, asOf))] += openBalance(b); byVendor.set(b.vendorId, r); }
  // Credits not yet applied reduce what the vendor is owed; they sit in Current as a negative.
  for (const c of s.vendorCredits) { const u = creditUnapplied(c); if (!scope.includes(c.entityId) || u <= 0) continue; const r = byVendor.get(c.vendorId) ?? [0, 0, 0, 0, 0]; r[0] -= u; byVendor.set(c.vendorId, r); }
  const rows = [...byVendor.entries()].map(([id, r]) => ({ id, r, total: r.reduce((a, x) => a + x, 0) })).sort((a, b) => b.total - a.total);
  const [sel, setSel] = useState<ID | null>(null);
  return (
    <div className="grid">
      <Card title={`AP aging as of ${asOf}`} right={<span className="muted small">Approved, unpaid balances by days past due. Retainage is excluded.</span>}>
        <Table rows={rows} onRow={(r) => setSel(sel === r.id ? null : r.id)} cols={[{ header: 'Vendor', cell: (r) => s.vendors.find((v) => v.id === r.id)?.name },
          ...AGING_LABELS.map((l, i) => ({ header: l, num: true, cell: (r: (typeof rows)[number]) => (r.r[i] ? <span className={i >= 2 ? 'neg' : ''}>{fmt(r.r[i])}</span> : ''), foot: fmt(buckets[i].amount) })),
          { header: 'Total', num: true, cell: (r) => fmt(r.total), foot: fmt(buckets.reduce((a, b) => a + b.amount, 0)) }]} />
      </Card>
      {sel && <Card title={`Open bills — ${s.vendors.find((v) => v.id === sel)?.name}`}><Table rows={s.bills.filter((b) => b.vendorId === sel && scope.includes(b.entityId) && openBalance(b) > 0)} onRow={(b) => onOpen(b.id)} cols={[{ header: 'Invoice', cell: (b) => b.invoiceNumber }, { header: 'Due', cell: (b) => b.dueDate }, { header: 'Days past due', num: true, cell: (b) => Math.max(0, daysBetween(b.dueDate, asOf)) }, { header: 'Open', num: true, cell: (b) => fmt(openBalance(b)) }]} /></Card>}
    </div>
  );
}

function Vendors({ q }: { q: string }) {
  const { s, run, asOf } = useCtx();
  const [f, setF] = useState({ name: '', category: 'Subcontractor', w9OnFile: false, is1099: false, coiExpires: '', defaultAccountNumber: '1510' });
  const rows = s.vendors.filter((v) => !q || v.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="grid">
      <Card title="Add vendor" pad>
        <div className="form-grid">
          <Field label="Vendor name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Category"><input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
          <Field label="Default GL account"><input value={f.defaultAccountNumber} onChange={(e) => setF({ ...f, defaultAccountNumber: e.target.value })} /></Field>
          <Field label="Insurance certificate expires"><input type="date" value={f.coiExpires} onChange={(e) => setF({ ...f, coiExpires: e.target.value })} /></Field>
          <label className="row"><input type="checkbox" checked={f.w9OnFile} onChange={(e) => setF({ ...f, w9OnFile: e.target.checked })} /> W-9 on file</label>
          <label className="row"><input type="checkbox" checked={f.is1099} onChange={(e) => setF({ ...f, is1099: e.target.checked })} /> 1099 vendor</label>
          <div><button className="btn primary" onClick={() => { run('vendor.create', { name: f.name, category: f.category, w9OnFile: f.w9OnFile, is1099: f.is1099, coiExpires: f.coiExpires || undefined, defaultAccountNumber: f.defaultAccountNumber || undefined }, 'Vendor created — bank details unverified').then((r) => { if (r !== undefined) setF({ ...f, name: '' }); }); }}>Create vendor</button></div>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>New vendors always start with unverified bank details. Only a controller can mark them verified, and ACH or wire payments are blocked until then. This app stores no bank account numbers.</p>
      </Card>
      <Card>
        <Table rows={rows} cols={[{ header: 'Vendor', cell: (v) => v.name }, { header: 'Category', cell: (v) => v.category }, { header: 'W-9', cell: (v) => (v.w9OnFile ? <Badge tone="ok">on file</Badge> : <Badge tone="bad">missing</Badge>) },
          { header: 'Insurance', cell: (v) => (!v.coiExpires ? <span className="muted">not tracked</span> : v.coiExpires < asOf ? <Badge tone="bad">expired {v.coiExpires}</Badge> : <Badge tone="ok">to {v.coiExpires}</Badge>) }, { header: '1099', cell: (v) => (v.is1099 ? 'Yes' : '') },
          { header: 'Bank details', cell: (v) => (v.bankVerified ? <Badge tone="ok">verified</Badge> : <><Badge tone="warn">unverified</Badge> <button className="btn sm" onClick={() => run('vendor.verifyBank', { vendorId: v.id }, 'Marked verified')}>Mark verified</button></>) },
          { header: 'Open balance', num: true, cell: (v) => fmt(s.bills.filter((b) => b.vendorId === v.id).reduce((a, b) => a + openBalance(b), 0)) }]} />
      </Card>
    </div>
  );
}

function BillModal({ id, onClose }: { id: ID; onClose: () => void }) {
  const { s, me, run, go, asOf } = useCtx();
  const b = s.bills.find((x) => x.id === id);
  const [reason, setReason] = useState(''); const [je, setJe] = useState<ID | null>(null);
  const banks = s.bankAccounts.filter((x) => b && x.entityId === b.entityId && !x.restricted);
  const [pay, setPay] = useState({ amount: '', date: asOf, method: 'ach' as Payment['method'], bankAccountId: banks[0]?.id ?? '', reference: '' });
  const [sched, setSched] = useState(addDays(asOf, 7)); const [ackWaiver, setAckWaiver] = useState(false); const [comp, setComp] = useState({ ack: false, reason: '' });
  if (!b) return null;
  const v = s.vendors.find((x) => x.id === b.vendorId)!, blocker = approvalBlocker(b, me), open = openBalance(b);
  const payments = s.payments.filter((p) => p.billId === b.id);
  const name = (uid: ID) => s.users.find((u) => u.id === uid)?.name;
  const waiver = billWaiverCheck(s, b);
  const doPay = () => { let amount = open; try { if (pay.amount.trim()) amount = toCents(pay.amount); } catch { return; } run('bill.pay', { billId: b.id, ...pay, amount, acknowledgeMissingWaiver: !waiver.satisfied ? true : undefined, acknowledgeCompliance: comp.ack || undefined, complianceOverrideReason: comp.reason.trim() || undefined }, `Payment of ${fmt(amount)} recorded (simulated)`); };
  return (
    <Modal wide title={<>{v.name} · {b.invoiceNumber} <Status s={b.status} /></>} onClose={onClose}>
      <div className="grid g2">
        <dl className="kv">
          <dt>Entity</dt><dd>{s.entities.find((e) => e.id === b.entityId)?.name}</dd><dt>Description</dt><dd>{b.description}</dd><dt>Invoice date</dt><dd>{b.invoiceDate}</dd><dt>Due date</dt><dd>{b.dueDate}</dd>
          <dt>Entered by</dt><dd>{name(b.createdBy)}</dd>{b.note && <><dt>Note</dt><dd>{b.note}</dd></>}{b.scheduledFor && b.status === 'scheduled' && <><dt>Scheduled for</dt><dd>{b.scheduledFor}</dd></>}
        </dl>
        <dl className="kv">
          <dt>Invoice total</dt><dd className="num">{fmt(b.total)}</dd><dt>Retainage held ({b.retainageBps / 100}%)</dt><dd className="num">{fmt(-b.retainageHeld)}</dd>
          <dt>Paid</dt><dd className="num">{fmt(-b.paid)}</dd>{!!b.credited && <><dt>Vendor credits applied</dt><dd className="num">{fmt(-b.credited)}</dd></>}<dt><strong>Open balance</strong></dt><dd className="num"><strong>{b.jeId ? fmt(open) : 'Not yet a liability'}</strong></dd>
        </dl>
      </div>
      <Table rows={b.lines} cols={[{ header: 'GL account', cell: (l) => `${l.accountNumber} ${s.accounts.find((a) => a.entityId === b.entityId && a.number === l.accountNumber)?.name ?? ''}` }, { header: 'Description', cell: (l) => l.description },
        { header: 'Project', cell: (l) => (l.projectId ? <button className="link" onClick={() => { onClose(); go('budgets', { project: l.projectId, code: l.costCodeId }); }}>{s.projects.find((p) => p.id === l.projectId)?.name}</button> : '') },
        { header: 'Cost code', cell: (l) => { const c = s.costCodes.find((x) => x.id === l.costCodeId); return c ? `${c.code} ${c.name}` : ''; } }, { header: 'Contract', cell: (l) => s.contracts.find((c) => c.id === l.contractId)?.number ?? '' },
        { header: 'Amount', num: true, cell: (l) => fmt(l.amount), foot: fmt(b.total) }]} />
      {b.flags.length > 0 && <div className="note warn"><strong>Review flags</strong><ul className="plain">{b.flags.map((f, i) => <li key={i}>{f}</li>)}</ul></div>}
      <div className="grid g2">
        <div><h3>Approvals</h3>
          <p style={{ margin: '0 0 6px' }}>Required for {fmt(b.total)}: <strong>{b.requiredRoles.join(' + ')}</strong></p>
          {b.approvals.length === 0 ? <p className="muted" style={{ margin: 0 }}>No approvals recorded.</p> : <ul className="plain">{b.approvals.map((a, i) => <li key={i}>{name(a.userId)} approved as {a.role} · {a.at.slice(0, 16).replace('T', ' ')} UTC</li>)}</ul>}
        </div>
        <div><h3>Accounting</h3>
          {waiver.required && <p style={{ margin: '0 0 4px' }}>Lien waiver: {waiver.satisfied ? <Badge tone="ok">received</Badge> : <><Badge tone="warn">not received</Badge> <button className="link" onClick={() => { onClose(); go('retainage', { tab: 'waivers' }); }}>record it</button></>}</p>}
          {b.kind === 'retainage_release' && <p style={{ margin: '0 0 4px' }}><Badge tone="info">retainage release</Badge> Moves previously withheld retainage into Accounts Payable; it adds no new project cost.</p>}
          {b.jeId ? <p style={{ margin: 0 }}>Liability posted: <button className="link mono" onClick={() => setJe(b.jeId!)}>{b.jeId}</button></p> : <p className="muted" style={{ margin: 0 }}>Nothing is posted until the bill is fully approved.</p>}
          {payments.map((p) => <PaymentRow key={p.id} p={p} onJe={setJe} />)}
        </div>
      </div>
      <div className="card pad" style={{ background: 'var(--surface-2)' }}>
        <h3>Actions for {me.name} ({me.roles.join(', ')})</h3>
        {(b.status === 'needs_review' || b.status === 'disputed') && <div className="row"><button className="btn primary" onClick={() => run('bill.submit', { billId: b.id }, 'Submitted for approval')}>Submit for approval</button><span className="muted small">Routes to: {b.requiredRoles.join(' + ')}</span></div>}
        <SovPanel bill={b} />
        <AllocationPanel bill={b} />
        {b.status === 'awaiting_approval' && <div className="row"><button className="btn primary" disabled={!!blocker || sovBlocked(s, b) || poBlocked(s, b)} onClick={() => run('bill.approve', { billId: b.id }, 'Approval recorded')}>Approve</button>{!blocker && sovBlocked(s, b) && <span className="muted small">Blocked by the schedule-of-values check above</span>}{poBlocked(s, b) && <span className="small"><Badge tone="bad">not yet received</Badge> {poBillCheck(s, b).filter((x) => x.over > 0).map((x) => `${fmt(x.over)} more than has been received on ${x.contractNumber}`).join('; ')}. Record the receipt under Purchase Orders first. </span>}{blocker && <span className="muted small">{blocker}. Switch user in the top bar to act as another role.</span>}</div>}
        {!b.jeId && b.status !== 'rejected' && <div className="row" style={{ marginTop: 8 }}><input placeholder="Reason (required to reject or dispute)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
          <button className="btn" onClick={() => run('bill.reject', { billId: b.id, reason, as: 'disputed' }, 'Marked disputed')}>Dispute</button><button className="btn danger" onClick={() => run('bill.reject', { billId: b.id, reason }, 'Bill rejected')}>Reject</button></div>}
        {(b.status === 'approved' || b.status === 'scheduled') && <>
          <div className="form-grid">
            <Field label={`Amount (blank = ${fmt(open)})`}><input value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} placeholder={(open / 100).toFixed(2)} inputMode="decimal" /></Field>
            <Field label="Payment date"><input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Field>
            <Field label="Method"><select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as Payment['method'] })}><option value="ach">ACH</option><option value="check">Check</option><option value="wire">Wire</option></select></Field>
            <Field label="Bank account"><select value={pay.bankAccountId} onChange={(e) => setPay({ ...pay, bankAccountId: e.target.value })}>{s.bankAccounts.filter((x) => !x.restricted && (me.entityIds === 'all' || me.entityIds.includes(x.entityId))).map((x) => <option key={x.id} value={x.id}>{x.name} ••{x.last4}{x.entityId !== b.entityId ? ' (other entity)' : ''}</option>)}</select></Field>
            <Field label="Reference"><input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Check no. / trace" /></Field>
          </div>
          {!waiver.satisfied && <label className="note warn row" style={{ marginTop: 8, alignItems: 'flex-start' }}><input type="checkbox" checked={ackWaiver} onChange={(e) => setAckWaiver(e.target.checked)} /><span><strong>Lien waiver missing.</strong> {waiver.missing}. Tick to pay without it; the acknowledgement is recorded on the payment and in the audit log.</span></label>}
          <CompliancePrompt vendorId={b.vendorId} date={pay.date} value={comp} onChange={setComp} />
          <div className="row" style={{ marginTop: 8 }}><button className="btn primary" onClick={doPay} disabled={(!waiver.satisfied && !ackWaiver) || !complianceReady(s, b.vendorId, pay.date, comp)}>Record simulated payment</button>
            {b.status === 'approved' && <><input type="date" value={sched} onChange={(e) => setSched(e.target.value)} aria-label="Schedule date" /><button className="btn" onClick={() => run('bill.schedule', { billId: b.id, date: sched }, 'Payment scheduled')}>Schedule</button></>}
            <span className="muted small">Records Dr A/P, Cr Cash. No bank or payment provider is contacted.</span></div></>}
        {b.status === 'paid' && <p className="muted" style={{ margin: 0 }}>Paid in full{b.retainageHeld > 0 ? `; ${fmt(b.retainageHeld)} retainage remains held until it is released on the Retainage page` : ''}.</p>}
        {b.status === 'rejected' && <p className="muted" style={{ margin: 0 }}>Rejected. The invoice number is free to be entered again.</p>}
      </div>
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </Modal>
  );
}

interface FLine { accountNumber: string; amount: string; description: string; projectId: string; costCodeId: string; contractId: string }
const blank: FLine = { accountNumber: '', amount: '', description: '', projectId: '', costCodeId: '', contractId: '' };

function BillForm({ onClose, onCreated }: { onClose: () => void; onCreated: (id: ID) => void }) {
  const { s, scope, run, asOf, toast } = useCtx();
  const [text, setText] = useState(''); const [ex, setEx] = useState<Extraction | null>(null);
  const [f, setF] = useState({ entityId: scope.length === 1 ? scope[0] : '', vendorId: '', invoiceNumber: '', invoiceDate: asOf, dueDate: addDays(asOf, 30), description: '', retainage: '0' });
  const [lines, setLines] = useState<FLine[]>([{ ...blank }]);
  const rec = useMemo(() => recommend(s, { vendorId: f.vendorId || undefined, description: f.description + ' ' + lines.map((l) => l.description).join(' '), entityId: f.entityId || undefined }), [s, f.vendorId, f.description, f.entityId, lines]);
  const set = (i: number, p: Partial<FLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const total = lines.reduce((a, l) => { try { return a + (l.amount.trim() ? toCents(l.amount) : 0); } catch { return a; } }, 0);
  const extract = () => {
    const x = extractInvoice(s, text); setEx(x);
    setF((p) => ({ ...p, vendorId: x.vendorId ?? p.vendorId, invoiceNumber: x.invoiceNumber ?? p.invoiceNumber, invoiceDate: x.invoiceDate ?? p.invoiceDate, dueDate: x.dueDate ?? (x.invoiceDate ? addDays(x.invoiceDate, 30) : p.dueDate), description: x.description ?? p.description }));
    if (x.total) setLines((ls) => ls.map((l, i) => (i === 0 ? { ...l, amount: x.total!, description: l.description || x.description || '' } : l)));
  };
  const apply = () => {
    setF((p) => ({ ...p, entityId: rec.entityId ?? p.entityId, retainage: rec.retainageBps !== undefined ? String(rec.retainageBps / 100) : p.retainage }));
    setLines((ls) => ls.map((l, i) => (i === 0 ? { ...l, accountNumber: rec.accountNumber ?? l.accountNumber, projectId: rec.projectId ?? '', costCodeId: rec.costCodeId ?? '', contractId: rec.contractId ?? '' } : l)));
  };
  const accounts = s.accounts.filter((a) => a.entityId === f.entityId && a.active && (a.type === 'expense' || a.type === 'asset')).sort((a, b) => a.number.localeCompare(b.number));
  const projects = s.projects.filter((p) => p.entityId === f.entityId);
  const save = (submit: boolean) => {
    let parsed; try { parsed = lines.map((l) => ({ accountNumber: l.accountNumber || (l.projectId ? '1510' : ''), amount: toCents(l.amount), description: l.description || f.description, projectId: l.projectId || undefined, costCodeId: l.costCodeId || undefined, contractId: l.contractId || undefined })); }
    catch (e) { return toast((e as Error).message, 'error'); }
    if (!f.entityId || !f.vendorId) return toast('Choose an entity and a vendor', 'error');
    run<{ id: string }>('bill.create', { entityId: f.entityId, vendorId: f.vendorId, invoiceNumber: f.invoiceNumber, invoiceDate: f.invoiceDate, dueDate: f.dueDate, description: f.description, lines: parsed,
      retainageBps: Math.round(Number(f.retainage || 0) * 100), sourceText: text || undefined, submit }, submit ? 'Bill entered and routed for approval' : 'Bill saved for review').then((b) => {
      if (!b) return;
      if (rec.confidence > 0) {
        // Record what the classifier suggested and whether the person kept it. Logging never blocks the bill.
        const l = parsed[0], same = (rec.accountNumber ?? '') === l.accountNumber && (rec.projectId ?? undefined) === l.projectId && (rec.costCodeId ?? undefined) === l.costCodeId;
        run('ai.log', { agent: 'AP classifier (rules-v1)', subject: b.id, confidence: rec.confidence, outcome: same ? 'accepted' : 'modified',
          recommendation: `${rec.accountNumber ?? '—'} / ${s.projects.find((p) => p.id === rec.projectId)?.name ?? 'no project'} / ${s.costCodes.find((c) => c.id === rec.costCodeId)?.code ?? 'no cost code'}` });
      }
      onCreated(b.id);
    });
  };
  return (
    <Modal wide title="New vendor bill" onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>Total <strong>{fmt(total)}</strong>{Number(f.retainage) > 0 && <span className="muted"> · retainage {f.retainage}% withheld on approval</span>}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn" onClick={() => save(false)}>Save for review</button><button className="btn primary" onClick={() => save(true)}>Save and submit for approval</button></>}>
      <details>
        <summary className="link">Paste invoice text to pre-fill (simulated intake — pattern matching, not OCR)</summary>
        <div className="grid" style={{ marginTop: 8 }}>
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Ridgeline Builders\nInvoice No: RB-PAYAPP-06\nDate: 12/28/2026\nRe: Pay application #6 — tilt-up panels\nTotal Due: $412,000.00'} />
          <div className="row"><button className="btn" onClick={extract} disabled={!text.trim()}>Extract fields</button>{ex && <span className="muted small">Found: {Object.entries(ex.fieldConfidence).map(([k, c]) => `${k} (${Math.round(c * 100)}%)`).join(', ') || 'nothing recognizable'}</span>}</div>
          {ex && ex.untrustedInstructions.length > 0 && <div className="note bad"><strong>Untrusted instructions found in the document — ignored.</strong> The text below reads like an instruction. Document content is treated as data only; verify with the vendor through a known contact before acting.<ul className="plain">{ex.untrustedInstructions.map((t, i) => <li key={i}>“{t}”</li>)}</ul></div>}
        </div>
      </details>
      <div className="form-grid">
        <Field label="Vendor"><select value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value })}><option value="">Select…</option>{[...s.vendors].sort((a, b) => a.name.localeCompare(b.name)).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Legal entity"><select value={f.entityId} onChange={(e) => { setF({ ...f, entityId: e.target.value }); setLines(lines.map((l) => ({ ...l, projectId: '', costCodeId: '', contractId: '' }))); }}><option value="">Select…</option>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
        <Field label="Invoice number"><input value={f.invoiceNumber} onChange={(e) => setF({ ...f, invoiceNumber: e.target.value })} /></Field>
        <Field label="Invoice date"><input type="date" value={f.invoiceDate} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} /></Field>
        <Field label="Due date"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        <Field label="Retainage %"><input value={f.retainage} onChange={(e) => setF({ ...f, retainage: e.target.value })} inputMode="decimal" /></Field>
      </div>
      <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What the invoice is for" /></Field>
      <div className={`note ${rec.confidence >= 0.5 ? 'info' : ''}`}>
        <div className="row" style={{ justifyContent: 'space-between' }}><strong>AI coding recommendation</strong><span className="row">{rec.confidence > 0 && <Confidence v={rec.confidence} />}<Badge>rules engine · no LLM</Badge></span></div>
        {rec.confidence > 0 && <p style={{ margin: '6px 0' }}>
          {rec.entityId && <>Entity <strong>{s.entities.find((e) => e.id === rec.entityId)?.name}</strong> · </>}Account <strong>{rec.accountNumber ?? '—'}</strong>
          {rec.projectId && <> · Project <strong>{s.projects.find((p) => p.id === rec.projectId)?.name}</strong></>}{rec.costCodeId && <> · Cost code <strong>{s.costCodes.find((c) => c.id === rec.costCodeId)?.code} {s.costCodes.find((c) => c.id === rec.costCodeId)?.name}</strong></>}
          {rec.contractId && <> · Contract <strong>{s.contracts.find((c) => c.id === rec.contractId)?.number}</strong></>}{rec.retainageBps ? <> · Retainage <strong>{rec.retainageBps / 100}%</strong></> : null}</p>}
        <ul className="plain">{rec.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
        {rec.confidence > 0 && <div style={{ marginTop: 6 }}><button className="btn sm" onClick={apply}>Apply to first line</button> <span className="small">You can change anything after applying. The outcome (accepted or modified) is logged.</span></div>}
      </div>
      <div className="table-wrap"><table><thead><tr><th>GL account</th><th>Project</th><th>Cost code</th><th>Contract</th><th>Line description</th><th className="num">Amount</th><th /></tr></thead><tbody>
        {lines.map((l, i) => { const contracts = s.contracts.filter((c) => c.projectId === l.projectId && c.vendorId === f.vendorId && c.status === 'executed'); const codes = l.contractId ? s.costCodes.filter((c) => s.contracts.find((x) => x.id === l.contractId)?.lines.some((cl) => cl.costCodeId === c.id)) : s.costCodes; return (
          <tr key={i}>
            <td><select value={l.accountNumber} onChange={(e) => set(i, { accountNumber: e.target.value })} style={{ maxWidth: 180 }}><option value="">{f.entityId ? 'Select…' : 'Choose entity first'}</option>{accounts.map((a) => <option key={a.id} value={a.number}>{a.number} {a.name}</option>)}</select></td>
            <td><select value={l.projectId} onChange={(e) => set(i, { projectId: e.target.value, contractId: '', accountNumber: e.target.value ? '1510' : l.accountNumber })} style={{ maxWidth: 170 }}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>
            <td><select value={l.costCodeId} onChange={(e) => set(i, { costCodeId: e.target.value })} disabled={!l.projectId} style={{ maxWidth: 170 }}><option value="">{l.projectId ? 'Select…' : '—'}</option>{codes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></td>
            <td><select value={l.contractId} onChange={(e) => set(i, { contractId: e.target.value })} disabled={!contracts.length} style={{ maxWidth: 130 }}><option value="">{contracts.length ? 'None' : '—'}</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.number}</option>)}</select></td>
            <td><input value={l.description} onChange={(e) => set(i, { description: e.target.value })} style={{ width: '100%', minWidth: 120 }} /></td>
            <td className="num"><input className="num" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} style={{ width: 120 }} placeholder="0.00" inputMode="decimal" /></td>
            <td>{lines.length > 1 && <button className="btn sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td>
          </tr>); })}
      </tbody></table></div>
      <div><button className="btn sm" onClick={() => setLines([...lines, { ...blank }])}>Add line</button> <span className="muted small">Split one invoice across accounts, projects and cost codes within this entity. Splitting across legal entities is planned (it needs intercompany entries).</span></div>
    </Modal>
  );
}
