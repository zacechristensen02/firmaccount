// Phase 4, part E: operating budgets. Budget against actual, the budget itself, and budgeted recoveries against lease estimates.
import { useState } from 'react';
import { incomeStatement } from '../../domain/ledger';
import { fmt, toCents } from '../../domain/money';
import { approvedBudget, budgetTotal, budgetVsActual, draftBudget, recoveryCheck, type BvaRow, type BvaTotal } from '../../domain/opBudget';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parse = (v: string): number | null => { if (!v.trim()) return 0; try { const c = toCents(v); return c >= 0 ? c : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const Var = ({ v }: { v: number }) => <span style={v < 0 ? { color: 'var(--neg)' } : undefined}>{v === 0 ? '' : fmt(v, { cents: false })}</span>;
const NOTE = 'A budget is a plan. Saving or approving one posts nothing to the ledger, and actuals always come from the ledger. Follows common practice and has not been reviewed by a CPA. All figures are fictional.';

export function OperatingBudgets() {
  const { s, scope, asOf, params } = useCtx(); const entities = s.entities.filter((e) => scope.includes(e.id));
  const first = (params.entity as ID) ?? entities.find((e) => s.operatingBudgets.some((b) => b.entityId === e.id))?.id ?? entities[0]?.id ?? '';
  const [id, setId] = useState<ID>(first); const [tab, setTab] = useState<'bva' | 'budget' | 'recovery'>('bva'); const [year, setYear] = useState(Number(asOf.slice(0, 4)));
  const entity = entities.find((e) => e.id === id) ?? entities[0];
  if (!entity) return <div className="grid"><PageHead title="Operating Budgets" /><Card pad><p className="muted">No entity in this scope.</p></Card></div>;
  const years = [...new Set([Number(asOf.slice(0, 4)) - 1, Number(asOf.slice(0, 4)), Number(asOf.slice(0, 4)) + 1, ...s.operatingBudgets.filter((b) => b.entityId === entity.id).map((b) => b.year)])].sort();
  return (
    <div className="grid">
      <PageHead title="Operating Budgets" sub="A yearly budget for an entity by account and month, compared with the ledger. A plan only: nothing here posts.">
        <select value={entity.id} onChange={(e) => setId(e.target.value)} aria-label="Entity">{entities.map((e) => <option key={e.id} value={e.id}>{e.name}{s.operatingBudgets.some((b) => b.entityId === e.id && b.status !== 'discarded') ? '' : ' (no budget)'}</option>)}</select>
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Budget year">{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['bva', 'Budget vs actual'], ['budget', `Budget${draftBudget(s, entity.id, year) ? ' (draft waiting)' : ''}`], ['recovery', 'Recoveries and CAM estimates']]} />
      {tab === 'bva' && <BvaTab key={entity.id + year} entityId={entity.id} year={year} />}
      {tab === 'budget' && <BudgetTab key={entity.id + year} entityId={entity.id} year={year} />}
      {tab === 'recovery' && <RecoveryTab entityId={entity.id} year={year} />}
      <p className="muted small" style={{ margin: 0 }}>{NOTE}</p>
    </div>
  );
}

function BvaTab({ entityId, year }: { entityId: ID; year: number }) {
  const { s, run, toast, asOf } = useCtx(); const can = useCan();
  const [month, setMonth] = useState(year === Number(asOf.slice(0, 4)) ? Number(asOf.slice(5, 7)) : year < Number(asOf.slice(0, 4)) ? 12 : 1); const [notes, setNotes] = useState<Record<string, string>>({});
  const v = budgetVsActual(s, entityId, year, month), writer = can('accounting', 'controller', 'pm'), future = v.period > asOf.slice(0, 7);
  const cells = (t: BvaTotal | BvaRow) => <><td className="num">{fmt(t.monthBudget, { cents: false })}</td><td className="num">{fmt(t.monthActual, { cents: false })}</td><td className="num"><Var v={t.monthVariance} /></td><td className="num">{fmt(t.ytdBudget, { cents: false })}</td><td className="num">{fmt(t.ytdActual, { cents: false })}</td><td className="num"><Var v={t.ytdVariance} /></td><td className="num">{fmt(t.annualBudget, { cents: false })}</td><td className="num">{fmt(t.outlook, { cents: false })}</td></>;
  const line = (r: BvaRow) => { const key = r.account.number, text = notes[key] ?? r.note?.note ?? '';
    return <tr key={key}><td>{r.account.number} {r.account.name}{r.flagged && !future && <> <Badge tone={r.note ? 'info' : 'warn'}>{r.note ? 'over budget, explained' : 'over budget'}</Badge></>}</td>{cells(r)}
      <td style={{ minWidth: 250 }}>{(r.flagged && !future) || r.note ? <div className="row"><input value={text} onChange={(e) => setNotes({ ...notes, [key]: e.target.value })} placeholder="Why it is over" style={{ width: 170 }} aria-label={`Note for ${key}`} disabled={!writer} />
        <button className="btn sm" disabled={!writer || text.trim() === (r.note?.note ?? '') || (!r.note && !text.trim())} title={writer ? '' : 'Accounting, controller or project manager'} onClick={() => run('opBudget.note', { entityId, period: v.period, accountNumber: key, note: text }, text.trim() ? 'Note saved' : 'Note cleared').then((x) => { if (x !== undefined) setNotes({ ...notes, [key]: undefined as never }); })}>Save</button></div> : null}</td></tr>; };
  const sub = (label: string, t: BvaTotal) => <tr className="subtotal"><td>{label}</td>{cells(t)}<td /></tr>;
  const group = (g: BvaRow['group']) => v.rows.filter((r) => r.group === g);
  return <>
    {!v.budget && <div className="note warn">No approved {year} budget for this entity, so only actuals are shown. Prepare one on the Budget tab.</div>}
    {future && <div className="note">{MONTHS[month - 1]} {year} is after the as-of date of {asOf}, so there are no actuals to compare yet and nothing is marked over budget.</div>}
    <div className="kpis">{([['Net operating income, year to date', fmt(v.noi.ytdActual, { cents: false })], ['Budget, year to date', v.budget ? fmt(v.noi.ytdBudget, { cents: false }) : 'none'], ['Variance', v.budget ? fmt(v.noi.ytdVariance, { cents: false }) : ''], ['Full-year outlook', v.budget ? fmt(v.noi.outlook, { cents: false }) : ''], ['Accounts over budget', v.budget && !future ? `${v.flagged} (${v.explained} explained)` : '']] as const).map(([k, x]) => <div className="kpi" key={k} style={{ cursor: "default" }}><div className="label">{k}</div><div className="value" style={{ fontSize: 17 }}>{x}</div></div>)}</div>
    <Card title={`${MONTHS[month - 1]} ${year} and year to date${v.budget ? `, against budget version ${v.budget.version}` : ''}`} right={<><select value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m} {year}</option>)}</select>
      <CopyCsv toast={toast} header={['Account', 'Month budget', 'Month actual', 'Month variance', 'YTD budget', 'YTD actual', 'YTD variance', 'Annual budget', 'Outlook', 'Note']} rows={v.rows.map((r) => [`${r.account.number} ${r.account.name}`, r.monthBudget / 100, r.monthActual / 100, r.monthVariance / 100, r.ytdBudget / 100, r.ytdActual / 100, r.ytdVariance / 100, r.annualBudget / 100, r.outlook / 100, r.note?.note ?? ''])} /></>}>
      <div className="table-wrap"><table><thead><tr><th>Account</th><th className="num">{MONTHS[month - 1]} budget</th><th className="num">Actual</th><th className="num">Variance</th><th className="num">YTD budget</th><th className="num">YTD actual</th><th className="num">Variance</th><th className="num">Annual budget</th><th className="num">Outlook</th><th>Note</th></tr></thead>
        <tbody>{v.rows.length === 0 && <tr><td colSpan={10} className="muted">No budget and no revenue or expense in the ledger for {year}.</td></tr>}
          {group('revenue').map(line)}{group('revenue').length > 0 && sub('Revenue', v.revenue)}
          {group('opex').map(line)}{group('opex').length > 0 && sub('Operating expenses', v.opex)}
          {v.rows.length > 0 && sub('Net operating income', v.noi)}
          {group('other').map(line)}{group('other').length > 0 && sub('Net income', v.net)}</tbody></table></div>
      <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>Variance is favorable when positive: more revenue or less expense than budget. An account is marked over budget when it is unfavorable for the year to date by at least $1,000 and 5% of its budget. Outlook is actual to date plus the budget for the months left; it is arithmetic, not a forecast anyone has reviewed. Actuals include only entries posted so far, so a month whose depreciation or accruals have not been run will look favorable.</p>
    </Card></>;
}

function BudgetTab({ entityId, year }: { entityId: ID; year: number }) {
  const { s, me, run, asOf } = useCtx(); const can = useCan();
  const accounts = s.accounts.filter((a) => a.entityId === entityId && a.active && (a.type === 'revenue' || a.type === 'expense')).sort((a, b) => a.number.localeCompare(b.number));
  const draft = draftBudget(s, entityId, year), approved = approvedBudget(s, entityId, year), versions = s.operatingBudgets.filter((b) => b.entityId === entityId && b.year === year).slice().reverse();
  const load = (b = draft ?? approved) => Object.fromEntries(accounts.map((a) => [a.number, (b?.lines.find((l) => l.accountNumber === a.number)?.months ?? Array<number>(12).fill(0)).map((m) => (m ? (m / 100).toFixed(2) : ''))]));
  const [grid, setGrid] = useState<Record<string, string[]>>(load()); const [note, setNote] = useState(draft?.note ?? '');
  const writer = can('accounting', 'controller', 'pm'), who = (u?: ID) => s.users.find((x) => x.id === u)?.name ?? '';
  const parsed = accounts.map((a) => ({ a, months: grid[a.number].map(parse) })), bad = parsed.some((p) => p.months.some((m) => m === null)), lines = parsed.filter((p) => p.months.some((m) => m)).map((p) => ({ accountNumber: p.a.number, months: p.months as number[] }));
  const total = (type: string) => parsed.filter((p) => p.a.type === type).reduce((x, p) => x + p.months.reduce((y: number, m) => y + (m ?? 0), 0), 0);
  const set = (n: string, i: number, val: string) => setGrid({ ...grid, [n]: grid[n].map((x, k) => (k === i ? val : x)) });
  const fromActuals = () => { const y = Number(asOf.slice(0, 4)), last = Number(asOf.slice(5, 7)), by = new Map<string, number[]>();
    for (let m = 1; m <= last; m++) { const p = `${y}-${String(m).padStart(2, '0')}`, is = incomeStatement(s, [entityId], `${p}-01`, `${p}-31`); for (const r of [...is.revenue, ...is.expenses]) if (r.net) by.set(r.number, [...(by.get(r.number) ?? []), r.net]); }
    setGrid(Object.fromEntries(accounts.map((a) => { const xs = by.get(a.number) ?? [], avg = xs.length ? Math.max(0, Math.round(xs.reduce((p, x) => p + x, 0) / xs.length)) : 0; return [a.number, Array<string>(12).fill(avg ? (avg / 100).toFixed(2) : '')]; }))); };
  return <>
    <Card title={`${year} budget versions`}>
      <div className="table-wrap"><table><thead><tr><th>Version</th><th>Status</th><th className="num">Revenue</th><th className="num">Expenses</th><th>Prepared by</th><th>Approved by</th><th>Note</th><th /></tr></thead>
        <tbody>{versions.length === 0 && <tr><td colSpan={8} className="muted">No {year} budget for this entity yet. Enter one below.</td></tr>}
          {versions.map((b) => <tr key={b.id}><td>{b.version}</td><td><Badge tone={b.status === 'approved' ? 'ok' : b.status === 'draft' ? 'warn' : 'info'}>{b.status === 'draft' ? 'draft, awaiting approval' : b.status}</Badge></td><td className="num">{fmt(budgetTotal(b, s, 'revenue'), { cents: false })}</td><td className="num">{fmt(budgetTotal(b, s, 'expense'), { cents: false })}</td><td>{who(b.preparedBy)}</td><td>{who(b.approvedBy)}</td><td className="small">{b.note}</td>
            <td>{b.status === 'draft' && <div className="row"><button className="btn sm primary" disabled={!can('controller', 'executive') || b.preparedBy === me.id} title={!can('controller', 'executive') ? 'Controller or executive' : b.preparedBy === me.id ? 'The person who prepared it cannot approve it' : ''} onClick={() => run('opBudget.approve', { budgetId: b.id }, `${year} budget approved${approved ? `; version ${approved.version} is kept as superseded` : ''}. Nothing is posted.`)}>Approve</button>
              <button className="btn sm" disabled={!writer} onClick={() => run('opBudget.discard', { budgetId: b.id }, 'Draft discarded')}>Discard</button></div>}</td></tr>)}</tbody></table></div>
    </Card>
    <Card title={draft ? `Edit the draft (version ${draft.version})` : approved ? `Prepare a revision of version ${approved.version}` : `Prepare the ${year} budget`} right={<div className="row"><button className="btn sm" disabled={!writer} onClick={fromActuals}>Fill with the average month of {asOf.slice(0, 4)} actuals</button><button className="btn sm" onClick={() => { setGrid(load()); setNote(draft?.note ?? ''); }}>Reset</button></div>}>
      <div className="table-wrap"><table><thead><tr><th>Account</th>{MONTHS.map((m) => <th key={m} className="num">{m}</th>)}<th className="num">Year</th><th /></tr></thead>
        <tbody>{parsed.map(({ a, months }) => <tr key={a.number}><td style={{ whiteSpace: 'nowrap' }}>{a.number} {a.name}</td>
          {months.map((m, i) => <td key={i} style={{ padding: '3px 2px' }}><input value={grid[a.number][i]} onChange={(e) => set(a.number, i, e.target.value)} inputMode="decimal" disabled={!writer} aria-label={`${a.number} ${MONTHS[i]}`} style={{ width: 78, textAlign: 'right', ...(m === null ? { borderColor: 'var(--neg)' } : {}) }} /></td>)}
          <td className="num">{fmt(months.reduce((x: number, m) => x + (m ?? 0), 0), { cents: false })}</td>
          <td><button className="btn sm" disabled={!writer} title="Copy January to every month" aria-label={`Copy January across for ${a.number}`} onClick={() => setGrid({ ...grid, [a.number]: Array<string>(12).fill(grid[a.number][0]) })}>Jan →</button></td></tr>)}</tbody></table></div>
      <div className="row" style={{ padding: '10px 14px', flexWrap: 'wrap' }}>
        <span className="small">Revenue {fmt(total('revenue'), { cents: false })} · Expenses {fmt(total('expense'), { cents: false })} · Net {fmt(total('revenue') - total('expense'), { cents: false })}</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" style={{ width: 240 }} aria-label="Budget note" disabled={!writer} />
        <button className="btn primary" disabled={!writer || bad || lines.length === 0} title={!writer ? 'Accounting, controller or project manager' : bad ? 'One of the amounts is not a number of zero or more' : ''} onClick={() => run('opBudget.save', { entityId, year, lines, ...(note.trim() ? { note } : {}) }, draft ? 'Draft budget saved' : 'Draft budget saved. It needs approval before it is used.')}>{draft ? 'Save the draft' : 'Save as a draft'}</button>
      </div>
      <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>One draft per year at a time. An approved budget is never edited: a new draft is prepared and, once approved by a controller or executive who did not prepare it, replaces it; the earlier version is kept. Budget vs actual uses only the approved version. Amounts are entered by a person; the fill button copies the average of months that have activity and nothing more.</p>
    </Card></>;
}

function RecoveryTab({ entityId, year }: { entityId: ID; year: number }) {
  const { s, toast, go } = useCtx(); const c = recoveryCheck(s, entityId, year);
  if (!c.budget) return <Card pad><p className="muted" style={{ margin: 0 }}>No {year} budget for this entity yet, so there is nothing to compare with the estimates in its leases.</p></Card>;
  return <Card title={<>Budgeted recoverable expenses against lease estimates, {year} {c.budget.status === 'draft' ? <Badge tone="warn">from the draft budget</Badge> : <Badge tone="ok">from the approved budget</Badge>}</>} right={<CopyCsv toast={toast} header={['Tenant', 'Suite', 'Share %', 'Share of budget per month', 'Estimate in lease', 'Short (over)']} rows={c.rows.map((r) => [r.tenant, r.lease.suite, r.proRataBps / 100, r.implied / 100, r.estimate / 100, r.shortfall / 100])} />}>
    <div style={{ padding: '10px 14px 0' }} className="small">Recoverable expenses in the budget (accounts {c.accounts.join(', ') || 'none'}): {fmt(c.annual)} over {c.months} budgeted month{c.months === 1 ? '' : 's'}, {fmt(c.monthly)} a month.</div>
    <div className="table-wrap"><table><thead><tr><th>Tenant</th><th>Suite</th><th className="num">Share</th><th className="num">Share of budget, per month</th><th className="num">Estimate in the lease</th><th className="num">Short (over)</th></tr></thead>
      <tbody>{c.rows.length === 0 && <tr><td colSpan={6} className="muted">No NNN leases in force for this entity in {year}.</td></tr>}
        {c.rows.map((r) => <tr key={r.lease.id}><td>{r.tenant}</td><td>{r.lease.suite}</td><td className="num">{r.proRataBps / 100}%</td><td className="num">{fmt(r.implied)}</td><td className="num">{fmt(r.estimate)}</td><td className="num">{r.shortfall > 0 ? <Badge tone="warn">{fmt(r.shortfall)} short</Badge> : r.shortfall < 0 ? `(${fmt(-r.shortfall)})` : ''}</td></tr>)}
        {c.rows.length > 0 && <tr className="subtotal"><td colSpan={3}>Total</td><td className="num">{fmt(c.implied)}</td><td className="num">{fmt(c.estimates)}</td><td className="num">{c.shortfall >= 0 ? fmt(c.shortfall) : `(${fmt(-c.shortfall)})`}</td></tr>}</tbody></table></div>
    <p className="muted small" style={{ padding: '0 14px 10px', margin: 0 }}>A comparison only. An estimate is a term of the lease and is not changed from here; whether and when it can be changed is set by the lease. A shortfall here is what the year-end <button className="link" onClick={() => go('cam')}>CAM reconciliation</button> would bill if expenses came in on budget. Uses the same expense accounts and shares as the reconciliation, averaged over the months that have a budget, whatever the lease dates.</p>
  </Card>;
}
