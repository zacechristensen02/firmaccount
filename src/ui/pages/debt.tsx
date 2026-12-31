// Phase 4, part B: one loan at a time — repayment terms, the amortization schedule, recorded payments and covenants.
import { useState } from 'react';
import { COVENANT_LABEL, debtTieOut, formatCovenant, levelPayment, loanCovenants, loanSchedule } from '../../domain/debt';
import { fmt, toCents } from '../../domain/money';
import type { CovenantKind, ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const SIM = <Badge tone="info">simulated</Badge>;

export function LoanWorkbench() {
  const { s, me, scope, run, asOf, toast, go, params } = useCtx();
  const loans = s.loans.filter((l) => scope.includes(l.entityId));
  const [id, setId] = useState<ID>((params.loan as ID) ?? loans.find((l) => l.kind === 'permanent')?.id ?? loans[0]?.id ?? '');
  const [t, setT] = useState({ amort: '', start: '', payment: '' }); const [c, setC] = useState({ kind: 'dscr_min' as CovenantKind, threshold: '', frequency: 'quarterly' }); const [note, setNote] = useState<Record<string, string>>({}); const [why, setWhy] = useState(''); const [all, setAll] = useState(false);
  const loan = loans.find((l) => l.id === id) ?? loans[0];
  if (!loan) return null;
  const has = (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never));
  const sc = loanSchedule(s, loan.id, asOf), covs = loanCovenants(s, loan.id, asOf), banks = s.bankAccounts.filter((b) => b.entityId === loan.entityId && !b.restricted), ties = debtTieOut(s, [loan.entityId]).filter((x) => x.label.startsWith(loan.collateral));
  const payments = s.loanPayments.filter((p) => p.loanId === loan.id), live = payments.filter((p) => !p.voidJeId), latest = live[live.length - 1];
  const amort = t.amort.trim() === '' ? null : Number(t.amort), pay = t.payment.trim() ? parse(t.payment) : undefined, okT = amort !== null && Number.isInteger(amort) && amort >= 0 && amort <= 480 && !!t.start && pay !== null;
  const thr = c.kind === 'liquidity_min' ? parse(c.threshold) : c.threshold.trim() && Number.isFinite(Number(c.threshold)) ? Math.round(Number(c.threshold) * (c.kind === 'dscr_min' ? 10000 : 100)) : null;
  const shown = all ? sc.rows : sc.rows.slice(0, 12), tests = s.covenantTests.filter((x) => x.loanId === loan.id).slice().reverse();
  return (
    <>
      <Card title="Loan detail" pad right={<select value={loan.id} onChange={(e) => setId(e.target.value)} aria-label="Loan">{loans.map((l) => <option key={l.id} value={l.id}>{l.collateral} — {l.lender}</option>)}</select>}>
        {loan.kind !== 'permanent' ? <p className="muted" style={{ margin: 0 }}>This is a construction loan. Its interest is posted from Capitalized Interest and its funding from Construction Draws; repayment terms apply once it converts to a permanent loan. Covenants can still be set below.</p> : <>
          <dl className="kv"><dt>Balance in the ledger</dt><dd className="num">{fmt(sc.ledgerBalance)}</dd>
            <dt>Repayment terms</dt><dd>{sc.hasTerms ? <>{loan.amortMonths === 0 ? 'Interest only' : `${loan.amortMonths}-month amortization`}, {fmt(loan.scheduledPayment!)} a month from {loan.scheduleStart}, {(loan.rateBps / 100).toFixed(2)}%{loan.floating ? ' floating' : ''}</> : <Badge tone="warn">not set</Badge>}</dd>
            {sc.hasTerms && <><dt>Balance the schedule expects at {asOf}</dt><dd className="num">{fmt(sc.scheduledBalance)} {sc.difference === 0 ? <Badge tone="ok">agrees with the ledger</Badge> : <Badge tone="bad">ledger is {fmt(Math.abs(sc.difference))} {sc.difference > 0 ? 'higher' : 'lower'}</Badge>}</dd>
              <dt>Interest to maturity on this schedule</dt><dd className="num">{fmt(sc.totalInterest)}</dd><dt>Balloon due at maturity ({loan.maturity})</dt><dd className="num">{fmt(sc.balloon)}</dd></>}</dl>
          {sc.pastDue.length > 0 && <div className="note warn"><strong>{sc.pastDue.length} scheduled payment{sc.pastDue.length === 1 ? ' is' : 's are'} due and not recorded</strong> (from {sc.pastDue[0].due}). Either the payment has not been made, or it was made and not recorded here.</div>}
          <div className="form-grid" style={{ marginTop: 8 }}>
            <Field label="Amortization, months (0 = interest only)"><input value={t.amort} onChange={(e) => setT({ ...t, amort: e.target.value })} placeholder={String(loan.amortMonths ?? 300)} inputMode="numeric" aria-label="Amortization months" /></Field>
            <Field label="First payment tracked here"><input type="date" value={t.start} onChange={(e) => setT({ ...t, start: e.target.value })} aria-label="First payment date" /></Field>
            <Field label={`Monthly payment (blank = level payment${amort && amort > 0 ? ` of ${fmt(levelPayment(sc.ledgerBalance, loan.rateBps, amort))}` : ''})`}><input value={t.payment} onChange={(e) => setT({ ...t, payment: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Monthly payment" /></Field>
            <div className="field"><span>&nbsp;</span><button className="btn" disabled={!has('controller', 'executive') || !okT} title={has('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('loan.setTerms', { loanId: loan.id, amortMonths: amort!, scheduleStart: t.start, ...(pay ? { payment: pay } : {}) }, 'Loan terms saved. Nothing is posted.').then((r) => { if (r !== undefined) setT({ amort: '', start: '', payment: '' }); })}>{sc.hasTerms ? 'Change terms' : 'Set terms'}</button></div>
          </div></>}
      </Card>

      {sc.hasTerms && <Card title={`Amortization schedule — ${loan.collateral}`} right={<span className="row"><CopyCsv toast={toast} header={['#', 'Due', 'Opening balance', 'Payment', 'Interest', 'Principal', 'Ending balance', 'Recorded']} rows={sc.rows.map((r) => [r.n, r.due, r.opening / 100, r.payment / 100, r.interest / 100, r.principal / 100, r.balance / 100, r.recorded ? r.recorded.jeId : ''])} />
          <button className="btn sm" onClick={() => setAll(!all)}>{all ? 'Show the next 12' : `Show all ${sc.rows.length}`}</button></span>}>
        <div className="table-wrap"><table><thead><tr><th>#</th><th>Due</th><th className="num">Opening balance</th><th className="num">Payment</th><th className="num">Interest</th><th className="num">Principal</th><th className="num">Ending balance</th><th>Status</th></tr></thead>
          <tbody>{shown.map((r) => <tr key={r.due}><td className="muted">{r.n}</td><td>{r.due}</td><td className="num">{fmt(r.opening)}</td><td className="num">{fmt(r.payment)}</td><td className="num">{fmt(r.interest)}</td><td className="num">{fmt(r.principal)}{r.balloon && <div><Badge tone="warn">balloon</Badge></div>}</td><td className="num">{fmt(r.balance)}</td>
            <td>{r.recorded ? <><Badge tone="ok">recorded</Badge> <button className="link" onClick={() => go('journal', { je: r.recorded!.jeId })}>{r.recorded.jeId}</button></> : sc.next?.due === r.due ? <button className="btn sm primary" disabled={!has('accounting', 'controller') || !banks[0]} title={has('accounting', 'controller') ? '' : 'Accounting or controller'}
                onClick={() => run('loan.recordPayment', { loanId: loan.id, dueDate: r.due, date: asOf, bankAccountId: banks[0].id }, 'Loan payment recorded: Dr interest and principal, Cr cash. Simulated: no money moved.')}>Record as paid</button> : r.due <= asOf ? <Badge tone="bad">due</Badge> : <span className="muted small">scheduled</span>}</td></tr>)}</tbody>
        </table></div>
        <div style={{ padding: '0 14px 10px' }}>
          {latest && <div className="row small" style={{ marginBottom: 6 }}>Latest recorded payment: due {latest.dueDate}, {fmt(latest.amount)} ({fmt(latest.interest)} interest, {fmt(latest.principal)} principal) {SIM}
            <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Reason to void" style={{ width: 180 }} aria-label="Reason to void payment" /><button className="btn sm" disabled={!has('controller') || !why.trim()} title={has('controller') ? '' : 'Controller'} onClick={() => run('loan.voidPayment', { paymentId: latest.id, date: asOf, reason: why }, 'Payment voided with a reversing entry').then((r) => { if (r !== undefined) setWhy(''); })}>Void it</button></div>}
          {ties.map((x) => <div key={x.label} className="small">{x.difference === 0 ? <Badge tone="ok">ties</Badge> : <Badge tone="bad">off by {fmt(x.difference)}</Badge>} {x.label}: {fmt(x.register)}</div>)}
          <p className="muted small" style={{ margin: '6px 0 0' }}>A calculation, not the lender's statement: one-twelfth of the annual rate each month on the balance (30/360), at the rate on file{loan.floating ? ' (this loan floats, so later rows will change when the rate does)' : ''}, starting from the ledger balance the day before the first tracked payment, with whatever is left due at maturity. When a payment is recorded, interest is taken on the ledger balance that day, dated {asOf}, and paid from {banks[0]?.name ?? 'the borrower’s bank account'}. Payments are recorded in order. Escrows, late charges, prepayment and rate resets are not modeled. Debt service recorded earlier as ordinary entries is not shown here.</p>
        </div>
      </Card>}

      <Card title={`Covenants — ${loan.collateral}`} right={<CopyCsv toast={toast} header={['Covenant', 'Threshold', 'Value now', 'Result', 'Cushion', 'Tested', 'How it is worked out']} rows={covs.map((k) => [COVENANT_LABEL[k.covenant.kind], formatCovenant(k.covenant.kind, k.covenant.threshold), k.value === undefined ? '' : formatCovenant(k.covenant.kind, k.value), k.pass === undefined ? 'not testable' : k.pass ? 'passes' : 'does not pass', k.cushion === undefined ? '' : formatCovenant(k.covenant.kind, Math.abs(k.cushion)), k.covenant.frequency, k.basis])} />}>
        <div className="table-wrap"><table><thead><tr><th>Covenant</th><th className="num">Threshold</th><th className="num">Value at {asOf}</th><th>Result</th><th>How it is worked out</th><th>Save this test</th></tr></thead>
          <tbody>{covs.length === 0 && <tr><td colSpan={6} className="muted">No covenants are set for this loan.</td></tr>}
            {covs.map((k) => <tr key={k.covenant.id}><td>{COVENANT_LABEL[k.covenant.kind]}<div className="muted small">tested {k.covenant.frequency}{k.covenant.note ? ` · ${k.covenant.note}` : ''}</div></td><td className="num">{formatCovenant(k.covenant.kind, k.covenant.threshold)}</td>
              <td className="num">{k.value === undefined ? '—' : <strong>{formatCovenant(k.covenant.kind, k.value)}</strong>}</td>
              <td>{k.pass === undefined ? <Badge>not testable</Badge> : k.pass ? <Badge tone="ok">passes</Badge> : <Badge tone="bad">does not pass</Badge>}{k.cushion !== undefined && <div className="small muted">{k.pass ? 'cushion' : 'short by'} {formatCovenant(k.covenant.kind, Math.abs(k.cushion))}</div>}</td>
              <td className="small">{k.basis}{k.lastTest && <div className="muted">Last saved: {k.lastTest.asOf}, {formatCovenant(k.covenant.kind, k.lastTest.value)}, {k.lastTest.pass ? 'passed' : 'did not pass'}</div>}</td>
              <td><div className="row"><input value={note[k.covenant.id] ?? ''} onChange={(e) => setNote({ ...note, [k.covenant.id]: e.target.value })} placeholder={k.pass === false ? 'What is being done (required)' : 'Note (optional)'} style={{ width: 190 }} aria-label={`Note for ${COVENANT_LABEL[k.covenant.kind]}`} />
                <button className="btn sm" disabled={!has('controller', 'executive') || k.pass === undefined || (k.pass === false && !(note[k.covenant.id] ?? '').trim())} title={has('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('covenant.test', { covenantId: k.covenant.id, asOf, ...((note[k.covenant.id] ?? '').trim() ? { note: note[k.covenant.id].trim() } : {}) }, 'Covenant test saved').then((r) => { if (r !== undefined) setNote({ ...note, [k.covenant.id]: '' }); })}>Save</button>
                <button className="btn sm" disabled={!has('controller', 'executive')} onClick={() => run('covenant.retire', { covenantId: k.covenant.id }, 'Covenant retired; saved tests stay on file')}>Retire</button></div></td></tr>)}</tbody></table></div>
        <div className="form-grid" style={{ padding: '8px 14px 0' }}>
          <Field label="Add a covenant"><select value={c.kind} onChange={(e) => setC({ ...c, kind: e.target.value as CovenantKind, threshold: '' })} aria-label="Covenant kind">{(Object.keys(COVENANT_LABEL) as CovenantKind[]).map((k) => <option key={k} value={k}>{COVENANT_LABEL[k]}</option>)}</select></Field>
          <Field label={c.kind === 'dscr_min' ? 'Threshold (such as 1.25)' : c.kind === 'liquidity_min' ? 'Threshold, dollars' : 'Threshold, %'}><input value={c.threshold} onChange={(e) => setC({ ...c, threshold: e.target.value })} placeholder={c.kind === 'dscr_min' ? '1.25' : c.kind === 'liquidity_min' ? '500,000.00' : '65'} inputMode="decimal" aria-label="Covenant threshold" /></Field>
          <Field label="Tested"><select value={c.frequency} onChange={(e) => setC({ ...c, frequency: e.target.value })} aria-label="Test frequency"><option value="quarterly">Quarterly</option><option value="annual">Annually</option></select></Field>
          <div className="field"><span>&nbsp;</span><button className="btn" disabled={!has('controller', 'executive') || !thr || thr <= 0} title={has('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('covenant.set', { loanId: loan.id, kind: c.kind, threshold: thr!, frequency: c.frequency }, 'Covenant added').then((r) => { if (r !== undefined) setC({ ...c, threshold: '' }); })}>Add covenant</button></div>
        </div>
        {tests.length > 0 && <div style={{ padding: '8px 14px 0' }} className="small"><strong>Saved tests</strong>{tests.slice(0, 8).map((x) => { const cv = s.covenants.find((y) => y.id === x.covenantId)!; return <div key={x.id}>{x.asOf} · {COVENANT_LABEL[cv.kind]} · {formatCovenant(cv.kind, x.value)} against {formatCovenant(cv.kind, x.threshold)} · {x.pass ? <Badge tone="ok">passed</Badge> : <Badge tone="bad">did not pass</Badge>} · {s.users.find((u) => u.id === x.testedBy)?.name}{x.note ? ` · ${x.note}` : ''}</div>; })}</div>}
        <p className="muted small" style={{ padding: '8px 14px 10px', margin: 0 }}>These are management's calculations from the books: annualized NOI is the last three full months times four, value is management's estimate, and liquidity is today's unrestricted cash. A loan agreement defines each of these its own way (trailing twelve months, an appraisal, add-backs, cure rights), so this is an early warning, not a compliance certificate, and has not been reviewed by counsel or a CPA. Saving a test keeps the figures as they stood; a covenant's threshold is changed by retiring it and adding a new one.</p>
      </Card>
    </>
  );
}
