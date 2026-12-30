// AP corrections and compliance screens: voiding a payment, vendor credits and back-charges, vendor compliance.
import { useState } from 'react';
import { complianceIssues, creditUnapplied, openBalance, ruleMode } from '../../domain/ap';
import { clearedItem, complianceReport, creditApprovalBlocker, creditPendingRoles } from '../../domain/apCorrections';
import { lenderApplication, vendor1099Totals, type LenderApplication } from '../../domain/lenderForm';
import { fmt, toCents } from '../../domain/money';
import type { ComplianceMode, ID, Payment, VendorCredit } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, PageHead, Status, Table, toCsv } from '../components';
import { useCtx } from '../ctx';
import { JeView } from './ledger';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };

// ------------------------------------------------------------------ Void a payment (shown inside the bill window)
export function PaymentRow({ p, onJe }: { p: Payment; onJe: (id: ID) => void }) {
  const { s, run, asOf, go } = useCtx(); const can = useCan();
  const [open, setOpen] = useState(false); const [f, setF] = useState({ date: asOf, reason: '', ack: false });
  const cleared = clearedItem(s, p);
  return (
    <div style={{ margin: '4px 0 0' }}>
      <span className={p.voidedAt ? 'muted' : ''}>{p.date} · {fmt(p.amount)} by {p.method.toUpperCase()} {p.reference}</span> <Badge tone="warn">simulated</Badge> · <button className="link mono" onClick={() => onJe(p.jeId)}>{p.jeId}</button>
      {p.voidedAt ? <> · <Badge tone="bad">voided {p.voidDate}</Badge> <button className="link mono" onClick={() => onJe(p.voidJeId!)}>{p.voidJeId}</button><div className="muted small">{p.voidReason} — {s.users.find((u) => u.id === p.voidedBy)?.name}{p.voidedAfterClearing ? '. The bank showed it cleared; its bank item is marked for review.' : ''}</div></>
        : <> · {cleared ? <Badge tone="ok">reconciled to {cleared.id}</Badge> : <button className="link" onClick={() => go('reconciliation', { bank: p.bankAccountId })}>not reconciled</button>} · <button className="link" disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onClick={() => setOpen(!open)}>Void</button></>}
      {(p.complianceOverride || p.complianceAcknowledged) && <div className="muted small">{p.complianceOverride ? `Compliance hold overridden: ${p.complianceOverride}` : 'Paid with a compliance warning acknowledged'}</div>}
      {open && !p.voidedAt && <div className="note warn" style={{ marginTop: 6 }}>
        <div className="form-grid"><Field label="Void date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field><Field label="Reason"><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Lost check, wrong amount…" /></Field></div>
        {cleared && <label className="row" style={{ alignItems: 'flex-start', marginTop: 6 }}><input type="checkbox" checked={f.ack} onChange={(e) => setF({ ...f, ack: e.target.checked })} /><span><strong>The bank shows this payment cleared on {cleared.date}.</strong> Voiding it will not bring the money back; you will need a refund from the vendor. Tick to void anyway. The bank item will be marked for review.</span></label>}
        <div className="row" style={{ marginTop: 6 }}><button className="btn danger" disabled={!f.reason.trim() || (!!cleared && !f.ack)} onClick={() => run('payment.void', { paymentId: p.id, date: f.date, reason: f.reason, acknowledgeCleared: cleared ? true : undefined }, 'Payment voided; the bill is open again').then((r) => { if (r !== undefined) setOpen(false); })}>Void this payment</button>
          <span className="muted small">Posts the reverse of {p.jeId} and reopens the bill. The original stays on record. To pay again, record a new payment.</span></div>
      </div>}
    </div>
  );
}
/** Compliance problems for a vendor on the payment date, with the inputs needed to proceed. */
export function CompliancePrompt({ vendorId, date, value, onChange }: { vendorId: ID; date: string; value: { ack: boolean; reason: string }; onChange: (v: { ack: boolean; reason: string }) => void }) {
  const { s, go } = useCtx(); const can = useCan();
  const issues = complianceIssues(s, vendorId, date), blocks = issues.filter((i) => i.mode === 'block'), warns = issues.filter((i) => i.mode === 'warn');
  if (!issues.length) return null;
  const fix = <button className="link" onClick={() => go('compliance')}>open Vendor Compliance</button>;
  return blocks.length ? <div className="note warn" style={{ marginTop: 8 }}><strong>Compliance hold.</strong> {blocks.map((i) => i.message).join('; ')}. Payment is blocked until this is fixed ({fix}){can('controller') ? ', or you can override it as controller with a reason:' : '. Only a controller can override it.'}
      {can('controller') && <input value={value.reason} onChange={(e) => onChange({ ...value, reason: e.target.value })} placeholder="Reason for paying anyway (recorded on the payment and in the audit log)" style={{ width: '100%', marginTop: 6 }} aria-label="Override reason" />}</div>
    : <label className="note warn row" style={{ marginTop: 8, alignItems: 'flex-start' }}><input type="checkbox" checked={value.ack} onChange={(e) => onChange({ ...value, ack: e.target.checked })} /><span><strong>Compliance warning.</strong> {warns.map((i) => i.message).join('; ')}. Tick to pay anyway; the acknowledgement is recorded. Or {fix}.</span></label>;
}
export const complianceReady = (s: Parameters<typeof complianceIssues>[0], vendorId: ID, date: string, v: { ack: boolean; reason: string }): boolean => {
  const issues = complianceIssues(s, vendorId, date);
  return issues.some((i) => i.mode === 'block') ? !!v.reason.trim() : issues.length ? v.ack : true;
};

// ------------------------------------------------------------------ Vendor credits and back-charges (a tab on Accounts Payable)
type CLine = { accountNumber: string; amount: string; description: string; projectId: string; costCodeId: string };
function CreditForm({ onClose }: { onClose: () => void }) {
  const { s, scope, run, asOf, toast } = useCtx();
  const [f, setF] = useState({ entityId: scope[0] ?? '', vendorId: s.vendors[0]?.id ?? '', kind: 'credit_memo' as VendorCredit['kind'], number: '', date: asOf, description: '', contractId: '' });
  const [lines, setLines] = useState<CLine[]>([{ accountNumber: '', amount: '', description: '', projectId: '', costCodeId: '' }]);
  const contracts = s.contracts.filter((c) => c.vendorId === f.vendorId && c.entityId === f.entityId && c.status !== 'draft'), contract = contracts.find((c) => c.id === f.contractId) ?? contracts[0];
  const back = f.kind === 'back_charge';
  const accounts = s.accounts.filter((a) => a.entityId === f.entityId && a.active && (a.type === 'expense' || a.number === '1510')).sort((a, b) => a.number.localeCompare(b.number));
  const set = (i: number, p: Partial<CLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const total = lines.reduce((a, l) => a + (parse(l.amount) ?? 0), 0);
  const submit = () => {
    if (back && !contract) return toast('This vendor has no contract in this entity to back-charge', 'error');
    if (lines.some((l) => parse(l.amount) === null)) return toast('Enter an amount on every line', 'error');
    const out = lines.map((l) => { const acct = back ? '1510' : l.accountNumber || accounts[0]?.number; const dev = acct === '1510';
      return { accountNumber: acct, amount: parse(l.amount) ?? 0, description: l.description, ...(dev ? { projectId: back ? contract!.projectId : l.projectId || undefined, costCodeId: l.costCodeId || (back ? contract!.lines[0]?.costCodeId : undefined) } : {}), ...(back ? { contractId: contract!.id } : {}) }; });
    run('credit.create', { entityId: f.entityId, vendorId: f.vendorId, number: f.number, date: f.date, description: f.description, kind: f.kind, lines: out }, 'Entered — waiting for approval').then((r) => { if (r !== undefined) onClose(); });
  };
  return (
    <Modal wide title="New vendor credit or back-charge" onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>Total {fmt(total)}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={total <= 0} onClick={submit}>Save and route for approval</button></>}>
      <div className="form-grid">
        <Field label="Type"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as VendorCredit['kind'] })}><option value="credit_memo">Credit memo from the vendor</option><option value="back_charge">Back-charge against a contract</option></select></Field>
        <Field label="Entity"><select value={f.entityId} onChange={(e) => setF({ ...f, entityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
        <Field label="Vendor"><select value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value, contractId: '' })}>{s.vendors.slice().sort((a, b) => a.name.localeCompare(b.name)).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Credit number"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="CM-1001" /></Field>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        {back && <Field label="Contract">{contracts.length ? <select value={contract?.id} onChange={(e) => setF({ ...f, contractId: e.target.value })}>{contracts.map((c) => <option key={c.id} value={c.id}>{c.number} {c.title}</option>)}</select> : <span className="muted small">No contract for this vendor in this entity</span>}</Field>}
      </div>
      <div className="table-wrap"><table><thead><tr><th>{back ? 'Cost code' : 'Account'}</th>{!back && <th>Project and cost code (for 1510)</th>}<th>Description</th><th className="num">Amount</th><th /></tr></thead><tbody>
        {lines.map((l, i) => { const acct = l.accountNumber || accounts[0]?.number; return <tr key={i}>
          <td>{back ? <select value={l.costCodeId || contract?.lines[0]?.costCodeId} aria-label="Cost code" onChange={(e) => set(i, { costCodeId: e.target.value })}>{(contract?.lines ?? []).map((cl) => { const c = s.costCodes.find((x) => x.id === cl.costCodeId); return <option key={cl.costCodeId} value={cl.costCodeId}>{c?.code} {c?.name}</option>; })}</select>
            : <select value={acct} aria-label="Account" onChange={(e) => set(i, { accountNumber: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.number}>{a.number} {a.name}</option>)}</select>}</td>
          {!back && <td>{acct === '1510' ? <div className="row"><select value={l.projectId} aria-label="Project" onChange={(e) => set(i, { projectId: e.target.value })}><option value="">Project…</option>{s.projects.filter((p) => p.entityId === f.entityId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <select value={l.costCodeId} aria-label="Cost code" onChange={(e) => set(i, { costCodeId: e.target.value })}><option value="">Cost code…</option>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></div> : <span className="muted small">not needed</span>}</td>}
          <td><input value={l.description} onChange={(e) => set(i, { description: e.target.value })} style={{ width: '100%' }} aria-label="Line description" /></td>
          <td className="num"><input className="num" style={{ width: 120 }} value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Amount" /></td>
          <td>{lines.length > 1 && <button className="btn sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td></tr>; })}
      </tbody></table></div>
      <div><button className="btn sm" onClick={() => setLines([...lines, { accountNumber: '', amount: '', description: '', projectId: '', costCodeId: '' }])}>Add line</button></div>
      <p className="muted small" style={{ margin: 0 }}>Enter amounts as positive numbers. Nothing posts until it is approved under the same amount tiers as bills, by someone other than you. {back ? `A back-charge reduces what is billed on the contract, and takes its share${contract ? ` (${contract.retainageBps / 100}%)` : ''} out of the retainage held.` : 'Once approved it can be applied against the vendor’s open bills.'}</p>
    </Modal>
  );
}
function ApplyForm({ creditId, onClose }: { creditId: ID; onClose: () => void }) {
  const { s, run } = useCtx();
  const c = s.vendorCredits.find((x) => x.id === creditId)!, left = creditUnapplied(c);
  const bills = s.bills.filter((b) => b.vendorId === c.vendorId && b.entityId === c.entityId && openBalance(b) > 0);
  const [amt, setAmt] = useState<Record<ID, string>>({});
  const sum = bills.reduce((a, b) => a + (parse(amt[b.id] ?? '') ?? 0), 0), over = sum > left || bills.some((b) => (parse(amt[b.id] ?? '') ?? 0) > openBalance(b));
  return (
    <Modal title={`Apply credit ${c.number}`} onClose={onClose} foot={<><span className={over ? 'neg' : ''} style={{ marginRight: 'auto' }}>Applying {fmt(sum)} of {fmt(left)} available</span><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={sum <= 0 || over} onClick={() => run('credit.apply', { creditId, applications: bills.filter((b) => (parse(amt[b.id] ?? '') ?? 0) > 0).map((b) => ({ billId: b.id, amount: parse(amt[b.id])! })) }, 'Credit applied').then((r) => { if (r !== undefined) onClose(); })}>Apply</button></>}>
      <Table rows={bills} empty="This vendor has no open bills in this entity. The credit stays on the vendor until there is one." cols={[
        { header: 'Bill', cell: (b) => <>{b.invoiceNumber}<div className="muted small">{b.invoiceDate} · {b.description}</div></> }, { header: 'Open balance', num: true, cell: (b) => fmt(openBalance(b)) },
        { header: 'Apply', num: true, cell: (b) => <div className="row" style={{ justifyContent: 'flex-end' }}><input className="num" style={{ width: 120 }} value={amt[b.id] ?? ''} onChange={(e) => setAmt({ ...amt, [b.id]: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label={`Apply to ${b.invoiceNumber}`} />
          <button className="btn sm" onClick={() => setAmt({ ...amt, [b.id]: (Math.min(openBalance(b), Math.max(0, left - sum + (parse(amt[b.id] ?? '') ?? 0))) / 100).toFixed(2) })}>Max</button></div> },
      ]} />
      <p className="muted small" style={{ margin: 0 }}>Applying a credit reduces what is still owed on the bill. It posts no new entry: the credit already reduced Accounts Payable when it was approved. An application cannot be undone here.</p>
    </Modal>
  );
}
export function VendorCredits() {
  const { s, scope, me, run } = useCtx(); const can = useCan();
  const [creating, setCreating] = useState(false); const [apply, setApply] = useState<ID | null>(null); const [je, setJe] = useState<ID | null>(null); const [why, setWhy] = useState<Record<ID, string>>({});
  const rows = s.vendorCredits.filter((c) => scope.includes(c.entityId)).slice().reverse();
  const name = (id: ID) => s.users.find((u) => u.id === id)?.name;
  return (<>
    <Card title="Vendor credits and back-charges" right={<button className="btn primary" disabled={!can('accounting', 'pm', 'controller')} onClick={() => setCreating(true)}>New credit or back-charge</button>}>
      <Table rows={rows} empty="No vendor credits in this scope." cols={[
        { header: 'Credit', cell: (c) => <><span className="mono">{c.number}</span> · {s.vendors.find((v) => v.id === c.vendorId)?.name} <Badge tone="info">{c.kind === 'back_charge' ? 'back-charge' : 'credit memo'}</Badge>
          <div className="muted small">{s.entities.find((e) => e.id === c.entityId)?.name} · {c.date} · {c.description}{c.contractId ? ` · contract ${s.contracts.find((x) => x.id === c.contractId)?.number}` : ''}{c.note ? ` · ${c.note}` : ''}</div>
          {c.applications.length > 0 && <div className="small">{c.applications.map((a, i) => <div key={i}>Applied {fmt(a.amount)} to {s.bills.find((b) => b.id === a.billId)?.invoiceNumber} on {a.date} by {name(a.appliedBy)}</div>)}</div>}</> },
        { header: 'Amount', num: true, cell: (c) => fmt(c.total) },
        { header: 'From retainage', num: true, cell: (c) => (c.retainageReduced ? fmt(c.retainageReduced) : c.kind === 'back_charge' && c.status === 'awaiting_approval' ? <span className="muted small">set at approval</span> : '') },
        { header: 'Applied', num: true, cell: (c) => (c.status === 'approved' ? fmt(c.applied) : '') },
        { header: 'Left to apply', num: true, cell: (c) => (c.status === 'approved' ? <strong>{fmt(creditUnapplied(c))}</strong> : '') },
        { header: 'Status', cell: (c) => <><Status s={c.status} />{c.status === 'awaiting_approval' && <div className="muted small">needs {creditPendingRoles(c).join(' + ')}{c.approvals.length ? `; approved by ${c.approvals.map((a) => name(a.userId)).join(', ')}` : ''}</div>}</> },
        { header: '', cell: (c) => { const blocker = creditApprovalBlocker(c, me);
          return c.status === 'awaiting_approval' ? <div><div className="row"><button className="btn sm primary" disabled={!!blocker} onClick={() => run('credit.approve', { creditId: c.id }, 'Approval recorded')}>Approve</button>
              <input value={why[c.id] ?? ''} onChange={(e) => setWhy({ ...why, [c.id]: e.target.value })} placeholder="Reason to reject" style={{ width: 130 }} aria-label="Reason to reject" />
              <button className="btn sm" disabled={!(why[c.id] ?? '').trim()} onClick={() => run('credit.reject', { creditId: c.id, reason: why[c.id] }, 'Rejected')}>Reject</button></div>{blocker && <div className="muted small">{blocker}</div>}</div>
            : c.status === 'approved' ? <div className="row"><button className="btn sm" onClick={() => setJe(c.jeId!)}>Entry</button><button className="btn sm primary" disabled={creditUnapplied(c) <= 0 || !can('accounting', 'controller')} onClick={() => setApply(c.id)}>Apply to bills</button></div> : null; } },
      ]} />
      <p className="muted small" style={{ padding: '0 14px 10px' }}>An approved credit reduces Accounts Payable straight away. Until it is applied to a bill, what is left shows as a negative in AP aging. Credits cannot be edited or un-applied here; a mistake is corrected with a new bill or credit.</p>
    </Card>
    {creating && <CreditForm onClose={() => setCreating(false)} />}
    {apply && <ApplyForm creditId={apply} onClose={() => setApply(null)} />}
    {je && <JeView id={je} onClose={() => setJe(null)} />}
  </>);
}

// ------------------------------------------------------------------ Vendor compliance page
const MODE_LABEL: Record<ComplianceMode, string> = { off: 'Off — not checked', warn: 'Warn — pay after acknowledging', block: 'Block — pay only with a controller override' };
export function VendorCompliance() {
  const { s, scope, run, asOf } = useCtx(); const can = useCan();
  const [coi, setCoi] = useState<Record<ID, string>>({}); const [showAll, setShowAll] = useState(false);
  const issues = complianceReport(s, scope, asOf);
  const listed = new Set(issues.map((r) => r.vendor.id));
  const rest = s.vendors.filter((v) => !listed.has(v.id)).map((vendor) => ({ vendor, hasContract: s.contracts.some((c) => c.vendorId === vendor.id && c.status !== 'draft'), coi: 'ok' as const, daysToExpiry: undefined, issues: [], onHold: false, openPayable: s.bills.filter((b) => b.vendorId === vendor.id && scope.includes(b.entityId)).reduce((a, b) => a + openBalance(b), 0) }));
  const rows = showAll ? [...issues, ...rest] : issues, edit = can('accounting', 'controller');
  const coiCell = (r: typeof issues[number]) => r.coi === 'not_required' && !r.vendor.coiExpires ? <span className="muted small">not required (no contract)</span>
    : <>{r.vendor.coiExpires ?? 'none on file'} {r.coi === 'expired' ? <Badge tone="bad">expired</Badge> : r.coi === 'missing' ? <Badge tone="bad">missing</Badge> : r.coi === 'expiring' ? <Badge tone="warn">expires in {r.daysToExpiry} days</Badge> : r.coi === 'not_required' ? <span className="muted small">(not required: no contract)</span> : <Badge tone="ok">current</Badge>}</>;
  return (
    <div className="grid">
      <PageHead title="Vendor Compliance" sub="Vendors with a W-9 missing, or an insurance certificate that is missing, expired or expiring within 30 days. The rules below decide what happens when someone tries to pay such a vendor." />
      <Card title="Rules at payment" pad>
        <div className="form-grid">
          {([['w9', 'W-9 not on file'], ['coi', 'Insurance certificate missing or expired (vendors with a contract)']] as const).map(([id, label]) => <Field key={id} label={label}>
            <select value={ruleMode(s, id)} disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onChange={(e) => run('compliance.setRule', { rule: id, mode: e.target.value }, 'Rule changed')}>{(['off', 'warn', 'block'] as const).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}</select></Field>)}
        </div>
        <p className="muted small" style={{ margin: '8px 0 0' }}>Changing a rule needs the controller role and is recorded in the audit log. The certificate is checked against the payment date. This tracks dates only; it does not store or read the documents themselves.</p>
      </Card>
      <Card title={showAll ? `All vendors (${rows.length})` : `Needs attention (${issues.length})`} right={<label className="row"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all vendors</label>}>
        <Table rows={rows} rowKey={(r) => r.vendor.id} empty="Every vendor has a W-9 and a current certificate where one is required." cols={[
          { header: 'Vendor', cell: (r) => <>{r.vendor.name} {r.onHold && <Badge tone="bad">on hold</Badge>}<div className="muted small">{r.vendor.category}{r.vendor.is1099 ? ' · 1099 vendor' : ''}{r.hasContract ? ' · has a contract' : ''}</div></> },
          { header: 'W-9', cell: (r) => (r.vendor.w9OnFile ? <Badge tone="ok">on file</Badge> : <Badge tone="bad">missing</Badge>) },
          { header: 'Insurance certificate', cell: coiCell },
          { header: 'At payment', cell: (r) => (r.issues.length ? r.issues.map((i) => <div key={i.rule} className="small"><Badge tone={i.mode === 'block' ? 'bad' : 'warn'}>{i.mode === 'block' ? 'blocked' : 'warning'}</Badge> {i.message}</div>) : <span className="muted small">nothing</span>) },
          { header: 'Open payable', num: true, cell: (r) => fmt(r.openPayable) },
          { header: 'Update the record', cell: (r) => <div className="row">
            <button className="btn sm" disabled={!edit} onClick={() => run('vendor.updateCompliance', { vendorId: r.vendor.id, w9OnFile: !r.vendor.w9OnFile, coiExpires: r.vendor.coiExpires }, r.vendor.w9OnFile ? 'W-9 marked missing' : 'W-9 marked received')}>{r.vendor.w9OnFile ? 'Mark W-9 missing' : 'Mark W-9 received'}</button>
            <input type="date" value={coi[r.vendor.id] ?? r.vendor.coiExpires ?? ''} onChange={(e) => setCoi({ ...coi, [r.vendor.id]: e.target.value })} aria-label={`Certificate expiry for ${r.vendor.name}`} />
            <button className="btn sm" disabled={!edit || (coi[r.vendor.id] ?? r.vendor.coiExpires ?? '') === (r.vendor.coiExpires ?? '')} onClick={() => run('vendor.updateCompliance', { vendorId: r.vendor.id, w9OnFile: r.vendor.w9OnFile, coiExpires: coi[r.vendor.id] || undefined }, 'Certificate date saved')}>Save date</button></div> },
        ]} />
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Bank items marked for review (shown on Reconciliation)
export function BankReviewItems({ bankId }: { bankId: ID }) {
  const { s, run } = useCtx(); const can = useCan(); const [note, setNote] = useState<Record<ID, string>>({});
  const rows = s.bankTxns.filter((t) => t.bankAccountId === bankId && t.needsReview);
  if (!rows.length) return null;
  return (
    <Card title={`Needs review (${rows.length})`}>
      <Table rows={rows} rowKey={(t) => t.id} cols={[{ header: 'Bank date', cell: (t) => t.date }, { header: 'Description', cell: (t) => <>{t.description}<div className="small"><Badge tone="warn">review</Badge> {t.needsReview}</div></> }, { header: 'Amount', num: true, cell: (t) => fmt(t.amount) },
        { header: '', cell: (t) => <div className="row"><input value={note[t.id] ?? ''} onChange={(e) => setNote({ ...note, [t.id]: e.target.value })} placeholder="How it was resolved" style={{ width: 200 }} aria-label="How it was resolved" />
          <button className="btn sm" disabled={!can('controller') || !(note[t.id] ?? '').trim()} title={can('controller') ? '' : 'Controller role required'} onClick={() => run('bank.resolveReview', { txnId: t.id, note: note[t.id] }, 'Marked resolved')}>Mark resolved</button></div> }]} />
    </Card>
  );
}

// ------------------------------------------------------------------ Draw request in the lender layout (a tab on a draw)
const pctText = (v: number) => `${(v * 100).toFixed(1)}%`;
function formCsv(f: LenderApplication): string {
  const d = (c: number) => c / 100, m = f.summary;
  return [`Application for payment — ${f.project.name} — draw #${f.draw.number} dated ${f.draw.date}\n` + toCsv(['Line', 'Amount'], [['1. Original scheduled value', d(m.originalScheduled)], ['2. Net change by approved change orders', d(m.changeOrders)], ['3. Scheduled value to date', d(m.scheduled)],
      ['4. Total completed and stored to date', d(m.completed)], ['5a. Retainage withheld on completed work', d(m.retainageOnWork)], ['5b. Less retainage released', d(m.retainageReleased)], ['5. Retainage held', d(m.retainageHeld)],
      ['6. Total earned less retainage', d(m.earnedLessRetainage)], ['7. Less previous applications', d(m.previousApplications)], ['8. Current payment due', d(m.currentDue)], ['9. Balance to finish, including retainage', d(m.balanceToFinish)],
      ['Requested from loan', d(f.loanAmount)], ['Paid from equity', d(f.equityAmount)]]),
    'Continuation sheet\n' + toCsv(['Section', 'Item', 'Description', 'Scheduled value', 'Previous applications', 'This period', 'Stored materials', 'Total completed and stored', 'Percent', 'Balance to finish', 'Retainage'],
      [...f.rows.map((r) => [r.section, r.item, r.description, d(r.scheduled), d(r.previous), d(r.current), d(r.stored), d(r.completed), +(r.pct * 100).toFixed(1), d(r.balance), d(r.retainage)]),
        ['Total', '', '', d(f.totals.scheduled), d(f.totals.previous), d(f.totals.current), 0, d(f.totals.completed), +(f.totals.pct * 100).toFixed(1), d(f.totals.balance), d(f.totals.retainage)]])].join('\n');
}
function FormSheet({ f }: { f: LenderApplication }) {
  const m = f.summary, sections = [...new Set(f.rows.map((r) => r.section))];
  const line = (n: string, label: string, v: number, strong = false) => <tr key={n} className={strong ? 'subtotal' : ''}><td style={{ width: 32 }}>{n}</td><td>{label}</td><td className="num">{fmt(v)}</td></tr>;
  return (<>
    <h3 style={{ margin: '0 0 2px' }}>Application for payment</h3>
    <div className="muted small" style={{ marginBottom: 8 }}>{f.project.name} · draw #{f.draw.number} · dated {f.draw.date} · lender: {f.lender}</div>
    <div className="table-wrap"><table><tbody>
      {line('1', 'Original scheduled value', m.originalScheduled)}{line('2', 'Net change by approved change orders', m.changeOrders)}{line('3', 'Scheduled value to date (1 + 2)', m.scheduled, true)}
      {line('4', 'Total completed and stored to date', m.completed)}{line('5a', 'Retainage withheld on completed work', m.retainageOnWork)}{line('5b', 'Less retainage released', -m.retainageReleased)}{line('5', 'Retainage held (5a − 5b)', m.retainageHeld)}
      {line('6', 'Total earned less retainage (4 − 5)', m.earnedLessRetainage, true)}{line('7', 'Less previous applications', -m.previousApplications)}{line('8', 'Current payment due (6 − 7)', m.currentDue, true)}
      {line('9', 'Balance to finish, including retainage (3 − 6)', m.balanceToFinish)}{line('', 'Of the current payment: requested from the loan', f.loanAmount)}{line('', 'Of the current payment: paid from equity', f.equityAmount)}
    </tbody></table></div>
    <h3 style={{ margin: '14px 0 6px' }}>Continuation sheet</h3>
    <div className="table-wrap"><table><thead><tr><th>Item</th><th>Description of work</th><th className="num">Scheduled value</th><th className="num">Previous applications</th><th className="num">This period</th><th className="num">Stored materials</th><th className="num">Total completed and stored</th><th className="num">%</th><th className="num">Balance to finish</th><th className="num">Retainage</th></tr></thead><tbody>
      {sections.map((sec) => { const rs = f.rows.filter((r) => r.section === sec), t = (k: 'scheduled' | 'previous' | 'current' | 'completed' | 'balance' | 'retainage') => rs.reduce((a, r) => a + r[k], 0);
        return [<tr key={sec} className="section"><td colSpan={10}>{sec}</td></tr>,
          ...rs.map((r) => <tr key={sec + r.item}><td className="mono">{r.item}</td><td>{r.description}</td><td className="num">{fmt(r.scheduled)}</td><td className="num">{fmt(r.previous)}</td><td className="num">{fmt(r.current)}</td><td className="num">{fmt(r.stored)}</td><td className="num">{fmt(r.completed)}</td><td className="num">{pctText(r.pct)}</td><td className="num">{fmt(r.balance)}</td><td className="num">{fmt(r.retainage)}</td></tr>),
          <tr key={sec + 'sub'} className="subtotal"><td /><td>Subtotal</td><td className="num">{fmt(t('scheduled'))}</td><td className="num">{fmt(t('previous'))}</td><td className="num">{fmt(t('current'))}</td><td className="num">{fmt(0)}</td><td className="num">{fmt(t('completed'))}</td><td className="num">{pctText(t('scheduled') ? t('completed') / t('scheduled') : 0)}</td><td className="num">{fmt(t('balance'))}</td><td className="num">{fmt(t('retainage'))}</td></tr>]; })}
    </tbody><tfoot><tr><td /><td>Total</td><td className="num">{fmt(f.totals.scheduled)}</td><td className="num">{fmt(f.totals.previous)}</td><td className="num">{fmt(f.totals.current)}</td><td className="num">{fmt(0)}</td><td className="num">{fmt(f.totals.completed)}</td><td className="num">{pctText(f.totals.pct)}</td><td className="num">{fmt(f.totals.balance)}</td><td className="num">{fmt(f.totals.retainage)}</td></tr></tfoot></table></div>
  </>);
}
export function LenderForm({ drawId }: { drawId: ID }) {
  const { s, toast } = useCtx(); const [print, setPrint] = useState(false);
  const f = lenderApplication(s, drawId), ok = f.ties.every((t) => t.ok);
  return (
    <div className="grid" style={{ gap: 8 }}>
      <div className="row">{ok ? <Badge tone="ok">Ties to the draw package</Badge> : <Badge tone="bad">Does not tie to the draw package</Badge>}
        <span className="muted small">{f.ties.map((t) => `${t.label} ${fmt(t.form)}`).join(' · ')}</span>
        <span style={{ marginLeft: 'auto' }} className="row"><button className="btn sm" onClick={() => navigator.clipboard.writeText(formCsv(f)).then(() => toast('Lender form copied as CSV — paste into Excel or Sheets'), () => toast('Clipboard is not available in this view', 'error'))}>Copy as CSV</button>
          <button className="btn sm" onClick={() => setPrint(true)}>Print view</button></span></div>
      {!ok && <div className="note warn">{f.ties.filter((t) => !t.ok).map((t) => <div key={t.label}>{t.label}: this form {fmt(t.form)}, draw package {fmt(t.drawPackage)}</div>)}</div>}
      <FormSheet f={f} />
      <p className="muted small" style={{ margin: 0 }}>The same draw as the other tabs, laid out as an application summary and a continuation sheet by schedule-of-values line. Scheduled values are contract lines plus approved change orders; costs not under a contract use the budget left for that cost code. Stored materials are not tracked and show as zero. Vendor credits and back-charges are not part of a draw and do not appear here. This is a generic layout, not any organization’s official form, and it is not signed or certified.</p>
      {print && <div className="print-sheet" role="dialog" aria-label="Print view">
        <div className="row print-hide" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setPrint(false)}>Close print view</button><span className="muted small">Use your browser’s Print command (Ctrl or ⌘ + P). Only this sheet prints. Landscape fits best. Inside an embedded preview the browser may print the surrounding page instead; open the app in its own tab or use the downloaded file.</span></div>
        <FormSheet f={f} />
        <p className="small" style={{ marginTop: 10 }}>Fictional demonstration data. Prepared from the accounting records on {f.draw.date}; not signed or certified.</p>
      </div>}
    </div>
  );
}

// ------------------------------------------------------------------ 1099 working totals
export function Vendor1099() {
  const { s, scope, asOf, toast } = useCtx();
  const [year, setYear] = useState(Number(asOf.slice(0, 4))); const [all, setAll] = useState(false); const [min, setMin] = useState('');
  const floor = parse(min) ?? 0, every = vendor1099Totals(s, scope, year, { all }), rows = every.filter((r) => r.paid >= floor);
  const byVendor = new Map<ID, number>(); for (const r of every) byVendor.set(r.vendorId, (byVendor.get(r.vendorId) ?? 0) + r.paid);
  return (
    <div className="grid">
      <PageHead title="1099 Vendor Totals" sub="Payments recorded to each 1099 vendor, by the entity that paid, for one calendar year. A working report to hand to whoever prepares the forms.">
        <CopyCsv toast={toast} header={['Vendor', 'Paying entity', '1099 vendor', 'W-9 on file', 'Payments', 'Total paid', 'Voided payments left out', 'Voided amount left out']} rows={rows.map((r) => [r.vendor, r.entity, r.is1099 ? 'yes' : 'no', r.w9OnFile ? 'yes' : 'no', r.payments, r.paid / 100, r.voidedPayments, r.voided / 100])} />
      </PageHead>
      <div className="card pad form-grid">
        <Field label="Calendar year"><input type="number" value={year} min={2000} max={2200} onChange={(e) => setYear(Number(e.target.value) || year)} /></Field>
        <Field label="Only show totals of at least (optional)"><input value={min} onChange={(e) => setMin(e.target.value)} placeholder="0.00" inputMode="decimal" /></Field>
        <label className="row"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include vendors not marked as 1099 vendors</label>
      </div>
      <Card>
        <Table rows={rows} rowKey={(r) => r.vendorId + r.entityId} empty={`No payments to ${all ? '' : '1099 '}vendors dated in ${year} in this scope.`} cols={[
          { header: 'Vendor', cell: (r) => <>{r.vendor}{!r.is1099 && <> <Badge>not a 1099 vendor</Badge></>}<div className="muted small">All entities in scope: {fmt(byVendor.get(r.vendorId) ?? 0)}</div></> },
          { header: 'Paying entity', cell: (r) => r.entity },
          { header: 'W-9', cell: (r) => (r.w9OnFile ? <Badge tone="ok">on file</Badge> : <Badge tone="bad">missing</Badge>) },
          { header: 'Payments', num: true, cell: (r) => r.payments },
          { header: 'Total paid', num: true, cell: (r) => <strong>{fmt(r.paid)}</strong>, foot: fmt(rows.reduce((a, r) => a + r.paid, 0)) },
          { header: 'Voided, left out', num: true, cell: (r) => (r.voidedPayments ? `${r.voidedPayments} · ${fmt(r.voided)}` : '') },
        ]} />
        <p className="muted small" style={{ padding: '0 14px 10px' }}><strong>A working report, not tax advice, and not reviewed by a CPA.</strong> It totals payments recorded here by payment date. A voided payment is left out whenever it was voided. Vendor credits applied to bills are not payments. It does not decide who must receive a form, apply any reporting threshold, separate payment types or boxes, exclude card payments or corporations, or produce or file any form. The 1099 flag and W-9 status are whatever was entered on the vendor. Payments are simulated in this build.</p>
      </Card>
    </div>
  );
}
