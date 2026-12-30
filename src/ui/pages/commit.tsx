// Commitment and budget control screens: potential change orders, budget transfers, budget log and contingency.
import { useState } from 'react';
import { budgetLog, contingencyReport, exposureSummary, transferable } from '../../domain/commitments';
import { fmt, toCents } from '../../domain/money';
import { budgetReport } from '../../domain/projects';
import type { ID, PotentialChange } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, PageHead, Status, Table, Tabs } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const NoLedger = ({ what }: { what: string }) => <p className="muted small" style={{ margin: 0 }}>{what} are budget and planning records. They do not post to the general ledger and do not change any financial statement.</p>;
function useProject() {
  const { s, scope, params } = useCtx();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects[0]?.id ?? '');
  const project = projects.find((p) => p.id === pid) ?? projects[0];
  const picker = <select value={project?.id ?? ''} onChange={(e) => setPid(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;
  return { project, picker };
}
const TONE = { low: undefined, medium: 'warn', high: 'bad' } as const;

// ------------------------------------------------------------------ Potential change orders
function PotentialForm({ projectId, edit, onClose }: { projectId: ID; edit?: PotentialChange; onClose: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const [f, setF] = useState({ costCodeId: edit?.costCodeId ?? s.costCodes[0]?.id ?? '', contractId: edit?.contractId ?? '', description: edit?.description ?? '', amount: edit ? (edit.amount / 100).toFixed(2) : '', likelihood: edit?.likelihood ?? 'medium', date: edit?.date ?? asOf });
  const contracts = s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft');
  const save = () => { const amount = parse(f.amount); if (amount === null || amount === 0) return toast('Enter an estimated amount', 'error');
    (edit ? run('pco.update', { potentialId: edit.id, amount, likelihood: f.likelihood, description: f.description, contractId: f.contractId || undefined }, 'Estimate updated')
      : run('pco.raise', { projectId, costCodeId: f.costCodeId, contractId: f.contractId || undefined, description: f.description, amount, likelihood: f.likelihood, date: f.date }, 'Logged')).then((r) => { if (r !== undefined) onClose(); }); };
  return (
    <Modal title={edit ? 'Update estimate' : 'Log a potential change order'} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>{edit ? 'Save' : 'Log it'}</button></>}>
      <div className="form-grid">
        <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="What might change, and why" /></Field>
        <Field label="Cost code"><select value={f.costCodeId} disabled={!!edit} onChange={(e) => setF({ ...f, costCodeId: e.target.value })}>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></Field>
        <Field label="Contract (optional)"><select value={f.contractId} onChange={(e) => setF({ ...f, contractId: e.target.value })}><option value="">Not decided</option>{contracts.map((c) => <option key={c.id} value={c.id}>{c.number} {c.title}</option>)}</select></Field>
        <Field label="Estimated amount"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="25,000.00" inputMode="decimal" /></Field>
        <Field label="Likelihood"><select value={f.likelihood} onChange={(e) => setF({ ...f, likelihood: e.target.value as 'low' })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field>
        {!edit && <Field label="Date raised"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>}
      </div>
      <p className="muted small" style={{ margin: 0 }}>Use a negative amount for an expected credit. This records exposure only: it does not commit cost, change the calculated forecast, or post anything.</p>
    </Modal>
  );
}
function ConvertForm({ item, onClose }: { item: PotentialChange; onClose: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const contracts = s.contracts.filter((c) => c.projectId === item.projectId && c.status !== 'draft');
  const [f, setF] = useState({ contractId: item.contractId ?? contracts[0]?.id ?? '', number: '', amount: (item.amount / 100).toFixed(2), date: asOf });
  return (
    <Modal title="Convert to a change order" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.contractId || !f.number.trim()} onClick={() => { const amount = parse(f.amount); if (amount === null || amount === 0) return toast('Enter the change order amount', 'error');
      run('pco.convert', { potentialId: item.id, contractId: f.contractId, number: f.number, amount, date: f.date }, 'Change order created — awaiting approval').then((r) => { if (r !== undefined) onClose(); }); }}>Create change order</button></>}>
      <p style={{ margin: 0 }}>{item.description}</p>
      <div className="form-grid">
        <Field label="Contract">{contracts.length ? <select value={f.contractId} onChange={(e) => setF({ ...f, contractId: e.target.value })}>{contracts.map((c) => <option key={c.id} value={c.id}>{c.number} {c.title}</option>)}</select> : <span className="muted small">This project has no contract to put a change order on</span>}</Field>
        <Field label="Change order number"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="CO-04" /></Field>
        <Field label={`Amount (estimate was ${fmt(item.amount)})`}><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
      <p className="muted small" style={{ margin: 0 }}>The change order is created as pending and needs the usual controller or executive approval on the Change Orders page before it counts as committed. This item is then closed and cannot be converted again.</p>
    </Modal>
  );
}
export function PotentialChanges() {
  const { s, run, go, toast } = useCtx(); const can = useCan(); const { project, picker } = useProject();
  const [adding, setAdding] = useState(false); const [edit, setEdit] = useState<PotentialChange | null>(null); const [conv, setConv] = useState<PotentialChange | null>(null); const [why, setWhy] = useState<Record<ID, string>>({}); const [closed, setClosed] = useState(false);
  if (!project) return <div className="grid"><PageHead title="Potential Change Orders" /><Card pad><p className="muted">No projects in this scope.</p></Card></div>;
  const ex = exposureSummary(s, project.id), all = s.potentialChanges.filter((x) => x.projectId === project.id), rows = (closed ? all : all.filter((x) => x.status === 'open')).slice().reverse();
  const cc = (id: ID) => { const c = s.costCodes.find((x) => x.id === id); return c ? `${c.code} ${c.name}` : ''; }, name = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  return (
    <div className="grid">
      <PageHead title="Potential Change Orders" sub={<>{project.name}. Cost exposure that is known about but is not yet a change order: unpriced field conditions, owner requests, claims. It is shown beside the forecast so nothing is a surprise, and it becomes a commitment only when it is converted to a change order and approved.</>}>
        {picker}
        <CopyCsv toast={toast} header={['Status', 'Raised', 'Cost code', 'Contract', 'Description', 'Estimate', 'Likelihood', 'Raised by', 'Change order', 'Note']} rows={all.map((x) => [x.status, x.date, cc(x.costCodeId), s.contracts.find((c) => c.id === x.contractId)?.number ?? '', x.description, x.amount / 100, x.likelihood, name(x.raisedBy), s.changeOrders.find((c) => c.id === x.changeOrderId)?.number ?? '', x.note ?? ''])} />
        <button className="btn primary" disabled={!can('pm', 'accounting', 'controller', 'executive')} onClick={() => setAdding(true)}>Log a potential change</button>
      </PageHead>
      <div className="kpis">{([['Open exposure', ex.total], ['High likelihood', ex.byLikelihood.high], ['Medium', ex.byLikelihood.medium], ['Low', ex.byLikelihood.low], ['Forecast at completion', ex.forecast], ['Forecast with exposure', ex.forecastWithExposure], ['Budget less forecast with exposure', ex.budget - ex.forecastWithExposure]] as const).map(([l, v]) =>
        <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{fmt(v, { cents: false })}</div></div>)}</div>
      <Card title={closed ? `All items (${rows.length})` : `Open items (${rows.length})`} right={<label className="row"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show converted and dropped</label>}>
        <Table rows={rows} rowKey={(x) => x.id} empty="No open potential change orders on this project." cols={[
          { header: 'Item', cell: (x) => <>{x.description}<div className="muted small">{cc(x.costCodeId)} · {x.contractId ? `contract ${s.contracts.find((c) => c.id === x.contractId)?.number}` : 'contract not decided'} · raised {x.date} by {name(x.raisedBy)}</div>
            {x.status === 'converted' && <div className="small">Became <button className="link" onClick={() => go('change-orders')}>{s.changeOrders.find((c) => c.id === x.changeOrderId)?.number}</button> ({s.changeOrders.find((c) => c.id === x.changeOrderId)?.status}) — {name(x.closedBy)}</div>}
            {x.status === 'dropped' && <div className="small">Dropped: {x.note} — {name(x.closedBy)}</div>}</> },
          { header: 'Estimate', num: true, cell: (x) => <strong>{fmt(x.amount)}</strong>, foot: closed ? undefined : fmt(ex.total) },
          { header: 'Likelihood', cell: (x) => <Badge tone={TONE[x.likelihood]}>{x.likelihood}</Badge> }, { header: 'Status', cell: (x) => <Status s={x.status} /> },
          { header: '', cell: (x) => (x.status !== 'open' ? null : <div className="row">
            <button className="btn sm" disabled={!can('pm', 'accounting', 'controller', 'executive')} onClick={() => setEdit(x)}>Update estimate</button>
            <button className="btn sm primary" disabled={!can('pm', 'controller', 'executive')} title={can('pm', 'controller', 'executive') ? '' : 'Project manager, controller or executive'} onClick={() => setConv(x)}>Convert to change order</button>
            <input value={why[x.id] ?? ''} onChange={(e) => setWhy({ ...why, [x.id]: e.target.value })} placeholder="Reason to drop" style={{ width: 140 }} aria-label="Reason to drop" />
            <button className="btn sm" disabled={!can('pm', 'controller', 'executive') || !(why[x.id] ?? '').trim()} onClick={() => run('pco.drop', { potentialId: x.id, reason: why[x.id] }, 'Dropped')}>Drop</button></div>) },
        ]} />
      </Card>
      <NoLedger what="Potential change orders" />
      {adding && <PotentialForm projectId={project.id} onClose={() => setAdding(false)} />}
      {edit && <PotentialForm projectId={project.id} edit={edit} onClose={() => setEdit(null)} />}
      {conv && <ConvertForm item={conv} onClose={() => setConv(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Budget transfers, log and contingency
function TransferForm({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const codes = budgetReport(s, projectId).rows, cont = codes.find((r) => r.costCode.category === 'contingency');
  const [f, setF] = useState({ from: cont?.costCode.id ?? codes[0]?.costCode.id ?? '', to: codes.find((r) => r.costCode.id !== (cont?.costCode.id ?? ''))?.costCode.id ?? '', amount: '', date: asOf, reason: '' });
  const room = f.from ? transferable(s, projectId, f.from) : null, amount = parse(f.amount) ?? 0;
  return (
    <Modal title="Propose a budget transfer" onClose={onClose} foot={<><span className={room && amount > room.available ? 'neg' : ''} style={{ marginRight: 'auto' }}>{room ? `Up to ${fmt(Math.max(0, room.available))} can leave this cost code` : ''}</span><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={amount <= 0 || !f.reason.trim() || f.from === f.to} onClick={() => { if (parse(f.amount) === null) return toast('Enter a valid amount', 'error'); run('budget.transfer', { projectId, fromCostCodeId: f.from, toCostCodeId: f.to, amount, date: f.date, reason: f.reason }, 'Proposed — waiting for controller approval').then((r) => { if (r !== undefined) onClose(); }); }}>Propose transfer</button></>}>
      <div className="form-grid">
        <Field label="From cost code"><select value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}>{codes.map((r) => <option key={r.costCode.id} value={r.costCode.id}>{r.costCode.code} {r.costCode.name}</option>)}</select></Field>
        <Field label="To cost code"><select value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></Field>
        <Field label="Amount"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="10,000.00" inputMode="decimal" /></Field>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Reason"><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Fund CO-04" /></Field>
      </div>
      {room && <dl className="kv"><dt>Budget on the “from” cost code</dt><dd className="num">{fmt(room.budget)}</dd><dt>Already committed or spent</dt><dd className="num">{fmt(room.floor)}</dd>{room.pendingOut > 0 && <><dt>Other transfers out awaiting approval</dt><dd className="num">{fmt(room.pendingOut)}</dd></>}<dt><strong>Can be moved</strong></dt><dd className="num"><strong>{fmt(Math.max(0, room.available))}</strong></dd></dl>}
      <p className="muted small" style={{ margin: 0 }}>The project's total budget does not change. Nothing moves until a controller other than you approves.</p>
    </Modal>
  );
}
export function BudgetTransfers() {
  const { s, me, run, toast, params } = useCtx(); const can = useCan(); const { project, picker } = useProject();
  const [tab, setTab] = useState<'transfers' | 'log' | 'contingency'>((params.tab as 'transfers') ?? 'transfers'); const [adding, setAdding] = useState(false); const [why, setWhy] = useState<Record<ID, string>>({}); const [alert, setAlert] = useState('');
  if (!project) return <div className="grid"><PageHead title="Budget Transfers" /><Card pad><p className="muted">No projects in this scope.</p></Card></div>;
  const transfers = s.budgetTransfers.filter((t) => t.projectId === project.id).slice().reverse(), log = budgetLog(s, project.id), c = contingencyReport(s, project.id);
  const cc = (id: ID) => { const x = s.costCodes.find((k) => k.id === id); return x ? `${x.code} ${x.name}` : ''; }, name = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  const pending = transfers.filter((t) => t.status === 'pending').length, pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  return (
    <div className="grid">
      <PageHead title="Budget Transfers" sub={<>{project.name}. Move budget between cost codes without changing the project total, see how every cost code got from its original to its revised budget, and track how contingency is being used.</>}>
        {picker}<button className="btn primary" disabled={!can('pm', 'controller')} title={can('pm', 'controller') ? '' : 'Project manager or controller'} onClick={() => setAdding(true)}>Propose a transfer</button>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['transfers', `Transfers${pending ? ` (${pending} awaiting approval)` : ''}`], ['log', 'Budget log'], ['contingency', `Contingency${c.belowAlert ? ' (below alert level)' : ''}`]]} />
      {tab === 'transfers' && <Card>
        <Table rows={transfers} empty="No budget transfers on this project." cols={[
          { header: 'Transfer', cell: (t) => <>{cc(t.fromCostCodeId)} → {cc(t.toCostCodeId)}<div className="muted small">{t.date} · {t.reason} · proposed by {name(t.proposedBy)}{t.decidedBy ? ` · ${t.status} by ${name(t.decidedBy)}` : ''}{t.note ? ` · ${t.note}` : ''}</div></> },
          { header: 'Amount', num: true, cell: (t) => <strong>{fmt(t.amount)}</strong> }, { header: 'Status', cell: (t) => <Status s={t.status} /> },
          { header: '', cell: (t) => (t.status !== 'pending' ? null : t.proposedBy === me.id ? <span className="muted small">Someone else must decide</span> : <div className="row">
            <button className="btn sm primary" disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onClick={() => run('budget.approveTransfer', { transferId: t.id }, 'Transfer approved')}>Approve</button>
            <input value={why[t.id] ?? ''} onChange={(e) => setWhy({ ...why, [t.id]: e.target.value })} placeholder="Reason to reject" style={{ width: 140 }} aria-label="Reason to reject" />
            <button className="btn sm" disabled={!can('controller', 'executive') || !(why[t.id] ?? '').trim()} onClick={() => run('budget.rejectTransfer', { transferId: t.id, reason: why[t.id] }, 'Rejected')}>Reject</button></div>) },
        ]} />
      </Card>}
      {tab === 'log' && <Card title="Original to revised budget, by cost code" right={<CopyCsv toast={toast} header={['Cost code', 'Description', 'Original', 'Transfers in', 'Transfers out', 'Other revisions', 'Revised']} rows={log.rows.map((r) => [r.costCode.code, r.costCode.name, r.original / 100, r.transfersIn / 100, r.transfersOut / 100, r.otherRevisions / 100, r.revised / 100])} />}>
        <Table rows={log.rows} rowKey={(r) => r.costCode.id} empty="No budget lines on this project." cols={[
          { header: 'Cost code', cell: (r) => <><span className="mono">{r.costCode.code}</span> {r.costCode.name}{r.entries.map((e, i) => <div key={i} className="muted small">{e.date} · {e.kind} {fmt(e.amount)} · {e.memo} · {name(e.by)}</div>)}</> },
          { header: 'Original budget', num: true, cell: (r) => fmt(r.original), foot: fmt(log.totals.original) },
          { header: 'Transfers in', num: true, cell: (r) => (r.transfersIn ? fmt(r.transfersIn) : ''), foot: fmt(log.totals.transfersIn) },
          { header: 'Transfers out', num: true, cell: (r) => (r.transfersOut ? fmt(-r.transfersOut) : ''), foot: fmt(-log.totals.transfersOut) },
          { header: 'Other revisions', num: true, cell: (r) => (r.otherRevisions ? fmt(r.otherRevisions) : ''), foot: fmt(log.totals.otherRevisions) },
          { header: 'Revised budget', num: true, cell: (r) => <strong>{fmt(r.revised)}</strong>, foot: fmt(log.totals.revised) },
        ]} />
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Transfers in and out are always equal across the project{log.totals.transfersIn === log.totals.transfersOut ? <> <Badge tone="ok">equal</Badge></> : <> <Badge tone="bad">not equal</Badge></>}, so they never change the total. “Other revisions” are budget increases or decreases approved on Development Budgets, which do change it.</p>
      </Card>}
      {tab === 'contingency' && <>
        <div className="kpis">{([['Starting contingency', fmt(c.starting, { cents: false })], ['Transferred out', fmt(c.transfersOut, { cents: false })], ['Transferred back in', fmt(c.transfersIn, { cents: false })], ['Charged directly', fmt(c.spent, { cents: false })], ['Remaining', fmt(c.remaining, { cents: false })], ['Awaiting approval to leave', fmt(c.pendingOut, { cents: false })], ['Cost still to complete', fmt(c.costToComplete, { cents: false })], ['Remaining as % of cost to complete', pct(c.pctOfCostToComplete)]] as const).map(([l, v]) =>
          <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{v}</div></div>)}</div>
        <Card pad>
          <p style={{ margin: 0 }}>{c.belowAlert ? <Badge tone="bad">below alert level</Badge> : <Badge tone="ok">above alert level</Badge>} Remaining contingency is {pct(c.pctOfCostToComplete)} of cost still to complete. The alert level for this project is {c.alertBps / 100}%, which is {fmt(c.alertAmount)} today.{c.pendingOut > 0 ? ` If the transfers awaiting approval go through, ${fmt(c.remaining - c.pendingOut)} will remain.` : ''}</p>
          <div className="row" style={{ marginTop: 8 }}><label className="row">Alert below <input value={alert} onChange={(e) => setAlert(e.target.value)} placeholder={String(c.alertBps / 100)} inputMode="decimal" style={{ width: 70 }} aria-label="Alert level percent" /> % of cost to complete</label>
            <button className="btn sm" disabled={!can('pm', 'controller', 'executive') || !(Number(alert) >= 0 && alert.trim() !== '')} onClick={() => run('project.setContingencyAlert', { projectId: project.id, bps: Math.round(Number(alert) * 100) }, 'Alert level saved').then((r) => { if (r !== undefined) setAlert(''); })}>Save alert level</button>
            <span className="muted small">5% is a common starting point, not a standard. Use what your lender or partners expect.</span></div>
        </Card>
        <Card title="Where contingency went">
          <Table rows={c.uses} rowKey={(u) => u.transfer.id} empty="Nothing has been transferred out of contingency." cols={[
            { header: 'Date', cell: (u) => u.transfer.date }, { header: 'To', cell: (u) => `${u.to.code} ${u.to.name}` }, { header: 'Reason', cell: (u) => u.transfer.reason },
            { header: 'Approved by', cell: (u) => name(u.transfer.decidedBy) }, { header: 'Amount', num: true, cell: (u) => fmt(u.amount), foot: fmt(c.transfersOut) },
          ]} />
          <p className="muted small" style={{ padding: '0 14px 10px' }}>Remaining = starting − transferred out + transferred back in − cost charged directly to a contingency cost code. Cost to complete is the forecast cost still to come on every other cost code, including any forecast overrides; open potential change orders are not included.</p>
        </Card></>}
      <NoLedger what="Budget transfers and the contingency report" />
      {adding && <TransferForm projectId={project.id} onClose={() => setAdding(false)} />}
    </div>
  );
}
