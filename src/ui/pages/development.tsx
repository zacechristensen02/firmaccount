import { useState } from 'react';
import { openBalance } from '../../domain/ap';
import { projectRollups } from '../../domain/metrics';
import { allocate, fmt, toCents } from '../../domain/money';
import { addChangeOrder, budgetReport, contractSummary, createContract, createProject, decideChangeOrder, reviseBudget, setBudget, type BudgetRow } from '../../domain/projects';
import type { Contract, ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, Money, PageHead, Status, Table } from '../components';
import { useCtx } from '../ctx';
import { JeView } from './ledger';

const M = ({ v }: { v: number }) => <Money v={v} cents={false} />;
function useProject() {
  const { s, scope, params } = useCtx();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects[0]?.id ?? '');
  const id = projects.some((p) => p.id === pid) ? pid : projects[0]?.id ?? '';
  return { projects, pid: id, setPid, project: projects.find((p) => p.id === id) };
}
const ProjectPicker = ({ projects, value, onChange }: { projects: { id: ID; name: string }[]; value: ID; onChange: (id: ID) => void }) =>
  <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>;

export function Projects() {
  const { s, scope, act, go, asOf } = useCtx();
  const [f, setF] = useState({ name: '', entityId: scope[0], location: '', propertyType: 'Flex industrial', acres: '', sf: '', targetCompletion: '' });
  const rolls = projectRollups(s, scope, asOf);
  return (
    <div className="grid">
      <PageHead title="Projects" sub="Development projects with budget, incurred cost and forecast. Each project belongs to one legal entity; its costs post to that entity's Construction in Progress account." />
      <Card><Table rows={rolls} onRow={(r) => go('budgets', { project: r.projectId })} empty="No projects in this scope." cols={[
        { header: 'Project', cell: (r) => { const p = s.projects.find((x) => x.id === r.projectId)!; return <><div><strong>{p.name}</strong> <Status s={p.status} /></div><div className="muted small">{p.location} · {p.propertyType} · {p.sf.toLocaleString()} SF · {p.acres} ac · target {p.targetCompletion}</div></>; } },
        { header: 'Entity', cell: (r) => s.entities.find((e) => e.id === r.entityId)?.name }, { header: 'Lender', cell: (r) => s.projects.find((x) => x.id === r.projectId)?.lender ?? '—' },
        { header: 'Revised budget', num: true, cell: (r) => <M v={r.budget} /> }, { header: 'Incurred', num: true, cell: (r) => <M v={r.actual} /> }, { header: 'Remaining commitments', num: true, cell: (r) => <M v={r.remainingCommitments} /> },
        { header: 'Forecast at completion', num: true, cell: (r) => <M v={r.fac} /> }, { header: 'Variance', num: true, cell: (r) => <Money v={r.variance} cents={false} color /> }, { header: 'Loan undrawn', num: true, cell: (r) => (r.loanAvailable ? <M v={r.loanAvailable} /> : '—') },
      ]} /></Card>
      <Card title="Create project" pad><div className="form-grid">
        <Field label="Project name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Legal entity"><select value={f.entityId} onChange={(e) => setF({ ...f, entityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
        <Field label="Location"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        <Field label="Property type"><select value={f.propertyType} onChange={(e) => setF({ ...f, propertyType: e.target.value })}>{['Industrial', 'Flex industrial', 'Office', 'Retail', 'Multifamily', 'Mixed-use', 'Single-tenant net lease'].map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Land (acres)"><input value={f.acres} onChange={(e) => setF({ ...f, acres: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Building SF"><input value={f.sf} onChange={(e) => setF({ ...f, sf: e.target.value })} inputMode="numeric" /></Field>
        <Field label="Target completion"><input type="date" value={f.targetCompletion} onChange={(e) => setF({ ...f, targetCompletion: e.target.value })} /></Field>
        <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={() => { const p = act((d, a) => createProject(d, a, { name: f.name, entityId: f.entityId, location: f.location, propertyType: f.propertyType, acres: Number(f.acres) || 0, sf: Number(f.sf.replace(/,/g, '')) || 0, managerUserId: a.id, startDate: asOf, targetCompletion: f.targetCompletion || asOf, status: 'planning' }), 'Project created — set its budget next'); if (p) go('budgets', { project: p.id }); }}>Create project</button></div>
      </div></Card>
    </div>
  );
}

export function Budgets() {
  const { s, act, toast, params, me, asOf } = useCtx();
  const { projects, pid, setPid, project } = useProject();
  const [drill, setDrill] = useState<ID | null>((params.code as ID) ?? null);
  const [b, setB] = useState({ costCodeId: s.costCodes[0].id, amount: '', mode: 'original' as 'original' | 'revision', memo: '' });
  if (!project) return <div><PageHead title="Development Budgets" /><p className="muted">No projects in this scope. Create one under Projects.</p></div>;
  const r = budgetReport(s, pid), t = r.totals;
  const cols: [string, (x: Omit<BudgetRow, 'costCode'>) => number, string][] = [
    ['Original budget', (x) => x.originalBudget, ''], ['Budget revisions', (x) => x.revisions, 'Approved revisions'], ['Revised budget', (x) => x.revisedBudget, 'Original + revisions'],
    ['Original commitments', (x) => x.originalCommitments, 'Executed contract values'], ['Approved COs', (x) => x.approvedCOs, 'Approved change orders'], ['Revised commitments', (x) => x.revisedCommitments, 'Contracts + approved change orders'],
    ['Actual costs', (x) => x.actual, 'Incurred, from the general ledger'], ['Remaining commitments', (x) => x.remainingCommitments, 'Revised commitments − billed against contracts'], ['Uncommitted forecast', (x) => x.uncommittedForecast, 'Budget not yet committed or spent outside contracts'],
    ['Forecast at completion', (x) => x.forecastAtCompletion, 'Actual + remaining commitments + uncommitted forecast'], ['Projected variance', (x) => x.variance, 'Revised budget − forecast; negative = over budget'],
  ];
  const save = () => { let amount = 0; try { amount = toCents(b.amount); } catch { return toast('Enter a valid amount', 'error'); }
    if (b.mode === 'original') act((d, a) => setBudget(d, a, pid, b.costCodeId, amount), 'Budget line saved'); else act((d, a) => reviseBudget(d, a, pid, b.costCodeId, amount, asOf, b.memo || 'Budget revision'), 'Budget revision approved'); };
  return (
    <div className="grid">
      <PageHead title="Development Budget" sub={<>{project.name} · {s.entities.find((e) => e.id === project.entityId)?.name}. Commitments, incurred cost and payments are tracked separately and never added together. Click a cost code for its contracts, invoices and postings.</>}>
        <ProjectPicker projects={projects} value={pid} onChange={(id) => { setPid(id); setDrill(null); }} />
        <CopyCsv toast={toast} header={['Cost code', 'Description', ...cols.map((c) => c[0]), '% complete']} rows={r.rows.map((x) => [x.costCode.code, x.costCode.name, ...cols.map((c) => c[1](x) / 100), (x.pctComplete * 100).toFixed(1)])} />
      </PageHead>
      <div className="kpis">{[['Revised budget', t.revisedBudget], ['Incurred to date', t.actual], ['Paid to date', t.paid], ['Remaining commitments', t.remainingCommitments], ['Forecast at completion', t.forecastAtCompletion], ['Projected variance', t.variance], ['Pending change orders', t.pendingCOs]].map(([l, v]) =>
        <div className="kpi" key={l as string} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}><Money v={v as number} cents={false} color={l === 'Projected variance'} /></div></div>)}
        <div className="kpi" style={{ cursor: 'default' }}><div className="label">Percent complete (cost)</div><div className="value" style={{ fontSize: 17 }}>{(t.pctComplete * 100).toFixed(1)}%</div></div></div>
      <Card>
        <div className="table-wrap"><table>
          <thead><tr><th>Cost code</th><th>Description</th>{cols.map((c) => <th key={c[0]} className="num" title={c[2]}>{c[0]}</th>)}<th className="num">% complete</th></tr></thead>
          <tbody>{r.rows.length === 0 && <tr><td colSpan={14} className="muted">No budget lines yet. Add the first one below.</td></tr>}
            {r.rows.map((x) => <tr key={x.costCode.id} className="click" onClick={() => setDrill(x.costCode.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setDrill(x.costCode.id); }}>
              <td className="mono">{x.costCode.code}</td><td className="nowrap">{x.costCode.name}{x.pendingCOs !== 0 && <> <Badge tone="warn">CO pending</Badge></>}</td>
              {cols.map((c) => <td key={c[0]} className="num">{c[0] === 'Projected variance' ? <Money v={c[1](x)} cents={false} color /> : c[1](x) === 0 ? <span className="faint">—</span> : <M v={c[1](x)} />}</td>)}
              <td className="num">{(x.pctComplete * 100).toFixed(0)}%</td></tr>)}</tbody>
          {r.rows.length > 0 && <tfoot><tr><td colSpan={2}>Total</td>{cols.map((c) => <td key={c[0]} className="num">{c[0] === 'Projected variance' ? <Money v={c[1](t)} cents={false} color /> : <M v={c[1](t)} />}</td>)}<td className="num">{(t.pctComplete * 100).toFixed(0)}%</td></tr></tfoot>}
        </table></div>
      </Card>
      <Card title="Add or revise a budget line" pad><div className="form-grid">
        <Field label="Cost code"><select value={b.costCodeId} onChange={(e) => setB({ ...b, costCodeId: e.target.value })}>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></Field>
        <Field label="Action"><select value={b.mode} onChange={(e) => setB({ ...b, mode: e.target.value as 'original' })}><option value="original">Set original budget</option><option value="revision">Approve budget revision (+/−)</option></select></Field>
        <Field label={b.mode === 'original' ? 'Original budget' : 'Revision amount'}><input value={b.amount} onChange={(e) => setB({ ...b, amount: e.target.value })} placeholder={b.mode === 'original' ? '250,000.00' : '-25,000.00'} /></Field>
        {b.mode === 'revision' && <Field label="Reason"><input value={b.memo} onChange={(e) => setB({ ...b, memo: e.target.value })} placeholder="Transfer from contingency" /></Field>}
        <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={save}>{b.mode === 'original' ? 'Save budget line' : 'Approve revision'}</button></div>
      </div><p className="muted small" style={{ marginBottom: 0 }}>Setting budgets needs the project manager, controller or executive role; revisions need controller or executive. You are {me.name} ({me.roles.join(', ')}). Once a line has revisions its original amount is locked.</p></Card>
      {drill && <CostCodeDrill projectId={pid} costCodeId={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}

function CostCodeDrill({ projectId, costCodeId, onClose }: { projectId: ID; costCodeId: ID; onClose: () => void }) {
  const { s, go } = useCtx();
  const [je, setJe] = useState<ID | null>(null);
  const cc = s.costCodes.find((c) => c.id === costCodeId)!, row = budgetReport(s, projectId).rows.find((r) => r.costCode.id === costCodeId);
  const contracts = s.contracts.filter((c) => c.projectId === projectId && c.lines.some((l) => l.costCodeId === costCodeId));
  const cos = s.changeOrders.filter((c) => c.costCodeId === costCodeId && s.contracts.find((x) => x.id === c.contractId)?.projectId === projectId);
  const bills = s.bills.flatMap((b) => { const parts = allocate(b.paid, b.lines.map((l) => l.amount)); return b.lines.map((l, i) => ({ b, l, paid: parts[i] })).filter((x) => x.l.projectId === projectId && x.l.costCodeId === costCodeId); });
  const lines = s.journal.flatMap((j) => j.lines.filter((l) => l.projectId === projectId && l.costCodeId === costCodeId).map((l) => ({ j, l })));
  const budget = s.budgetLines.find((b) => b.projectId === projectId && b.costCodeId === costCodeId);
  const jump = (p: string, x: Record<string, unknown>) => { onClose(); go(p, x); };
  return (
    <Modal wide title={`${cc.code} ${cc.name}`} onClose={onClose}>
      {row && <dl className="kv" style={{ gridTemplateColumns: 'repeat(4, max-content 1fr)' }}>
        <dt>Revised budget</dt><dd className="num">{fmt(row.revisedBudget)}</dd><dt>Revised commitments</dt><dd className="num">{fmt(row.revisedCommitments)}</dd><dt>Incurred</dt><dd className="num">{fmt(row.actual)}</dd><dt>Paid</dt><dd className="num">{fmt(row.paid)}</dd>
        <dt>Remaining commitments</dt><dd className="num">{fmt(row.remainingCommitments)}</dd><dt>Uncommitted forecast</dt><dd className="num">{fmt(row.uncommittedForecast)}</dd><dt>Forecast</dt><dd className="num">{fmt(row.forecastAtCompletion)}</dd><dt>Variance</dt><dd className="num"><Money v={row.variance} color /></dd></dl>}
      {budget && budget.revisions.length > 0 && <><h3>Budget revisions</h3><Table rows={budget.revisions} cols={[{ header: 'Date', cell: (x) => x.date }, { header: 'Reason', cell: (x) => x.memo }, { header: 'Approved by', cell: (x) => s.users.find((u) => u.id === x.approvedBy)?.name }, { header: 'Amount', num: true, cell: (x) => <Money v={x.amount} color /> }]} /></>}
      <h3>Contracts</h3>
      <Table rows={contracts} onRow={(c) => jump('contracts', { contract: c.id })} empty="No contracts on this cost code." cols={[{ header: 'Contract', cell: (c) => c.number }, { header: 'Vendor', cell: (c) => s.vendors.find((v) => v.id === c.vendorId)?.name }, { header: 'Title', cell: (c) => c.title }, { header: 'This cost code', num: true, cell: (c) => fmt(c.lines.filter((l) => l.costCodeId === costCodeId).reduce((a, l) => a + l.amount, 0)) }]} />
      <h3>Change orders</h3>
      <Table rows={cos} onRow={() => jump('change-orders', { project: projectId })} empty="No change orders on this cost code." cols={[{ header: 'Number', cell: (c) => c.number }, { header: 'Description', cell: (c) => c.description }, { header: 'Status', cell: (c) => <Status s={c.status} /> }, { header: 'Amount', num: true, cell: (c) => <Money v={c.amount} /> }]} />
      <h3>Invoices and payments</h3>
      <Table rows={bills} onRow={(x) => jump('ap-inbox', { bill: x.b.id })} empty="No invoices coded here." cols={[{ header: 'Vendor', cell: (x) => s.vendors.find((v) => v.id === x.b.vendorId)?.name }, { header: 'Invoice', cell: (x) => x.b.invoiceNumber }, { header: 'Date', cell: (x) => x.b.invoiceDate }, { header: 'Status', cell: (x) => <Status s={x.b.status} /> },
        { header: 'Coded here', num: true, cell: (x) => fmt(x.l.amount), foot: fmt(bills.reduce((a, x) => a + x.l.amount, 0)) }, { header: 'Posted', num: true, cell: (x) => (x.b.jeId ? fmt(x.l.amount) : <span className="muted">not yet</span>), foot: fmt(bills.reduce((a, x) => a + (x.b.jeId ? x.l.amount : 0), 0)) }, { header: 'Paid (pro-rata)', num: true, cell: (x) => fmt(x.paid), foot: fmt(bills.reduce((a, x) => a + x.paid, 0)) }]} />
      <h3>Ledger postings</h3>
      <Table rows={lines} onRow={(x) => setJe(x.j.id)} empty="Nothing posted yet." cols={[{ header: 'Date', cell: (x) => x.j.date }, { header: 'Entry', cell: (x) => <span className="mono">{x.j.id}</span> }, { header: 'Memo', cell: (x) => x.l.memo || x.j.memo }, { header: 'Debit', num: true, cell: (x) => (x.l.debit ? fmt(x.l.debit) : '') }, { header: 'Credit', num: true, cell: (x) => (x.l.credit ? fmt(x.l.credit) : ''), foot: <>Net {fmt(lines.reduce((a, x) => a + x.l.debit - x.l.credit, 0))}</> }]} />
      <p className="muted small" style={{ margin: 0 }}>Supporting documents: document storage is not connected in this build, so there are no attachments to show.</p>
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </Modal>
  );
}

export function JobCosting() {
  const { s, toast } = useCtx();
  const { projects, pid, setPid, project } = useProject();
  const [code, setCode] = useState('all'); const [je, setJe] = useState<ID | null>(null);
  if (!project) return <div><PageHead title="Job Costing" /><p className="muted">No projects in this scope.</p></div>;
  const rows = s.journal.flatMap((j) => j.lines.filter((l) => l.projectId === pid && (code === 'all' || l.costCodeId === code)).map((l) => ({ j, l, cc: s.costCodes.find((c) => c.id === l.costCodeId) }))).sort((a, b) => b.j.date.localeCompare(a.j.date));
  const net = rows.reduce((a, r) => a + r.l.debit - r.l.credit, 0);
  return (
    <div className="grid">
      <PageHead title="Job Costing" sub="Every ledger posting tagged to the project, by cost code. This is the transaction detail behind the Actual costs column of the budget.">
        <ProjectPicker projects={projects} value={pid} onChange={setPid} />
        <select value={code} onChange={(e) => setCode(e.target.value)}><option value="all">All cost codes</option>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select>
        <CopyCsv toast={toast} header={['Date', 'Entry', 'Cost code', 'Memo', 'Debit', 'Credit']} rows={rows.map((r) => [r.j.date, r.j.id, r.cc?.code ?? '', r.l.memo || r.j.memo, r.l.debit / 100, r.l.credit / 100])} />
      </PageHead>
      <Card><Table rows={rows} onRow={(r) => setJe(r.j.id)} rowKey={(r) => r.l.id} empty="No costs posted." cols={[{ header: 'Date', cell: (r) => r.j.date }, { header: 'Entry', cell: (r) => <span className="mono">{r.j.id}</span> }, { header: 'Cost code', cell: (r) => (r.cc ? `${r.cc.code} ${r.cc.name}` : '') }, { header: 'Memo', cell: (r) => r.l.memo || r.j.memo },
        { header: 'Source', cell: (r) => <Badge>{r.j.source.type.replace('_', ' ')}</Badge> }, { header: 'Debit', num: true, cell: (r) => (r.l.debit ? fmt(r.l.debit) : '') }, { header: 'Credit', num: true, cell: (r) => (r.l.credit ? fmt(r.l.credit) : ''), foot: <>Net {fmt(net)}</> }]} /></Card>
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </div>
  );
}

export function Contracts({ only }: { only?: Contract['type'] }) {
  const { s, scope, act, toast, params } = useCtx();
  const [open, setOpen] = useState<ID | null>((params.contract as ID) ?? null); const [creating, setCreating] = useState(false);
  const rows = s.contracts.filter((c) => scope.includes(c.entityId) && (!only || c.type === only)).map((c) => contractSummary(s, c.id));
  return (
    <div className="grid">
      <PageHead title={only === 'po' ? 'Purchase Orders' : 'Contracts'} sub={only === 'po' ? 'Purchase orders are commitments recorded as a contract of type “purchase order”. They count toward committed cost the same way.' : 'General contractor, subcontractor and consultant agreements. Executed contracts create commitments; invoices coded to a contract draw them down.'}>
        <button className="btn primary" onClick={() => setCreating(true)}>New {only === 'po' ? 'purchase order' : 'contract'}</button>
      </PageHead>
      <Card><Table rows={rows} onRow={(r) => setOpen(r.contract.id)} empty={only === 'po' ? 'No purchase orders yet.' : 'No contracts in this scope.'} cols={[
        { header: 'Number', cell: (r) => <span className="mono">{r.contract.number}</span> }, { header: 'Vendor', cell: (r) => s.vendors.find((v) => v.id === r.contract.vendorId)?.name }, { header: 'Project', cell: (r) => s.projects.find((p) => p.id === r.contract.projectId)?.name },
        { header: 'Type', cell: (r) => <>{r.contract.type} {r.overbilled && <Badge tone="bad">overbilled</Badge>}</> }, { header: 'Original', num: true, cell: (r) => <M v={r.original} /> }, { header: 'Approved COs', num: true, cell: (r) => <M v={r.approvedCOs} /> },
        { header: 'Pending COs', num: true, cell: (r) => (r.pendingCOs ? <M v={r.pendingCOs} /> : '—') }, { header: 'Revised', num: true, cell: (r) => <M v={r.revised} /> }, { header: 'Billed', num: true, cell: (r) => <M v={r.billed} /> }, { header: 'Paid', num: true, cell: (r) => <M v={r.paid} /> },
        { header: 'Retainage held', num: true, cell: (r) => <M v={r.retainageHeld} /> }, { header: 'Remaining', num: true, cell: (r) => <M v={r.remaining} /> }]} /></Card>
      {open && <ContractModal id={open} onClose={() => setOpen(null)} />}
      {creating && <ContractForm type={only} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); setOpen(id); }} act={act} toast={toast} />}
    </div>
  );
}

function ContractForm({ type, onClose, onDone, act, toast }: { type?: Contract['type']; onClose: () => void; onDone: (id: ID) => void; act: ReturnType<typeof useCtx>['act']; toast: ReturnType<typeof useCtx>['toast'] }) {
  const { s, scope, asOf } = useCtx();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [f, setF] = useState({ projectId: projects[0]?.id ?? '', vendorId: s.vendors[0]?.id ?? '', number: '', title: '', type: type ?? ('subcontract' as Contract['type']), retainage: '5', date: asOf });
  const [lines, setLines] = useState([{ costCodeId: s.costCodes[6].id, amount: '' }]);
  const save = () => { let parsed; try { parsed = lines.map((l) => ({ costCodeId: l.costCodeId, amount: toCents(l.amount) })); } catch { return toast('Enter valid schedule-of-values amounts', 'error'); }
    const c = act((d, a) => createContract(d, a, { projectId: f.projectId, vendorId: f.vendorId, number: f.number, title: f.title, type: f.type, retainageBps: Math.round(Number(f.retainage || 0) * 100), status: 'executed', date: f.date, lines: parsed }), 'Contract executed — commitment recorded'); if (c) onDone(c.id); };
  return (
    <Modal wide title={type === 'po' ? 'New purchase order' : 'New contract'} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save as executed</button></>}>
      <div className="form-grid">
        <Field label="Project"><select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Vendor"><select value={f.vendorId} onChange={(e) => setF({ ...f, vendorId: e.target.value })}>{[...s.vendors].sort((a, b) => a.name.localeCompare(b.name)).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Number"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="PF-SUB-014" /></Field>
        <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Type"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Contract['type'] })}><option value="gc">General contractor</option><option value="subcontract">Subcontract</option><option value="consultant">Consultant</option><option value="po">Purchase order</option></select></Field>
        <Field label="Retainage %"><input value={f.retainage} onChange={(e) => setF({ ...f, retainage: e.target.value })} /></Field>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
      <h3>Schedule of values</h3>
      {lines.map((l, i) => <div className="row" key={i}><select value={l.costCodeId} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, costCodeId: e.target.value } : x)))}>{s.costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select>
        <input className="num" placeholder="0.00" value={l.amount} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} style={{ width: 140 }} />{lines.length > 1 && <button className="btn sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</div>)}
      <div><button className="btn sm" onClick={() => setLines([...lines, { costCodeId: s.costCodes[0].id, amount: '' }])}>Add line</button></div>
    </Modal>
  );
}

function ContractModal({ id, onClose }: { id: ID; onClose: () => void }) {
  const { s, act, go, toast, asOf } = useCtx();
  const c = s.contracts.find((x) => x.id === id);
  const [co, setCo] = useState({ number: '', costCodeId: c?.lines[0].costCodeId ?? '', amount: '', description: '' });
  if (!c) return null;
  const sum = contractSummary(s, id), cos = s.changeOrders.filter((x) => x.contractId === id);
  const bills = s.bills.filter((b) => b.lines.some((l) => l.contractId === id));
  const billedBy = (cc: ID) => s.bills.filter((b) => b.jeId).flatMap((b) => b.lines).filter((l) => l.contractId === id && l.costCodeId === cc).reduce((a, l) => a + l.amount, 0);
  return (
    <Modal wide title={<>{c.number} · {c.title} <Status s={c.status} />{sum.overbilled && <Badge tone="bad">overbilled</Badge>}</>} onClose={onClose}>
      <dl className="kv" style={{ gridTemplateColumns: 'repeat(4, max-content 1fr)' }}>
        <dt>Vendor</dt><dd>{s.vendors.find((v) => v.id === c.vendorId)?.name}</dd><dt>Project</dt><dd>{s.projects.find((p) => p.id === c.projectId)?.name}</dd><dt>Retainage</dt><dd>{c.retainageBps / 100}%</dd><dt>Date</dt><dd>{c.date}</dd>
        <dt>Original</dt><dd className="num">{fmt(sum.original)}</dd><dt>Approved COs</dt><dd className="num">{fmt(sum.approvedCOs)}</dd><dt>Revised</dt><dd className="num"><strong>{fmt(sum.revised)}</strong></dd><dt>Pending COs</dt><dd className="num">{fmt(sum.pendingCOs)}</dd>
        <dt>Billed</dt><dd className="num">{fmt(sum.billed)}</dd><dt>Paid</dt><dd className="num">{fmt(sum.paid)}</dd><dt>Retainage held</dt><dd className="num">{fmt(sum.retainageHeld)}</dd><dt>Remaining</dt><dd className="num"><strong>{fmt(sum.remaining)}</strong></dd></dl>
      <h3>Schedule of values</h3>
      <Table rows={c.lines} cols={[{ header: 'Cost code', cell: (l) => { const cc = s.costCodes.find((x) => x.id === l.costCodeId)!; return `${cc.code} ${cc.name}`; } }, { header: 'Scheduled value', num: true, cell: (l) => fmt(l.amount) },
        { header: 'Approved COs', num: true, cell: (l) => fmt(cos.filter((x) => x.status === 'approved' && x.costCodeId === l.costCodeId).reduce((a, x) => a + x.amount, 0)) }, { header: 'Billed', num: true, cell: (l) => fmt(billedBy(l.costCodeId)) },
        { header: '% billed', num: true, cell: (l) => { const rev = l.amount + cos.filter((x) => x.status === 'approved' && x.costCodeId === l.costCodeId).reduce((a, x) => a + x.amount, 0); const p = billedBy(l.costCodeId) / Math.max(1, rev); return <span className={p > 1 ? 'neg' : ''}>{(p * 100).toFixed(0)}%</span>; } }]} />
      <h3>Change orders</h3>
      <Table rows={cos} empty="No change orders." cols={[{ header: 'Number', cell: (x) => x.number }, { header: 'Description', cell: (x) => x.description }, { header: 'Cost code', cell: (x) => s.costCodes.find((cc) => cc.id === x.costCodeId)?.code }, { header: 'Status', cell: (x) => <Status s={x.status} /> }, { header: 'Amount', num: true, cell: (x) => <Money v={x.amount} /> },
        { header: '', cell: (x) => (x.status === 'pending' ? <div className="row"><button className="btn sm primary" onClick={() => act((d, a) => decideChangeOrder(d, a, x.id, 'approved'), 'Change order approved — commitment updated')}>Approve</button><button className="btn sm" onClick={() => act((d, a) => decideChangeOrder(d, a, x.id, 'rejected'), 'Change order rejected')}>Reject</button></div> : <span className="muted small">{s.users.find((u) => u.id === x.decidedBy)?.name}</span>) }]} />
      <div className="form-grid">
        <Field label="New CO number"><input value={co.number} onChange={(e) => setCo({ ...co, number: e.target.value })} placeholder="CO-04" /></Field>
        <Field label="Cost code"><select value={co.costCodeId} onChange={(e) => setCo({ ...co, costCodeId: e.target.value })}>{s.costCodes.map((cc) => <option key={cc.id} value={cc.id}>{cc.code} {cc.name}</option>)}</select></Field>
        <Field label="Amount (+/−)"><input value={co.amount} onChange={(e) => setCo({ ...co, amount: e.target.value })} /></Field>
        <Field label="Description"><input value={co.description} onChange={(e) => setCo({ ...co, description: e.target.value })} /></Field>
        <div className="field"><span>&nbsp;</span><button className="btn" onClick={() => { let amount = 0; try { amount = toCents(co.amount); } catch { return toast('Enter a valid amount', 'error'); } if (act((d, a) => addChangeOrder(d, a, { contractId: id, number: co.number || `CO-${cos.length + 1}`, costCodeId: co.costCodeId, amount, description: co.description, date: asOf }), 'Change order added as pending')) setCo({ ...co, number: '', amount: '', description: '' }); }}>Add pending change order</button></div>
      </div>
      <h3>Invoices against this contract</h3>
      <Table rows={bills} onRow={(b) => { onClose(); go('ap-inbox', { bill: b.id }); }} empty="No invoices yet." cols={[{ header: 'Invoice', cell: (b) => b.invoiceNumber }, { header: 'Date', cell: (b) => b.invoiceDate }, { header: 'Status', cell: (b) => <Status s={b.status} /> }, { header: 'Billed', num: true, cell: (b) => fmt(b.lines.filter((l) => l.contractId === id).reduce((a, l) => a + l.amount, 0)) }, { header: 'Retainage', num: true, cell: (b) => fmt(b.retainageHeld) }, { header: 'Open', num: true, cell: (b) => fmt(openBalance(b)) }]} />
      <p className="muted small" style={{ margin: 0 }}>Contract documents, insurance requirements and expiration tracking are planned; vendor insurance certificates are tracked on the vendor record.</p>
    </Modal>
  );
}

export function ChangeOrders() {
  const { s, scope, act, go } = useCtx();
  const rows = s.changeOrders.map((co) => ({ co, c: s.contracts.find((x) => x.id === co.contractId)! })).filter((x) => scope.includes(x.c.entityId)).sort((a, b) => b.co.date.localeCompare(a.co.date));
  return (
    <div className="grid">
      <PageHead title="Change Orders" sub="Pending change orders are shown on the budget but do not change commitments or the forecast until approved (controller or executive). Create change orders from the contract." />
      <Card><Table rows={rows} onRow={(x) => go('contracts', { contract: x.c.id })} empty="No change orders in this scope." cols={[{ header: 'Number', cell: (x) => x.co.number }, { header: 'Contract', cell: (x) => <span className="mono">{x.c.number}</span> }, { header: 'Project', cell: (x) => s.projects.find((p) => p.id === x.c.projectId)?.name },
        { header: 'Description', cell: (x) => x.co.description }, { header: 'Cost code', cell: (x) => { const cc = s.costCodes.find((c) => c.id === x.co.costCodeId); return `${cc?.code} ${cc?.name}`; } }, { header: 'Date', cell: (x) => x.co.date }, { header: 'Status', cell: (x) => <Status s={x.co.status} /> },
        { header: 'Amount', num: true, cell: (x) => <Money v={x.co.amount} /> }, { header: '', cell: (x) => (x.co.status === 'pending' ? <div className="row" onClick={(e) => e.stopPropagation()}><button className="btn sm primary" onClick={() => act((d, a) => decideChangeOrder(d, a, x.co.id, 'approved'), 'Approved')}>Approve</button><button className="btn sm" onClick={() => act((d, a) => decideChangeOrder(d, a, x.co.id, 'rejected'), 'Rejected')}>Reject</button></div> : '') }]} /></Card>
    </div>
  );
}

export function Retainage() {
  const { s, scope, go } = useCtx();
  const rows = s.bills.filter((b) => scope.includes(b.entityId) && b.jeId && b.retainageHeld > 0);
  return (
    <div className="grid">
      <PageHead title="Retainage" sub="Retainage withheld from approved pay applications. It sits in Retainage Payable (2050), separate from Accounts Payable, until released." />
      <Card><Table rows={rows} onRow={(b) => go('ap-inbox', { bill: b.id })} empty="No retainage is held in this scope." cols={[{ header: 'Vendor', cell: (b) => s.vendors.find((v) => v.id === b.vendorId)?.name }, { header: 'Invoice', cell: (b) => b.invoiceNumber }, { header: 'Contract', cell: (b) => s.contracts.find((c) => c.id === b.lines[0].contractId)?.number ?? '' },
        { header: 'Date', cell: (b) => b.invoiceDate }, { header: 'Billed', num: true, cell: (b) => fmt(b.total), foot: fmt(rows.reduce((a, b) => a + b.total, 0)) }, { header: 'Rate', num: true, cell: (b) => `${b.retainageBps / 100}%` }, { header: 'Retainage held', num: true, cell: (b) => fmt(b.retainageHeld), foot: fmt(rows.reduce((a, b) => a + b.retainageHeld, 0)) }]} /></Card>
    </div>
  );
}
