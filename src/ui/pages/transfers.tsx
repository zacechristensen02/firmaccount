// Phase 4, part G: capital between an entity and the entities that own it.
import { useState } from 'react';
import { unrestrictedCash } from '../../domain/equity';
import { fmt, toCents } from '../../domain/money';
import { ownerEntities, splitByOwnership, transferCheck, transferTieOut } from '../../domain/transfers';
import type { ID } from '../../domain/types';
import { Badge, Card, Field, PageHead } from '../components';
import { useCtx } from '../ctx';

const parse = (v: string): number | null => { try { return v.trim() ? toCents(v) : null; } catch { return null; } };
const useCan = () => { const { me } = useCtx(); return (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never)); };
const SIM = <Badge tone="info">simulated</Badge>;

export function EntityTransfers() {
  const { s, scope, me, run, asOf, go, params } = useCtx(); const can = useCan();
  const subs = s.entities.filter((e) => scope.includes(e.id) && ownerEntities(s, e.id));
  const [id, setId] = useState<ID>((params.entity as ID) ?? subs.find((e) => s.entityTransfers.some((t) => t.entityId === e.id && t.status === 'requested'))?.id ?? subs[0]?.id ?? '');
  const [f, setF] = useState({ kind: 'contribution', date: asOf, total: '', memo: '' }); const [note, setNote] = useState('');
  const entity = subs.find((e) => e.id === id) ?? subs[0];
  if (!entity) return <div className="grid"><PageHead title="Transfers Between Entities" /><Card pad><p className="muted" style={{ margin: 0 }}>No entity in this scope is wholly owned by other entities in these books. Outside investors are handled under Capital Calls and Distributions.</p></Card></div>;
  const owners = ownerEntities(s, entity.id)!, list = s.entityTransfers.filter((t) => t.entityId === entity.id).slice().reverse(), ties = transferTieOut(s, [entity.id]);
  const name = (e: ID) => s.entities.find((x) => x.id === e)?.name ?? e, who = (u?: ID) => s.users.find((x) => x.id === u)?.name ?? '';
  const total = parse(f.total), preview = total && total > 0 ? splitByOwnership(s, entity.id, total) : null, requester = can('accounting', 'controller'), approver = can('controller', 'executive');
  const TONE = { requested: 'warn', posted: 'ok', rejected: 'bad', void: 'bad' } as const, later = (a: string, b: string) => (a > b ? a : b);
  return (
    <div className="grid">
      <PageHead title="Transfers Between Entities" sub="Capital contributed by the entities that own an entity, and distributions back to them, split by ownership. A request posts nothing; approval by a second person posts in every entity at once.">
        <select value={entity.id} onChange={(e) => setId(e.target.value)} aria-label="Entity">{subs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></PageHead>
      <Card title={`Who owns ${entity.name}`}>
        <div className="table-wrap"><table><thead><tr><th>Owner entity</th><th className="num">Share</th><th className="num">Unrestricted cash, all posted entries</th></tr></thead>
          <tbody>{owners.map((o) => <tr key={o.owner.id}><td>{o.owner.name}</td><td className="num">{o.bps / 100}%</td><td className="num">{fmt(unrestrictedCash(s, o.owner.id))}</td></tr>)}
            <tr className="subtotal"><td>{entity.name} itself</td><td /><td className="num">{fmt(unrestrictedCash(s, entity.id))}</td></tr></tbody></table></div>
        {ties.length > 0 && <div style={{ padding: '8px 14px' }}>{ties.map((t) => <div key={t.label} className="small"><Badge tone={t.difference === 0 ? 'ok' : 'bad'}>{t.difference === 0 ? 'ties' : `off by ${fmt(t.difference)}`}</Badge> {t.label}: {fmt(t.register)}</div>)}</div>}
      </Card>
      {list.map((t) => { const chk = t.status === 'requested' ? transferCheck(s, t) : null;
        return <Card key={t.id} title={<>{t.kind === 'contribution' ? 'Contribution' : 'Distribution'} #{t.number} · {fmt(t.total)} <Badge tone={TONE[t.status]}>{t.status === 'requested' ? 'awaiting approval' : t.status}</Badge> {SIM}</>} right={<span className="muted small">{t.kind === 'contribution' ? 'From the owners' : 'To the owners'} · {t.postDate ?? t.date}</span>}>
          <div style={{ padding: '8px 14px 0' }} className="small">{t.memo}. Requested by {who(t.requestedBy)}{t.decidedBy ? `; ${t.status === 'rejected' ? 'rejected' : 'approved'} by ${who(t.decidedBy)}${t.decisionNote ? ` (${t.decisionNote})` : ''}` : ''}
            {t.jeIds && <>; posted {t.postDate} as {t.jeIds.map((j) => <button key={j} className="link" style={{ marginRight: 6 }} onClick={() => go('journal', { je: j })}>{j}</button>)}</>}{t.status === 'void' ? `. Voided: ${t.voidReason}` : ''}</div>
          <div className="table-wrap"><table><thead><tr><th>Owner</th><th className="num">Share</th><th className="num">{t.kind === 'contribution' ? 'Pays in' : 'Receives'}</th></tr></thead><tbody>{t.lines.map((l) => <tr key={l.ownerEntityId}><td>{name(l.ownerEntityId)}</td><td className="num">{l.bps / 100}%</td><td className="num">{fmt(l.amount)}</td></tr>)}</tbody></table></div>
          {chk && !chk.ok && <div className="note warn" style={{ margin: '8px 14px 0' }}>Cannot be posted on {t.date}: {chk.problems.join('; ')}.</div>}
          {chk && chk.ok && <div className="small muted" style={{ padding: '8px 14px 0' }}>On {t.date}: {chk.payers.map((p) => `${p.entity.name} holds ${fmt(p.holds)} and pays ${fmt(p.needs)}`).join('; ')}.</div>}
          {(t.status === 'requested' || t.status === 'posted') && <div className="row" style={{ padding: '8px 14px', flexWrap: 'wrap' }}>
            {t.status === 'requested' && <button className="btn primary" disabled={!approver || t.requestedBy === me.id || !chk?.ok} title={!approver ? 'Controller or executive' : t.requestedBy === me.id ? 'The person who requested it cannot approve it' : ''} onClick={() => run('transfer.decide', { transferId: t.id, approve: true }, `Approved and posted on ${t.date} in ${t.lines.length + 1} entities. Simulated: no money moved.`)}>Approve and post on {t.date}</button>}
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.status === 'requested' ? 'Reason (to reject or withdraw)' : 'Reason to void'} style={{ width: 230 }} aria-label="Transfer reason" />
            {t.status === 'requested' && <button className="btn" disabled={!approver || t.requestedBy === me.id || !note.trim()} onClick={() => run('transfer.decide', { transferId: t.id, approve: false, note }, 'Transfer rejected').then((r) => { if (r !== undefined) setNote(''); })}>Reject</button>}
            <button className="btn" disabled={!(t.status === 'requested' ? requester : can('controller')) || !note.trim()} title={t.status === 'requested' ? (requester ? '' : 'Accounting or controller') : can('controller') ? '' : 'Controller'} onClick={() => run('transfer.void', { transferId: t.id, date: later(asOf, t.postDate ?? asOf), reason: note }, t.status === 'posted' ? 'Transfer voided with reversing entries in every entity' : 'Request withdrawn').then((r) => { if (r !== undefined) setNote(''); })}>{t.status === 'posted' ? 'Void (posts reversals)' : 'Withdraw'}</button>
          </div>}
        </Card>; })}
      {list.length === 0 && <Card pad><p className="muted" style={{ margin: 0 }}>No transfers recorded for this entity through this page.</p></Card>}
      <Card title="Request a transfer" pad>
        <div className="form-grid">
          <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Transfer kind"><option value="contribution">Contribution from the owners</option><option value="distribution">Distribution to the owners</option></select></Field>
          <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Transfer date" /></Field>
          <Field label="Amount"><input value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} placeholder="0.00" inputMode="decimal" aria-label="Transfer amount" /></Field>
          <Field label="What it is for"><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Equity for the next draw" aria-label="Transfer memo" /></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" disabled={!requester || !total || total <= 0 || !f.memo.trim() || !f.date} title={requester ? '' : 'Accounting or controller'} onClick={() => run('transfer.request', { entityId: entity.id, kind: f.kind, date: f.date, total: total!, memo: f.memo }, 'Transfer requested. Nothing is posted until someone else approves it.').then((r) => { if (r !== undefined) setF({ ...f, total: '', memo: '' }); })}>Request</button></div>
        </div>
        {preview && <p className="small" style={{ margin: '6px 0 0' }}>Split by ownership: {preview.map((l) => `${name(l.ownerEntityId)} ${fmt(l.amount)}`).join(' · ')}</p>}
        <p className="muted small" style={{ marginBottom: 0 }}>A contribution posts Dr cash, Cr Contributed Capital in {entity.name} and Dr Investments, Cr cash in each owner; a distribution posts Dr Distributions, Cr cash here and Dr cash, Cr Investments in each owner. Every transfer is split by ownership; an uneven contribution would change ownership and is not supported. Approval is refused if a paying entity does not hold the cash or a month is closed.</p>
      </Card>
      <p className="muted small" style={{ margin: 0 }}>Recording a transfer posts to the ledger but moves no money: no bank is connected. Owners carry the investment at cost, so a distribution reduces it. Whether a distribution is permitted by the operating agreement or a loan is not checked here. Entities with outside investors use Capital Calls and Distributions instead. Follows common practice and has not been reviewed by a CPA. All figures are fictional.</p>
    </div>
  );
}
