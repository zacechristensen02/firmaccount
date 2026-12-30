import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apAging, openBalance } from '../../domain/ap';
import { arAging, invoiceOpen } from '../../domain/ar';
import { balances, incomeStatement, roleBalance } from '../../domain/ledger';
import { cashByEntity, kpis, loanBalance, monthlySeries, projectRollups, trailingQuarter, type Kpi } from '../../domain/metrics';
import { fmt, fmtCompact } from '../../domain/money';
import { Badge, Card, Modal, Money, PageHead, Table } from '../components';
import { useCtx } from '../ctx';

const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
const axis = { fontSize: 11, fill: 'var(--muted)' };
const money = (v: unknown) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
const tip = { contentStyle: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, color: 'var(--text)' }, formatter: money };

export function Dashboard() {
  const { s, scope, scopeLabel, asOf, go, setScopeKey } = useCtx();
  const [drill, setDrill] = useState<Kpi | null>(null);
  const data = useMemo(() => {
    const k = kpis(s, scope, asOf), series = monthlySeries(s, scope, asOf), q = trailingQuarter(asOf);
    const noiByMonth = series.map((p) => ({ ...p, noi: incomeStatement(s, scope, `${p.month}-01`, `${p.month}-31`).noi / 100 }));
    const rb = (r: Parameters<typeof roleBalance>[2]) => roleBalance(s, scope, r, { to: asOf, eliminate: true }) / 100;
    const alloc = [{ name: 'Cash', value: rb(['cash']) }, { name: 'Restricted cash', value: rb(['restricted_cash']) }, { name: 'Land', value: rb(['land']) },
      { name: 'Buildings (net)', value: rb(['building', 'accum_dep']) }, { name: 'Construction in progress', value: rb(['cip']) }, { name: 'Receivables', value: rb(['ar']) }].filter((x) => x.value > 0);
    const ar = arAging(s, scope, asOf), ap = apAging(s, scope, asOf);
    const aging = ar.map((b, i) => ({ bucket: b.label, Receivable: b.amount / 100, Payable: ap[i].amount / 100 }));
    const loans = s.loans.filter((l) => scope.includes(l.entityId));
    const years = [...new Set(loans.map((l) => l.maturity.slice(0, 4)))].sort();
    const maturity = years.map((y) => ({ year: y, Balance: loans.filter((l) => l.maturity.startsWith(y)).reduce((a, l) => a + loanBalance(s, l, asOf), 0) / 100 }));
    return { k, series: noiByMonth, q, alloc, aging, maturity, cash: cashByEntity(s, scope, asOf).map((c) => ({ ...c, Cash: c.cash / 100, Restricted: c.restricted / 100 })), rolls: projectRollups(s, scope, asOf) };
  }, [s, scope, asOf]);
  const val = (k: Kpi) => (k.format === 'money' ? fmtCompact(k.value) : k.format === 'pct' ? (k.value * 100).toFixed(1) + '%' : k.format === 'ratio' ? k.value.toFixed(2) + '×' : String(k.value));

  return (
    <div className="grid">
      <PageHead title="Executive Dashboard" sub={<>{scopeLabel}. Every figure is computed from the general ledger and sub-ledgers when this page renders. Click any tile or chart to see the records behind it.</>} />
      <div className="kpis">
        {data.k.map((k) => (
          <button key={k.key} className="kpi" onClick={() => setDrill(k)} title={k.note}>
            <div className="label"><span>{k.label}</span>{k.basis === 'estimate' ? <Badge tone="warn">estimate</Badge> : k.basis === 'book' ? <span className="faint">book</span> : <span className="faint">derived</span>}</div>
            <div className="value">{val(k)}</div>
          </button>
        ))}
      </div>
      <p className="note"><strong>Book vs. market:</strong> tiles marked <Badge tone="warn">estimate</Badge> use management estimates of market value that are never posted to the ledger. Everything else is accounting book value or derived from it.</p>

      <div className="grid g2">
        <Card title="Monthly cash flow" right={<span className="muted small">Cash in / out and ending balance, from cash-account postings</span>}>
          <div style={{ height: 250, padding: 8 }}><ResponsiveContainer><ComposedChart data={data.series} onClick={() => go('gl', { number: '1000' })}>
            <CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="month" tick={axis} /><YAxis tick={axis} tickFormatter={(v) => fmtCompact(v * 100)} width={56} />
            <Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="cashIn" name="Cash in" fill={COLORS[1]} /><Bar dataKey="cashOut" name="Cash out" fill={COLORS[3]} /><Line dataKey="endingCash" name="Ending cash" stroke={COLORS[0]} strokeWidth={2} dot={false} />
          </ComposedChart></ResponsiveContainer></div>
        </Card>
        <Card title="Revenue, expenses and NOI" right={<span className="muted small">Accrual basis, by month</span>}>
          <div style={{ height: 250, padding: 8 }}><ResponsiveContainer><ComposedChart data={data.series} onClick={() => go('statements')}>
            <CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="month" tick={axis} /><YAxis tick={axis} tickFormatter={(v) => fmtCompact(v * 100)} width={56} />
            <Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="revenue" name="Revenue" fill={COLORS[0]} /><Bar dataKey="expenses" name="Expenses" fill={COLORS[5]} /><Line dataKey="noi" name="NOI" stroke={COLORS[3]} strokeWidth={2} dot={false} />
          </ComposedChart></ResponsiveContainer></div>
        </Card>
        <Card title="Cash by entity" right={<span className="muted small">Click a bar to switch to that entity</span>}>
          <div style={{ height: 250, padding: 8 }}><ResponsiveContainer><BarChart data={data.cash} layout="vertical" margin={{ left: 40 }}>
            <CartesianGrid stroke="var(--border)" horizontal={false} /><XAxis type="number" tick={axis} tickFormatter={(v) => fmtCompact(v * 100)} /><YAxis type="category" dataKey="name" tick={axis} width={130} />
            <Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="Cash" stackId="a" fill={COLORS[0]} onClick={(d) => setScopeKey((d as unknown as { entityId: string }).entityId)} cursor="pointer" /><Bar dataKey="Restricted" stackId="a" fill={COLORS[3]} />
          </BarChart></ResponsiveContainer></div>
        </Card>
        <Card title="Asset allocation (book value)">
          <div style={{ height: 250, padding: 8 }}><ResponsiveContainer><PieChart>
            <Pie data={data.alloc} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={1} onClick={() => go('statements')}>{data.alloc.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}</Pie>
            <Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} layout="vertical" align="right" verticalAlign="middle" />
          </PieChart></ResponsiveContainer></div>
        </Card>
        <Card title="Development budget utilization" right={<button className="link" onClick={() => go('budgets')}>Open budgets</button>}>
          <Table rows={data.rolls} onRow={(r) => go('budgets', { project: r.projectId })} empty="No active projects in this scope." cols={[
            { header: 'Project', cell: (r) => r.name },
            { header: 'Incurred / budget', cell: (r) => <div><div className={`bar ${r.fac > r.budget ? 'over' : ''}`}><i style={{ width: `${Math.min(100, (r.actual / Math.max(1, r.budget)) * 100)}%` }} /></div><span className="small muted">{((r.actual / Math.max(1, r.budget)) * 100).toFixed(0)}% of {fmtCompact(r.budget)}</span></div> },
            { header: 'Forecast', num: true, cell: (r) => fmtCompact(r.fac) }, { header: 'Variance', num: true, cell: (r) => <Money v={r.variance} cents={false} color /> },
          ]} />
        </Card>
        <Card title="Receivable and payable aging">
          <div style={{ height: 220, padding: 8 }}><ResponsiveContainer><BarChart data={data.aging}>
            <CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="bucket" tick={axis} /><YAxis tick={axis} tickFormatter={(v) => fmtCompact(v * 100)} width={56} />
            <Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="Receivable" fill={COLORS[0]} onClick={() => go('ar', { tab: 'aging' })} cursor="pointer" /><Bar dataKey="Payable" fill={COLORS[3]} onClick={() => go('ap-inbox', { tab: 'aging' })} cursor="pointer" />
          </BarChart></ResponsiveContainer></div>
        </Card>
        <Card title="Debt maturity schedule" right={<button className="link" onClick={() => go('debt')}>Open debt</button>}>
          <div style={{ height: 220, padding: 8 }}>{data.maturity.length === 0 ? <p className="muted" style={{ padding: 8 }}>No loans in this scope.</p> : <ResponsiveContainer><BarChart data={data.maturity} onClick={() => go('debt')}>
            <CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="year" tick={axis} /><YAxis tick={axis} tickFormatter={(v) => fmtCompact(v * 100)} width={56} /><Tooltip {...tip} />
            <Bar dataKey="Balance" name="Principal maturing" fill={COLORS[4]} />
          </BarChart></ResponsiveContainer>}</div>
        </Card>
      </div>
      {drill && <Drill k={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}

function Drill({ k, onClose }: { k: Kpi; onClose: () => void }) {
  const { s, scope, asOf, go } = useCtx();
  const ent = (id: string) => s.entities.find((e) => e.id === id)?.name ?? id;
  const jump = (page: string, params?: Record<string, unknown>) => { onClose(); go(page, params); };
  let body;
  if (k.drill.kind === 'roles' || k.drill.kind === 'types') {
    const d = k.drill;
    const rows = scope.flatMap((id) => balances(s, [id], { to: asOf }).filter((r) => (d.kind === 'roles' ? r.role && d.roles.includes(r.role) : (d.types as string[]).includes(r.type)) && r.gross !== 0).map((r) => ({ id, ...r })));
    const gross = rows.reduce((a, r) => a + r.gross, 0);
    const elim = d.kind === 'types' && scope.length > 1 ? balances(s, scope, { to: asOf, eliminate: true }).filter((r) => (d.types as string[]).includes(r.type)).reduce((a, r) => a + r.elimination, 0) : 0;
    body = <>
      <Table rows={rows} onRow={(r) => jump('gl', { entityId: r.id, number: r.number })} cols={[{ header: 'Entity', cell: (r) => ent(r.id) }, { header: 'Account', cell: (r) => `${r.number} ${r.name}` }, { header: 'Balance', num: true, cell: (r) => <Money v={r.gross} />, foot: <Money v={gross} /> }]} />
      {elim !== 0 && <p className="note">Less intercompany and investment eliminations: <Money v={elim} />. Consolidated total: <strong><Money v={gross + elim} /></strong>{d.kind === 'types' && (d.types as string[]).includes('equity') ? ' (before earnings not yet closed to equity)' : ''}.</p>}
      <p className="muted small">Click a row to open the account's transactions in the general ledger.</p></>;
  } else if (k.drill.list === 'bills') {
    const rows = s.bills.filter((b) => scope.includes(b.entityId) && openBalance(b) > 0);
    body = <Table rows={rows} onRow={(b) => jump('ap-inbox', { bill: b.id })} cols={[{ header: 'Vendor', cell: (b) => s.vendors.find((v) => v.id === b.vendorId)?.name }, { header: 'Invoice', cell: (b) => b.invoiceNumber }, { header: 'Entity', cell: (b) => ent(b.entityId) }, { header: 'Due', cell: (b) => b.dueDate }, { header: 'Open', num: true, cell: (b) => <Money v={openBalance(b)} />, foot: <Money v={rows.reduce((a, b) => a + openBalance(b), 0)} /> }]} />;
  } else if (k.drill.list === 'invoices') {
    const rows = s.arInvoices.filter((i) => scope.includes(i.entityId) && invoiceOpen(i) > 0);
    body = <Table rows={rows} onRow={(i) => jump('ar', { invoice: i.id })} cols={[{ header: 'Customer', cell: (i) => s.customers.find((c) => c.id === i.customerId)?.name }, { header: 'Invoice', cell: (i) => i.number }, { header: 'Entity', cell: (i) => ent(i.entityId) }, { header: 'Due', cell: (i) => i.dueDate }, { header: 'Open', num: true, cell: (i) => <Money v={invoiceOpen(i)} />, foot: <Money v={rows.reduce((a, i) => a + invoiceOpen(i), 0)} /> }]} />;
  } else if (k.drill.list === 'loans') {
    const rows = s.loans.filter((l) => scope.includes(l.entityId));
    body = <Table rows={rows} onRow={(l) => jump('gl', { entityId: l.entityId, number: l.accountNumber })} cols={[{ header: 'Collateral', cell: (l) => l.collateral }, { header: 'Lender', cell: (l) => l.lender }, { header: 'Rate', cell: (l) => `${(l.rateBps / 100).toFixed(2)}% ${l.floating ? 'floating' : 'fixed'}` }, { header: 'Maturity', cell: (l) => l.maturity },
      { header: 'Commitment', num: true, cell: (l) => <Money v={l.commitment} cents={false} /> }, { header: 'Balance (ledger)', num: true, cell: (l) => <Money v={loanBalance(s, l, asOf)} /> }, { header: 'Undrawn', num: true, cell: (l) => (l.kind === 'construction' ? <Money v={l.commitment - loanBalance(s, l, asOf)} cents={false} /> : '—') }, { header: 'Annual debt service', num: true, cell: (l) => <Money v={l.monthlyDebtService * 12} cents={false} /> }]} />;
  } else if (k.drill.list === 'projects') {
    const rows = projectRollups(s, scope, asOf);
    body = <Table rows={rows} onRow={(r) => jump('budgets', { project: r.projectId })} cols={[{ header: 'Project', cell: (r) => r.name }, { header: 'Budget', num: true, cell: (r) => <Money v={r.budget} cents={false} /> }, { header: 'Incurred', num: true, cell: (r) => <Money v={r.actual} cents={false} /> }, { header: 'Remaining commitments', num: true, cell: (r) => <Money v={r.remainingCommitments} cents={false} /> },
      { header: 'Cost to complete', num: true, cell: (r) => <Money v={r.costToComplete} cents={false} /> }, { header: 'Loan undrawn', num: true, cell: (r) => <Money v={r.loanAvailable} cents={false} /> }]} />;
  } else if (k.drill.list === 'properties') {
    const rows = s.properties.filter((p) => scope.includes(p.entityId)).map((p) => ({ p, book: roleBalance(s, [p.entityId], ['land', 'building', 'accum_dep'], { to: asOf }) }));
    body = <><Table rows={rows} onRow={() => jump('portfolio')} cols={[{ header: 'Property', cell: (r) => r.p.name }, { header: 'Book value (ledger)', num: true, cell: (r) => <Money v={r.book} cents={false} /> }, { header: 'Est. market value', num: true, cell: (r) => <Money v={r.p.estMarketValue} cents={false} /> }, { header: 'Difference', num: true, cell: (r) => <Money v={r.p.estMarketValue - r.book} cents={false} color /> }, { header: 'Basis of estimate', cell: (r) => <span className="small muted">{r.p.valuationNote}</span> }]} />
      <p className="note warn">Estimated market values are management inputs, not ledger balances and not appraisals. Development projects are included at cost: {fmt(roleBalance(s, scope, ['cip'], { to: asOf }), { cents: false })}.</p></>;
  } else {
    const q = trailingQuarter(asOf);
    const rows = scope.map((id) => ({ id, is: incomeStatement(s, [id], q.from, q.to), ds: s.loans.filter((l) => l.entityId === id).reduce((a, l) => a + l.monthlyDebtService * 12, 0) })).filter((r) => r.is.noi !== 0 || r.ds !== 0);
    body = <><Table rows={rows} onRow={(r) => jump('statements', { entityId: r.id })} cols={[{ header: 'Entity', cell: (r) => ent(r.id) }, { header: `NOI ${q.from} – ${q.to}`, num: true, cell: (r) => <Money v={r.is.noi} /> }, { header: '× 4 annualized', num: true, cell: (r) => <Money v={r.is.noi * 4} cents={false} /> }, { header: 'Annual debt service', num: true, cell: (r) => <Money v={r.ds} cents={false} /> }, { header: 'After debt service', num: true, cell: (r) => <Money v={r.is.noi * 4 - r.ds} cents={false} color /> }]} />
      <p className="muted small">NOI = rental revenue and reimbursements less property operating expenses. Click a row for the income statement.</p></>;
  }
  return <Modal wide title={<>{k.label} <Badge tone={k.basis === 'estimate' ? 'warn' : undefined}>{k.basis}</Badge></>} onClose={onClose}><p className="muted" style={{ margin: 0 }}>{k.note}</p>{body}</Modal>;
}
