// Cash forecast screens: monthly cost to complete, projected funding, and the interest reserve. All projections.
import { useState } from 'react';
import { defaultEnd, fundingForecast, inBalanceTest, monthlyCost, sourcesAndUses, thisPeriod, type SourcesUses, type SpreadView } from '../../domain/cashForecast';
import { nextPeriod } from '../../domain/interest';
import { fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const k = (v: number) => (v ? fmt(v, { cents: false }) : '');
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (p: string) => `${MONTH[Number(p.slice(5)) - 1]} ${p.slice(2, 4)}`;
const range = (a: string, b: string) => { const out: string[] = []; for (let p = a; p <= b && out.length < 120; p = nextPeriod(p)) out.push(p); return out; };
const Disclaimer = () => <p className="muted small" style={{ margin: 0 }}>These are planning projections, not lender calculations, and have not been reviewed by a CPA. A lender's own in-balance test may differ. Nothing on this page posts to the general ledger or changes the budget or commitments.</p>;

function SpreadForm({ projectId, view, now, onClose }: { projectId: ID; view: SpreadView; now: string; onClose: () => void }) {
  const { s, run } = useCtx(); const p = s.projects.find((x) => x.id === projectId)!;
  const startDefault = view.startPeriod < now ? now : view.startPeriod, endDefault = view.endPeriod < startDefault ? defaultEnd(p, now) : view.endPeriod;
  const [mode, setMode] = useState<'even' | 'manual'>(view.mode === 'manual' ? 'manual' : 'even'); const [start, setStart] = useState(startDefault); const [end, setEnd] = useState(endDefault);
  const [amt, setAmt] = useState<Record<string, string>>(Object.fromEntries([...view.months].filter(([m]) => m >= now).map(([m, a]) => [m, (a / 100).toFixed(2)])));
  const periods = start && end && end >= start ? range(start, end) : [], total = periods.reduce((a, m) => a + (parse(amt[m] ?? '') ?? 0), 0), diff = view.toComplete - total, ok = periods.length > 0 && (mode === 'even' || diff === 0);
  const fillRest = (m: string) => setAmt({ ...amt, [m]: (Math.max(0, (parse(amt[m] ?? '') ?? 0) + diff) / 100).toFixed(2) });
  return (
    <Modal wide title={`Spread ${view.costCode.code} ${view.costCode.name}`} onClose={onClose} foot={<><span className={ok ? '' : 'neg'} style={{ marginRight: 'auto' }}>{mode === 'even' ? `${fmt(view.toComplete)} spread evenly over ${periods.length} month${periods.length === 1 ? '' : 's'}` : <>Months {fmt(total)} of {fmt(view.toComplete)} {diff === 0 ? <Badge tone="ok">equal</Badge> : <Badge tone="bad">{diff > 0 ? 'short' : 'over'} by {fmt(Math.abs(diff))}</Badge>}</>}</span>
      {view.saved && <button className="btn" onClick={() => run('forecast.clearSpread', { projectId, costCodeId: view.costCode.id }, 'Returned to the default spread').then((r) => { if (r !== undefined) onClose(); })}>Return to default</button>}
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!ok} onClick={() => run('forecast.spread', { projectId, costCodeId: view.costCode.id, mode, startPeriod: start, endPeriod: end, ...(mode === 'manual' ? { months: periods.map((m) => ({ period: m, amount: parse(amt[m] ?? '') ?? 0 })) } : {}) }, 'Spread saved').then((r) => { if (r !== undefined) onClose(); })}>Save spread</button></>}>
      {view.stale && <div className="note warn"><strong>This spread is out of date.</strong> {view.staleReason}. Saving here re-spreads it on the current figure.</div>}
      <div className="form-grid">
        <Field label="How"><select value={mode} onChange={(e) => setMode(e.target.value as 'even')}><option value="even">Evenly between two months</option><option value="manual">Enter each month by hand</option></select></Field>
        <Field label="First month"><input type="month" value={start} min={now} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Last month"><input type="month" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      {mode === 'manual' && <div className="table-wrap"><table><thead><tr><th>Month</th><th className="num">Projected cost</th><th /></tr></thead><tbody>
        {periods.map((m) => <tr key={m}><td>{label(m)} <span className="muted small">{m}</span></td><td className="num"><input className="num" style={{ width: 150 }} value={amt[m] ?? ''} onChange={(e) => setAmt({ ...amt, [m]: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label={`Amount for ${m}`} /></td>
          <td>{diff !== 0 && <button className="btn sm" onClick={() => fillRest(m)}>Put the difference here</button>}</td></tr>)}
      </tbody></table></div>}
      <p className="muted small" style={{ margin: 0 }}>The months must add up to this cost code's cost to complete ({fmt(view.toComplete)}) exactly. If that figure changes later, this spread is flagged and left as you saved it until someone re-spreads it. Months before {now} cannot be used.</p>
    </Modal>
  );
}

const suCsv = (su: SourcesUses): (string | number)[][] => [
  ...su.uses.map((r) => ['Uses', r.code ?? '', r.label, r.toDate / 100, r.remaining / 100, r.total / 100]), ['Uses', '', 'Total uses', su.totals.uses.toDate / 100, su.totals.uses.remaining / 100, su.totals.uses.total / 100],
  ...su.sources.map((r) => ['Sources', '', r.label, r.toDate / 100, r.remaining / 100, r.total / 100]), ['Sources', '', 'Total sources', su.totals.sources.toDate / 100, su.totals.sources.remaining / 100, su.totals.sources.total / 100],
  ['Memo', '', 'Loan commitment not needed on this forecast', '', '', su.unusedCommitment / 100]];
function SuSheet({ su }: { su: SourcesUses }) {
  const c = (v: number) => <td className="num">{v ? fmt(v) : '—'}</td>;
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Uses</th><th className="num">To date<div className="small muted">ledger</div></th><th className="num">Remaining<div className="small muted">projection</div></th><th className="num">Total at completion<div className="small muted">projection</div></th></tr></thead>
      <tbody>{su.uses.map((r) => <tr key={r.label}><td>{r.code && <span className="mono">{r.code} </span>}{r.label}</td>{c(r.toDate)}{c(r.remaining)}{c(r.total)}</tr>)}
        <tr><td><strong>Total uses</strong></td><td className="num"><strong>{fmt(su.totals.uses.toDate)}</strong></td><td className="num"><strong>{fmt(su.totals.uses.remaining)}</strong></td><td className="num"><strong>{fmt(su.totals.uses.total)}</strong></td></tr>
        <tr><th>Sources</th><th /><th /><th /></tr>
        {su.sources.map((r) => <tr key={r.label}><td>{r.label}</td>{c(r.toDate)}{c(r.remaining)}{c(r.total)}</tr>)}
        <tr><td><strong>Total sources</strong></td><td className="num"><strong>{fmt(su.totals.sources.toDate)}</strong></td><td className="num"><strong>{fmt(su.totals.sources.remaining)}</strong></td><td className="num"><strong>{fmt(su.totals.sources.total)}</strong></td></tr>
        <tr><td className="muted">Memo: loan commitment not needed on this forecast</td><td /><td /><td className="num muted">{fmt(su.unusedCommitment)}</td></tr></tbody>
    </table></div>
  );
}

export function CashForecast() {
  const { s, scope, run, toast, params } = useCtx(); const can = useCan(); const now = thisPeriod();
  const projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [pid, setPid] = useState<ID>((params.project as ID) ?? projects[0]?.id ?? ''); const [tab, setTab] = useState<'cost' | 'funding' | 'reserve' | 'balance' | 'su'>((params.tab as 'cost') ?? 'cost'); const [print, setPrint] = useState(false);
  const [edit, setEdit] = useState<ID | null>(null); const [eq, setEq] = useState(''); const [share, setShare] = useState(''); const [hold, setHold] = useState(''); const [shift, setShift] = useState('');
  const project = projects.find((p) => p.id === pid) ?? projects[0];
  if (!project) return <div className="grid"><PageHead title="Cash Forecast" /><Card pad><p className="muted">No projects in this scope.</p></Card></div>;
  const shiftBps = Number.isFinite(Number(shift)) && shift.trim() !== '' ? Math.round(Number(shift) * 100) : 0;
  const mc = monthlyCost(s, project.id, now), f = fundingForecast(s, project.id, now, { rateShiftBps: shiftBps }), rows = mc.rows.filter((r) => r.toComplete !== 0 || r.incurredTotal !== 0), money = can('controller', 'executive');
  const ib = inBalanceTest(s, project.id, now), su = sourcesAndUses(s, project.id, now), tied = su.ties.every((x) => x.ok);
  const editing = edit ? mc.rows.find((r) => r.costCode.id === edit) : undefined, m = f.months, t = f.totals, res = f.reserve;
  return (
    <div className="grid">
      <PageHead title="Cash Forecast" sub={<>{project.name}. Cost still to come, placed in the months it is expected; how those months would be funded between equity and the loan; whether the interest reserve lasts; whether remaining sources cover remaining uses; and a sources and uses statement. Past months are actual cost from the ledger. Everything from {label(now)} on is a projection.</>}>
        <select value={project.id} onChange={(e) => setPid(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[['cost', `Monthly cost${mc.staleCount ? ` (${mc.staleCount} to re-spread)` : ''}`], ['funding', `Projected funding${t.gap + t.interestGap > 0 ? ' (shortfall)' : ''}`], ['reserve', `Interest reserve${res.runsOut ? ' (runs out)' : ''}`], ['balance', `In-balance test${ib.inBalance ? '' : ' (out of balance)'}`], ['su', 'Sources and uses']]} />
      {tab !== 'balance' && tab !== 'su' && f.notes.map((n) => <div key={n} className="note warn">{n}</div>)}
      {(tab === 'funding' || tab === 'reserve') && t.gap + t.interestGap > 0 && <div className="note warn"><strong>Projected shortfall of {fmt(t.gap + t.interestGap)}.</strong> On this projection, {fmt(t.gap)} of cost and {fmt(t.interestGap)} of interest are covered by neither the loan (under its funding rule and availability) nor the committed equity still to come. First month short: {label(m.find((x) => x.gap + x.interestGap > 0)!.period)}.</div>}

      {tab === 'cost' && <Card title="Cost by month" right={<CopyCsv toast={toast} header={['Cost code', 'Description', 'Spread', ...mc.pastPeriods.map((p) => `${p} actual`), ...mc.futurePeriods.map((p) => `${p} projected`), 'Cost to complete', 'Not yet spread']}
          rows={rows.map((r) => [r.costCode.code, r.costCode.name, r.mode, ...mc.pastPeriods.map((p) => (r.incurred.get(p) ?? 0) / 100), ...mc.futurePeriods.map((p) => (r.months.get(p) ?? 0) / 100), r.toComplete / 100, r.difference / 100])} />}>
        <div className="table-wrap"><table>
          <thead><tr><th>Cost code</th>{mc.pastPeriods.map((p) => <th key={p} className="num muted" title="Actual cost from the ledger">{label(p)}<div className="small">actual</div></th>)}{mc.futurePeriods.map((p) => <th key={p} className="num" title="Projection">{label(p)}<div className="small">projected</div></th>)}<th className="num">Cost to complete</th><th>Spread</th><th /></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.costCode.id}>
            <td className="nowrap"><span className="mono">{r.costCode.code}</span> {r.costCode.name}</td>
            {mc.pastPeriods.map((p) => <td key={p} className="num muted">{k(r.incurred.get(p) ?? 0)}</td>)}
            {mc.futurePeriods.map((p) => <td key={p} className="num">{k(r.months.get(p) ?? 0)}</td>)}
            <td className="num"><strong>{fmt(r.toComplete, { cents: false })}</strong></td>
            <td className="nowrap">{r.stale ? <Badge tone="bad">re-spread: {r.difference ? `${fmt(r.difference, { cents: false })} not placed` : 'months have passed'}</Badge> : r.mode === 'manual' ? <Badge tone="info">by hand</Badge> : r.mode === 'even' ? <Badge tone="info">even, chosen months</Badge> : <span className="muted small">default</span>}</td>
            <td>{r.toComplete > 0 && <button className="btn sm" disabled={!can('pm', 'controller', 'executive')} title={can('pm', 'controller', 'executive') ? '' : 'Project manager, controller or executive'} onClick={() => setEdit(r.costCode.id)}>{r.stale ? 'Re-spread' : 'Change'}</button>}</td>
          </tr>)}</tbody>
          <tfoot><tr><td>Total</td>{mc.pastPeriods.map((p) => <td key={p} className="num">{k(mc.incurredByMonth.get(p) ?? 0)}</td>)}{mc.futurePeriods.map((p) => <td key={p} className="num">{k(mc.forecastByMonth.get(p) ?? 0)}</td>)}<td className="num">{fmt(mc.toComplete, { cents: false })}</td><td colSpan={2}>{mc.unspread !== 0 ? <Badge tone="bad">{fmt(mc.unspread, { cents: false })} not placed in a month</Badge> : <Badge tone="ok">months equal cost to complete</Badge>}</td></tr></tfoot>
        </table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>“Default” spreads a cost code evenly from this month to target completion ({project.targetCompletion}) and always follows the current forecast. A spread someone has saved is kept exactly as saved; when its cost to complete changes it is flagged here rather than rescaled. Cost to complete includes forecast overrides, and the contingency still unspent. Financing Costs is shown here on its default spread for completeness; the funding and interest reserve tabs ignore that spread and project interest from the loan balance instead.</p>
      </Card>}

      {tab === 'funding' && <>
        <Card title="Funding assumptions" pad>
          <div className="form-grid">
            <Field label="Funding rule (projection only; it does not control real draws)">{f.loan ? <select value={f.rule} disabled={!money} title={money ? '' : 'Controller or executive'} onChange={(e) => (e.target.value === 'equity_first' ? run('loan.setFundingRule', { loanId: f.loan!.id, rule: 'equity_first' }, 'Funding rule saved') : setShare(share || '65'))}><option value="equity_first">Equity first, then the loan</option><option value="loan_share">The loan funds a fixed share of each month</option></select> : <span className="muted small">No construction loan on this project</span>}</Field>
            {f.loan && (f.rule === 'loan_share' || share) && <Field label={`Loan share, %${f.loanShareBps ? ` (now ${f.loanShareBps / 100}%)` : ''}`}><div className="row"><input value={share} onChange={(e) => setShare(e.target.value)} placeholder={String((f.loanShareBps ?? 6500) / 100)} inputMode="decimal" style={{ width: 80 }} aria-label="Loan share percent" />
              <button className="btn sm" disabled={!money || !(Number(share) > 0 && Number(share) <= 100)} onClick={() => run('loan.setFundingRule', { loanId: f.loan!.id, rule: 'loan_share', shareBps: Math.round(Number(share) * 100) }, 'Funding rule saved').then((r) => { if (r !== undefined) setShare(''); })}>Save share</button></div></Field>}
            <Field label={`Committed equity (now ${fmt(f.equity.committed)}${f.equity.assumed ? ', assumed' : ''})`}><div className="row"><input value={eq} onChange={(e) => setEq(e.target.value)} placeholder={(f.equity.committed / 100).toFixed(2)} inputMode="decimal" style={{ width: 150 }} aria-label="Committed equity" />
              <button className="btn sm" disabled={!money || parse(eq) === null} title={money ? '' : 'Controller or executive'} onClick={() => run('project.setCommittedEquity', { projectId: project.id, amount: parse(eq)! }, 'Committed equity saved').then((r) => { if (r !== undefined) setEq(''); })}>Save</button></div></Field>
          </div>
          <div className="form-grid" style={{ marginTop: 8 }}>
            <Field label="Payment lag (cost is paid this long after it is forecast)"><select value={f.paymentLagMonths} disabled={!can('pm', 'controller', 'executive')} title={can('pm', 'controller', 'executive') ? '' : 'Project manager, controller or executive'} onChange={(e) => run('project.setPaymentLag', { projectId: project.id, months: Number(e.target.value) }, 'Payment lag saved')} aria-label="Payment lag">{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? 'Same month' : `${n} month${n === 1 ? '' : 's'} later`}</option>)}</select></Field>
            {f.loan && <Field label={`Lender holdback (now ${fmt(f.loan.forecastHoldback ?? 0)}); left out of availability`}><div className="row"><input value={hold} onChange={(e) => setHold(e.target.value)} placeholder={((f.loan.forecastHoldback ?? 0) / 100).toFixed(2)} inputMode="decimal" style={{ width: 150 }} aria-label="Lender holdback" />
              <button className="btn sm" disabled={!money || parse(hold) === null} title={money ? '' : 'Controller or executive'} onClick={() => run('loan.setForecastHoldback', { loanId: f.loan!.id, amount: parse(hold)! }, 'Lender holdback saved').then((r) => { if (r !== undefined) setHold(''); })}>Save</button></div></Field>}
            {f.loan && <Field label="What-if: change the rate by (percentage points; not saved)"><input value={shift} onChange={(e) => setShift(e.target.value)} placeholder="0.00" inputMode="decimal" style={{ width: 90 }} aria-label="Rate change" /></Field>}
          </div>
          <dl className="kv" style={{ marginTop: 8 }}><dt>Equity committed</dt><dd className="num">{fmt(f.equity.committed)}</dd><dt>Equity contributed to date (project cost paid that loan draws did not fund)</dt><dd className="num">{fmt(f.equity.contributed)}</dd><dt>Equity still to come</dt><dd className="num">{fmt(f.equity.remaining)}</dd>
            <dt>Loan balance today (ledger)</dt><dd className="num">{fmt(f.openingBalance)}</dd><dt>Loan availability today</dt><dd className="num">{fmt(f.openingAvailability)}</dd></dl>
        </Card>
        <Card title="Projected funding by month" right={<CopyCsv toast={toast} header={['Month', 'Projected cost', 'Approved bills not yet paid', 'Retainage withheld', 'Retainage released', 'To be paid', 'From equity', 'From loan', 'Shortfall', 'Projected interest', 'Projected loan balance', 'Projected availability', 'Equity still to come']}
            rows={m.map((x) => [x.period, x.cost / 100, x.openingPayables / 100, x.retainageWithheld / 100, x.retainageReleased / 100, x.toFund / 100, x.equity / 100, x.loan / 100, x.gap / 100, x.interest / 100, x.loanBalance / 100, x.availability / 100, x.equityRemaining / 100])} />}>
          <div className="table-wrap"><table>
            <thead><tr><th>Month (projected)</th><th className="num">Cost</th><th className="num">Approved bills not yet paid</th><th className="num">Retainage withheld</th><th className="num">Retainage released</th><th className="num">To be paid</th><th className="num">From equity</th><th className="num">From loan</th><th className="num">Shortfall</th><th className="num">Interest added to loan</th><th className="num">Loan balance</th><th className="num">Availability left</th></tr></thead>
            <tbody>{m.map((x) => <tr key={x.period}><td>{label(x.period)}</td><td className="num">{k(x.cost)}</td><td className="num">{k(x.openingPayables)}</td><td className="num">{x.retainageWithheld ? k(-x.retainageWithheld) : ''}</td><td className="num">{k(x.retainageReleased)}</td><td className="num"><strong>{fmt(x.toFund, { cents: false })}</strong></td>
              <td className="num">{k(x.equity)}</td><td className="num">{k(x.loan)}</td><td className="num">{x.gap + x.interestGap > 0 ? <span className="neg">{fmt(x.gap + x.interestGap, { cents: false })}</span> : ''}</td><td className="num">{k(x.interestToLoan)}</td><td className="num">{fmt(x.loanBalance, { cents: false })}</td><td className="num">{fmt(x.availability, { cents: false })}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{k(t.cost)}</td><td className="num">{k(t.openingPayables)}</td><td className="num">{k(-t.retainageWithheld)}</td><td className="num">{k(t.retainageReleased)}</td><td className="num">{fmt(t.toFund, { cents: false })}</td><td className="num">{k(t.equity)}</td><td className="num">{k(t.loan)}</td><td className="num">{t.gap + t.interestGap > 0 ? fmt(t.gap + t.interestGap, { cents: false }) : fmt(0, { cents: false })}</td><td className="num">{k(t.interestToLoan)}</td><td /><td /></tr></tfoot>
          </table></div>
          <p className="muted small" style={{ padding: '0 14px 10px' }}>Each month, from equity + from loan + any shortfall = to be paid. The loan never goes past its availability; a shortfall is what neither remaining availability nor committed equity covers. Assumptions: cost is paid {f.paymentLagMonths === 0 ? 'in the month it is projected' : `${f.paymentLagMonths} month${f.paymentLagMonths === 1 ? '' : 's'} after the month it is projected, so the projection runs that much longer and the loan stays out longer`}; bills already approved are paid in the first month; retainage is withheld at each contract's rate and all retainage is released in the final month; financing cost codes are left out of “Cost” because interest is projected separately and added to the loan. Open potential change orders are not included.</p>
        </Card></>}

      {tab === 'reserve' && <>
        <div className="kpis">{([['Financing Costs budget remaining', fmt(res.remainingBudget, { cents: false })], ['Projected interest to completion', fmt(res.projectedInterest, { cents: false })], [res.surplus >= 0 ? 'Surplus at completion' : 'Shortfall at completion', fmt(Math.abs(res.surplus), { cents: false })], ['Reserve runs out', res.runsOut ? label(res.runsOut) : 'It lasts'], ['Rate used', f.loan ? `${(f.rateBps / 100).toFixed(2)}%${f.rateShiftBps ? ' (what-if)' : f.loan.floating ? ' floating' : ''}` : '—'], ['Interest for past months not yet posted', fmt(f.unpostedInterest, { cents: false })]] as const).map(([l, v]) =>
          <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{v}</div></div>)}</div>
        <Card pad><p style={{ margin: 0 }}>{!f.loan ? 'This project has no construction loan.' : res.runsOut ? <><Badge tone="bad">runs out</Badge> On this projection the interest reserve is used up in {label(res.runsOut)}, and interest to completion is {fmt(-res.surplus)} more than the Financing Costs budget has left.</> : <><Badge tone="ok">lasts</Badge> On this projection the interest reserve lasts to completion with {fmt(res.surplus)} to spare.</>}</p></Card>
        <Card title="Projected interest by month">
          <div className="table-wrap"><table>
            <thead><tr><th>Month (projected)</th><th className="num">Loan balance at start</th><th className="num">Loan funding in the month</th><th className="num">Interest</th><th className="num">Cumulative interest</th><th className="num">Reserve left after</th></tr></thead>
            <tbody>{m.map((x, i) => <tr key={x.period}><td>{label(x.period)}{i === 0 && f.unpostedInterest > 0 && <div className="muted small">includes {fmt(f.unpostedInterest)} for past months not yet posted</div>}</td><td className="num">{fmt(i === 0 ? f.openingBalance : m[i - 1].loanBalance, { cents: false })}</td><td className="num">{k(x.loan)}</td><td className="num">{fmt(x.interest)}</td><td className="num">{fmt(x.cumulativeInterest)}</td>
              <td className="num">{res.remainingBudget - x.cumulativeInterest < 0 ? <span className="neg">{fmt(res.remainingBudget - x.cumulativeInterest)}</span> : fmt(res.remainingBudget - x.cumulativeInterest)}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td /><td className="num">{k(t.loan)}</td><td className="num">{fmt(t.interest)}</td><td /><td className="num">{fmt(res.surplus)}</td></tr></tfoot>
          </table></div>
          <p className="muted small" style={{ padding: '0 14px 10px' }}>Interest uses the same day count as posted interest (actual days ÷ 360): a full month on the balance at the start of the month, plus half a month on that month's loan funding, at {f.rateShiftBps ? 'the what-if rate shown above' : 'the rate on file'}, held level to completion. Interest is assumed to be added to the loan. “Financing Costs budget remaining” is the budget on financing cost codes less what has been charged to them, which includes loan fees as well as interest.</p>
        </Card></>}

      {tab === 'balance' && <>
        {ib.notes.map((n) => <div key={n} className="note warn">{n}</div>)}
        <div className="kpis">{([['Remaining sources', fmt(ib.sources.total, { cents: false })], ['Remaining uses', fmt(ib.uses.total, { cents: false })], [ib.result >= 0 ? 'In balance by' : 'Out of balance by', fmt(Math.abs(ib.result), { cents: false })], [`With open potential change orders (${fmt(ib.uses.potential, { cents: false })})`, `${ib.resultWithPotential >= 0 ? 'In balance by ' : 'Out of balance by '}${fmt(Math.abs(ib.resultWithPotential), { cents: false })}`]] as const).map(([l, v]) =>
          <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{v}</div></div>)}</div>
        <Card pad><p style={{ margin: 0 }}>{ib.inBalance ? <><Badge tone="ok">in balance</Badge> On the current forecast, remaining sources cover remaining uses with {fmt(ib.result)} to spare.</> : <><Badge tone="bad">out of balance</Badge> On the current forecast, remaining uses are {fmt(-ib.result)} more than remaining sources. That much more equity (or less cost) would bring it back to zero.</>}{' '}
          {ib.uses.potential !== 0 && (ib.inBalanceWithPotential ? <>If every open potential change order came true, it would still be in balance by {fmt(ib.resultWithPotential)}.</> : <><Badge tone="bad">out of balance with potential change orders</Badge> If every open potential change order came true, it would be short by {fmt(-ib.resultWithPotential)}.</>)}</p></Card>
        <Card title="Remaining uses, line by line" right={<CopyCsv toast={toast} header={['Cost code', 'Description', 'Revised budget', 'Incurred to date', 'Incurred, not yet paid', 'Cost to complete', 'Remaining use', 'Open potential change orders', 'Remaining use with potential', 'Pending change orders', 'Budget less forecast']}
            rows={[...ib.lines.map((l) => [l.costCode.code, l.costCode.name, l.revisedBudget / 100, l.incurred / 100, l.unpaid / 100, l.costToComplete / 100, l.remainingUse / 100, l.potential / 100, (l.remainingUse + l.potential) / 100, l.pending / 100, l.lineVariance / 100]),
              ...(ib.interestBeyondBudget ? [['', 'Projected interest beyond the Financing Costs forecast', 0, 0, 0, ib.interestBeyondBudget / 100, ib.interestBeyondBudget / 100, 0, ib.interestBeyondBudget / 100, 0, -ib.interestBeyondBudget / 100]] : []),
              ['', 'Remaining uses', '', '', ib.uses.unpaid / 100, (ib.uses.costToComplete + ib.uses.interestBeyondBudget) / 100, ib.uses.total / 100, ib.uses.potential / 100, (ib.uses.total + ib.uses.potential) / 100, ib.uses.pending / 100, ''],
              ['', 'Loan commitment not yet funded', '', '', '', '', ib.sources.loanAvailability / 100, '', ib.sources.loanAvailability / 100, '', ''], ['', 'Committed equity not yet contributed', '', '', '', '', ib.sources.equityRemaining / 100, '', ib.sources.equityRemaining / 100, '', ''],
              ['', 'Sources less uses', '', '', '', '', ib.result / 100, '', ib.resultWithPotential / 100, '', '']]} />}>
          <div className="table-wrap"><table>
            <thead><tr><th>Cost code</th><th className="num">Revised budget</th><th className="num">Incurred to date<div className="small muted">ledger</div></th><th className="num">Incurred, not yet paid<div className="small muted">ledger</div></th><th className="num">Cost to complete<div className="small muted">projection</div></th><th className="num">Remaining use</th><th className="num">Open potential change orders</th><th className="num">Remaining use with potential</th><th className="num">Budget less forecast</th></tr></thead>
            <tbody>{ib.lines.map((l) => <tr key={l.costCode.id}><td className="nowrap"><span className="mono">{l.costCode.code}</span> {l.costCode.name}{l.note && <div className="muted small">{l.note}</div>}{l.pending !== 0 && <div className="muted small">{fmt(l.pending, { cents: false })} change order awaiting approval, not included</div>}</td>
              <td className="num">{k(l.revisedBudget)}</td><td className="num">{k(l.incurred)}</td><td className="num">{k(l.unpaid)}</td><td className="num">{k(l.costToComplete)}</td><td className="num"><strong>{fmt(l.remainingUse, { cents: false })}</strong></td><td className="num">{k(l.potential)}</td><td className="num">{fmt(l.remainingUse + l.potential, { cents: false })}</td>
              <td className="num">{l.lineVariance < 0 ? <span className="neg">{fmt(l.lineVariance, { cents: false })}</span> : k(l.lineVariance)}</td></tr>)}
              {ib.interestBeyondBudget > 0 && <tr><td>Projected interest beyond the Financing Costs forecast</td><td /><td /><td /><td className="num">{k(ib.interestBeyondBudget)}</td><td className="num"><strong>{fmt(ib.interestBeyondBudget, { cents: false })}</strong></td><td /><td className="num">{fmt(ib.interestBeyondBudget, { cents: false })}</td><td className="num"><span className="neg">{fmt(-ib.interestBeyondBudget, { cents: false })}</span></td></tr>}</tbody>
            <tfoot>
              <tr><td>Remaining uses</td><td /><td /><td className="num">{fmt(ib.uses.unpaid, { cents: false })}</td><td className="num">{fmt(ib.uses.costToComplete + ib.uses.interestBeyondBudget, { cents: false })}</td><td className="num">{fmt(ib.uses.total)}</td><td className="num">{fmt(ib.uses.potential, { cents: false })}</td><td className="num">{fmt(ib.uses.total + ib.uses.potential)}</td><td /></tr>
              <tr><td colSpan={5}>Loan commitment not yet funded{ib.loan ? '' : ' (no loan)'}</td><td className="num">{fmt(ib.sources.loanAvailability)}</td><td /><td className="num">{fmt(ib.sources.loanAvailability)}</td><td /></tr>
              <tr><td colSpan={5}>Committed equity not yet contributed{ib.sources.equityAssumed ? ' (commitment assumed)' : ''}</td><td className="num">{fmt(ib.sources.equityRemaining)}</td><td /><td className="num">{fmt(ib.sources.equityRemaining)}</td><td /></tr>
              <tr><td colSpan={5}>Remaining sources</td><td className="num">{fmt(ib.sources.total)}</td><td /><td className="num">{fmt(ib.sources.total)}</td><td /></tr>
              <tr><td colSpan={5}><strong>Sources less uses</strong> {ib.inBalance ? <Badge tone="ok">in balance</Badge> : <Badge tone="bad">out of balance</Badge>}</td><td className="num"><strong className={ib.result < 0 ? 'neg' : ''}>{fmt(ib.result)}</strong></td><td /><td className="num"><strong className={ib.resultWithPotential < 0 ? 'neg' : ''}>{fmt(ib.resultWithPotential)}</strong></td><td /></tr>
              {ib.uses.pending !== 0 && <tr><td colSpan={7}>Also counting {fmt(ib.uses.pending)} of change orders awaiting approval</td><td className="num"><span className={ib.resultWithPending < 0 ? 'neg' : ''}>{fmt(ib.resultWithPending)}</span></td><td /></tr>}
            </tfoot>
          </table></div>
          <p className="muted small" style={{ padding: '0 14px 10px' }}>Remaining use on a line = cost already incurred but not yet paid (approved bills and retainage held) + forecast cost to complete. Sources = loan commitment less the loan balance in the ledger, plus committed equity less equity contributed to date. Potential change orders are counted in full, whatever their likelihood. Financing Costs uses its forecast cost to complete; if the interest projection is higher, the difference is added as its own line. Funds already requested on a draw that has not funded are still counted as available, because the bills they pay are still in uses. This test does not look at timing; the Projected funding tab does.</p>
        </Card></>}

      {tab === 'su' && <>
        <Card title={`Sources and uses — ${project.name}`} right={<span className="row">{tied ? <Badge tone="ok">ties to the ledger</Badge> : <Badge tone="bad">does not tie</Badge>}
            <CopyCsv toast={toast} header={['Section', 'Code', 'Line', 'To date (ledger)', 'Remaining (projection)', 'Total at completion (projection)']} rows={suCsv(su)} /><button className="btn sm" onClick={() => setPrint(true)}>Print view</button></span>}>
          <SuSheet su={su} />
          <div style={{ padding: '0 14px 10px' }}>{su.ties.map((x) => <div key={x.label} className="small">{x.ok ? <Badge tone="ok">ties</Badge> : <Badge tone="bad">off by {fmt(x.statement - x.ledger)}</Badge>} {x.label}: {fmt(x.statement)}{x.ok ? '' : ` against ${fmt(x.ledger)}`}</div>)}
            <p className="muted small" style={{ marginBottom: 0 }}>“To date” comes from the ledger. “Remaining” and “Total at completion” are projections: remaining equity is taken at its commitment, the loan covers the rest up to its availability, and anything still uncovered is shown as a funding gap rather than hidden. Equity to date is project cost paid that loan draws did not fund. Open potential and pending change orders are not included; see the In-balance test tab.</p></div>
        </Card>
        {print && <div className="print-sheet" role="dialog" aria-label="Print view">
          <div className="row print-hide" style={{ marginBottom: 12 }}><button className="btn" onClick={() => setPrint(false)}>Close print view</button><span className="muted small">Use your browser’s Print command (Ctrl or ⌘ + P). Only this sheet prints.</span></div>
          <h2 style={{ margin: '0 0 2px' }}>Sources and uses — {project.name}</h2><div className="small" style={{ marginBottom: 8 }}>As of {su.asOf}. To date from the general ledger; remaining and total are projections.</div>
          <SuSheet su={su} />
          <p className="small" style={{ marginTop: 10 }}>Fictional demonstration data. A planning projection, not a lender calculation, and not reviewed by a CPA. A lender’s own in-balance test may differ.</p>
        </div>}</>}
      <Disclaimer />
      {editing && <SpreadForm projectId={project.id} view={editing} now={now} onClose={() => setEdit(null)} />}
    </div>
  );
}
