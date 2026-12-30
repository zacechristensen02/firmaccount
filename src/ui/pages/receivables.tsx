import { useMemo, useState } from 'react';
import { AGING_LABELS, bucketOf } from '../../domain/ap';
import { arAging, invoiceOpen } from '../../domain/ar';
import { addDays, daysBetween } from '../../domain/core';
import { fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, PageHead, Status, Table, Tabs } from '../components';
import { useCtx } from '../ctx';
import { JeView } from './ledger';

export function Receivables() {
  const { s, scope, params, toast, asOf } = useCtx();
  const [tab, setTab] = useState<'invoices' | 'aging' | 'customers'>((params.tab as 'invoices') ?? 'invoices');
  const [q, setQ] = useState((params.q as string) ?? ''); const [onlyOpen, setOnlyOpen] = useState(false);
  const [je, setJe] = useState<ID | null>(null); const [modal, setModal] = useState<'invoice' | 'receipt' | null>(null);
  const cust = (id: ID) => s.customers.find((c) => c.id === id)?.name ?? '';
  const rows = useMemo(() => s.arInvoices.filter((i) => scope.includes(i.entityId) && (!onlyOpen || invoiceOpen(i) > 0) && (!q || (cust(i.customerId) + i.number + i.description).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)), [s.arInvoices, scope, q, onlyOpen]);
  return (
    <div className="grid">
      <PageHead title="Accounts Receivable" sub="Tenant and customer invoicing, receipts and collections. Invoices post to the ledger when created; receipts are applied to specific invoices.">
        <button className="btn" onClick={() => setModal('receipt')}>Record receipt</button><button className="btn primary" onClick={() => setModal('invoice')}>New invoice</button>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['invoices', 'Invoices'], ['aging', 'Aging and collections'], ['customers', 'Customers and tenants']]} />
      {tab === 'invoices' && <>
        <div className="row"><input placeholder="Search customer or invoice" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} /><label className="row"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Open only</label>
          <CopyCsv toast={toast} header={['Invoice', 'Customer', 'Date', 'Due', 'Total', 'Received', 'Open']} rows={rows.map((i) => [i.number, cust(i.customerId), i.date, i.dueDate, i.total / 100, i.received / 100, invoiceOpen(i) / 100])} /></div>
        <Card><Table rows={rows} onRow={(i) => setJe(i.jeId)} rowKey={(i) => i.id} cols={[
          { header: 'Invoice', cell: (i) => <span className="mono">{i.number}</span> }, { header: 'Customer', cell: (i) => cust(i.customerId) }, { header: 'Entity', cell: (i) => s.entities.find((e) => e.id === i.entityId)?.name },
          { header: 'Description', cell: (i) => i.description }, { header: 'Date', cell: (i) => i.date }, { header: 'Due', cell: (i) => <span className={invoiceOpen(i) > 0 && i.dueDate < asOf ? 'neg' : ''}>{i.dueDate}</span> },
          { header: 'Status', cell: (i) => (i.status === 'open' && i.received > 0 ? <Badge tone="warn">part paid</Badge> : <Status s={i.status} />) },
          { header: 'Total', num: true, cell: (i) => fmt(i.total), foot: fmt(rows.reduce((a, i) => a + i.total, 0)) }, { header: 'Open', num: true, cell: (i) => (invoiceOpen(i) ? fmt(invoiceOpen(i)) : '—'), foot: fmt(rows.reduce((a, i) => a + invoiceOpen(i), 0)) },
        ]} /></Card></>}
      {tab === 'aging' && <Collections />}
      {tab === 'customers' && <Customers q={q} />}
      {je && <JeView id={je} onClose={() => setJe(null)} />}
      {modal === 'invoice' && <InvoiceForm onClose={() => setModal(null)} />}
      {modal === 'receipt' && <ReceiptForm onClose={() => setModal(null)} />}
    </div>
  );
}

function Collections() {
  const { s, scope, asOf, toast } = useCtx();
  const buckets = arAging(s, scope, asOf);
  const by = new Map<ID, { r: number[]; oldest: number; ids: string[] }>();
  for (const i of s.arInvoices) { if (!scope.includes(i.entityId) || invoiceOpen(i) <= 0) continue; const d = daysBetween(i.dueDate, asOf), x = by.get(i.customerId) ?? { r: [0, 0, 0, 0, 0], oldest: 0, ids: [] }; x.r[bucketOf(d)] += invoiceOpen(i); x.oldest = Math.max(x.oldest, d); x.ids.push(i.number); by.set(i.customerId, x); }
  const rows = [...by.entries()].map(([id, x]) => ({ id, ...x, total: x.r.reduce((a, v) => a + v, 0), pastDue: x.r.slice(1).reduce((a, v) => a + v, 0) })).sort((a, b) => b.pastDue * (1 + b.oldest / 30) - a.pastDue * (1 + a.oldest / 30));
  const [sel, setSel] = useState<ID | null>(null);
  const selRow = rows.find((r) => r.id === sel), c = s.customers.find((x) => x.id === sel);
  const draft = selRow && c ? `Subject: Past-due balance — ${c.name.replace(/ \(fictional.*\)/, '')}\n\nHello,\n\nOur records show ${fmt(selRow.pastDue)} past due on your account as of ${asOf} (invoice${selRow.ids.length > 1 ? 's' : ''} ${selRow.ids.join(', ')}). The oldest item is ${selRow.oldest} days past its due date.\n\n${selRow.oldest > 45 ? 'Please remit payment this week or contact us today to agree a payment plan. Under the lease, late charges may apply to balances outstanding beyond the cure period.' : 'If payment is already on its way, thank you — please reply with the remittance date so we can apply it correctly. Otherwise, please arrange payment at your earliest convenience.'}\n\nThank you,\n${s.entities.find((e) => e.id === c.entityId)?.name} — Accounts Receivable` : '';
  return (
    <div className="grid">
      <Card title={`AR aging as of ${asOf}`} right={<span className="muted small">Sorted by collection priority: past-due amount weighted by age</span>}>
        <Table rows={rows} onRow={(r) => setSel(r.id)} empty="Nothing is outstanding." cols={[{ header: 'Customer', cell: (r) => s.customers.find((x) => x.id === r.id)?.name },
          ...AGING_LABELS.map((l, i) => ({ header: l, num: true, cell: (r: (typeof rows)[number]) => (r.r[i] ? <span className={i >= 2 ? 'neg' : ''}>{fmt(r.r[i])}</span> : ''), foot: fmt(buckets[i].amount) })),
          { header: 'Total', num: true, cell: (r) => fmt(r.total), foot: fmt(buckets.reduce((a, b) => a + b.amount, 0)) }, { header: '', cell: (r) => (r.pastDue > 0 ? <button className="btn sm">Draft reminder</button> : <span className="muted small">current</span>) }]} />
      </Card>
      {selRow && c && selRow.pastDue > 0 && <Card title={`Collections assistant — draft for ${c.name}`} right={<><Badge>rules engine · no LLM</Badge><Badge tone="warn">not sent</Badge></>} pad>
        <textarea rows={11} readOnly value={draft} />
        <div className="row" style={{ marginTop: 8 }}><button className="btn" onClick={() => navigator.clipboard.writeText(draft).then(() => toast('Draft copied'), () => toast('Clipboard is not available', 'error'))}>Copy draft</button>
          <span className="muted small">This app cannot send email: no mail integration is connected, and external communications would require an approval step before sending. Copy the draft and send it from your own mail client.</span></div>
      </Card>}
    </div>
  );
}

function Customers({ q }: { q: string }) {
  const { s, scope, run } = useCtx();
  const [f, setF] = useState({ name: '', entityId: scope[0], type: 'customer' as 'customer' | 'tenant' });
  const rows = s.customers.filter((c) => scope.includes(c.entityId) && (!q || c.name.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="grid">
      <Card title="Add customer" pad><div className="form-grid">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Billing entity"><select value={f.entityId} onChange={(e) => setF({ ...f, entityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
        <Field label="Type"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as 'customer' })}><option value="customer">Customer</option><option value="tenant">Tenant</option></select></Field>
        <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={() => { run('customer.create', f, 'Customer created').then((r) => { if (r !== undefined) setF({ ...f, name: '' }); }); }}>Create customer</button></div>
      </div></Card>
      <Card><Table rows={rows} cols={[{ header: 'Name', cell: (c) => c.name }, { header: 'Type', cell: (c) => c.type }, { header: 'Entity', cell: (c) => s.entities.find((e) => e.id === c.entityId)?.name },
        { header: 'Monthly rent', num: true, cell: (c) => (c.monthlyRent ? fmt(c.monthlyRent) : '') }, { header: 'Lease end', cell: (c) => c.leaseEnd ?? '' },
        { header: 'Open balance', num: true, cell: (c) => fmt(s.arInvoices.filter((i) => i.customerId === c.id).reduce((a, i) => a + invoiceOpen(i), 0)) },
        { header: 'Unapplied cash', num: true, cell: (c) => fmt(s.receipts.filter((r) => r.customerId === c.id).reduce((a, r) => a + r.unapplied, 0)) }]} /></Card>
    </div>
  );
}

function InvoiceForm({ onClose }: { onClose: () => void }) {
  const { s, scope, run, asOf, toast } = useCtx();
  const customers = s.customers.filter((c) => scope.includes(c.entityId));
  const [f, setF] = useState({ customerId: customers[0]?.id ?? '', date: asOf, dueDate: addDays(asOf, 30), description: '', accountNumber: '4000', amount: '' });
  const c = s.customers.find((x) => x.id === f.customerId);
  const revenue = s.accounts.filter((a) => a.entityId === c?.entityId && a.type === 'revenue' && a.active);
  return (
    <Modal title="New invoice" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => {
      let amount = 0; try { amount = toCents(f.amount); } catch { return toast('Enter a valid amount', 'error'); }
      run('invoice.create', { customerId: f.customerId, date: f.date, dueDate: f.dueDate, description: f.description, lines: [{ accountNumber: f.accountNumber, amount, description: f.description }] }, 'Invoice posted: Dr A/R, Cr revenue').then((r) => { if (r !== undefined) onClose(); }); }}>Create and post</button></>}>
      <div className="form-grid">
        <Field label="Customer"><select value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })}>{customers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Revenue account"><select value={f.accountNumber} onChange={(e) => setF({ ...f, accountNumber: e.target.value })}>{revenue.map((a) => <option key={a.id} value={a.number}>{a.number} {a.name}</option>)}</select></Field>
        <Field label="Amount"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" inputMode="decimal" /></Field>
        <Field label="Invoice date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Due date"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
      </div>
      <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <p className="muted small" style={{ margin: 0 }}>Billing entity: {s.entities.find((e) => e.id === c?.entityId)?.name ?? '—'}. The invoice posts immediately.</p>
    </Modal>
  );
}

function ReceiptForm({ onClose }: { onClose: () => void }) {
  const { s, scope, run, asOf, toast } = useCtx();
  const customers = s.customers.filter((c) => scope.includes(c.entityId));
  const withOpen = customers.filter((c) => s.arInvoices.some((i) => i.customerId === c.id && invoiceOpen(i) > 0));
  const [f, setF] = useState({ customerId: (withOpen[0] ?? customers[0])?.id ?? '', amount: '', date: asOf, reference: '' });
  const [apply, setApply] = useState<Record<ID, string>>({});
  const c = s.customers.find((x) => x.id === f.customerId);
  const open = s.arInvoices.filter((i) => i.customerId === f.customerId && invoiceOpen(i) > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const bank = s.bankAccounts.find((b) => b.entityId === c?.entityId && !b.restricted);
  const cents = (v: string) => { try { return v.trim() ? toCents(v) : 0; } catch { return 0; } };
  const amount = cents(f.amount), applied = Object.values(apply).reduce((a, v) => a + cents(v), 0);
  const auto = () => { let left = amount; const next: Record<ID, string> = {}; for (const i of open) { const x = Math.min(left, invoiceOpen(i)); if (x > 0) next[i.id] = (x / 100).toFixed(2); left -= x; } setApply(next); };
  return (
    <Modal title="Record customer receipt" onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>Applied {fmt(applied)} · <span className={amount - applied < 0 ? 'neg' : ''}>Unapplied {fmt(amount - applied)}</span></span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => {
      if (!bank) return toast('This entity has no operating bank account', 'error');
      run('receipt.record', { customerId: f.customerId, amount, date: f.date, bankAccountId: bank.id, reference: f.reference, applications: Object.entries(apply).map(([invoiceId, v]) => ({ invoiceId, amount: cents(v) })).filter((x) => x.amount > 0) }, 'Receipt recorded').then((r) => { if (r !== undefined) onClose(); }); }}>Record receipt</button></>}>
      <div className="form-grid">
        <Field label="Customer"><select value={f.customerId} onChange={(e) => { setF({ ...f, customerId: e.target.value }); setApply({}); }}>{customers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Amount received"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" inputMode="decimal" /></Field>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="Check no. / ACH trace" /></Field>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Deposits to: {bank ? `${bank.name} ••${bank.last4}` : 'no bank account'} (the invoicing entity's own account).</p>
      <div className="row"><h3 style={{ margin: 0 }}>Apply to open invoices</h3><button className="btn sm" onClick={auto} disabled={!amount}>Apply oldest first</button></div>
      <Table rows={open} empty="This customer has no open invoices. The receipt will be held as unapplied cash." cols={[{ header: 'Invoice', cell: (i) => i.number }, { header: 'Due', cell: (i) => i.dueDate }, { header: 'Open', num: true, cell: (i) => fmt(invoiceOpen(i)) },
        { header: 'Apply', num: true, cell: (i) => <input className="num" style={{ width: 120 }} value={apply[i.id] ?? ''} onChange={(e) => setApply({ ...apply, [i.id]: e.target.value })} placeholder="0.00" inputMode="decimal" /> }]} />
    </Modal>
  );
}
