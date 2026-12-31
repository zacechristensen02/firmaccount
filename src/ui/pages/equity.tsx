// Phase 4, part A: investor equity. Investors and capital accounts, capital calls, distributions, contributions.
import { useState } from 'react';
import { capitalAccounts, entityStakes, equityTieOut, proRataCall, unrestrictedCash } from '../../domain/equity';
import { accountBalance } from '../../domain/ledger';
import { allocate, fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, PageHead } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const SIM = <Badge tone="info">simulated</Badge>;
const Note = () => <p className="muted small" style={{ margin: 0 }}>Investors here are outside parties, not entities in these books; for an entity owned by other entities in the books, contributions still go through intercompany and investment entries. Recording a receipt or a payment posts to the ledger but moves no money. “Share of income” is ownership percentage times book net income: a book figure, not a tax allocation, and there is no preferred return or waterfall yet. Not reviewed by a CPA or securities counsel.</p>;

/** Entity picker shared by the equity pages. Starts on the first entity in scope that has investors on record. */
function useEntity() {
  const { s, scope, params } = useCtx(); const entities = s.entities.filter((e) => scope.includes(e.id));
  const first = (params.entity as ID) ?? entities.find((e) => s.equityCommitments.some((c) => c.entityId === e.id))?.id ?? entities[0]?.id ?? '';
  const [id, setId] = useState<ID>(first); const entity = entities.find((e) => e.id === id) ?? entities[0];
  const picker = <select value={entity?.id} onChange={(e) => setId(e.target.value)} aria-label="Entity">{entities.map((e) => <option key={e.id} value={e.id}>{e.name}{s.equityCommitments.some((c) => c.entityId === e.id) ? '' : ' (no investors on record)'}</option>)}</select>;
  return { entity, picker };
}

export function InvestorAccounts() {
  const { s, run, toast, asOf, go } = useCtx(); const can = useCan(); const { entity, picker } = useEntity();
  const [n, setN] = useState({ name: '', kind: 'fund' }); const [c, setC] = useState({ investorId: '', committed: '', pct: '', opening: '' });
  if (!entity) return <div className="grid"><PageHead title="Investor Accounts" /><Card pad><p className="muted">No entity in this scope.</p></Card></div>;
  const st = entityStakes(s, entity.id), acc = capitalAccounts(s, entity.id), ties = equityTieOut(s, [entity.id]), mgr = can('controller', 'executive');
  const committed = parse(c.committed), opening = c.opening.trim() ? parse(c.opening) : 0, pct = Number(c.pct), okC = !!c.investorId && committed !== null && opening !== null && c.pct.trim() !== '' && pct >= 0 && pct <= 100;
  const pick = (id: ID) => { const x = st.rows.find((r) => r.investor.id === id); setC({ investorId: id, committed: x ? (x.commitment.committed / 100).toFixed(2) : '', pct: x ? String(x.commitment.ownershipBps / 100) : '', opening: x ? (x.commitment.openingContributed / 100).toFixed(2) : '' }); };
  return (
    <div className="grid">
      <PageHead title="Investor Accounts" sub="Who has invested in an entity, what they committed, what they have put in and taken out, and each investor's capital account.">{picker}</PageHead>
      <div className="kpis">{([['Committed', st.committed], ['Contributed', st.contributed], ['Unfunded commitment', st.unfunded], ['Capital in the ledger not assigned to an investor', st.unassignedCapital]] as const).map(([l, v]) => <div className="kpi" key={l} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 17 }}>{fmt(v, { cents: false })}</div></div>)}
        <div className="kpi" style={{ cursor: 'default' }}><div className="label">Ownership on record</div><div className="value" style={{ fontSize: 17 }}>{st.ownershipBps / 100}%</div></div></div>
      {st.rows.length > 0 && st.ownershipBps !== 10000 && <div className="note warn">Ownership on record adds up to {st.ownershipBps / 100}%, not 100%. Distributions cannot be proposed until every owner is recorded.</div>}
      <Card title={`Investors in ${entity.name}`} right={<CopyCsv toast={toast} header={['Investor', 'Kind', 'Commitment', 'Ownership %', 'Contributed', 'Called, not received', 'Unfunded', 'Distributed']} rows={st.rows.map((r) => [r.investor.name, r.investor.kind, r.commitment.committed / 100, r.commitment.ownershipBps / 100, r.contributed / 100, r.calledOpen / 100, r.unfunded / 100, r.distributed / 100])} />}>
        <div className="table-wrap"><table><thead><tr><th>Investor</th><th className="num">Commitment</th><th className="num">Ownership</th><th className="num">Contributed</th><th className="num">Called, not received</th><th className="num">Unfunded</th><th className="num">Distributed</th><th /></tr></thead>
          <tbody>{st.rows.length === 0 && <tr><td colSpan={8} className="muted">No investors are recorded for this entity. Add an investor below, then set their commitment.</td></tr>}
            {st.rows.map((r) => <tr key={r.investor.id}><td>{r.investor.name} <span className="muted small">{r.investor.kind}</span></td><td className="num">{fmt(r.commitment.committed)}</td><td className="num">{r.commitment.ownershipBps / 100}%</td><td className="num">{fmt(r.contributed)}</td><td className="num">{r.calledOpen ? fmt(r.calledOpen) : ''}</td><td className="num">{fmt(r.unfunded)}</td><td className="num">{r.distributed ? fmt(r.distributed) : ''}</td>
              <td><button className="btn sm" disabled={!mgr} onClick={() => pick(r.investor.id)}>Change</button></td></tr>)}</tbody>
          {st.rows.length > 0 && <tfoot><tr><td>Total</td><td className="num">{fmt(st.committed)}</td><td className="num">{st.ownershipBps / 100}%</td><td className="num">{fmt(st.contributed)}</td><td className="num">{fmt(st.rows.reduce((a, r) => a + r.calledOpen, 0))}</td><td className="num">{fmt(st.unfunded)}</td><td className="num">{fmt(st.rows.reduce((a, r) => a + r.distributed, 0))}</td><td /></tr></tfoot>}
        </table></div>
        <div style={{ padding: '0 14px 10px' }}>{ties.map((t) => <div key={t.label} className="small">{t.difference === 0 ? <Badge tone="ok">ties</Badge> : <Badge tone="warn">{fmt(Math.abs(t.difference))} {t.label.includes('by investor') ? 'not assigned' : 'off'}</Badge>} {t.label}: {fmt(t.register)}{t.difference !== 0 && ` against ${fmt(t.ledger)}`}</div>)}</div>
      </Card>
      <Card title="Capital accounts" right={<CopyCsv toast={toast} header={['Investor', 'Capital before investor records', 'Contributions', 'Distributions', 'Share of income', 'Ending balance']} rows={acc.map((a) => [a.investor.name, a.opening / 100, a.contributions / 100, a.distributions / 100, a.shareOfIncome / 100, a.ending / 100])} />}>
        <div className="table-wrap"><table><thead><tr><th>Investor</th><th className="num">Capital before investor records</th><th className="num">Contributions on calls</th><th className="num">Distributions</th><th className="num">Share of income</th><th className="num">Ending balance</th><th>Activity</th></tr></thead>
          <tbody>{acc.map((a) => <tr key={a.investor.id}><td>{a.investor.name}</td><td className="num">{fmt(a.opening)}</td><td className="num">{fmt(a.contributions)}</td><td className="num">{a.distributions ? fmt(-a.distributions) : fmt(0)}</td><td className="num">{fmt(a.shareOfIncome)}</td><td className="num"><strong>{fmt(a.ending)}</strong></td>
            <td className="small">{a.activity.length === 0 ? <span className="muted">none yet</span> : a.activity.map((x, i) => <div key={i}>{x.date} {x.label} {fmt(x.amount)} {x.jeId && <button className="link" onClick={() => go('journal', { je: x.jeId })}>{x.jeId}</button>}</div>)}</td></tr>)}</tbody>
          {acc.length > 0 && <tfoot><tr><td>Total</td><td className="num">{fmt(acc.reduce((x, a) => x + a.opening, 0))}</td><td className="num">{fmt(acc.reduce((x, a) => x + a.contributions, 0))}</td><td className="num">{fmt(-acc.reduce((x, a) => x + a.distributions, 0))}</td><td className="num">{fmt(acc.reduce((x, a) => x + a.shareOfIncome, 0))}</td><td className="num">{fmt(acc.reduce((x, a) => x + a.ending, 0))}</td><td /></tr></tfoot>}
        </table></div>
      </Card>
      <Card title="Add an investor or set a commitment" pad>
        <div className="form-grid">
          <Field label="New investor name"><input value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} placeholder="Name (fictional in this demo)" aria-label="Investor name" /></Field>
          <Field label="Kind"><select value={n.kind} onChange={(e) => setN({ ...n, kind: e.target.value })} aria-label="Investor kind"><option value="fund">Fund</option><option value="trust">Trust</option><option value="individual">Individual</option><option value="sponsor">Sponsor</option></select></Field>
          <div className="field"><span>&nbsp;</span><button className="btn" disabled={!mgr || !n.name.trim()} title={mgr ? '' : 'Controller or executive'} onClick={() => run<{ id: string }>('investor.create', { name: n.name, kind: n.kind }, 'Investor added').then((r) => { if (r) { setN({ ...n, name: '' }); setC({ ...c, investorId: r.id }); } })}>Add investor</button></div>
        </div>
        <div className="form-grid" style={{ marginTop: 8 }}>
          <Field label="Investor"><select value={c.investorId} onChange={(e) => pick(e.target.value)} aria-label="Investor"><option value="">Choose an investor</option>{s.investors.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
          <Field label="Commitment"><input value={c.committed} onChange={(e) => setC({ ...c, committed: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Commitment" /></Field>
          <Field label="Ownership %"><input value={c.pct} onChange={(e) => setC({ ...c, pct: e.target.value })} placeholder="0" inputMode="decimal" aria-label="Ownership percent" /></Field>
          <Field label={`Capital already in the ledger (up to ${fmt(Math.max(0, st.unassignedCapital + (st.rows.find((r) => r.investor.id === c.investorId)?.commitment.openingContributed ?? 0)))})`}><input value={c.opening} onChange={(e) => setC({ ...c, opening: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Capital already contributed" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!mgr || !okC} title={mgr ? '' : 'Controller or executive'} onClick={() => run('equity.commit', { entityId: entity.id, investorId: c.investorId, committed: committed!, ownershipBps: Math.round(pct * 100), date: asOf, openingContributed: opening! }, 'Commitment saved').then((r) => { if (r !== undefined) setC({ investorId: '', committed: '', pct: '', opening: '' }); })}>Save commitment</button></div>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>Setting a commitment records the stake; it posts nothing. “Capital already in the ledger” assigns capital that was recorded before investor records were kept (opening balances) to this investor, up to what the Contributed Capital account holds. A commitment cannot be set below what the investor has contributed or been called for, and ownership cannot pass 100%.</p>
      </Card>
      <Note />
    </div>
  );
}

export function CapitalCalls() {
  const { s, me, run, asOf } = useCtx(); const can = useCan(); const { entity, picker } = useEntity();
  const [f, setF] = useState({ total: '', purpose: '', due: '' }); const [rec, setRec] = useState<Record<string, string>>({}); const [why, setWhy] = useState('');
  if (!entity) return <div className="grid"><PageHead title="Capital Calls" /><Card pad><p className="muted">No entity in this scope.</p></Card></div>;
  const st = entityStakes(s, entity.id), calls = s.capitalCalls.filter((c) => c.entityId === entity.id).slice().reverse(), banks = s.bankAccounts.filter((b) => b.entityId === entity.id && !b.restricted);
  const total = parse(f.total), preview = total && total > 0 ? proRataCall(s, entity.id, total) : [], room = st.rows.reduce((a, r) => a + r.unfunded - r.calledOpen, 0), name = (id: ID) => s.investors.find((i) => i.id === id)?.name ?? id, who = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  const TONE = { draft: 'info', issued: 'warn', closed: 'ok', void: 'bad' } as const;
  return (
    <div className="grid">
      <PageHead title="Capital Calls" sub="Ask investors to fund part of their commitments, then record what comes in. A call posts nothing; each receipt posts cash and contributed capital.">{picker}</PageHead>
      {st.rows.length === 0 && <div className="note warn">{entity.name} has no investors on record. Set commitments under Investor Accounts first.</div>}
      {calls.map((c) => <Card key={c.id} title={<>Call #{c.number} · {fmt(c.total)} <Badge tone={TONE[c.status]}>{c.status === 'issued' ? 'issued, awaiting funds' : c.status === 'closed' ? 'fully received' : c.status}</Badge></>} right={<span className="muted small">{c.date}, due {c.dueDate}</span>}>
        <div style={{ padding: '8px 14px 0' }} className="small">{c.purpose}. Prepared by {who(c.createdBy)}{c.issuedBy ? `; issued by ${who(c.issuedBy)}` : ''}{c.status === 'void' ? `. Voided: ${c.voidReason}` : ''}</div>
        <div className="table-wrap"><table><thead><tr><th>Investor</th><th className="num">Called</th><th className="num">Received</th><th className="num">Still due</th><th>Record money received {SIM}</th></tr></thead>
          <tbody>{c.lines.map((l) => { const key = `${c.id}|${l.investorId}`, due = l.amount - l.received, amt = parse(rec[key] ?? '');
            return <tr key={key}><td>{name(l.investorId)}</td><td className="num">{fmt(l.amount)}</td><td className="num">{fmt(l.received)}</td><td className="num">{due ? fmt(due) : <Badge tone="ok">received</Badge>}</td>
              <td>{c.status === 'issued' && due > 0 && <div className="row"><input className="num" style={{ width: 120 }} value={rec[key] ?? ''} onChange={(e) => setRec({ ...rec, [key]: e.target.value })} placeholder={(due / 100).toFixed(2)} inputMode="decimal" aria-label={`Amount received from ${name(l.investorId)}`} />
                <button className="btn sm" disabled={!can('accounting', 'controller') || !banks[0] || amt === null || amt <= 0 || amt > due} title={can('accounting', 'controller') ? '' : 'Accounting or controller'} onClick={() => run('capitalCall.receive', { callId: c.id, investorId: l.investorId, amount: amt!, date: asOf, bankAccountId: banks[0].id, reference: 'recorded by hand' }, `Capital received: Dr cash, Cr Contributed Capital ${fmt(amt!)}`).then((r) => { if (r !== undefined) setRec({ ...rec, [key]: '' }); })}>Record receipt</button></div>}</td></tr>; })}</tbody>
          <tfoot><tr><td>Total</td><td className="num">{fmt(c.total)}</td><td className="num">{fmt(c.lines.reduce((a, l) => a + l.received, 0))}</td><td className="num">{fmt(c.lines.reduce((a, l) => a + l.amount - l.received, 0))}</td><td className="small muted">{c.status === 'issued' && banks[0] ? `Deposited to ${banks[0].name}, dated ${asOf}` : ''}</td></tr></tfoot></table></div>
        {(c.status === 'draft' || c.status === 'issued') && <div className="row" style={{ padding: '8px 14px' }}>
          {c.status === 'draft' && <button className="btn primary" disabled={!can('executive') || c.createdBy === me.id} title={!can('executive') ? 'Executive' : c.createdBy === me.id ? 'The person who prepared it cannot issue it' : ''} onClick={() => run('capitalCall.issue', { callId: c.id }, 'Capital call issued')}>Issue this call</button>}
          {c.lines.every((l) => l.received === 0) && <><input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Reason to void" style={{ width: 200 }} aria-label="Reason to void" /><button className="btn" disabled={!can('controller', 'executive') || !why.trim()} onClick={() => run('capitalCall.void', { callId: c.id, reason: why }, 'Capital call voided').then((r) => { if (r !== undefined) setWhy(''); })}>Void</button></>}
          {c.status === 'draft' && <span className="muted small">A draft has not been sent to anyone. Issuing it needs an executive other than the person who prepared it.</span>}</div>}
      </Card>)}
      {calls.length === 0 && <Card pad><p className="muted" style={{ margin: 0 }}>No capital calls for this entity yet.</p></Card>}
      <Card title="Prepare a capital call" pad>
        <div className="form-grid">
          <Field label={`Amount (up to ${fmt(room)} of uncalled commitment)`}><input value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Call amount" /></Field>
          <Field label="What it is for"><input value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder="Equity for the next draw" aria-label="Purpose" /></Field>
          <Field label="Due date"><input type="date" value={f.due} min={asOf} onChange={(e) => setF({ ...f, due: e.target.value })} aria-label="Due date" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!can('controller', 'executive') || !total || total <= 0 || total > room || !f.purpose.trim() || !f.due} title={can('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('capitalCall.create', { entityId: entity.id, date: asOf, dueDate: f.due, purpose: f.purpose, total: total! }, 'Capital call saved as a draft').then((r) => { if (r !== undefined) setF({ total: '', purpose: '', due: '' }); })}>Save draft call</button></div>
        </div>
        {preview.length > 0 && <p className="small" style={{ margin: '6px 0 0' }}>Split by uncalled commitment: {preview.map((l) => `${name(l.investorId)} ${fmt(l.amount)}`).join(' · ')}{total! > room && <> <Badge tone="bad">more than is left to call</Badge></>}</p>}
        <p className="muted small" style={{ marginBottom: 0 }}>The call is split in proportion to each investor's uncalled commitment and can never exceed it. No notice is sent from this app: there is no email or document delivery.</p>
      </Card>
      <Note />
    </div>
  );
}

export function Distributions() {
  const { s, me, run, asOf, go } = useCtx(); const can = useCan(); const { entity, picker } = useEntity();
  const [f, setF] = useState({ total: '', kind: 'profit', memo: '' }); const [note, setNote] = useState('');
  if (!entity) return <div className="grid"><PageHead title="Distributions" /><Card pad><p className="muted">No entity in this scope.</p></Card></div>;
  const st = entityStakes(s, entity.id), list = s.distributions.filter((d) => d.entityId === entity.id).slice().reverse(), banks = s.bankAccounts.filter((b) => b.entityId === entity.id && !b.restricted), cash = unrestrictedCash(s, entity.id);
  const total = parse(f.total), owners = st.rows.filter((r) => r.commitment.ownershipBps > 0), split = total && total > 0 && st.ownershipBps === 10000 ? allocate(total, owners.map((r) => r.commitment.ownershipBps)) : [];
  const name = (id: ID) => s.investors.find((i) => i.id === id)?.name ?? id, who = (id?: ID) => s.users.find((u) => u.id === id)?.name ?? '';
  const TONE = { proposed: 'warn', approved: 'info', paid: 'ok', rejected: 'bad', void: 'bad' } as const;
  return (
    <div className="grid">
      <PageHead title="Distributions" sub="Propose a distribution, have an executive approve it, then record it as paid. It is split by ownership. Only the payment posts to the ledger.">{picker}</PageHead>
      {st.rows.length > 0 && st.ownershipBps !== 10000 && <div className="note warn">Ownership on record for {entity.name} adds up to {st.ownershipBps / 100}%, not 100%, so a distribution cannot be split. Complete it under Investor Accounts.</div>}
      {st.rows.length === 0 && <div className="note warn">{entity.name} has no investors on record. Distributions for it are still posted as journal entries.</div>}
      {list.map((d) => <Card key={d.id} title={<>Distribution #{d.number} · {fmt(d.total)} <Badge tone={TONE[d.status]}>{d.status === 'proposed' ? 'awaiting approval' : d.status === 'approved' ? 'approved, not paid' : d.status}</Badge> {SIM}</>} right={<span className="muted small">{d.kind === 'profit' ? 'Distribution of profit' : 'Return of capital'} · {d.date}</span>}>
        <div style={{ padding: '8px 14px 0' }} className="small">{d.memo}. Proposed by {who(d.proposedBy)}{d.approvedBy ? `; ${d.status === 'rejected' ? 'rejected' : 'approved'} by ${who(d.approvedBy)}${d.decisionNote ? ` (${d.decisionNote})` : ''}` : ''}{d.jeId && <>; paid {d.payDate} as <button className="link" onClick={() => go('journal', { je: d.jeId })}>{d.jeId}</button></>}{d.status === 'void' ? `. Voided: ${d.voidReason}` : ''}</div>
        <div className="table-wrap"><table><thead><tr><th>Investor</th><th className="num">Ownership</th><th className="num">Amount</th></tr></thead><tbody>{d.lines.map((l) => <tr key={l.investorId}><td>{name(l.investorId)}</td><td className="num">{(st.rows.find((r) => r.investor.id === l.investorId)?.commitment.ownershipBps ?? 0) / 100}%</td><td className="num">{fmt(l.amount)}</td></tr>)}</tbody></table></div>
        {(d.status === 'proposed' || d.status === 'approved' || d.status === 'paid') && <div className="row" style={{ padding: '8px 14px', flexWrap: 'wrap' }}>
          {d.status === 'proposed' && <><button className="btn primary" disabled={!can('executive') || d.proposedBy === me.id} title={!can('executive') ? 'Executive' : d.proposedBy === me.id ? 'The person who proposed it cannot decide it' : ''} onClick={() => run('distribution.decide', { distributionId: d.id, approve: true }, 'Distribution approved. Nothing is posted until it is paid.')}>Approve</button>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (to reject or void)" style={{ width: 220 }} aria-label="Reason" />
            <button className="btn" disabled={!can('executive') || d.proposedBy === me.id || !note.trim()} onClick={() => run('distribution.decide', { distributionId: d.id, approve: false, note }, 'Distribution rejected').then((r) => { if (r !== undefined) setNote(''); })}>Reject</button></>}
          {d.status === 'approved' && <><button className="btn primary" disabled={!can('controller') || !banks[0] || cash < d.total} title={!can('controller') ? 'Controller' : cash < d.total ? 'Not enough unrestricted cash' : ''} onClick={() => run('distribution.pay', { distributionId: d.id, date: asOf, bankAccountId: banks[0].id }, `Distribution recorded as paid: Dr Distributions, Cr cash ${fmt(d.total)}. Simulated: no money moved.`)}>Record as paid from {banks[0]?.name}</button>
            <span className="small muted">Unrestricted cash {fmt(cash)}{cash < d.total && <> <Badge tone="bad">not enough to pay this</Badge></>}</span></>}
          {d.status !== 'proposed' && <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason to void" style={{ width: 200 }} aria-label="Reason to void" />}
          <button className="btn" disabled={!can('controller') || !note.trim()} title={can('controller') ? '' : 'Controller'} onClick={() => run('distribution.void', { distributionId: d.id, date: asOf, reason: note }, d.status === 'paid' ? 'Distribution voided with a reversing entry' : 'Distribution withdrawn').then((r) => { if (r !== undefined) setNote(''); })}>{d.status === 'paid' ? 'Void (posts a reversal)' : 'Withdraw'}</button>
        </div>}
      </Card>)}
      {list.length === 0 && <Card pad><p className="muted" style={{ margin: 0 }}>No distributions recorded for this entity through this page.</p></Card>}
      <Card title="Propose a distribution" pad>
        <div className="form-grid">
          <Field label={`Amount (unrestricted cash ${fmt(cash)})`}><input value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Distribution amount" /></Field>
          <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Distribution kind"><option value="profit">Distribution of profit</option><option value="return_of_capital">Return of capital</option></select></Field>
          <Field label="What it is for"><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Quarterly distribution of operating cash" aria-label="Distribution memo" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!can('controller', 'executive') || !total || total <= 0 || !f.memo.trim() || st.ownershipBps !== 10000} title={can('controller', 'executive') ? '' : 'Controller or executive'} onClick={() => run('distribution.propose', { entityId: entity.id, date: asOf, kind: f.kind, total: total!, memo: f.memo }, 'Distribution proposed. Nothing is posted.').then((r) => { if (r !== undefined) setF({ total: '', kind: 'profit', memo: '' }); })}>Propose</button></div>
        </div>
        {split.length > 0 && <p className="small" style={{ margin: '6px 0 0' }}>Split by ownership: {owners.map((r, i) => `${r.investor.name} ${fmt(split[i])}`).join(' · ')}{total! > cash && <> <Badge tone="warn">more than the unrestricted cash on hand; it could not be paid today</Badge></>}</p>}
        <p className="muted small" style={{ marginBottom: 0 }}>Every distribution is split by ownership percentage; there is no preferred return, promote or waterfall yet. A return of capital cannot be more than the capital an investor has put in. Whether a distribution is permitted under the operating agreement, loan covenants or law is not checked here.</p>
      </Card>
      <Note />
    </div>
  );
}

export function EquityContributions() {
  const { s, scope, toast, go } = useCtx();
  const rows = s.entities.filter((e) => scope.includes(e.id)).map((e) => { const cap = s.accounts.find((a) => a.entityId === e.id && a.number === '3000'), dist = s.accounts.find((a) => a.entityId === e.id && a.number === '3100'), st = entityStakes(s, e.id);
    return { e, capital: cap ? accountBalance(s, cap.id) : 0, distributions: dist ? -accountBalance(s, dist.id) : 0, st }; });
  const receipts = s.capitalReceipts.filter((r) => scope.includes(r.entityId)).slice().reverse(), name = (id: ID) => s.investors.find((i) => i.id === id)?.name ?? id;
  return (
    <div className="grid">
      <PageHead title="Equity Contributions" sub="Contributed capital by entity, from the ledger, beside the investor records; and every contribution received on a capital call."><CopyCsv toast={toast} header={['Entity', 'Contributed capital (ledger)', 'Distributions (ledger)', 'Assigned to investors', 'Not assigned', 'Committed', 'Unfunded']} rows={rows.map((r) => [r.e.name, r.capital / 100, r.distributions / 100, r.st.contributed / 100, (r.capital - r.st.contributed) / 100, r.st.committed / 100, r.st.unfunded / 100])} /></PageHead>
      <Card title="Capital by entity"><div className="table-wrap"><table><thead><tr><th>Entity</th><th className="num">Contributed capital<div className="small muted">ledger, 3000</div></th><th className="num">Distributions to date<div className="small muted">ledger, 3100</div></th><th className="num">Assigned to investors</th><th className="num">Not assigned</th><th className="num">Committed</th><th className="num">Unfunded</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.e.id}><td>{r.e.name}</td><td className="num">{fmt(r.capital)}</td><td className="num">{r.distributions ? fmt(r.distributions) : ''}</td><td className="num">{r.st.rows.length ? fmt(r.st.contributed) : <span className="muted small">no investors on record</span>}</td><td className="num">{r.st.rows.length ? fmt(r.capital - r.st.contributed) : ''}</td><td className="num">{r.st.rows.length ? fmt(r.st.committed) : ''}</td><td className="num">{r.st.rows.length ? fmt(r.st.unfunded) : ''}</td>
          <td><button className="btn sm" onClick={() => go('investors', { entity: r.e.id })}>Investors</button></td></tr>)}</tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Entities whose owners are other entities in these books (the property entities) have no outside investors on record; their capital is the parent entities' investment, which the consolidation eliminates.</p></Card>
      <Card title="Contributions received on capital calls"><div className="table-wrap"><table><thead><tr><th>Date</th><th>Entity</th><th>Investor</th><th>Call</th><th className="num">Amount</th><th>Entry</th></tr></thead>
        <tbody>{receipts.length === 0 && <tr><td colSpan={6} className="muted">Nothing has been received on a capital call yet.</td></tr>}
          {receipts.map((r) => <tr key={r.id}><td>{r.date}</td><td>{s.entities.find((e) => e.id === r.entityId)?.name}</td><td>{name(r.investorId)}</td><td>#{s.capitalCalls.find((c) => c.id === r.callId)?.number}</td><td className="num">{fmt(r.amount)}</td><td><button className="link" onClick={() => go('journal', { je: r.jeId })}>{r.jeId}</button> {SIM}</td></tr>)}</tbody></table></div></Card>
      <Note />
    </div>
  );
}
