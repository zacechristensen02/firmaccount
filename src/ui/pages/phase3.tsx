// Phase 3 screens: capitalized construction interest, placing a project in service, fixed assets and depreciation.
import { useState } from 'react';
import { DEFAULT_LIFE_MONTHS, suggestSplit } from '../../ai/assetAgent';
import { today } from '../../domain/core';
import { loanPosition } from '../../domain/draws';
import { ASSET_CATEGORIES, assetRegister, depreciationDue, depreciationPreview, registerTieOut, transferredOut } from '../../domain/fixedAssets';
import { DAY_BASIS, interestDue, interestPreview, nextPeriod, reserveInterest } from '../../domain/interest';
import { periodOf } from '../../domain/ledger';
import { fmt, toCents } from '../../domain/money';
import { budgetReport, projectCipBalance } from '../../domain/projects';
import type { AssetCategory, ID, TransferComponent } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, PageHead, Status, Table, Tabs } from '../components';
import { useCtx } from '../ctx';
import { JeView } from './ledger';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const years = (m: number) => (m ? `${+(m / 12).toFixed(1)} yr` : '—');
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const Disclaimer = () => <p className="muted small" style={{ margin: 0 }}>Follows general accounting practice. It has not been reviewed by a CPA and makes no claim of GAAP or tax compliance. Book figures only; tax depreciation is not calculated.</p>;

// ------------------------------------------------------------------ Capitalized interest
export function CapitalizedInterest() {
  const { s, scope, run } = useCtx(); const can = useCan();
  const loans = s.loans.filter((l) => l.kind === 'construction' && scope.includes(l.entityId));
  const [loanId, setLoanId] = useState<ID>(loans[0]?.id ?? ''); const [period, setPeriod] = useState(''); const [paidFrom, setPaidFrom] = useState<'reserve' | 'cash'>('reserve'); const [rate, setRate] = useState(''); const [je, setJe] = useState<ID | null>(null);
  const loan = loans.find((l) => l.id === loanId) ?? loans[0];
  if (!loan) return <div className="grid"><PageHead title="Capitalized Interest" sub="Monthly interest on construction loans." /><Card pad><p className="muted">No construction loans in this scope.</p></Card></div>;
  const due = interestDue(s, loan.id), cur = period && due.includes(period) ? period : due[0];
  const rateBps = rate.trim() && Number(rate) > 0 ? Math.round(Number(rate) * 100) : undefined;
  const p = cur ? interestPreview(s, loan.id, cur, rateBps) : null, pos = loanPosition(s, loan.id);
  const history = s.interestAccruals.filter((a) => a.loanId === loan.id).slice().reverse();
  const allowed = can('accounting', 'controller');
  return (
    <div className="grid">
      <PageHead title="Capitalized Interest" sub="Each month's interest is worked out from the loan's ledger balance day by day. While the project is under construction it is added to the project's cost (Construction in Progress, Financing Costs); from the placed-in-service date it is an expense. Nothing posts until a person reviews the calculation and posts it.">
        <select value={loan.id} onChange={(e) => { setLoanId(e.target.value); setPeriod(''); }} aria-label="Loan">{loans.map((l) => <option key={l.id} value={l.id}>{l.collateral}</option>)}</select>
      </PageHead>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {[['Loan balance (ledger)', fmt(pos.funded)], ['Interest added to the loan to date', fmt(reserveInterest(s, loan.id))], ['Remaining availability', fmt(pos.available)], ['Rate on file', `${pct(loan.rateBps)}${loan.floating ? ' floating' : ' fixed'}`]].map(([k, v]) => <Card key={k} pad><div className="muted small">{k}</div><div style={{ fontSize: 20, fontWeight: 600 }}>{v}</div></Card>)}
      </div>
      <Card title="Month to review" right={due.length ? <select value={cur} onChange={(e) => setPeriod(e.target.value)} aria-label="Month">{due.map((d) => <option key={d} value={d}>{d}</option>)}</select> : undefined}>
        {!p ? <p className="muted" style={{ padding: 14 }}>Every month through {periodOf(today())} is posted.</p> : <>
          <Table rows={p.segments} rowKey={(g) => g.fromDate} cols={[
            { header: 'Days', cell: (g) => <>{g.fromDate}{g.toDate !== g.fromDate ? ` → ${g.toDate}` : ''}</> },
            { header: 'Number of days', num: true, cell: (g) => g.days, foot: p.days },
            { header: 'Loan balance', num: true, cell: (g) => fmt(g.balance) },
            { header: 'Rate', num: true, cell: () => pct(p.rateBps) },
            { header: 'Interest', num: true, cell: (g) => fmt(g.interest), foot: <strong>{fmt(p.amount)}</strong> },
            { header: 'Treatment', cell: (g) => (g.interest === 0 ? <span className="muted small">no balance</span> : g.capitalized ? <Badge tone="info">capitalized</Badge> : <Badge tone="warn">expensed</Badge>) },
          ]} />
          <div style={{ padding: 14 }} className="grid">
            <p className="muted small" style={{ margin: 0 }}>Interest = balance × rate × days ÷ {DAY_BASIS}. A day earns interest on its end-of-day balance.{p.project ? <> Project: {p.project.name}{p.project.placedInServiceDate ? `, placed in service ${p.project.placedInServiceDate}` : ', under construction'}.</> : ' This loan is not tied to a project, so its interest is expensed.'}</p>
            <dl className="kv"><dt>Capitalized to Construction in Progress</dt><dd className="num">{fmt(p.capitalized)}</dd><dt>Charged to interest expense</dt><dd className="num">{fmt(p.expensed)}</dd><dt><strong>Total for {p.period}</strong></dt><dd className="num"><strong>{fmt(p.amount)}</strong></dd></dl>
            {p.blocker ? <p style={{ margin: 0 }}><Badge tone="warn">cannot post yet</Badge> {p.blocker}</p> : <div className="form-grid">
              <Field label="Paid from"><select value={paidFrom} onChange={(e) => setPaidFrom(e.target.value as 'reserve')}><option value="reserve">Interest reserve (adds to the loan)</option><option value="cash">Operating cash</option></select></Field>
              <Field label={`Rate for this month, % (on file ${pct(loan.rateBps)})`}><input value={rate} onChange={(e) => setRate(e.target.value)} placeholder={(loan.rateBps / 100).toFixed(2)} inputMode="decimal" /></Field>
              <div style={{ alignSelf: 'end' }}><button className="btn primary" disabled={!allowed} title={allowed ? '' : 'Accounting or controller role required'}
                onClick={() => run('interest.post', { loanId: loan.id, period: p.period, paidFrom, expectedAmount: p.amount, ...(rateBps ? { rateBps } : {}) }, `Interest for ${p.period} posted`).then(() => setRate(''))}>Post {fmt(p.amount)} for {p.period}</button></div>
            </div>}
            {!p.blocker && !allowed && <p className="muted small" style={{ margin: 0 }}>Posting needs the accounting or controller role.</p>}
          </div></>}
      </Card>
      <Card title="Posted months">
        <Table rows={history} empty="No interest has been posted for this loan." onRow={(a) => setJe(a.jeId)} cols={[
          { header: 'Month', cell: (a) => a.period }, { header: 'Rate', num: true, cell: (a) => pct(a.rateBps) }, { header: 'Days', num: true, cell: (a) => a.days },
          { header: 'Capitalized', num: true, cell: (a) => fmt(a.capitalized), foot: fmt(history.reduce((x, a) => x + a.capitalized, 0)) },
          { header: 'Expensed', num: true, cell: (a) => fmt(a.expensed), foot: fmt(history.reduce((x, a) => x + a.expensed, 0)) },
          { header: 'Paid from', cell: (a) => (a.paidFrom === 'reserve' ? 'Interest reserve' : 'Cash') },
          { header: 'Posted by', cell: (a) => s.users.find((u) => u.id === a.postedBy)?.name }, { header: 'Entry', cell: (a) => <span className="mono">{a.jeId}</span> },
        ]} />
      </Card>
      <Disclaimer />
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Place in service
type Row = { name: string; category: AssetCategory; amount: string; years: string; reason?: string };
const toRow = (c: TransferComponent & { reason?: string }): Row => ({ name: c.name, category: c.category, amount: (c.amount / 100).toFixed(2), years: c.usefulLifeMonths ? String(+(c.usefulLifeMonths / 12).toFixed(2)) : '', reason: c.reason });

function TransferForm({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const project = s.projects.find((p) => p.id === projectId)!, cip = projectCipBalance(s, projectId);
  const [disposition, setDisposition] = useState<'operating' | 'held_for_sale'>('operating'); const [date, setDate] = useState(asOf); const [note, setNote] = useState('');
  const [rows, setRows] = useState<Row[]>([]); const [notes, setNotes] = useState<string[]>([]);
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const sum = rows.reduce((a, r) => a + (parse(r.amount) ?? 0), 0), diff = sum - cip, ok = disposition === 'held_for_sale' || (rows.length > 0 && diff === 0);
  const submit = () => {
    const components = rows.map((r) => ({ name: r.name, category: r.category, amount: parse(r.amount) ?? 0, usefulLifeMonths: r.category === 'land' ? 0 : Math.round(Number(r.years) * 12) }));
    if (disposition === 'operating' && components.some((c) => c.category !== 'land' && !(c.usefulLifeMonths > 0))) return toast('Every component except land needs a useful life in years', 'error');
    run('transfer.propose', { projectId, date, disposition, components: disposition === 'operating' ? components : [], note }, 'Proposed — waiting for controller approval').then((r) => { if (r !== undefined) onClose(); });
  };
  return (
    <Modal wide title={`Place in service — ${project.name}`} onClose={onClose} foot={<><span style={{ marginRight: 'auto' }}>{disposition === 'operating' ? <>Components {fmt(sum)} of {fmt(cip)} {diff === 0 && rows.length ? <Badge tone="ok">equal</Badge> : <Badge tone="bad">{diff > 0 ? 'over' : 'short'} by {fmt(Math.abs(diff))}</Badge>}</> : <>Moves {fmt(cip)} to inventory</>}</span>
      <button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok} onClick={submit}>Propose for approval</button></>}>
      <div className="form-grid">
        <Field label="Placed-in-service date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="What happens to it"><select value={disposition} onChange={(e) => setDisposition(e.target.value as 'operating')}><option value="operating">Kept and operated (land and building components)</option><option value="held_for_sale">Held for sale (inventory, not depreciated)</option></select></Field>
        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Certificate of occupancy received" /></Field>
      </div>
      {disposition === 'operating' && <>
        <div className="row"><button className="btn sm" onClick={() => { const g = suggestSplit(s, projectId); setRows(g.components.map(toRow)); setNotes(g.notes); }}>Suggest a split from the cost codes</button>
          <button className="btn sm" onClick={() => setRows([...rows, { name: '', category: 'structure', amount: '', years: String(DEFAULT_LIFE_MONTHS.structure / 12) }])}>Add a component</button>
          <span className="muted small">A suggestion fills in the table below. You can change any line; nothing is saved until you propose it.</span></div>
        {notes.length > 0 && <ul className="muted small" style={{ margin: 0, paddingLeft: 18 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        <div className="table-wrap"><table><thead><tr><th>Component</th><th>Type</th><th className="num">Amount</th><th className="num">Useful life (years)</th><th /></tr></thead><tbody>
          {rows.length === 0 && <tr><td colSpan={5} className="muted">No components yet. Ask for a suggestion or add them yourself.</td></tr>}
          {rows.map((r, i) => <tr key={i}>
            <td><input value={r.name} onChange={(e) => set(i, { name: e.target.value })} aria-label="Component name" />{r.reason && <div className="muted small">{r.reason}</div>}</td>
            <td><select value={r.category} aria-label="Type" onChange={(e) => { const c = e.target.value as AssetCategory; set(i, { category: c, years: c === 'land' ? '' : String(DEFAULT_LIFE_MONTHS[c] / 12) }); }}>{Object.entries(ASSET_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
            <td className="num"><input value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} inputMode="decimal" style={{ textAlign: 'right' }} aria-label="Amount" /></td>
            <td className="num">{r.category === 'land' ? <span className="muted small">not depreciated</span> : <input value={r.years} onChange={(e) => set(i, { years: e.target.value })} inputMode="decimal" style={{ width: 80, textAlign: 'right' }} aria-label="Useful life in years" />}</td>
            <td><button className="btn sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove component">Remove</button></td></tr>)}
        </tbody></table></div>
      </>}
      <p className="muted small" style={{ margin: 0 }}>The total must equal Construction in Progress exactly. A controller other than you must approve before anything posts. The project's cost history by cost code is kept.</p>
    </Modal>
  );
}

export function PlaceInService() {
  const { s, scope, me, run } = useCtx(); const can = useCan();
  const [form, setForm] = useState<ID | null>(null); const [why, setWhy] = useState<Record<ID, string>>({}); const [je, setJe] = useState<ID | null>(null);
  const projects = s.projects.filter((p) => scope.includes(p.entityId)).map((p) => ({ p, cip: projectCipBalance(s, p.id), out: transferredOut(s, p.id), cost: budgetReport(s, p.id).totals.actual, pending: s.serviceTransfers.find((t) => t.projectId === p.id && t.status === 'pending') }));
  const transfers = s.serviceTransfers.filter((t) => scope.includes(t.entityId)).slice().reverse();
  return (
    <div className="grid">
      <PageHead title="Place in Service" sub="When a project is finished, its cost moves out of Construction in Progress into Land and building components, each with its own useful life — or into inventory if it is held for sale. One person proposes the split; a controller approves it." />
      <Card title="Projects">
        <Table rows={projects} empty="No projects in this scope." cols={[
          { header: 'Project', cell: (x) => <>{x.p.name}<div className="muted small">{s.entities.find((e) => e.id === x.p.entityId)?.name}</div></> },
          { header: 'Status', cell: (x) => (x.p.placedInServiceDate ? <Badge tone="ok">{x.p.disposition === 'held_for_sale' ? 'held for sale' : 'in service'} {x.p.placedInServiceDate}</Badge> : <Badge tone="info">under construction</Badge>) },
          { header: 'Total project cost', num: true, cell: (x) => fmt(x.cost) }, { header: 'Already transferred', num: true, cell: (x) => fmt(x.out) },
          { header: 'In Construction in Progress', num: true, cell: (x) => <strong>{fmt(x.cip)}</strong> },
          { header: '', cell: (x) => (x.pending ? <Badge tone="warn">awaiting approval</Badge> : <button className="btn sm" disabled={x.cip <= 0 || !can('pm', 'accounting', 'controller')} onClick={() => setForm(x.p.id)}>Place in service</button>) },
        ]} />
      </Card>
      <Card title="Transfers">
        <Table rows={transfers} empty="Nothing has been proposed yet." cols={[
          { header: 'Project', cell: (t) => <>{s.projects.find((p) => p.id === t.projectId)?.name}<div className="muted small">{t.date} · {t.disposition === 'operating' ? 'land and building components' : 'inventory held for sale'}{t.note ? ` · ${t.note}` : ''}</div>
            {t.components.length > 0 && <div className="small" style={{ marginTop: 4 }}>{t.components.map((c) => <div key={c.name + c.amount}>{c.name}: {fmt(c.amount)} · {c.category === 'land' ? 'not depreciated' : years(c.usefulLifeMonths)}</div>)}</div>}</> },
          { header: 'Amount', num: true, cell: (t) => fmt(t.total) }, { header: 'Status', cell: (t) => <Status s={t.status} /> },
          { header: 'Proposed by', cell: (t) => s.users.find((u) => u.id === t.proposedBy)?.name },
          { header: '', cell: (t) => (t.status === 'approved' ? <button className="btn sm" onClick={() => setJe(t.jeId!)}>View entry</button> : t.status !== 'pending' ? null : t.proposedBy === me.id ? <span className="muted small">Someone else must decide</span> : <div className="row">
            <button className="btn sm primary" disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onClick={() => run('transfer.approve', { transferId: t.id }, 'Approved and posted')}>Approve</button>
            <input value={why[t.id] ?? ''} onChange={(e) => setWhy({ ...why, [t.id]: e.target.value })} placeholder="Reason to reject" style={{ width: 150 }} aria-label="Reason to reject" />
            <button className="btn sm" disabled={!can('controller', 'executive') || !(why[t.id] ?? '').trim()} onClick={() => run('transfer.reject', { transferId: t.id, reason: why[t.id] }, 'Rejected')}>Reject</button></div>) },
        ]} />
      </Card>
      <Disclaimer />
      {form && <TransferForm projectId={form} onClose={() => setForm(null)} />}
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Fixed assets
function DisposeForm({ assetId, onClose }: { assetId: ID; onClose: () => void }) {
  const { s, run, asOf, toast } = useCtx();
  const r = assetRegister(s, s.entities.map((e) => e.id)).find((x) => x.asset.id === assetId)!;
  const [date, setDate] = useState(asOf); const [proceeds, setProceeds] = useState('0'); const [note, setNote] = useState('');
  const pr = parse(proceeds), gain = (pr ?? 0) - r.netBookValue;
  return (
    <Modal title={`Dispose of ${r.asset.name}`} onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={() => { if (pr === null) return toast('Enter the proceeds (0 if none)', 'error'); run('asset.dispose', { assetId, date, proceeds: pr, note }, 'Asset disposed').then((x) => { if (x !== undefined) onClose(); }); }}>Record disposal</button></>}>
      <dl className="kv"><dt>Cost</dt><dd className="num">{fmt(r.asset.cost)}</dd><dt>Accumulated depreciation</dt><dd className="num">{fmt(r.accumulated)}</dd><dt>Net book value</dt><dd className="num">{fmt(r.netBookValue)}</dd>
        <dt><strong>{gain >= 0 ? 'Gain' : 'Loss'} on disposal</strong></dt><dd className="num"><strong>{fmt(Math.abs(gain))}</strong></dd></dl>
      <div className="form-grid">
        <Field label="Disposal date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Cash proceeds"><input value={proceeds} onChange={(e) => setProceeds(e.target.value)} inputMode="decimal" /></Field>
        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Sold / scrapped / replaced" /></Field>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Removes the asset's cost and accumulated depreciation from the ledger and records the difference from proceeds as a gain or loss. Depreciation must be posted through the prior month first. This cannot be edited afterwards; a mistake is corrected by reversing the entry.</p>
    </Modal>
  );
}
function RegisterForm({ onClose }: { onClose: () => void }) {
  const { s, scope, run, toast } = useCtx();
  const [f, setF] = useState({ entityId: scope[0] ?? '', name: '', category: 'structure' as AssetCategory, cost: '', inServiceDate: '', years: '39', opening: '', openingAsOf: '' });
  const submit = () => {
    const cost = parse(f.cost), opening = f.opening.trim() ? parse(f.opening) : 0;
    if (cost === null || opening === null || !f.inServiceDate) return toast('Enter the cost, the in-service date and any depreciation already taken', 'error');
    run('asset.register', { entityId: f.entityId, name: f.name, category: f.category, cost, inServiceDate: f.inServiceDate, usefulLifeMonths: f.category === 'land' ? 0 : Math.round(Number(f.years) * 12), openingAccumulated: opening, openingAsOf: opening ? f.openingAsOf : '' }, 'Added to the register').then((x) => { if (x !== undefined) onClose(); });
  };
  return (
    <Modal title="List an asset that is already in the ledger" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={submit}>Add to register</button></>}>
      <div className="form-grid">
        <Field label="Entity"><select value={f.entityId} onChange={(e) => setF({ ...f, entityId: e.target.value })}>{s.entities.filter((e) => scope.includes(e.id)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Type"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as AssetCategory })}>{Object.entries(ASSET_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Cost"><input value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} inputMode="decimal" /></Field>
        <Field label="In-service date"><input type="date" value={f.inServiceDate} onChange={(e) => setF({ ...f, inServiceDate: e.target.value })} /></Field>
        {f.category !== 'land' && <Field label="Useful life (years)"><input value={f.years} onChange={(e) => setF({ ...f, years: e.target.value })} inputMode="decimal" /></Field>}
        {f.category !== 'land' && <Field label="Depreciation already taken"><input value={f.opening} onChange={(e) => setF({ ...f, opening: e.target.value })} inputMode="decimal" placeholder="0.00" /></Field>}
        {f.category !== 'land' && <Field label="…through month"><input type="month" value={f.openingAsOf} onChange={(e) => setF({ ...f, openingAsOf: e.target.value })} /></Field>}
      </div>
      <p className="muted small" style={{ margin: 0 }}>This posts nothing. It is refused if it would make the register larger than the Land, Buildings or Accumulated Depreciation balance in the ledger. Controller role required.</p>
    </Modal>
  );
}

export function FixedAssets() {
  const { s, scope, run, toast, params } = useCtx(); const can = useCan();
  const [tab, setTab] = useState<'register' | 'run' | 'runs'>((params.tab as 'register') ?? 'register');
  const [dispose, setDispose] = useState<ID | null>(null); const [adding, setAdding] = useState(false); const [je, setJe] = useState<ID | null>(null); const [month, setMonth] = useState<Record<ID, string>>({});
  const rows = assetRegister(s, scope), active = rows.filter((r) => r.asset.status === 'active');
  const tot = (f: (r: typeof rows[number]) => number) => active.reduce((a, r) => a + f(r), 0);
  const through = nextPeriod(periodOf(today()), -1), ties = registerTieOut(s, scope);
  const entities = scope.filter((id) => s.fixedAssets.some((a) => a.entityId === id && a.status === 'active' && a.usefulLifeMonths > 0));
  const dueCount = entities.reduce((a, id) => a + depreciationDue(s, id, through).length, 0);
  const runs = s.depreciationRuns.filter((r) => scope.includes(r.entityId)).slice().reverse();
  const ent = (id: ID) => s.entities.find((e) => e.id === id)?.name ?? id;
  return (
    <div className="grid">
      <PageHead title="Fixed Assets" sub="The register lists each asset behind the Land and Buildings balances, with its cost, life and depreciation to date. Depreciation is straight-line by month from the month an asset is placed in service, and is posted by a person, one entry per entity per month.">
        <CopyCsv toast={toast} header={['Entity', 'Asset', 'Type', 'In service', 'Life (months)', 'Cost', 'Accumulated', 'Net book value', 'Status']} rows={rows.map((r) => [ent(r.asset.entityId), r.asset.name, ASSET_CATEGORIES[r.asset.category], r.asset.inServiceDate, r.asset.usefulLifeMonths, r.asset.cost / 100, r.accumulated / 100, r.netBookValue / 100, r.asset.status])} />
        <button className="btn" disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onClick={() => setAdding(true)}>List an existing asset</button>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['register', 'Register'], ['run', `Monthly depreciation${dueCount ? ` (${dueCount} to post)` : ''}`], ['runs', 'Posted runs']]} />
      {tab === 'register' && <Card>
        <Table rows={rows} empty="No assets in this scope. Assets appear here when a project is placed in service, or when an existing asset is listed." rowClass={(r) => (r.asset.status === 'disposed' ? 'muted' : '')} cols={[
          { header: 'Asset', cell: (r) => <>{r.asset.name}<div className="muted small">{ent(r.asset.entityId)} · {ASSET_CATEGORIES[r.asset.category]}{r.asset.openingAsOf ? ` · carried in with ${fmt(r.asset.openingAccumulated)} depreciated through ${r.asset.openingAsOf}` : ''}</div></> },
          { header: 'In service', cell: (r) => r.asset.inServiceDate }, { header: 'Life', num: true, cell: (r) => years(r.asset.usefulLifeMonths) },
          { header: 'Method', cell: (r) => (r.asset.usefulLifeMonths ? 'Straight-line' : 'Not depreciated') },
          { header: 'Cost', num: true, cell: (r) => fmt(r.asset.cost), foot: fmt(tot((r) => r.asset.cost)) },
          { header: 'Accumulated depreciation', num: true, cell: (r) => fmt(r.accumulated), foot: fmt(tot((r) => r.accumulated)) },
          { header: 'Net book value', num: true, cell: (r) => <strong>{fmt(r.netBookValue)}</strong>, foot: fmt(tot((r) => r.netBookValue)) },
          { header: 'Next month', num: true, cell: (r) => (r.monthly ? fmt(r.monthly) : '—'), foot: fmt(tot((r) => r.monthly)) },
          { header: '', cell: (r) => (r.asset.status === 'disposed' ? <button className="btn sm" onClick={() => setJe(r.asset.disposalJeId!)}>Disposed {r.asset.disposedDate} · {(r.asset.gainLoss ?? 0) >= 0 ? 'gain' : 'loss'} {fmt(Math.abs(r.asset.gainLoss ?? 0))}</button>
            : <button className="btn sm" disabled={!can('controller')} title={can('controller') ? '' : 'Controller role required'} onClick={() => setDispose(r.asset.id)}>Dispose</button>) },
        ]} />
        <div style={{ padding: '0 14px 12px' }}>{ties.map((t) => <div key={t.label} className="small">{t.difference === 0 ? <Badge tone="ok">ties</Badge> : <Badge tone="bad">off by {fmt(Math.abs(t.difference))}</Badge>} {t.label}: register {fmt(t.subledger)}, ledger {fmt(t.ledger)}</div>)}
          <div className="muted small">Footer totals are for active assets.</div></div>
      </Card>}
      {tab === 'run' && (entities.length === 0 ? <Card pad><p className="muted">No depreciable assets in this scope.</p></Card> : entities.map((id) => {
        const due = depreciationDue(s, id, through), period = month[id] && due.includes(month[id]) ? month[id] : due[0];
        if (!period) return <Card key={id} title={ent(id)} pad><p className="muted" style={{ margin: 0 }}>Posted through {through}. The next month can be posted once it has ended.</p></Card>;
        const p = depreciationPreview(s, id, period), allowed = can('accounting', 'controller');
        return <Card key={id} title={`${ent(id)} — ${period}`} right={<select value={period} onChange={(e) => setMonth({ ...month, [id]: e.target.value })} aria-label="Month">{due.map((d) => <option key={d} value={d}>{d}</option>)}</select>}>
          <Table rows={p.rows} rowKey={(r) => r.asset.id} empty="Nothing to depreciate this month." cols={[
            { header: 'Asset', cell: (r) => <>{r.asset.name}{r.months > 1 && <> <Badge tone="warn">catches up {r.months} months</Badge></>}</> },
            { header: 'Cost', num: true, cell: (r) => fmt(r.asset.cost) }, { header: 'Life', num: true, cell: (r) => years(r.asset.usefulLifeMonths) },
            { header: 'Depreciated before', num: true, cell: (r) => fmt(r.before) },
            { header: `This run`, num: true, cell: (r) => <strong>{fmt(r.amount)}</strong>, foot: <strong>{fmt(p.total)}</strong> },
            { header: 'Depreciated after', num: true, cell: (r) => fmt(r.after) },
          ]} />
          <div className="row" style={{ padding: '0 14px 12px' }}>
            {p.blocker ? <><Badge tone="warn">cannot post yet</Badge> {p.blocker}</> : <><button className="btn primary" disabled={!allowed} title={allowed ? '' : 'Accounting or controller role required'} onClick={() => run('depreciation.post', { entityId: id, period, expectedTotal: p.total }, `Depreciation for ${period} posted`)}>Post {fmt(p.total)} for {period}</button>
              <span className="muted small">One entry: Depreciation Expense (7100) to Accumulated Depreciation (1690). A month can be posted once.{due.length > 1 ? ` ${due.length - 1} later month${due.length > 2 ? 's' : ''} will follow.` : ''}</span></>}
          </div>
        </Card>;
      }))}
      {tab === 'runs' && <Card>
        <Table rows={runs} empty="No depreciation has been posted." onRow={(r) => setJe(r.jeId)} cols={[
          { header: 'Month', cell: (r) => r.period }, { header: 'Entity', cell: (r) => ent(r.entityId) }, { header: 'Assets', num: true, cell: (r) => r.lines.length },
          { header: 'Depreciation', num: true, cell: (r) => fmt(r.total), foot: fmt(runs.reduce((a, r) => a + r.total, 0)) },
          { header: 'Posted by', cell: (r) => s.users.find((u) => u.id === r.postedBy)?.name }, { header: 'Entry', cell: (r) => <span className="mono">{r.jeId}</span> },
        ]} />
      </Card>}
      <Disclaimer />
      {dispose && <DisposeForm assetId={dispose} onClose={() => setDispose(null)} />}
      {adding && <RegisterForm onClose={() => setAdding(false)} />}
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </div>
  );
}
