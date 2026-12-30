import { useState } from 'react';
import { addDays, daysBetween } from '../../domain/core';
import { balanceSheet, incomeStatement, trialBalance, type BalanceRow } from '../../domain/ledger';
import { controlChecks } from '../../domain/metrics';
import { fmt } from '../../domain/money';
import { Badge, Card, CopyCsv, Field, Money, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

export function Statements({ consolidated }: { consolidated?: boolean }) {
  const { s, scope, scopeLabel, asOf, go, toast, params } = useCtx();
  const [tab, setTab] = useState<'bs' | 'is' | 'tb'>('bs');
  const [from, setFrom] = useState('2026-07-01'); const [to, setTo] = useState(asOf);
  const [elim, setElim] = useState(true); const [compare, setCompare] = useState(false);
  const ids = params.entityId && scope.includes(params.entityId as string) ? [params.entityId as string] : scope;
  const multi = ids.length > 1;
  const open = (number: string) => go('gl', { number, entityId: ids.length === 1 ? ids[0] : undefined });
  const bs = balanceSheet(s, ids, to, elim), is = incomeStatement(s, ids, from, to), tb = trialBalance(s, ids, to);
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
  const csv = tab === 'bs' ? { h: ['Account', 'Name', 'Type', 'Balance'], r: [...bs.assets, ...bs.liabilities, ...bs.equity].map((r) => [r.number, r.name, r.type, r.net / 100] as (string | number)[]) }
    : tab === 'is' ? { h: ['Account', 'Name', 'Type', 'Amount'], r: [...is.revenue, ...is.expenses].map((r) => [r.number, r.name, r.type, r.net / 100] as (string | number)[]) }
    : { h: ['Account', 'Name', 'Debit', 'Credit'], r: tb.rows.map((r) => [r.number, r.name, r.debit / 100, r.credit / 100] as (string | number)[]) };
  return (
    <div className="grid">
      <PageHead title={consolidated ? 'Consolidated Reporting' : 'Financial Statements'} sub={<>{ids.length === 1 ? s.entities.find((e) => e.id === ids[0])?.name : scopeLabel}. Built from posted journal lines each time the page renders. Click any account to see its transactions.</>}>
        <CopyCsv toast={toast} header={csv.h} rows={csv.r} />
      </PageHead>
      <div className="card pad form-grid">
        <Field label="From (income statement)"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To / as of"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <label className="row"><input type="checkbox" checked={elim} disabled={!multi} onChange={(e) => setElim(e.target.checked)} /> Eliminate intercompany and investments {!multi && <span className="muted small">(single entity)</span>}</label>
        <label className="row"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compare with prior period</label>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['bs', 'Balance sheet'], ['is', 'Income statement'], ['tb', 'Trial balance']]} />
      {tab === 'bs' && <Card title={`Balance sheet as of ${to}`} right={bs.difference === 0 ? <Badge tone="ok">Assets = Liabilities + Equity</Badge> : <Badge tone="bad">Out of balance by {fmt(bs.difference)}</Badge>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th>{showElim && <><th className="num">Combined</th><th className="num">Eliminations</th></>}<th className="num">{showElim ? 'Consolidated' : 'Balance'}</th></tr></thead><tbody>
          {bsSection('Assets', bs.assets, bs.totalAssets)}{bsSection('Liabilities', bs.liabilities, bs.totalLiabilities)}{bsSection('Equity', bs.equity, bs.totalEquity, ['Earnings not yet closed to equity', bs.unclosedEarnings])}
          <tr className="subtotal"><td>Total liabilities and equity</td>{showElim && <><td /><td /></>}<td className="num"><Money v={bs.totalLiabilities + bs.totalEquity} /></td></tr>
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Book values only. Year-end closing entries are not posted in this build, so cumulative earnings appear as one line. {multi && elim && 'Eliminated: intercompany advances (1300/2300), investments in subsidiaries (1800) against subsidiary capital (3000/3100). Noncontrolling interests are not presented separately.'}</p>
      </Card>}
      {tab === 'is' && <Card title={`Income statement ${from} to ${to}`} right={<span className="muted small">NOI {fmt(is.noi)}</span>}>
        <div className="table-wrap"><table><thead><tr><th>Account</th><th className="num">{from} – {to}</th>{prior && <><th className="num">{pFrom} – {pTo}</th><th className="num">Change</th></>}</tr></thead><tbody>
          {isSection('Revenue', is.revenue, is.totalRevenue, prior?.revenue, prior?.totalRevenue)}{isSection('Expenses', is.expenses, is.totalExpenses, prior?.expenses, prior?.totalExpenses)}
          <tr className="subtotal"><td>Net operating income (rental revenue − property operating expenses)</td><td className="num"><Money v={is.noi} /></td>{prior && <><td className="num"><Money v={prior.noi} /></td><td className="num"><Money v={is.noi - prior.noi} color /></td></>}</tr>
          <tr className="subtotal"><td>Net income</td><td className="num"><Money v={is.netIncome} /></td>{prior && <><td className="num"><Money v={prior.netIncome} /></td><td className="num"><Money v={is.netIncome - prior.netIncome} color /></td></>}</tr>
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Accrual basis. Intercompany revenue and expense eliminations are not needed for the demo data (none exist) and are not yet implemented. Depreciation is not being posted (fixed assets module is planned).</p>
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
