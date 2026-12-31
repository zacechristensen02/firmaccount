// Phase 4, part F: portfolio cash flow forecast. Twelve months by entity and in total, with planned items and minimum cash.
import { useState } from 'react';
import { fmt, toCents } from '../../domain/money';
import { entityCashForecast, portfolioCashForecast, type CashLine } from '../../domain/portfolioCash';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead } from '../components';
import { useCtx } from '../ctx';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const head = (p: string) => `${MON[Number(p.slice(5, 7)) - 1]} ${p.slice(2, 4)}`;
const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const $ = (n: number) => (n === 0 ? '' : n < 0 ? `(${fmt(-n, { cents: false })})` : fmt(n, { cents: false }));
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };

export function PortfolioCash() {
  const { s, scope, asOf, run, toast, params } = useCtx(); const can = useCan();
  const [view, setView] = useState<ID | 'all'>((params.entity as ID) ?? 'all'); const [pct, setPct] = useState('100');
  const [item, setItem] = useState({ date: '', direction: 'out', amount: '', description: '' }); const [min, setMin] = useState('');
  const collectionBps = Number.isFinite(Number(pct)) && pct.trim() !== '' ? Math.min(10000, Math.max(0, Math.round(Number(pct) * 100))) : 10000;
  const f = portfolioCashForecast(s, scope, asOf, { collectionBps }), one = view === 'all' ? undefined : f.entities.find((e) => e.entity.id === view) ?? undefined;
  const cur = one ?? { opening: f.opening, lines: f.lines, net: f.net, ending: f.ending }, floor = one ? one.minimum ?? 0 : 0;
  const shown = cur.lines.filter((l) => l.total !== 0), lowI = cur.ending.indexOf(Math.min(...cur.ending)), amount = parse(item.amount), minimum = parse(min);
  const row = (l: CashLine) => <tr key={l.key}><td style={{ whiteSpace: 'nowrap' }}>{l.label}</td>{l.months.map((x, i) => <td key={i} className="num">{$(x)}</td>)}<td className="num">{$(l.total)}</td></tr>;
  const items = one ? s.cashPlanItems.filter((i) => i.entityId === one.entity.id && i.status === 'active').sort((a, b) => a.date.localeCompare(b.date)) : [];
  const writer = can('accounting', 'controller', 'executive'), who = (u: ID) => s.users.find((x) => x.id === u)?.name ?? '';
  return (
    <div className="grid">
      <PageHead title="Cash Flow Forecasting" sub={`Expected unrestricted cash for the twelve months after ${asOf}, by entity and in total, from what is already on record. A projection: nothing here posts or pays.`}>
        <select value={view} onChange={(e) => setView(e.target.value)} aria-label="Forecast view"><option value="all">All entities in scope ({f.entities.length})</option>{f.entities.map((e) => <option key={e.entity.id} value={e.entity.id}>{e.entity.name}{e.short.length ? ' — short' : ''}</option>)}</select>
        <label className="row small" style={{ gap: 6 }}>Rent collected, % <input value={pct} onChange={(e) => setPct(e.target.value)} inputMode="decimal" style={{ width: 60 }} aria-label="Rent collected percent" /></label>
      </PageHead>
      {collectionBps < 10000 && <div className="note info">What-if: {collectionBps / 100}% of future lease billings collected. This is not saved and changes nothing else.</div>}
      {!one && f.shortEntities > 0 && <div className="note warn">{f.shortEntities} of {f.entities.length} entities end at least one month below their minimum cash (or below zero where no minimum is set). The total can look healthy while one entity is short: cash is not moved between entities in this forecast.</div>}
      {one && one.short.length > 0 && <div className="note warn">{one.entity.name} ends {one.short.length} of 12 months below {one.minimum !== undefined ? `its minimum of ${fmt(one.minimum, { cents: false })}` : 'zero'}, first in {head(one.short[0])}. Lowest: {$(one.lowest.amount)} at the end of {head(one.lowest.period)}.</div>}
      <div className="kpis">{([['Unrestricted cash today', fmt(cur.opening, { cents: false })], ['Lowest month-end', `${$(cur.ending[lowI]) || '$0'} (${head(f.periods[lowI])})`], ['In twelve months', $(cur.ending[11]) || '$0'], one ? ['Months below minimum', `${one.short.length} of 12`] : ['Entities short in some month', `${f.shortEntities} of ${f.entities.length}`]] as const).map(([k, x]) => <div className="kpi" key={k} style={{ cursor: 'default' }}><div className="label">{k}</div><div className="value" style={{ fontSize: 17 }}>{x}</div></div>)}</div>
      <Card title={one ? one.entity.name : 'All entities in scope, added together'} right={<CopyCsv toast={toast} header={['Line', ...f.periods, 'Total']} rows={[['Opening cash', cur.opening / 100, ...Array<string>(12).fill('')], ...shown.map((l) => [l.label, ...l.months.map((x) => x / 100), l.total / 100]), ['Net cash flow', ...cur.net.map((x) => x / 100), cur.net.reduce((a, x) => a + x, 0) / 100], ['Ending cash', ...cur.ending.map((x) => x / 100), '']]} />}>
        <div className="table-wrap"><table><thead><tr><th>{fmt(cur.opening, { cents: false })} to start</th>{f.periods.map((p) => <th key={p} className="num">{head(p)}</th>)}<th className="num">Total</th></tr></thead>
          <tbody>
            {shown.some((l) => l.inflow) && <tr className="section"><td colSpan={14}>Cash in</td></tr>}{shown.filter((l) => l.inflow).map(row)}
            {shown.some((l) => !l.inflow) && <tr className="section"><td colSpan={14}>Cash out</td></tr>}{shown.filter((l) => !l.inflow).map(row)}
            {shown.length === 0 && <tr><td colSpan={14} className="muted">Nothing on record points to cash moving in or out in the next twelve months.</td></tr>}
            <tr className="subtotal"><td>Net cash flow</td>{cur.net.map((x, i) => <td key={i} className="num">{$(x)}</td>)}<td className="num">{$(cur.net.reduce((a, x) => a + x, 0))}</td></tr>
            <tr className="subtotal"><td>Ending cash</td>{cur.ending.map((x, i) => <td key={i} className="num" style={x < floor ? { color: 'var(--neg)' } : undefined}>{$(x) || '$0'}</td>)}<td /></tr>
            {one && one.minimum !== undefined && <tr><td className="muted">Minimum to keep</td>{f.periods.map((p) => <td key={p} className="num muted">{fmt(one.minimum!, { cents: false })}</td>)}<td /></tr>}
          </tbody></table></div>
      </Card>
      {!one && <Card title="By entity"><div className="table-wrap"><table><thead><tr><th>Entity</th><th className="num">Cash today</th><th className="num">Lowest month-end</th><th>When</th><th className="num">Minimum</th><th className="num">Months below</th><th className="num">In twelve months</th><th /></tr></thead>
        <tbody>{f.entities.map((e) => <tr key={e.entity.id}><td>{e.entity.name}</td><td className="num">{fmt(e.opening, { cents: false })}</td><td className="num" style={e.short.length ? { color: 'var(--neg)' } : undefined}>{$(e.lowest.amount) || '$0'}</td><td>{head(e.lowest.period)}</td><td className="num">{e.minimum !== undefined ? fmt(e.minimum, { cents: false }) : <span className="muted small">none set</span>}</td><td className="num">{e.short.length ? <Badge tone="warn">{e.short.length}</Badge> : ''}</td><td className="num">{$(e.ending[11]) || '$0'}</td>
          <td><button className="btn sm" onClick={() => setView(e.entity.id)}>Open</button></td></tr>)}</tbody></table></div></Card>}
      {one && <Card title="Where these figures come from" pad><ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{one.basis.map((b) => <li key={b}>{b}</li>)}
        <li>Open receivables and non-project payables are placed in the month they fall due; anything already due is in the first month. Disputed invoices are left out.</li>
        <li>Loan payments come from the repayment schedule, including the balance due at maturity.</li></ul></Card>}
      {one && <Card title="Planned items and minimum cash" pad>
        {items.length > 0 && <div className="table-wrap" style={{ margin: '0 -14px 10px' }}><table><thead><tr><th>Date</th><th>Item</th><th className="num">Amount</th><th>Added by</th><th /></tr></thead><tbody>{items.map((i) => <tr key={i.id}><td>{i.date}{i.date <= asOf && <> <Badge tone="info">past, not in the forecast</Badge></>}</td><td>{i.description}</td><td className="num">{i.direction === 'in' ? fmt(i.amount) : `(${fmt(i.amount)})`}</td><td>{who(i.createdBy)}</td>
          <td><button className="btn sm" disabled={!writer} title={writer ? '' : 'Accounting, controller or executive'} onClick={() => run('cashPlan.removeItem', { itemId: i.id }, 'Planned item removed')}>Remove</button></td></tr>)}</tbody></table></div>}
        <div className="form-grid">
          <Field label="Date expected"><input type="date" value={item.date} min={asOf} onChange={(e) => setItem({ ...item, date: e.target.value })} aria-label="Planned date" /></Field>
          <Field label="Direction"><select value={item.direction} onChange={(e) => setItem({ ...item, direction: e.target.value })} aria-label="Planned direction"><option value="out">Payment (cash out)</option><option value="in">Receipt (cash in)</option></select></Field>
          <Field label="Amount"><input value={item.amount} onChange={(e) => setItem({ ...item, amount: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Planned amount" /></Field>
          <Field label="What it is"><input value={item.description} onChange={(e) => setItem({ ...item, description: e.target.value })} placeholder="Roof repair, refinance proceeds…" aria-label="Planned description" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!writer || !item.date || !amount || amount <= 0 || !item.description.trim()} title={writer ? '' : 'Accounting, controller or executive'} onClick={() => run('cashPlan.addItem', { entityId: one.entity.id, date: item.date, direction: item.direction, amount: amount!, description: item.description }, 'Planned item added to the forecast. Nothing is posted.').then((r) => { if (r !== undefined) setItem({ date: '', direction: 'out', amount: '', description: '' }); })}>Add to the forecast</button></div>
          <Field label={`Minimum cash to keep${one.minimum !== undefined ? ` (now ${fmt(one.minimum, { cents: false })})` : ' (none set)'}`}><input value={min} onChange={(e) => setMin(e.target.value)} placeholder="0.00" inputMode="decimal" aria-label="Minimum cash" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn" disabled={!can('controller', 'executive') || minimum === null || minimum < 0} title={can('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('cashPlan.setMinimum', { entityId: one.entity.id, minimum: minimum! }, 'Minimum cash saved').then((r) => { if (r !== undefined) setMin(''); })}>Set minimum</button></div>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>A planned item is something a person expects, such as a repair, a sale or a refinance. It appears only in this forecast: it is not a bill, an invoice or a commitment, and it is not edited, only removed and added again. The minimum is a line to measure against; it is not a loan covenant test.</p>
      </Card>}
      <p className="muted small" style={{ margin: 0 }}>What this leaves out: cash moving between entities (distributions from property entities to their owners, capital into project entities, intercompany settlements), tenant credits from a CAM reconciliation, income taxes, leasing costs and tenant improvements unless added as planned items, proposed but unapproved distributions, and restricted cash. Rent is assumed collected in the month it is billed and expenses paid in the month they are budgeted. Open receivables and payables between entities in these books are included on both sides. Run it as of a month-end: the forecast starts with the month after the as-of date. A planning projection, not a lender calculation, and not reviewed by a CPA. All figures are fictional.</p>
    </div>
  );
}
