import { useState } from 'react';
import { addDays, daysBetween } from '../../domain/core';
import { cashBasisIncome } from '../../domain/cashBasis';
import { cashFlow, type CashFlowLine } from '../../domain/cashflow';
import { balanceSheet, incomeStatement, trialBalance, type BalanceRow } from '../../domain/ledger';
import { controlChecks } from '../../domain/metrics';
import { fmt } from '../../domain/money';
import { Badge, Card, CopyCsv, Field, Money, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

export function Statements({ consolidated }: { consolidated?: boolean }) {
  const { s, scope, scopeLabel, asOf, go, toast, params } = useCtx();
  const [tab, setTab] = useState<'bs' | 'is' | 'cf' | 'cb' | 'tb'>('bs');
  const [from, setFrom] = useState('2026-07-01'); const [to, setTo] = useState(asOf);
  const [elim, setElim] = useState(true); const [compare, setCompare] = useState(false);
  const ids = params.entityId && scope.includes(params.entityId as string) ? [params.entityId as string] : scope;
  const multi = ids.length > 1;
  const open = (number: string) => go('gl', { number, entityId: ids.length === 1 ? ids[0] : undefined });
  const bs = balanceSheet(s, ids, to, elim), is = incomeStatement(s, ids, from, to), tb = trialBalance(s, ids, to), cf = cashFlow(s, ids, from || undefined, to);
  const cfSection = (title: string, lines: CashFlowLine[], total: number) => (<>
    <tr className="section"><td colSpan={2}>{title}</td></tr>
    {lines.map((l) => <tr key={l.label}><td>{l.label}{l.note && <div className="muted small">{l.note}</div>}</td><td className="num"><Money v={l.amount} /></td></tr>)}
    <tr className="subtotal"><td>Net cash from {title.toLowerCase()}</td><td className="num"><Money v={total} /></td></tr></>);
  const len = daysBetween(from, to), pTo = addDays(from, -1), pFrom = addDays(pTo, -len);
  const prior = compare ? incomeStatement(s, ids, pFrom, pTo) : null;
  const priorOf = (rows: BalanceRow[] | undefined, n: string) => rows?.find((r) => r.number === n)?.net ?? 0;
  const showElim = multi && elim && (consolidated || bs.assets.concat(bs.liabilities, bs.equity).some((r) => r.elimination !== 0));
  const bsSection = (title: string, rows: BalanceRow[], total: number, extra?: [string, number]) => (<>
    <tr className="section"><td colSpan={showElim ? 4 : 2}>{title}</td></tr>
    {rows.map((r) => <tr key={r.number} className="click" onClick={() => open(r.number)}><td>{r.number} {r.name}</td>{showElim && <><td className="num"><Money v={r.gross} /></td><td className="num">{r.elimination ? <Money v={r.elimination} /> : ''}</td></>}<td className="num"><Money v={r.net} /></td></tr>)}
    {extra && <tr><td>{extra[0]}</td>{showElim && <><td className="num"><Money v={extra[1]} /></td><td /></>}<td className="num"><Money v={extra[1]} /></td></tr>}
    <tr className="subtotal"><td>Total {title.toLowerCase()}</td>{showElim && <><td /><td /></>}<td className="num"><Money v={total} /></td></tr></>);
  const isSection = (title: string, rows: BalanceRow[], total: number, pRows?: BalanceRow[], pTotal?: number) => (<>
    <tr className="section"><td colSpan={prior ? 4 : 2}>{title}</td></tr>
    {rows.map((r) => <tr key={r.number} className="click" onClick={() => open(r.number)}><td>{r.number} {r.name}</td><td className="num"><Money v={r.net} /></td>{prior && <><td className="num"><Money v={priorOf(pRows, r.number)} /></td><td className="num"><Money v={r.net - priorOf(pRows, r.number)} color /></td></>}</tr>)}
    <tr className="subtotal"><td>Total {title.toLowerCase()}</td><td className="num"><Money v={total} /></td>{prior && <><td className="num"><Money v={pTotal ?? 0} /></td><td className="num"><Money v={total - (pTotal ?? 0)} color /></td></>}</tr></>);
  const cb = cashBasisIncome(s, ids, from || undefined, to);
  const csv = tab === 'cb' ? { h: ['Account', 'Name', 'Type', 'Cash basis', 'Accrual basis', 'Difference'], r: [...cb.rows.map((r) => [r.number, r.name, r.type, r.cash / 100, r.accrual / 100, (r.accrual - r.cash) / 100] as (string | number)[]), ['', 'Customer cash not yet applied to an invoice', 'revenue', cb.unappliedReceipts / 100, 0, -cb.unappliedReceipts / 100], ['', 'Net income', '', cb.netIncome / 100, cb.accrualNetIncome / 100, cb.difference / 100]] }
    : tab === 'bs' ? { h: ['Account', 'Name', 'Type', 'Balance'], r: [...bs.assets, ...bs.liabilities, ...bs.equity].map((r) => [r.number, r.name, r.type, r.net / 100] as (string | number)[]) }
    : tab === 'cf' ? { h: ['Section', 'Line', 'Amount'], r: [...cf.operating.map((l) => ['Operating', l.label, l.amount / 100]), ...cf.investing.map((l) => ['Investing', l.label, l.amount / 100]), ...cf.financing.map((l) => ['Financing', l.label, l.amount / 100]), ['', 'Net change in cash', cf.netChange / 100], ['', 'Beginning cash', cf.beginningCash / 100], ['', 'Ending cash', cf.endingCash / 100]] as (string | number)[][] }
    : tab === 'is' ? { h: ['Account', 'Name', 'Type', 'Amount'], r: [...is.revenue, ...is.expenses].map((r) => [r.number, r.name, r.type, r.net / 100] as (string | number)[]) }
    : { h: ['Account', 'Name', 'Debit', 'Credit'], r: tb.rows.map((r) => [r.number, r.name, r.debit / 100, r.credit / 100] as (string | number)[]) };
  return (
    <div className="grid">
      <PageHead title={consolidated ? 'Consolidated Reporting' : 'Financial Statements'} sub={<>{ids.length === 1 ? s.entities.find((e) => e.id === ids[0])?.name : scopeLabel}. Built from posted journal lines each time the page renders. Click any account to see its transactions.</>}>
        <CopyCsv toast={toast} header={csv.h} rows={csv.r} />
      </PageHead>
      <div className="card pad form-grid">
        <Field label="From (income statement and cash flows)"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To / as of"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <label className="row"><input type="checkbox" checked={elim} disabled={!multi} onChange={(e) => setElim(e.target.checked)} /> Eliminate intercompany and investments {!multi && <span className="muted small">(single entity)</span>}</label>
        <label className="row"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compare with prior period</label>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['bs', 'Balance sheet'], ['is', 'Income statement'], ['cf', 'Cash flows'], ['cb', 'Cash basis'], ['tb', 'Trial balance']]} />
      {tab === 'bs' && <Card title={`Balance sheet as of ${to}`} right={bs.difference === 0 ? <Badge tone="ok">Assets = Liabilities + Equity</Badge> : <Badge tone="bad">Out of balance by {fmt(bs.difference)}</Badge>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th>{showElim && <><th className="num">Combined</th><th className="num">Eliminations</th></>}<th className="num">{showElim ? 'Consolidated' : 'Balance'}</th></tr></thead><tbody>
          {bsSection('Assets', bs.assets, bs.totalAssets)}{bsSection('Liabilities', bs.liabilities, bs.totalLiabilities)}{bsSection('Equity', bs.equity, bs.totalEquity, ['Earnings not yet closed to retained earnings', bs.unclosedEarnings])}
          <tr className="subtotal"><td>Total liabilities and equity</td>{showElim && <><td /><td /></>}<td className="num"><Money v={bs.totalLiabilities + bs.totalEquity} /></td></tr>
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Book values only. Earnings appear as one line until the year is closed on Month-End Close, which moves them to Retained Earnings (3200). {multi && elim && 'Eliminated: intercompany advances (1300/2300), investments in subsidiaries (1800) against subsidiary capital (3000/3100). Noncontrolling interests are not presented separately.'}</p>
      </Card>}
      {tab === 'is' && <Card title={`Income statement ${from} to ${to}`} right={<span className="muted small">NOI {fmt(is.noi)}</span>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th><th className="num">{from} – {to}</th>{prior && <><th className="num">{pFrom} – {pTo}</th><th className="num">Change</th></>}</tr></thead><tbody>
          {isSection('Revenue', is.revenue, is.totalRevenue, prior?.revenue, prior?.totalRevenue)}{isSection('Expenses', is.expenses, is.totalExpenses, prior?.expenses, prior?.totalExpenses)}
          <tr className="subtotal"><td>Net operating income (rental revenue − property operating expenses)</td><td className="num"><Money v={is.noi} /></td>{prior && <><td className="num"><Money v={prior.noi} /></td><td className="num"><Money v={is.noi - prior.noi} color /></td></>}</tr>
          <tr className="subtotal"><td>Net income</td><td className="num"><Money v={is.netIncome} /></td>{prior && <><td className="num"><Money v={prior.netIncome} /></td><td className="num"><Money v={is.netIncome - prior.netIncome} color /></td></>}</tr>
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Accrual basis. Intercompany revenue and expense eliminations are not needed for the demo data (none exist) and are not yet implemented. A year that has been closed still shows its revenue and expenses here.</p>
      </Card>}
      {tab === 'cb' && <Card title={`Income statement, cash basis (derived) ${from || 'from the first entry'} to ${to}`} right={cb.ties.every((x) => x.ok) ? <Badge tone="ok">Reconciles to the accrual statement</Badge> : <Badge tone="bad">Does not reconcile</Badge>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th><th className="num">Cash basis</th><th className="num">Accrual basis</th><th className="num">Difference</th></tr></thead><tbody>
          {(['revenue', 'expense'] as const).map((ty) => { const rs = cb.rows.filter((r) => r.type === ty), tc = ty === 'revenue' ? cb.totalRevenue : cb.totalExpenses, ta = rs.reduce((a, r) => a + r.accrual, 0);
            return [<tr key={ty} className="section"><td colSpan={4}>{ty === 'revenue' ? 'Revenue collected' : 'Expenses paid'}</td></tr>,
              ...rs.map((r) => <tr key={r.number}><td>{r.number} {r.name}</td><td className="num"><Money v={r.cash} /></td><td className="num"><Money v={r.accrual} /></td><td className="num"><Money v={r.accrual - r.cash} /></td></tr>),
              ty === 'revenue' && cb.unappliedReceipts !== 0 ? <tr key="un"><td>Customer cash not yet applied to an invoice</td><td className="num"><Money v={cb.unappliedReceipts} /></td><td className="num"><Money v={0} /></td><td className="num"><Money v={-cb.unappliedReceipts} /></td></tr> : null,
              <tr key={ty + 't'} className="subtotal"><td>Total {ty === 'revenue' ? 'revenue' : 'expenses'}</td><td className="num"><Money v={tc} /></td><td className="num"><Money v={ta} /></td><td className="num"><Money v={ta - tc} /></td></tr>]; })}
          <tr className="subtotal"><td>Net income</td><td className="num"><Money v={cb.netIncome} /></td><td className="num"><Money v={cb.accrualNetIncome} /></td><td className="num"><Money v={cb.difference} /></td></tr>
          <tr className="section"><td colSpan={4}>Why the two differ</td></tr>
          {cb.bridge.map((x) => <tr key={x.label}><td>{x.label}</td><td className="num"><Money v={x.cash} /></td><td className="num"><Money v={x.accrual} /></td><td className="num"><Money v={x.accrual - x.cash} /></td></tr>)}
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Worked out from the accrual records, not kept as a second set of books: an expense counts when its bill is paid (each payment spread over the bill's lines), revenue when the invoice is collected, and any other entry counts only if it moved cash. Depreciation, accruals and allocations between entities do not appear. Capital cost (construction in progress, land, buildings) is not income or expense on either basis. Cost moved to another entity counts for neither entity here until it is settled. A management report: not a tax return and not reviewed by a CPA.</p>
      </Card>}
      {tab === 'cf' && <Card title={`Statement of cash flows ${from || 'from the first entry'} to ${to}`} right={cf.check === 0 ? <Badge tone="ok">Reconciles to cash</Badge> : <Badge tone="bad">Off by {fmt(cf.check)}</Badge>}>
        <div className="table-wrap"><table><thead><tr><th>Indirect method{multi ? ', consolidated' : ''}</th><th className="num">Amount</th></tr></thead><tbody>
          {cfSection('Operating activities', cf.operating, cf.totalOperating)}{cfSection('Investing activities', cf.investing, cf.totalInvesting)}{cfSection('Financing activities', cf.financing, cf.totalFinancing)}
          <tr className="subtotal"><td>Net change in cash</td><td className="num"><Money v={cf.netChange} /></td></tr>
          <tr><td>Cash and restricted cash, beginning{from ? ` (${addDays(from, -1)})` : ''}</td><td className="num"><Money v={cf.beginningCash} /></td></tr>
          <tr className="subtotal"><td>Cash and restricted cash, ending ({to})</td><td className="num"><Money v={cf.endingCash} /></td></tr>
          <tr><td>Check: beginning + net change − ending (must be zero)</td><td className="num">{cf.check === 0 ? <Badge tone="ok">{fmt(0)}</Badge> : <Badge tone="bad">{fmt(cf.check)}</Badge>}</td></tr>
          {cf.nonCash.length > 0 && <><tr className="section"><td colSpan={2}>Non-cash items (for information; not in the totals above)</td></tr>
            {cf.nonCash.map((l) => <tr key={l.label}><td>{l.label}</td><td className="num"><Money v={l.amount} /></td></tr>)}</>}
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Derived from posted journal lines. Cash includes restricted cash. Ending cash is read from the ledger, not calculated from the sections, so the check line is a real test. {multi ? 'Intercompany advances and investments are eliminated. ' : ''}Construction cost appears under investing when paid; the unpaid part is listed as a non-cash item. Interest paid is included in operating or investing and is not shown separately. General accounting practice; not reviewed by a CPA.</p>
      </Card>}
      {tab === 'tb' && <Card title={`Trial balance as of ${to}`} right={tb.balanced ? <Badge tone="ok">Debits = credits</Badge> : <Badge tone="bad">Out of balance</Badge>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th><th>Type</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead><tbody>
          {tb.rows.filter((r) => r.debit || r.credit).map((r) => <tr key={r.number} className="click" onClick={() => open(r.number)}><td>{r.number} {r.name}</td><td className="muted">{r.type}</td><td className="num">{r.debit ? fmt(r.debit) : ''}</td><td className="num">{r.credit ? fmt(r.credit) : ''}</td></tr>)}
        </tbody><tfoot><tr><td colSpan={2}>Total</td><td className="num">{fmt(tb.totalDebit)}</td><td className="num">{fmt(tb.totalCredit)}</td></tr></tfoot></table></div>
      </Card>}
      <Card title="Reconciliation to source records">
        <div className="table-wrap"><table><thead><tr><th>Check</th><th className="num">Sub-ledger</th><th className="num">General ledger</th><th className="num">Difference</th></tr></thead><tbody>
          {controlChecks(s, ids).map((c) => <tr key={c.label}><td>{c.label}</td><td className="num">{fmt(c.subledger)}</td><td className="num">{fmt(c.ledger)}</td><td className="num">{c.difference === 0 ? <Badge tone="ok">ties</Badge> : <Badge tone="bad">{fmt(c.difference)}</Badge>}</td></tr>)}
        </tbody></table></div>
      </Card>
    </div>
  );
}
