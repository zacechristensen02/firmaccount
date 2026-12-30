// Phase 2 screens: retainage release, lien waivers, construction draws.
import { useMemo, useState } from 'react';
import { rulesProvider } from '../../ai/provider';
import { openBalance } from '../../domain/ap';
import { budgetReport } from '../../domain/projects';
import { drawPackage, drawTieOut, eligibility, loanPosition, type DrawPackage } from '../../domain/draws';
import { fmt, toCents } from '../../domain/money';
import { releaseBlocker, retainagePosition } from '../../domain/retainage';
import type { Draw, ID } from '../../domain/types';
import { billWaiverCheck, releaseWaiverCheck } from '../../domain/waivers';
import { Badge, Card, Confidence, CopyCsv, Field, Modal, Money, PageHead, Status, Table, Tabs, toCsv } from '../components';
import { useCtx } from '../ctx';
import { LenderForm } from './apx';
import { JeView } from './ledger';

const M = ({ v }: { v: number }) => <Money v={v} cents={false} />;
const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };

// ------------------------------------------------------------------ Retainage
export function Retainage() {
  const { s, scope, params } = useCtx();
  const [tab, setTab] = useState<'contracts' | 'releases' | 'waivers'>((params.tab as 'contracts') ?? 'contracts');
  const [req, setReq] = useState<ID | null>(null);
  const contracts = s.contracts.filter((c) => scope.includes(c.entityId)).map((c) => ({ c, p: retainagePosition(s, c.id), w: releaseWaiverCheck(s, c.id) })).filter((x) => x.p.withheld > 0 || x.c.retainageBps > 0);
  const tot = (k: 'withheld' | 'released' | 'pending' | 'held' | 'releasedPaid') => contracts.reduce((a, x) => a + x.p[k], 0);
  const pendingCount = s.retainageReleases.filter((r) => scope.includes(r.entityId) && r.status === 'pending').length;
  return (
    <div className="grid">
      <PageHead title="Retainage" sub="Retainage is withheld when a pay application is approved and sits in Retainage Payable (2050). Releasing it — in full or in part — moves it to Accounts Payable, where it ages and is paid like any other bill." />
      <Tabs value={tab} onChange={setTab} tabs={[['contracts', 'By contract'], ['releases', `Releases${pendingCount ? ` (${pendingCount} awaiting approval)` : ''}`], ['waivers', 'Lien waivers']]} />
      {tab === 'contracts' && <Card>
        <Table rows={contracts} empty="No contracts with retainage in this scope." cols={[
          { header: 'Contract', cell: (x) => <><span className="mono">{x.c.number}</span> · {s.vendors.find((v) => v.id === x.c.vendorId)?.name}<div className="muted small">{s.projects.find((p) => p.id === x.c.projectId)?.name} · {x.c.retainageBps / 100}% retainage</div></> },
          { header: 'Withheld to date', num: true, cell: (x) => fmt(x.p.withheld), foot: fmt(tot('withheld')) },
          { header: 'Released', num: true, cell: (x) => fmt(x.p.released), foot: fmt(tot('released')) },
          { header: 'Awaiting approval', num: true, cell: (x) => (x.p.pending ? <span className="neg">{fmt(x.p.pending)}</span> : '—'), foot: fmt(tot('pending')) },
          { header: 'Still held', num: true, cell: (x) => <strong>{fmt(x.p.held)}</strong>, foot: fmt(tot('held')) },
          { header: 'Released and paid', num: true, cell: (x) => fmt(x.p.releasedPaid), foot: fmt(tot('releasedPaid')) },
          { header: 'Waiver for release', cell: (x) => (!x.w.required ? <span className="muted small">not required</span> : x.w.satisfied ? <Badge tone="ok">on file</Badge> : <Badge tone="warn">missing</Badge>) },
          { header: '', cell: (x) => <button className="btn sm" disabled={x.p.available <= 0} onClick={() => setReq(x.c.id)}>Request release</button> },
        ]} />
        <p className="muted small" style={{ padding: '0 14px 10px' }}>“Still held” equals the Retainage Payable balance in the ledger for these contracts; the tie-out is on Month-End Close.</p>
      </Card>}
      {tab === 'releases' && <Releases />}
      {tab === 'waivers' && <Waivers />}
      {req && <ReleaseForm contractId={req} onClose={() => setReq(null)} onDone={() => { setReq(null); setTab('releases'); }} />}
    </div>
  );
}

function ReleaseForm({ contractId, onClose, onDone }: { contractId: ID; onClose: () => void; onDone: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const c = s.contracts.find((x) => x.id === contractId)!, p = retainagePosition(s, contractId);
  const [mode, setMode] = useState<'all' | 'half' | 'pct' | 'amount'>('all'); const [val, setVal] = useState(''); const [f, setF] = useState({ date: asOf, note: '' });
  const input = mode === 'all' ? { bps: 10000 } : mode === 'half' ? { bps: 5000 } : mode === 'pct' ? { bps: Math.round(Number(val) * 100) } : { amount: parse(val) ?? 0 };
  const preview = 'bps' in input ? Math.round((p.available * (input.bps || 0)) / 10000) : input.amount;
  return (
    <Modal title={`Request retainage release — ${c.number}`} onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>Releases <strong>{fmt(preview || 0)}</strong> of {fmt(p.available)} available</span><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={() => { if (mode === 'pct' && !(Number(val) > 0 && Number(val) <= 100)) return toast('Enter a percentage between 0 and 100', 'error'); if (mode === 'amount' && parse(val) === null) return toast('Enter a valid amount', 'error');
        run('retainage.request', { contractId, ...input, date: f.date, note: f.note }, 'Release requested — awaiting controller or executive approval').then((r) => { if (r !== undefined) onDone(); }); }}>Request release</button></>}>
      <dl className="kv"><dt>Withheld to date</dt><dd className="num">{fmt(p.withheld)}</dd><dt>Already released</dt><dd className="num">{fmt(p.released)}</dd><dt>Awaiting approval</dt><dd className="num">{fmt(p.pending)}</dd><dt><strong>Available to request</strong></dt><dd className="num"><strong>{fmt(p.available)}</strong></dd></dl>
      <div className="row">{([['all', 'Everything available'], ['half', 'Half'], ['pct', 'A percentage'], ['amount', 'An amount']] as const).map(([k, l]) => <label key={k} className="row"><input type="radio" name="relmode" checked={mode === k} onChange={() => { setMode(k); setVal(''); }} />{l}</label>)}</div>
      <div className="form-grid">
        {(mode === 'pct' || mode === 'amount') && <Field label={mode === 'pct' ? 'Percent of available' : 'Amount'}><input value={val} onChange={(e) => setVal(e.target.value)} placeholder={mode === 'pct' ? '25' : '10,000.00'} inputMode="decimal" /></Field>}
        <Field label="Release date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Reason"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Substantial completion" /></Field>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Nothing posts until a controller or executive — someone other than you — approves. Approval creates a payable for the vendor.</p>
    </Modal>
  );
}

function Releases() {
  const { s, scope, me, run, go } = useCtx();
  const [ack, setAck] = useState<Record<ID, boolean>>({}); const [why, setWhy] = useState<Record<ID, string>>({});
  const rows = s.retainageReleases.filter((r) => scope.includes(r.entityId)).slice().reverse();
  const name = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  return (
    <Card>
      <Table rows={rows} rowKey={(r) => r.id} empty="No releases have been requested." cols={[
        { header: 'Contract', cell: (r) => { const c = s.contracts.find((x) => x.id === r.contractId)!; return <><span className="mono">{c.number}</span><div className="muted small">{s.vendors.find((v) => v.id === c.vendorId)?.name}</div></>; } },
        { header: 'Date', cell: (r) => r.date }, { header: 'Reason', cell: (r) => r.note }, { header: 'Requested by', cell: (r) => name(r.requestedBy) },
        { header: 'Amount', num: true, cell: (r) => fmt(r.amount) },
        { header: 'Status', cell: (r) => <><Status s={r.status} />{r.waiverAcknowledged && <> <Badge tone="warn">no waiver — acknowledged</Badge></>}{r.decidedBy && <div className="muted small">{name(r.decidedBy)}</div>}</> },
        { header: 'Payable', cell: (r) => { const b = s.bills.find((x) => x.id === r.billId); return b ? <button className="link" onClick={() => go('ap-inbox', { bill: b.id })}>{b.invoiceNumber} · {b.status === 'paid' ? 'paid' : `${fmt(openBalance(b))} open`}</button> : <span className="muted small">created on approval</span>; } },
        { header: '', width: 330, cell: (r) => { if (r.status !== 'pending') return null; const blocker = releaseBlocker(r, me), w = releaseWaiverCheck(s, r.contractId);
          return <div className="grid" style={{ gap: 6 }}>
            {!w.satisfied && <label className="row small" style={{ alignItems: 'flex-start' }}><input type="checkbox" checked={!!ack[r.id]} onChange={(e) => setAck({ ...ack, [r.id]: e.target.checked })} /><span><Badge tone="warn">waiver missing</Badge> {w.missing}. I am approving without it.</span></label>}
            <div className="row"><button className="btn sm primary" disabled={!!blocker || (!w.satisfied && !ack[r.id])} onClick={() => run('retainage.approve', { releaseId: r.id, acknowledgeMissingWaiver: !w.satisfied ? true : undefined }, 'Release approved — payable created')}>Approve</button>
              <input placeholder="Reason to reject" value={why[r.id] ?? ''} onChange={(e) => setWhy({ ...why, [r.id]: e.target.value })} style={{ width: 130 }} />
              <button className="btn sm" disabled={!why[r.id]?.trim()} onClick={() => run('retainage.reject', { releaseId: r.id, reason: why[r.id] }, 'Release rejected')}>Reject</button></div>
            {blocker && <span className="muted small">{blocker}</span>}
          </div>; } },
      ]} />
    </Card>
  );
}

function Waivers() {
  const { s, scope, run, asOf, go, toast } = useCtx();
  const contracts = s.contracts.filter((c) => scope.includes(c.entityId) && (c.type === 'gc' || c.type === 'subcontract'));
  const payApps = s.bills.filter((b) => scope.includes(b.entityId) && billWaiverCheck(s, b).required);
  const [f, setF] = useState({ target: '', type: 'conditional', scope: 'progress', amount: '', throughDate: asOf, received: true, note: '' });
  const rows = s.lienWaivers.filter((w) => scope.includes(w.entityId)).slice().reverse();
  const missing = payApps.filter((b) => !billWaiverCheck(s, b).satisfied && b.status !== 'rejected');
  const save = () => {
    const amount = f.amount.trim() ? parse(f.amount) : 0; if (amount === null) return toast('Enter a valid amount', 'error');
    if (!f.target) return toast('Choose a pay application or contract', 'error');
    const [kind, id] = f.target.split('|');
    run('waiver.record', { [kind === 'bill' ? 'billId' : 'contractId']: id, type: f.type, scope: f.scope, amount, throughDate: f.throughDate, received: f.received, note: f.note || undefined }, 'Lien waiver recorded').then((r) => { if (r !== undefined) setF({ ...f, target: '', amount: '', note: '' }); });
  };
  return (
    <div className="grid">
      <div className="note">Status tracking only: this build stores no documents, so there is nothing to open or download. A missing waiver never blocks a payment, release or draw outright — it raises a warning that the approver must tick to proceed, and that acknowledgement is recorded.</div>
      {missing.length > 0 && <Card title={`Pay applications without a received waiver (${missing.length})`}>
        <Table rows={missing} onRow={(b) => go('ap-inbox', { bill: b.id })} cols={[{ header: 'Vendor', cell: (b) => s.vendors.find((v) => v.id === b.vendorId)?.name }, { header: 'Invoice', cell: (b) => b.invoiceNumber }, { header: 'Bill status', cell: (b) => <Status s={b.status} /> },
          { header: 'Net payable', num: true, cell: (b) => fmt(b.total - b.retainageHeld) }, { header: 'Waiver', cell: (b) => (s.lienWaivers.some((w) => w.billId === b.id) ? <Badge tone="warn">requested</Badge> : <Badge tone="bad">none</Badge>) }]} />
      </Card>}
      <Card title="Record a lien waiver" pad><div className="form-grid">
        <Field label="For"><select value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}><option value="">Select…</option>
          <optgroup label="Pay application">{payApps.map((b) => <option key={b.id} value={`bill|${b.id}`}>{b.invoiceNumber} — {s.vendors.find((v) => v.id === b.vendorId)?.name}</option>)}</optgroup>
          <optgroup label="Whole contract (needed to release retainage)">{contracts.map((c) => <option key={c.id} value={`contract|${c.id}`}>{c.number} — {s.vendors.find((v) => v.id === c.vendorId)?.name}</option>)}</optgroup></select></Field>
        <Field label="Type"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="conditional">Conditional (effective on payment)</option><option value="unconditional">Unconditional</option></select></Field>
        <Field label="Scope"><select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}><option value="progress">Progress</option><option value="final">Final</option></select></Field>
        <Field label="Amount covered"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0.00" inputMode="decimal" /></Field>
        <Field label="Through date"><input type="date" value={f.throughDate} onChange={(e) => setF({ ...f, throughDate: e.target.value })} /></Field>
        <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <label className="row"><input type="checkbox" checked={f.received} onChange={(e) => setF({ ...f, received: e.target.checked })} /> Received (untick if only requested)</label>
        <div><button className="btn primary" onClick={save}>Record waiver</button></div>
      </div></Card>
      <Card title="Waiver log">
        <Table rows={rows} rowKey={(w) => w.id} empty="No lien waivers recorded." cols={[{ header: 'Vendor', cell: (w) => s.vendors.find((v) => v.id === w.vendorId)?.name },
          { header: 'For', cell: (w) => <>{s.bills.find((b) => b.id === w.billId)?.invoiceNumber ?? ''}{w.billId && w.contractId ? ' · ' : ''}<span className="mono">{s.contracts.find((c) => c.id === w.contractId)?.number ?? ''}</span></> },
          { header: 'Type', cell: (w) => `${w.type} ${w.scope}` }, { header: 'Through', cell: (w) => w.throughDate }, { header: 'Amount', num: true, cell: (w) => fmt(w.amount) },
          { header: 'Status', cell: (w) => (w.status === 'received' ? <Badge tone="ok">received {w.receivedDate}</Badge> : <><Badge tone="warn">requested</Badge> <button className="btn sm" onClick={() => run('waiver.markReceived', { waiverId: w.id, date: asOf }, 'Marked received')}>Mark received</button></>) },
          { header: 'Note', cell: (w) => <span className="muted small">{w.note}</span> }]} />
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Construction draws
const STEP: Record<Draw['status'], string> = { draft: 'Draft', submitted: 'Submitted to lender', lender_approved: 'Approved by lender', funded: 'Funded', void: 'Void' };
const TONE: Record<Draw['status'], 'ok' | 'warn' | 'info' | 'bad' | undefined> = { draft: undefined, submitted: 'warn', lender_approved: 'info', funded: 'ok', void: 'bad' };
const drawTotal = (d: Draw) => d.items.reduce((a, i) => a + i.amount, 0);

export function Draws() {
  const { s, scope, params, go } = useCtx();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects.find((p) => p.loanId)?.id ?? projects[0]?.id ?? '');
  const [open, setOpen] = useState<ID | null>((params.draw as ID) ?? null); const [editing, setEditing] = useState<ID | 'new' | null>(null);
  const project = projects.find((p) => p.id === pid) ?? projects[0];
  if (!project) return <div><PageHead title="Construction Draws" /><p className="muted">No projects in this scope.</p></div>;
  const loan = s.loans.find((l) => l.id === project.loanId && l.kind === 'construction');
  const pos = loan ? loanPosition(s, loan.id) : null, tie = loan ? drawTieOut(s, loan.id) : null;
  const draws = s.draws.filter((d) => d.projectId === project.id).slice().reverse();
  const ready = loan ? eligibility(s, project.id).filter((e) => e.eligible) : [];
  return (
    <div className="grid">
      <PageHead title="Construction Draws" sub="Gather approved project invoices into a draw request, submit it to the lender, and record the funding. Funding posts the loan advance to the ledger: Dr Cash, Cr Construction Loan Payable.">
        <select value={project.id} onChange={(e) => setPid(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button className="btn primary" disabled={!loan} onClick={() => setEditing('new')}>New draw</button>
      </PageHead>
      {!loan || !pos || !tie ? <p className="note warn">{project.name} has no construction loan on record, so draws cannot be prepared for it. (Lender shown on the project: {project.lender ?? 'none'}.) Adding a loan to a project is not built yet; the demo loan is on Payson Flex Industrial.</p> : <>
        <div className="kpis">{[['Loan commitment', pos.commitment], ['Funded to date (ledger)', pos.funded], ['Reserved by open draws', pos.reserved], ['Available', pos.available], ['Invoices ready to draw', ready.reduce((a, e) => a + e.amount, 0)]].map(([l, v]) =>
          <div className="kpi" key={l as string} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}><M v={v as number} /></div></div>)}
          <div className="kpi" style={{ cursor: 'default' }}><div className="label">Draw records vs ledger</div><div className="value" style={{ fontSize: 15 }}>{tie.difference === 0 ? <span className="pos">ties ✓</span> : <span className="neg">differs by {fmt(tie.difference)}</span>}</div></div></div>
        {tie.difference !== 0 && <p className="note warn">The loan balance in the ledger includes {fmt(-tie.difference)} that did not come through a draw record — for example draws posted as journal entries before this module existed.</p>}
        <Card title={`${loan.lender} — ${project.name}`}>
          <Table rows={draws} onRow={(d) => setOpen(d.id)} rowKey={(d) => d.id} empty="No draws yet. Use New draw to prepare the first one." cols={[
            { header: 'Draw', cell: (d) => <strong>#{d.number}</strong> }, { header: 'Date', cell: (d) => d.date }, { header: 'Status', cell: (d) => <><Badge tone={TONE[d.status]}>{STEP[d.status]}</Badge>{d.waiversAcknowledged && <> <Badge tone="warn">waivers acknowledged</Badge></>}</> },
            { header: 'Invoices', num: true, cell: (d) => d.items.length || '—' }, { header: 'Draw total', num: true, cell: (d) => fmt(drawTotal(d)) }, { header: 'From loan', num: true, cell: (d) => fmt(d.loanAmount) },
            { header: 'From equity', num: true, cell: (d) => fmt(drawTotal(d) - d.loanAmount) }, { header: 'Funded', cell: (d) => d.fundedDate ?? '' }, { header: 'Note', cell: (d) => <span className="muted small">{d.note}</span> },
          ]} />
        </Card>
        <Card title={`Invoices ready for the next draw (${ready.length})`} right={<button className="link" onClick={() => go('ap-inbox')}>Open payables</button>}>
          <Table rows={eligibility(s, project.id).filter((e) => e.eligible || /Not approved/.test(e.reason))} empty="Every approved invoice on this project is already in a draw." cols={[{ header: 'Vendor', cell: (e) => s.vendors.find((v) => v.id === e.bill.vendorId)?.name }, { header: 'Invoice', cell: (e) => e.bill.invoiceNumber },
            { header: 'Date', cell: (e) => e.bill.invoiceDate }, { header: 'Net payable', num: true, cell: (e) => fmt(e.amount) }, { header: '', cell: (e) => (e.eligible ? <Badge tone="ok">eligible</Badge> : <span className="muted small">{e.reason}</span>) }]} />
        </Card></>}
      {open && <DrawModal id={open} onClose={() => setOpen(null)} onEdit={() => { setEditing(open); setOpen(null); }} />}
      {editing && <DrawForm projectId={project.id} drawId={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onDone={(id) => { setEditing(null); setOpen(id); }} />}
    </div>
  );
}

function DrawForm({ projectId, drawId, onClose, onDone }: { projectId: ID; drawId?: ID; onClose: () => void; onDone: (id: ID) => void }) {
  const { s, run, asOf, toast } = useCtx();
  const existing = s.draws.find((d) => d.id === drawId), project = s.projects.find((p) => p.id === projectId)!;
  const rows = useMemo(() => eligibility(s, projectId, drawId), [s, projectId, drawId]);
  const [picked, setPicked] = useState<Set<ID>>(() => new Set(existing ? existing.items.map((i) => i.billId) : rows.filter((e) => e.eligible).map((e) => e.bill.id)));
  const [f, setF] = useState({ date: existing?.date ?? asOf, note: existing?.note ?? '', loan: existing ? (existing.loanAmount / 100).toFixed(2) : '' });
  const pos = loanPosition(s, project.loanId!, drawId);
  const total = rows.filter((e) => picked.has(e.bill.id)).reduce((a, e) => a + e.amount, 0);
  const auto = Math.max(0, Math.min(total, pos.available)), loanAmt = f.loan.trim() ? parse(f.loan) : auto;
  const sug = useMemo(() => rulesProvider.suggestDraw(s, projectId, f.date, drawId), [s, projectId, f.date, drawId]);
  const sugIds = sug.include.map((i) => i.billId), matches = sugIds.length === picked.size && sugIds.every((id) => picked.has(id));
  const toggle = (id: ID) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const save = () => {
    if (loanAmt === null) return toast('Enter a valid loan amount', 'error');
    const billIds = rows.filter((e) => picked.has(e.bill.id)).map((e) => e.bill.id);
    (existing ? run<{ id: string }>('draw.update', { drawId: existing.id, billIds, loanAmount: loanAmt, date: f.date, note: f.note }, 'Draw updated')
      : run<{ id: string }>('draw.create', { projectId, date: f.date, billIds, loanAmount: f.loan.trim() ? loanAmt : undefined, note: f.note }, 'Draft draw created')).then((d) => {
        if (!d) return;
        // Record what the agent suggested and whether the person kept it. The agent itself wrote nothing.
        if (sug.include.length) run('ai.log', { agent: 'Construction draw agent (rules-v1)', subject: d.id, confidence: sug.confidence, outcome: matches ? 'accepted' : 'modified', recommendation: `Include ${sug.include.length} invoices, ${fmt(sug.total)}; ${sug.exclude.length} excluded` });
        onDone(d.id);
      });
  };
  return (
    <Modal wide title={existing ? `Edit draw #${existing.number}` : `New draw — ${project.name}`} onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>Draw total <strong>{fmt(total)}</strong> · from loan <strong>{fmt(loanAmt ?? 0)}</strong> · from equity <strong className={(loanAmt ?? 0) > total ? 'neg' : ''}>{fmt(total - (loanAmt ?? 0))}</strong></span>
      <button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>{existing ? 'Save draft' : 'Create draft'}</button></>}>
      <div className="form-grid">
        <Field label="Draw date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label={`Requested from loan (blank = ${fmt(auto)})`}><input value={f.loan} onChange={(e) => setF({ ...f, loan: e.target.value })} placeholder={(auto / 100).toFixed(2)} inputMode="decimal" /></Field>
        <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <div className={`note ${sug.include.length ? 'info' : ''}`}>
        <div className="row" style={{ justifyContent: 'space-between' }}><strong>Draw agent suggestion</strong><span className="row">{sug.include.length > 0 && <Confidence v={sug.confidence} />}<Badge>rules engine · no LLM</Badge></span></div>
        <p style={{ margin: '6px 0' }}>{sug.include.length ? <>Include <strong>{sug.include.length}</strong> invoice{sug.include.length > 1 ? 's' : ''} totaling <strong>{fmt(sug.total)}</strong>; request <strong>{fmt(sug.suggestedLoanAmount)}</strong> from the loan.</> : 'No invoices are eligible for a draw right now.'} {matches && sug.include.length > 0 && <Badge tone="ok">matches your selection</Badge>}</p>
        {sug.notes.length > 0 && <ul className="plain">{sug.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        {sug.exclude.length > 0 && <details style={{ marginTop: 4 }}><summary className="link">Why {sug.exclude.length} invoice{sug.exclude.length > 1 ? 's were' : ' was'} left out</summary><ul className="plain">{sug.exclude.map((x) => <li key={x.billId}>{x.vendor} {x.invoiceNumber} ({fmt(x.amount)}): {x.why}</li>)}</ul></details>}
        {sug.include.length > 0 && !matches && <div style={{ marginTop: 6 }}><button className="btn sm" onClick={() => { setPicked(new Set(sugIds)); setF({ ...f, loan: '' }); }}>Apply suggestion to the selection</button> <span className="small">Applying only ticks the boxes below. You still create, and someone authorized still submits.</span></div>}
      </div>
      <p className="muted small" style={{ margin: 0 }}>Loan availability: {fmt(pos.available)}{pos.reserved ? ` (after ${fmt(pos.reserved)} reserved by other open draws)` : ''}. Whatever the loan does not cover is funded with equity. Each invoice counts at its net payable amount — gross less retainage withheld.</p>
      <Table rows={rows} rowKey={(e) => e.bill.id} empty="No invoices are coded to this project." cols={[
        { header: '', width: 30, cell: (e) => <input type="checkbox" aria-label={`Include ${e.bill.invoiceNumber}`} disabled={!e.eligible} checked={picked.has(e.bill.id)} onChange={() => toggle(e.bill.id)} /> },
        { header: 'Vendor', cell: (e) => s.vendors.find((v) => v.id === e.bill.vendorId)?.name }, { header: 'Invoice', cell: (e) => e.bill.invoiceNumber }, { header: 'Date', cell: (e) => e.bill.invoiceDate },
        { header: 'Gross', num: true, cell: (e) => fmt(e.bill.total) }, { header: 'Retainage', num: true, cell: (e) => (e.bill.retainageHeld ? fmt(-e.bill.retainageHeld) : '') }, { header: 'Net', num: true, cell: (e) => fmt(e.amount) },
        { header: 'Lien waiver', cell: (e) => { const w = billWaiverCheck(s, e.bill); return !w.required ? <span className="muted small">not required</span> : w.satisfied ? <Badge tone="ok">received</Badge> : <Badge tone="warn">missing</Badge>; } },
        { header: 'Eligibility', cell: (e) => (e.eligible ? <Badge tone="ok">eligible</Badge> : <span className="muted small">{e.reason}</span>) },
      ]} />
    </Modal>
  );
}

function packageCsv(p: DrawPackage, vendorOf: (id: ID) => string): string {
  const d = (c: number) => c / 100;
  const sec = (title: string, header: string[], rows: (string | number)[][]) => `${title}\n${toCsv(header, rows)}\n`;
  return [
    sec(`DRAW #${p.draw.number} — ${p.project.name} — ${p.draw.date} — ${STEP[p.draw.status]}`, ['Item', 'Amount'], [['Gross work this draw', d(p.gross)], ['Less retainage withheld', -d(p.retainageWithheld)], ['Plus retainage released', d(p.retainageReleased)], ['Draw total', d(p.total)], ['Requested from loan', d(p.loanAmount)], ['Funded with equity', d(p.equityAmount)],
      ['Loan commitment', d(p.loan.commitment)], ['Loan funded before this draw', d(p.loan.funded - (p.draw.status === 'funded' ? p.loanAmount : 0))], ['Loan availability after this draw', d(p.availabilityAfter)], ['Equity required (budget less loan)', d(p.equityRequired)], ['Equity funded to date', d(p.equityFunded)]]),
    sec('BUDGET VERSUS ACTUAL', ['Cost code', 'Description', 'Revised budget', 'Previously drawn', 'This draw', 'Retainage this draw', 'Drawn to date', 'Budget remaining', 'Incurred (ledger)'], p.rows.map((r) => [r.costCode.code, r.costCode.name, d(r.budget), d(r.previous), d(r.current), d(r.retainage), d(r.toDate), d(r.remaining), d(r.actual)])),
    sec('SCHEDULE OF VALUES', ['Contract', 'Cost code', 'Description', 'Scheduled value', 'Previous', 'This draw', 'To date', '% complete', 'Balance'], p.sov.map((r) => [r.contractNumber, r.costCode.code, r.costCode.name, d(r.scheduled), d(r.previous), d(r.current), d(r.toDate), (r.pct * 100).toFixed(1), d(r.balance)])),
    sec('INVOICES', ['Vendor', 'Invoice', 'Date', 'Gross', 'Retainage', 'Net in draw', 'Lien waiver'], p.invoices.map((i) => [vendorOf(i.bill.vendorId), i.bill.invoiceNumber, i.bill.invoiceDate, d(i.gross), d(i.retainage), d(i.net), i.waiver])),
    sec('CHANGE ORDERS', ['Number', 'Contract', 'Description', 'Status', 'Amount'], p.changeOrders.map((c) => [c.number, c.contractNumber, c.description, c.status, d(c.amount)])),
  ].join('\n');
}

function DrawModal({ id, onClose, onEdit }: { id: ID; onClose: () => void; onEdit: () => void }) {
  const { s, me, run, go, asOf, toast } = useCtx();
  const [tab, setTab] = useState<'summary' | 'bva' | 'sov' | 'invoices' | 'cos' | 'lender' | 'review'>('summary');
  const [ack, setAck] = useState(false); const [date, setDate] = useState(asOf); const [why, setWhy] = useState(''); const [je, setJe] = useState<ID | null>(null);
  const d = s.draws.find((x) => x.id === id);
  if (!d) return null;
  const p = drawPackage(s, id), name = (u?: ID) => s.users.find((x) => x.id === u)?.name ?? '';
  const review = rulesProvider.reviewDraw(s, id, asOf);
  const can = (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never));
  const steps: Draw['status'][] = ['draft', 'submitted', 'lender_approved', 'funded'];
  return (
    <Modal wide title={<>Draw #{d.number} · {p.project.name} <Badge tone={TONE[d.status]}>{STEP[d.status]}</Badge></>} onClose={onClose}>
      {d.status !== 'void' && <div className="row small">{steps.map((st, i) => <span key={st} className={steps.indexOf(d.status) >= i ? '' : 'faint'}>{i > 0 && '→ '}<strong>{STEP[st]}</strong>{st === 'submitted' && d.submittedBy ? ` (${name(d.submittedBy)})` : st === 'lender_approved' && d.lenderApprovedDate ? ` (${d.lenderApprovedDate})` : st === 'funded' && d.fundedDate ? ` (${d.fundedDate})` : ''}</span>)}</div>}
      <div className="row"><Tabs value={tab} onChange={setTab} tabs={[['summary', 'Draw summary'], ['bva', 'Budget vs. actual'], ['sov', 'Schedule of values'], ['invoices', `Invoices and waivers (${p.invoices.length})`], ['cos', `Change orders (${p.changeOrders.length})`], ['lender', 'Lender form'], ['review', `Agent review (${review.findings.length})`]]} />
        <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => navigator.clipboard.writeText(packageCsv(p, (v) => s.vendors.find((x) => x.id === v)?.name ?? '')).then(() => toast('Whole draw package copied as CSV — paste into Excel or Sheets'), () => toast('Clipboard is not available in this view', 'error'))}>Copy package as CSV</button></div>
      {tab === 'summary' && <div className="grid g2">
        <div><h3>This draw</h3><table><tbody>
          <tr><td>Gross work billed this draw</td><td className="num">{fmt(p.gross)}</td></tr><tr><td>Less retainage withheld</td><td className="num">{fmt(-p.retainageWithheld)}</td></tr><tr><td>Plus retainage released</td><td className="num">{fmt(p.retainageReleased)}</td></tr>
          <tr className="subtotal"><td>Draw total (net payable)</td><td className="num">{fmt(p.total)}</td></tr><tr><td>Requested from loan</td><td className="num">{fmt(p.loanAmount)}</td></tr><tr><td>Funded with equity</td><td className="num">{fmt(p.equityAmount)}</td></tr>
        </tbody></table>{d.note && <p className="muted small">{d.note}</p>}</div>
        <div><h3>Loan and equity</h3><table><tbody>
          <tr><td>Loan commitment — {p.loan.loan.lender}</td><td className="num">{fmt(p.loan.commitment)}</td></tr><tr><td>Funded to date (ledger)</td><td className="num">{fmt(p.loan.funded)}</td></tr>
          {p.loan.reserved > 0 && <tr><td>Reserved by other open draws</td><td className="num">{fmt(p.loan.reserved)}</td></tr>}
          <tr className="subtotal"><td>Availability {d.status === 'funded' ? 'now' : 'after this draw'}</td><td className="num">{fmt(p.availabilityAfter)}</td></tr>
          <tr><td>Equity required (revised budget − loan)</td><td className="num">{fmt(p.equityRequired)}</td></tr><tr><td>Equity funded to date (costs paid − loan funded)</td><td className="num">{fmt(p.equityFunded)}</td></tr><tr><td>Equity still to fund</td><td className="num">{fmt(p.equityRemaining)}</td></tr>
        </tbody></table><p className="muted small">Lender-specific rules (equity-first, retainage holdbacks, interest reserve, eligibility by cost code) are not modeled; this is the arithmetic only.</p></div>
      </div>}
      {tab === 'bva' && <Table rows={p.rows.filter((r) => r.budget || r.previous || r.current)} cols={[{ header: 'Cost code', cell: (r) => <><span className="mono">{r.costCode.code}</span> {r.costCode.name}</> }, { header: 'Revised budget', num: true, cell: (r) => <M v={r.budget} />, foot: <M v={p.totals.budget} /> },
        { header: 'Previously drawn', num: true, cell: (r) => (r.previous ? <M v={r.previous} /> : '—'), foot: <M v={p.totals.previous} /> }, { header: 'This draw', num: true, cell: (r) => (r.current ? <strong><M v={r.current} /></strong> : '—'), foot: <M v={p.totals.current} /> },
        { header: 'Retainage', num: true, cell: (r) => (r.retainage ? <M v={r.retainage} /> : '—'), foot: <M v={p.totals.retainage} /> }, { header: 'Drawn to date', num: true, cell: (r) => <M v={r.toDate} />, foot: <M v={p.totals.toDate} /> },
        { header: 'Budget remaining', num: true, cell: (r) => <Money v={r.remaining} cents={false} />, foot: <M v={p.totals.remaining} /> }, { header: 'Incurred (ledger)', num: true, cell: (r) => <M v={r.actual} />, foot: <M v={p.totals.actual} /> }]} />}
      {tab === 'sov' && <Table rows={p.sov} empty="No contracts on this project." cols={[{ header: 'Contract', cell: (r) => <span className="mono">{r.contractNumber}</span> }, { header: 'Item', cell: (r) => `${r.costCode.code} ${r.costCode.name}` }, { header: 'Scheduled value', num: true, cell: (r) => <M v={r.scheduled} /> },
        { header: 'Previous', num: true, cell: (r) => <M v={r.previous} /> }, { header: 'This draw', num: true, cell: (r) => (r.current ? <strong><M v={r.current} /></strong> : '—') }, { header: 'To date', num: true, cell: (r) => <M v={r.toDate} /> },
        { header: '% complete', num: true, cell: (r) => <span className={r.pct > 1 ? 'neg' : ''}>{(r.pct * 100).toFixed(0)}%</span> }, { header: 'Balance to finish', num: true, cell: (r) => <Money v={r.balance} cents={false} /> }]} />}
      {tab === 'invoices' && <Table rows={p.invoices} onRow={(i) => { onClose(); go('ap-inbox', { bill: i.bill.id }); }} empty="This draw has no invoices." cols={[{ header: 'Vendor', cell: (i) => i.vendor }, { header: 'Invoice', cell: (i) => i.bill.invoiceNumber }, { header: 'Date', cell: (i) => i.bill.invoiceDate },
        { header: 'Gross', num: true, cell: (i) => fmt(i.gross) }, { header: 'Retainage', num: true, cell: (i) => (i.retainage ? fmt(-i.retainage) : '') }, { header: 'Net in draw', num: true, cell: (i) => fmt(i.net), foot: fmt(p.total) },
        { header: 'Paid?', cell: (i) => (i.open === 0 ? <Badge tone="ok">paid</Badge> : <span className="muted small">{fmt(i.open)} open</span>) }, { header: 'Lien waiver', cell: (i) => <Badge tone={i.waiver === 'Received' ? 'ok' : i.waiver === 'Not required' ? undefined : 'warn'}>{i.waiver}</Badge> }]} />}
      {tab === 'lender' && <LenderForm drawId={id} />}
      {tab === 'review' && <div className="grid" style={{ gap: 8 }}>
        <div className="row"><Badge>rules engine · no LLM</Badge><span className="muted small">The agent compares this draw with the project's own records. It reports; it cannot submit, approve or fund anything.</span></div>
        <Table rows={review.findings} empty="No mismatches found between this draw and the project records." onRow={(x) => { if (x.ref) { onClose(); go(x.ref.page, x.ref.params); } }} cols={[
          { header: 'Severity', width: 90, cell: (x) => <Badge tone={x.severity === 'high' ? 'bad' : x.severity === 'medium' ? 'warn' : 'info'}>{x.severity}</Badge> }, { header: 'Check', width: 150, cell: (x) => x.kind }, { header: 'Finding', cell: (x) => x.text }]} />
        <details><summary className="link">What was checked ({review.checked.length})</summary><ul className="plain muted">{review.checked.map((c) => <li key={c}>{c}</li>)}</ul></details>
      </div>}
      {tab === 'cos' && <Table rows={p.changeOrders} empty="No change orders on this project." cols={[{ header: 'Number', cell: (c) => c.number }, { header: 'Contract', cell: (c) => <span className="mono">{c.contractNumber}</span> }, { header: 'Description', cell: (c) => c.description }, { header: 'Status', cell: (c) => <Status s={c.status} /> }, { header: 'Amount', num: true, cell: (c) => <Money v={c.amount} /> }]} />}
      <p className="muted small" style={{ margin: 0 }}>Supporting documents and lender-specific templates are not part of this build: there is no document storage, so the package is these five views plus the CSV copy. PDF and Excel export are not built.</p>
      <div className="card pad" style={{ background: 'var(--surface-2)' }}>
        <h3>Actions for {me.name} ({me.roles.join(', ')})</h3>
        {d.status === 'draft' && <div className="grid" style={{ gap: 8 }}>
          {p.waiverGaps.length > 0 && <div className="note warn"><strong>{p.waiverGaps.length} lien waiver{p.waiverGaps.length > 1 ? 's' : ''} missing</strong><ul className="plain">{p.waiverGaps.map((g) => <li key={g}>{g}</li>)}</ul>
            <label className="row" style={{ marginTop: 4 }}><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I am submitting this draw without {p.waiverGaps.length > 1 ? 'these waivers' : 'this waiver'}. This is recorded.</label></div>}
          <div className="row"><button className="btn" onClick={onEdit} disabled={!can('pm', 'accounting', 'controller')}>Edit invoices and amounts</button>
            <button className="btn primary" disabled={!can('controller', 'executive') || (p.waiverGaps.length > 0 && !ack)} onClick={() => run('draw.submit', { drawId: d.id, acknowledgeMissingWaivers: p.waiverGaps.length ? true : undefined }, `Draw #${d.number} submitted`)}>Submit to lender</button>
            {!can('controller', 'executive') && <span className="muted small">Submitting needs a controller or executive. Switch user in the top bar.</span>}</div>
          <span className="muted small">“Submit” records the decision here. Nothing is sent to the lender: no lender connection exists, so the package still has to be delivered by you.</span></div>}
        {d.status === 'submitted' && <div className="row"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Lender approval date" /><button className="btn primary" disabled={!can('controller', 'executive')} onClick={() => run('draw.lenderApprove', { drawId: d.id, date }, 'Lender approval recorded')}>Record lender approval</button><span className="muted small">Enter the date the lender approved. Controller or executive.</span></div>}
        {d.status === 'lender_approved' && <div className="row"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Funding date" /><button className="btn primary" disabled={!can('controller')} onClick={() => run('draw.fund', { drawId: d.id, date }, `Draw #${d.number} funded — ${fmt(d.loanAmount)} posted to the loan`)}>Record funding of {fmt(d.loanAmount)}</button><span className="muted small">Posts Dr Cash, Cr Construction Loan Payable. Controller only. Cannot be undone here.</span></div>}
        {d.status === 'funded' && <p style={{ margin: 0 }}>Funded {d.fundedDate} by {name(d.fundedBy)}.{d.jeId && <> Ledger entry <button className="link mono" onClick={() => setJe(d.jeId!)}>{d.jeId}</button>.</>} A funded draw is closed and cannot be edited or voided.</p>}
        {d.status === 'void' && <p className="muted" style={{ margin: 0 }}>Void. Its invoices were released for other draws.</p>}
        {(d.status === 'draft' || d.status === 'submitted' || d.status === 'lender_approved') && <div className="row" style={{ marginTop: 8 }}><input placeholder="Reason to void" value={why} onChange={(e) => setWhy(e.target.value)} style={{ flex: 1, minWidth: 160 }} /><button className="btn danger" disabled={!why.trim() || !can('controller', 'executive')} onClick={() => run('draw.void', { drawId: d.id, reason: why }, 'Draw voided — invoices freed')}>Void draw</button></div>}
      </div>
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </Modal>
  );
}

// ------------------------------------------------------------------ Project forecasting (overrides)
export function Forecasting() {
  const { s, scope, params, run, toast } = useCtx();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects[0]?.id ?? '');
  const [edit, setEdit] = useState<ID | null>(null); const [f, setF] = useState({ amount: '', reason: '' });
  const project = projects.find((p) => p.id === pid) ?? projects[0];
  if (!project) return <div><PageHead title="Project Forecasting" /><p className="muted">No projects in this scope.</p></div>;
  const r = budgetReport(s, project.id), t = r.totals;
  const name = (u?: ID) => s.users.find((x) => x.id === u)?.name ?? '';
  const save = (costCodeId: ID) => { const toComplete = parse(f.amount); if (toComplete === null) return toast('Enter a valid amount', 'error');
    run('forecast.override', { projectId: project.id, costCodeId, toComplete, reason: f.reason }, 'Forecast override saved').then((x) => { if (x !== undefined) { setEdit(null); setF({ amount: '', reason: '' }); } }); };
  return (
    <div className="grid">
      <PageHead title="Project Forecasting" sub={<>{project.name}. The system calculates cost still to come from commitments and unspent budget. A project manager can replace that figure for a cost code with their own estimate and a reason; both are shown, and only the forecast and variance change — never the budget, commitments or ledger.</>}>
        <select value={project.id} onChange={(e) => { setPid(e.target.value); setEdit(null); }} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <CopyCsv toast={toast} header={['Cost code', 'Description', 'Revised budget', 'Actual', 'Calculated to complete', 'Override to complete', 'Calculated forecast', 'Forecast used', 'Variance (calculated)', 'Variance (used)', 'Reason', 'By', 'Potential exposure', 'Forecast with exposure']}
          rows={r.rows.map((x) => [x.costCode.code, x.costCode.name, x.revisedBudget / 100, x.actual / 100, x.calcToComplete / 100, x.overridden ? x.toComplete / 100 : '', x.calcForecast / 100, x.forecastAtCompletion / 100, (x.revisedBudget - x.calcForecast) / 100, x.variance / 100, x.overrideReason ?? '', name(x.overrideBy), x.exposure / 100, x.forecastWithExposure / 100])} />
      </PageHead>
      <div className="kpis">{[['Revised budget', t.revisedBudget, false], ['Forecast — calculated', t.calcForecast, false], ['Forecast — with overrides', t.forecastAtCompletion, false], ['Effect of overrides', t.forecastAtCompletion - t.calcForecast, false], ['Variance — calculated', t.revisedBudget - t.calcForecast, true], ['Variance — with overrides', t.variance, true], ['Potential exposure (open items)', t.exposure, false], ['Forecast with exposure', t.forecastWithExposure, false], ['Variance with exposure', t.varianceWithExposure, true]].map(([l, v, c]) =>
        <div className="kpi" key={l as string} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}><Money v={v as number} cents={false} color={c as boolean} /></div></div>)}</div>
      <Card>
        <div className="table-wrap"><table>
          <thead><tr><th>Cost code</th><th className="num">Revised budget</th><th className="num">Actual</th><th className="num" title="Remaining commitments + uncommitted budget">To complete — calculated</th><th className="num">To complete — override</th><th className="num">Forecast — calculated</th><th className="num">Forecast — used</th><th className="num" title="Open potential change orders: not committed and not in the forecast">Potential exposure</th><th className="num">Forecast with exposure</th><th className="num">Variance — used</th><th>Reason</th><th /></tr></thead>
          <tbody>{r.rows.length === 0 && <tr><td colSpan={12} className="muted">No budget lines on this project yet.</td></tr>}
            {r.rows.map((x) => <tr key={x.costCode.id} className={x.overridden ? 'subtotal' : ''}>
              <td className="nowrap"><span className="mono">{x.costCode.code}</span> {x.costCode.name}</td><td className="num"><M v={x.revisedBudget} /></td><td className="num"><M v={x.actual} /></td>
              <td className="num"><span className={x.overridden ? 'faint' : ''}><M v={x.calcToComplete} /></span></td>
              <td className="num">{edit === x.costCode.id ? <input className="num" autoFocus style={{ width: 120 }} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder={(x.calcToComplete / 100).toFixed(2)} inputMode="decimal" aria-label="Override to complete" /> : x.overridden ? <strong><M v={x.toComplete} /></strong> : <span className="faint">—</span>}</td>
              <td className="num"><span className={x.overridden ? 'faint' : ''}><M v={x.calcForecast} /></span></td><td className="num"><strong><M v={x.forecastAtCompletion} /></strong></td><td className="num">{x.exposure ? <M v={x.exposure} /> : <span className="faint">—</span>}</td><td className="num"><M v={x.forecastWithExposure} /></td><td className="num"><Money v={x.variance} cents={false} color /></td>
              <td>{edit === x.costCode.id ? <input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Why the calculated figure is wrong" style={{ width: '100%', minWidth: 180 }} aria-label="Reason" /> : x.overridden ? <span className="small">{x.overrideReason}<span className="muted"> — {name(x.overrideBy)}, {x.overrideAt?.slice(0, 10)}</span></span> : ''}</td>
              <td className="nowrap">{edit === x.costCode.id ? <><button className="btn sm primary" onClick={() => save(x.costCode.id)}>Save</button> <button className="btn sm" onClick={() => setEdit(null)}>Cancel</button></>
                : <><button className="btn sm" onClick={() => { setEdit(x.costCode.id); setF({ amount: x.overridden ? (x.toComplete / 100).toFixed(2) : '', reason: x.overrideReason ?? '' }); }}>{x.overridden ? 'Change' : 'Override'}</button>{x.overridden && <> <button className="btn sm" onClick={() => run('forecast.clear', { projectId: project.id, costCodeId: x.costCode.id }, 'Returned to the calculated forecast')}>Clear</button></>}</>}</td>
            </tr>)}</tbody>
          {r.rows.length > 0 && <tfoot><tr><td>Total</td><td className="num"><M v={t.revisedBudget} /></td><td className="num"><M v={t.actual} /></td><td className="num"><M v={t.calcToComplete} /></td><td className="num">{t.overridden ? <M v={t.toComplete} /> : '—'}</td><td className="num"><M v={t.calcForecast} /></td><td className="num"><M v={t.forecastAtCompletion} /></td><td className="num"><M v={t.exposure} /></td><td className="num"><M v={t.forecastWithExposure} /></td><td className="num"><Money v={t.variance} cents={false} color /></td><td colSpan={2} /></tr></tfoot>}
        </table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Overrides need the project manager, controller or executive role and are written to the audit log. An override stays until it is changed or cleared — it does not move when new invoices or change orders arrive, so review overridden lines when the picture changes. Potential exposure is the total of open potential change orders; it sits beside the forecast and is never added to commitments or to the forecast used. These are planning figures and post nothing to the general ledger. Forecast cash-flow curves by month are not built.</p>
      </Card>
    </div>
  );
}
