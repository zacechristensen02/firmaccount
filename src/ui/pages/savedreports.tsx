// Phase 4, part H: portfolio analytics, saved reports and report packages. (The financial statements page is reports.tsx.)
import { useState } from 'react';
import { fmt } from '../../domain/money';
import { fingerprint, PERIOD_LABEL, portfolioAnalytics, REPORT_TYPES, runPackage, runReport, times, type ReportTable } from '../../domain/reports';
import type { ID, ReportPeriod, ReportType } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const pct = (bps?: number) => (bps === undefined ? '' : `${(bps / 100).toFixed(1)}%`);
const whole = (n: number) => fmt(n, { cents: false });
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const csvRows = (t: ReportTable) => t.rows.map((r) => r.cells.map((c) => (typeof c === 'number' ? c / 100 : c)));

export function PortfolioAnalyticsPage() {
  const { s, scope, asOf, toast, go } = useCtx(); const a = portfolioAnalytics(s, scope, asOf), t = a.totals;
  const kpi: [string, string][] = [['Occupancy', `${pct(t.occupancyBps)} of ${t.sf.toLocaleString('en-US')} SF`], ['Monthly base rent', whole(t.monthlyRent)], ['NOI, annualized', whole(t.noiAnnualized)], ['Property debt', whole(t.debt)], ['Debt service coverage', times(t.dscr) || 'n/a'], ['Unrestricted cash', whole(t.cash)], ['Cost to complete, projects', whole(t.costToComplete)], ['Covenants failing', String(t.covenantsFailing)]];
  return (
    <div className="grid">
      <PageHead title="Portfolio Analytics" sub={`Operating properties and projects under construction side by side, as of ${asOf}. Every figure is taken from the page that owns it; nothing here is entered or posted.`} />
      <div className="kpis">{kpi.map(([k, x]) => <div className="kpi" key={k} style={{ cursor: 'default' }}><div className="label">{k}</div><div className="value" style={{ fontSize: 17 }}>{x}</div></div>)}</div>
      <Card title="Operating properties" right={<CopyCsv toast={toast} header={['Property', 'Entity', 'SF', 'Leased SF', 'Occupancy %', 'Monthly rent', 'Lease term left (yrs)', 'NOI annualized', 'Debt', 'Coverage', 'Debt yield %', 'Loan to estimated value %', 'Cash', 'Minimum cash', 'Lowest forecast cash', 'Covenants failing']}
        rows={a.properties.map((p) => [p.property.name, p.entity.name, p.sf, p.leasedSf, p.occupancyBps / 100, p.monthlyRent / 100, p.waltYears, p.noiAnnualized / 100, p.debt / 100, p.dscr === undefined ? '' : p.dscr / 10000, p.debtYieldBps === undefined ? '' : p.debtYieldBps / 100, p.ltvBps === undefined ? '' : p.ltvBps / 100, p.cash / 100, p.minimumCash === undefined ? '' : p.minimumCash / 100, p.lowestCash.amount / 100, p.covenantsFailing])} />}>
        <div className="table-wrap"><table><thead><tr><th>Property</th><th className="num">Occupancy</th><th className="num">Monthly rent</th><th className="num">Term left</th><th className="num">NOI, annualized</th><th className="num">Debt</th><th className="num">Coverage</th><th className="num">Debt yield</th><th className="num">Loan to est. value</th><th className="num">Cash</th><th className="num">Lowest in 12 months</th><th>Covenants</th><th /></tr></thead>
          <tbody>{a.properties.length === 0 && <tr><td colSpan={13} className="muted">No operating property in this scope.</td></tr>}
            {a.properties.map((p) => { const short = p.lowestCash.amount < (p.minimumCash ?? 0);
              return <tr key={p.property.id}><td>{p.property.name}<div className="muted small">{p.entity.name}</div></td><td className="num">{pct(p.occupancyBps)}</td><td className="num">{whole(p.monthlyRent)}</td><td className="num">{p.waltYears.toFixed(1)} yrs</td><td className="num">{whole(p.noiAnnualized)}</td><td className="num">{whole(p.debt)}</td><td className="num">{times(p.dscr)}</td><td className="num">{pct(p.debtYieldBps)}</td><td className="num">{pct(p.ltvBps)}</td><td className="num">{whole(p.cash)}</td>
                <td className="num" style={short ? { color: 'var(--neg)' } : undefined}>{whole(p.lowestCash.amount)}<div className="muted small">{p.lowestCash.period}</div></td><td>{p.covenants === 0 ? <span className="muted small">none on record</span> : p.covenantsFailing ? <Badge tone="bad">{p.covenantsFailing} of {p.covenants} failing</Badge> : <Badge tone="ok">{p.covenants} passing</Badge>}</td>
                <td><div className="row"><button className="btn sm" onClick={() => go('rent-roll')}>Rent roll</button><button className="btn sm" onClick={() => go('debt')}>Debt</button><button className="btn sm" onClick={() => go('cash-flow-forecasting', { entity: p.entity.id })}>Cash</button></div></td></tr>; })}
            {a.properties.length > 1 && <tr className="subtotal"><td>Total</td><td className="num">{pct(t.occupancyBps)}</td><td className="num">{whole(t.monthlyRent)}</td><td /><td className="num">{whole(t.noiAnnualized)}</td><td className="num">{whole(t.debt)}</td><td className="num">{times(t.dscr)}</td><td colSpan={6} /></tr>}</tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>NOI is the last three complete months times four, the same basis the covenant tests use; it is not a twelve-month figure. Coverage is that NOI over twelve scheduled loan payments. Loan to estimated value uses management's estimate of value on the property record, which is not an appraisal. Lowest cash comes from the twelve-month cash forecast and turns red below the entity's minimum.</p>
      </Card>
      <Card title="Projects under construction">
        <div className="table-wrap"><table><thead><tr><th>Project</th><th className="num">Budget</th><th className="num">Cost to date</th><th className="num">Cost to complete</th><th className="num">Forecast at completion</th><th className="num">Over (under) budget</th><th className="num">Incurred</th><th className="num">Loan available</th><th className="num">Entity cash</th><th /></tr></thead>
          <tbody>{a.projects.length === 0 && <tr><td colSpan={10} className="muted">No active project in this scope.</td></tr>}
            {a.projects.map((p) => <tr key={p.projectId}><td>{p.name}<div className="muted small">{p.entity.name}</div></td><td className="num">{whole(p.budget)}</td><td className="num">{whole(p.actual)}</td><td className="num">{whole(p.costToComplete)}</td><td className="num">{whole(p.forecastAtCompletion)}</td><td className="num" style={p.variance < 0 ? { color: 'var(--neg)' } : undefined}>{p.variance === 0 ? '' : p.variance < 0 ? whole(-p.variance) : `(${whole(p.variance)})`}</td><td className="num">{pct(p.percentCompleteBps)}</td><td className="num">{whole(p.loanAvailable)}</td><td className="num">{whole(p.cash)}</td>
              <td><button className="btn sm" onClick={() => go('cash-forecast', { project: p.projectId })}>Forecast</button></td></tr>)}</tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>From the project budget report: forecast at completion is cost to date plus cost to complete. "Incurred" is cost to date over that forecast, not a measure of physical completion.</p>
      </Card>
      <p className="muted small" style={{ margin: 0 }}>A summary for management, not a valuation or a lender report. No returns (IRR, equity multiple, cash-on-cash) are computed. Follows common practice and has not been reviewed by a CPA. All figures are fictional.</p>
    </div>
  );
}

function ReportView({ t }: { t: ReportTable }) {
  const wide = t.columns.length > 8, money = (n: number) => (wide ? (n < 0 ? `(${whole(-n)})` : whole(n)) : fmt(n));
  return <><div className="small muted" style={{ padding: '8px 14px 0' }}>{t.subtitle}</div>
    <div className="table-wrap"><table><thead><tr>{t.columns.map((c, i) => <th key={i} className={c.num ? 'num' : undefined}>{c.label}</th>)}</tr></thead>
      <tbody>{t.rows.length === 0 && <tr><td colSpan={t.columns.length} className="muted">Nothing to show.</td></tr>}
        {t.rows.map((r, i) => r.kind === 'section' ? <tr key={i} className="section"><td colSpan={t.columns.length}>{r.cells[0]}</td></tr> : <tr key={i} className={r.kind === 'subtotal' ? 'subtotal' : undefined}>{r.cells.map((c, k) => <td key={k} className={t.columns[k]?.num ? 'num' : undefined}>{typeof c === 'number' ? money(c) : c}</td>)}</tr>)}</tbody></table></div>
    {t.notes.length > 0 && <div className="small muted" style={{ padding: '0 14px 10px' }}>{t.notes.join(' ')}</div>}</>;
}

export function SavedReports() {
  const { s, me, scope, asOf, run, toast } = useCtx(); const can = useCan();
  const [tab, setTab] = useState<'reports' | 'packages'>('reports'); const [open, setOpen] = useState<ID | null>(null); const [openPkg, setOpenPkg] = useState<ID | null>(null); const [print, setPrint] = useState(false);
  const [f, setF] = useState<{ name: string; type: ReportType; period: ReportPeriod; all: boolean; entities: ID[] }>({ name: '', type: 'income_statement', period: 'ytd', all: true, entities: [] });
  const [pf, setPf] = useState<{ name: string; ids: ID[] }>({ name: '', ids: [] }); const [note, setNote] = useState('');
  const reports = s.savedReports.filter((r) => r.status === 'active'), packages = s.reportPackages.filter((p) => p.status === 'active'), who = (u: ID) => s.users.find((x) => x.id === u)?.name ?? '', label = (t: ReportType) => REPORT_TYPES.find((x) => x.type === t)!;
  const ents = (ids: ID[]) => (ids.length === 0 ? 'All entities the reader can see' : ids.map((e) => s.entities.find((x) => x.id === e)?.name ?? e).join(', '));
  const cur = reports.find((r) => r.id === open), table = cur ? runReport(s, cur, asOf, me) : null, pkg = packages.find((p) => p.id === openPkg), set = pkg ? runPackage(s, pkg, asOf, me) : [], fp = pkg ? fingerprint(set.map((x) => x.table)) : '';
  const runs = pkg ? s.packageRuns.filter((r) => r.packageId === pkg.id).slice().reverse() : [], packager = can('accounting', 'controller', 'executive'), mine = s.entities.filter((e) => scope.includes(e.id));
  const toggle = (list: ID[], id: ID) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return (
    <div className="grid">
      <PageHead title="Saved Reports and Packages" sub={`A saved report is a definition, not a copy: opening it runs it on the books as of ${asOf}, for the entities you are allowed to see. A package is a set of them produced together.`} />
      <Tabs value={tab} onChange={setTab} tabs={[['reports', `Saved reports (${reports.length})`], ['packages', `Packages (${packages.length})`]]} />
      {tab === 'reports' && <>
        <Card title="Saved reports">
          <div className="table-wrap"><table><thead><tr><th>Name</th><th>Report</th><th>Entities</th><th>Period</th><th>Saved by</th><th /></tr></thead>
            <tbody>{reports.length === 0 && <tr><td colSpan={6} className="muted">No saved reports yet.</td></tr>}
              {reports.map((r) => <tr key={r.id}><td>{r.name}</td><td>{label(r.type).label}</td><td className="small">{ents(r.entityIds)}</td><td>{label(r.type).usesPeriod ? PERIOD_LABEL[r.period] : <span className="muted small">as of the date</span>}</td><td>{who(r.createdBy)}</td>
                <td><div className="row"><button className="btn sm primary" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>{open === r.id ? 'Close' : 'Open'}</button>
                  <button className="btn sm" disabled={r.createdBy !== me.id && !can('controller')} title={r.createdBy !== me.id && !can('controller') ? 'The person who saved it, or a controller' : ''} onClick={() => run('report.remove', { reportId: r.id }, 'Saved report removed').then((x) => { if (x !== undefined && open === r.id) setOpen(null); })}>Remove</button></div></td></tr>)}</tbody></table></div>
        </Card>
        {cur && table && <Card title={`${cur.name} — ${table.title}`} right={<div className="row"><CopyCsv toast={toast} header={table.columns.map((c) => c.label)} rows={csvRows(table)} /><button className="btn sm" onClick={() => setPrint(true)}>Print view</button></div>}><ReportView t={table} /></Card>}
        <Card title="Save a report" pad>
          <div className="form-grid">
            <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Freedom receivables" aria-label="Report name" /></Field>
            <Field label="Report"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as ReportType })} aria-label="Report type">{REPORT_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</select></Field>
            {label(f.type).usesPeriod && <Field label="Period, counted back from the as-of date"><select value={f.period} onChange={(e) => setF({ ...f, period: e.target.value as ReportPeriod })} aria-label="Report period">{(Object.keys(PERIOD_LABEL) as ReportPeriod[]).map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}</select></Field>}
            <Field label="Entities"><select value={f.all ? 'all' : 'some'} onChange={(e) => setF({ ...f, all: e.target.value === 'all' })} aria-label="Report entities"><option value="all">All entities the reader can see</option><option value="some">Only the ones ticked below</option></select></Field>
            <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!f.name.trim() || (!f.all && f.entities.length === 0)} onClick={() => run('report.save', { name: f.name, type: f.type, entityIds: f.all ? [] : f.entities, period: label(f.type).usesPeriod ? f.period : 'month' }, 'Report saved. It holds no figures; it is rerun each time it is opened.').then((x) => { if (x !== undefined) setF({ ...f, name: '' }); })}>Save report</button></div>
          </div>
          {!f.all && <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>{mine.map((e) => <label key={e.id} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={f.entities.includes(e.id)} onChange={() => setF({ ...f, entities: toggle(f.entities, e.id) })} />{e.name}</label>)}</div>}
          <p className="muted small" style={{ marginBottom: 0 }}>Anyone in the organization can open a saved report, but each person sees only the entities they have access to, and the report says when some were left out. A saved report is not edited: remove it and save another, so a package that uses it never changes meaning. These are the same reports as the pages they come from; there is no custom column or formula builder.</p>
        </Card></>}
      {tab === 'packages' && <>
        <Card title="Packages">
          <div className="table-wrap"><table><thead><tr><th>Name</th><th>Reports</th><th>Last produced</th><th /></tr></thead>
            <tbody>{packages.length === 0 && <tr><td colSpan={4} className="muted">No packages yet.</td></tr>}
              {packages.map((p) => { const last = [...s.packageRuns].reverse().find((r) => r.packageId === p.id);
                return <tr key={p.id}><td>{p.name}</td><td className="small">{p.reportIds.map((id) => s.savedReports.find((r) => r.id === id)?.name).join(' · ')}</td><td>{last ? `${last.producedAt.slice(0, 10)} by ${who(last.producedBy)}, as of ${last.asOf}` : <span className="muted small">never</span>}</td>
                  <td><div className="row"><button className="btn sm primary" onClick={() => setOpenPkg(openPkg === p.id ? null : p.id)} aria-expanded={openPkg === p.id}>{openPkg === p.id ? 'Close' : 'Open'}</button><button className="btn sm" disabled={!packager} title={packager ? '' : 'Accounting, controller or executive'} onClick={() => run('package.remove', { packageId: p.id }, 'Package removed').then((x) => { if (x !== undefined && openPkg === p.id) setOpenPkg(null); })}>Remove</button></div></td></tr>; })}</tbody></table></div>
        </Card>
        {pkg && <Card title={`${pkg.name}, as of ${asOf}`} right={<button className="btn sm" onClick={() => setPrint(true)}>Print view</button>} pad>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional): who it is for" style={{ width: 260 }} aria-label="Package note" />
            <button className="btn primary" disabled={!packager} title={packager ? '' : 'Accounting, controller or executive'} onClick={() => run('package.record', { packageId: pkg.id, asOf, ...(note.trim() ? { note } : {}) }, `Recorded: ${pkg.name} produced as of ${asOf}`).then((x) => { if (x !== undefined) setNote(''); })}>Record as produced</button>
            <span className="small muted">Fingerprint of what you see now: <code>{fp}</code></span>
          </div>
          {runs.length > 0 && <div className="table-wrap" style={{ margin: '10px -14px 0' }}><table><thead><tr><th>Produced</th><th>By</th><th>As of</th><th>Note</th><th>Fingerprint</th><th>Against what you see now</th></tr></thead>
            <tbody>{runs.map((r) => <tr key={r.id}><td>{r.producedAt.slice(0, 16).replace('T', ' ')}</td><td>{who(r.producedBy)}</td><td>{r.asOf}</td><td className="small">{r.note}</td><td><code>{r.fingerprint}</code></td>
              <td>{r.asOf !== asOf ? <span className="muted small">different as-of date</span> : r.fingerprint === fp ? <Badge tone="ok">same figures</Badge> : <Badge tone="warn">differs</Badge>}</td></tr>)}</tbody></table></div>}
          <p className="muted small" style={{ marginBottom: 0 }}>Recording stores who produced the package, when, as of what date, and a fingerprint of the figures. It does not store the figures or a file. "Differs" means the books changed after it was produced, or you can see different entities than the person who produced it.</p>
        </Card>}
        {pkg && set.map(({ report, table: t }) => <Card key={report.id} title={`${report.name} — ${t.title}`} right={<CopyCsv toast={toast} header={t.columns.map((c) => c.label)} rows={csvRows(t)} />}><ReportView t={t} /></Card>)}
        <Card title="Set up a package" pad>
          <div className="form-grid"><Field label="Name"><input value={pf.name} onChange={(e) => setPf({ ...pf, name: e.target.value })} placeholder="Lender package" aria-label="Package name" /></Field>
            <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!packager || !pf.name.trim() || pf.ids.length === 0} title={packager ? '' : 'Accounting, controller or executive'} onClick={() => run('package.save', { name: pf.name, reportIds: pf.ids }, 'Package set up').then((x) => { if (x !== undefined) setPf({ name: '', ids: [] }); })}>Save package</button></div></div>
          <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>{reports.map((r) => <label key={r.id} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={pf.ids.includes(r.id)} onChange={() => setPf({ ...pf, ids: toggle(pf.ids, r.id) })} />{r.name}</label>)}</div>
          <p className="muted small" style={{ marginBottom: 0 }}>Reports appear in the order they are ticked. A package is printed from the print view with your browser's Print command; there is no PDF or Excel file and nothing is sent to anyone.</p>
        </Card></>}
      {print && (tab === 'reports' ? !!table : !!pkg) && <div className="print-sheet" role="dialog" aria-label="Print view">
        <div className="row print-hide" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setPrint(false)}>Close print view</button><span className="muted small">Use your browser’s Print command (Ctrl or ⌘ + P). Only this sheet prints.</span></div>
        {(tab === 'reports' ? [{ name: cur!.name, t: table! }] : set.map((x) => ({ name: x.report.name, t: x.table }))).map(({ name, t }) => <div key={name} style={{ marginBottom: 18 }}><h2 style={{ margin: '0 0 2px' }}>{name}</h2><ReportView t={t} /></div>)}
        <div className="small">Produced from Firmaccount as of {asOf} by {me.name}{tab === 'packages' ? `. Fingerprint ${fp}` : ''}. Fictional demonstration data. Not reviewed by a CPA.</div>
      </div>}
    </div>
  );
}
