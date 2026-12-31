import { accrualChecklist } from '../../domain/accruals';
import { useMemo, useState } from 'react';
import { intercompanyBalances } from '../../domain/banking';
import { accountBalance, flatLines, trialBalance } from '../../domain/ledger';
import { controlChecks } from '../../domain/metrics';
import { fmt, toCents } from '../../domain/money';
import type { AccountType, ID, JournalEntry } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Modal, Money, PageHead, Table } from '../components';
import { useCtx } from '../ctx';

export function JeView({ id, onClose }: { id: ID; onClose: () => void }) {
  const { s, run, go, asOf, me } = useCtx();
  const je = s.journal.find((j) => j.id === id);
  const [reason, setReason] = useState('');
  if (!je) return null;
  const acct = (aid: ID) => s.accounts.find((a) => a.id === aid)!;
  const src = je.source;
  const openSource = () => { onClose(); if (src.type === 'bill') go('ap-inbox', { bill: src.id }); else if (src.type === 'bill_payment') go('ap-inbox', { bill: s.payments.find((p) => p.id === src.id)?.billId }); else if (src.type === 'ar_invoice' || src.type === 'ar_receipt') go('ar'); else if (src.type === 'reversal') go('journal', { je: src.id }); };
  const canReverse = !je.reversedById && !je.reversesId && (src.type === 'manual' || src.type === 'opening');
  return (
    <Modal wide title={<>{je.id} <Badge>{je.kind}</Badge> <Badge tone="ok">posted</Badge></>} onClose={onClose}>
      <dl className="kv">
        <dt>Entity</dt><dd>{s.entities.find((e) => e.id === je.entityId)?.name}</dd><dt>Date</dt><dd>{je.date}</dd><dt>Memo</dt><dd>{je.memo}</dd>
        <dt>Source</dt><dd>{src.type.replace('_', ' ')}{src.id && <> · <button className="link" onClick={openSource}>{src.id}</button></>}</dd>
        <dt>Posted</dt><dd>{je.postedAt.slice(0, 16).replace('T', ' ')} UTC by {s.users.find((u) => u.id === je.postedBy)?.name}</dd>
        {je.reversedById && <><dt>Reversed by</dt><dd><button className="link" onClick={() => go('journal', { je: je.reversedById })}>{je.reversedById}</button></dd></>}
        {je.reversesId && <><dt>Reverses</dt><dd><button className="link" onClick={() => go('journal', { je: je.reversesId })}>{je.reversesId}</button></dd></>}
      </dl>
      <Table rows={je.lines} cols={[
        { header: 'Account', cell: (l) => <button className="link" onClick={() => { onClose(); go('gl', { entityId: je.entityId, number: acct(l.accountId).number }); }}>{acct(l.accountId).number} {acct(l.accountId).name}</button> },
        { header: 'Memo', cell: (l) => l.memo ?? '' },
        { header: 'Project / cost code', cell: (l) => (l.projectId ? `${s.projects.find((p) => p.id === l.projectId)?.name} · ${s.costCodes.find((c) => c.id === l.costCodeId)?.code ?? ''}` : l.counterpartyEntityId ? `Counterparty: ${s.entities.find((e) => e.id === l.counterpartyEntityId)?.name}` : '') },
        { header: 'Debit', num: true, cell: (l) => (l.debit ? fmt(l.debit) : ''), foot: fmt(je.lines.reduce((a, l) => a + l.debit, 0)) },
        { header: 'Credit', num: true, cell: (l) => (l.credit ? fmt(l.credit) : ''), foot: fmt(je.lines.reduce((a, l) => a + l.credit, 0)) },
      ]} />
      <p className="note">Posted entries cannot be edited or deleted. {canReverse ? 'To correct this entry, post a reversal (controller role) and then a new entry.' : src.type === 'manual' || src.type === 'opening' ? 'This entry is part of a reversal pair.' : `This entry was created by the ${src.type.replace('_', ' ')} workflow and must be corrected from there so the sub-ledger stays in step.`}</p>
      {canReverse && <div className="row"><input style={{ flex: 1 }} placeholder="Reason for reversal (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn danger" disabled={!reason.trim()} onClick={() => { run<{ id: string }>('journal.reverse', { jeId: je.id, date: asOf, reason }, 'Reversing entry posted').then((r) => { if (r) go('journal', { je: r.id }); }); }}>Post reversal dated {asOf}</button>
        {!me.roles.includes('controller') && !me.roles.includes('admin') && <span className="muted small">Requires controller</span>}</div>}
    </Modal>
  );
}

export function GeneralLedger() {
  const { s, scope, params, toast } = useCtx();
  const [entityId, setEntityId] = useState<string>((params.entityId as string) ?? (scope.length === 1 ? scope[0] : 'all'));
  const [number, setNumber] = useState<string>((params.number as string) ?? '1000');
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [q, setQ] = useState(''); const [open, setOpen] = useState<ID | null>(null);
  const ids = entityId === 'all' ? scope : scope.filter((x) => x === entityId);
  const numbers = useMemo(() => [...new Map(s.accounts.filter((a) => ids.includes(a.entityId)).map((a) => [a.number, a.name])).entries()].sort(), [s.accounts, ids.join()]);
  const rows = useMemo(() => {
    const all = flatLines(s, ids).filter((l) => l.account.number === number).sort((a, b) => a.je.date.localeCompare(b.je.date) || a.je.id.localeCompare(b.je.id));
    const sign = all[0] && (all[0].account.type === 'asset' || all[0].account.type === 'expense') ? 1 : -1;
    let run = 0;
    return all.map((l) => { run += (l.line.debit - l.line.credit) * sign; return { ...l, run }; })
      .filter((l) => (!from || l.je.date >= from) && (!to || l.je.date <= to) && (!q || (l.je.memo + ' ' + (l.line.memo ?? '') + l.je.id).toLowerCase().includes(q.toLowerCase())));
  }, [s, ids.join(), number, from, to, q]);
  const ent = (id: string) => s.entities.find((e) => e.id === id)?.name;
  return (
    <div className="grid">
      <PageHead title="General Ledger" sub="Account detail straight from posted journal lines. The running balance is cumulative from the first entry, so a date filter shows a true opening position.">
        <CopyCsv toast={toast} header={['Date', 'Entry', 'Entity', 'Memo', 'Debit', 'Credit', 'Balance']} rows={rows.map((r) => [r.je.date, r.je.id, ent(r.je.entityId) ?? '', r.line.memo || r.je.memo, r.line.debit / 100, r.line.credit / 100, r.run / 100])} />
      </PageHead>
      <div className="card pad form-grid">
        <Field label="Entity"><select value={entityId} onChange={(e) => setEntityId(e.target.value)}><option value="all">All in scope</option>{scope.map((id) => <option key={id} value={id}>{ent(id)}</option>)}</select></Field>
        <Field label="Account"><select value={number} onChange={(e) => setNumber(e.target.value)}>{numbers.map(([n, name]) => <option key={n} value={n}>{n} {name}</option>)}</select></Field>
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Search memo"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Vendor, memo, entry id" /></Field>
      </div>
      <Card title={`${number} ${numbers.find(([n]) => n === number)?.[1] ?? ''}`} right={<span className="muted small">{rows.length} lines</span>}>
        <Table rows={rows} onRow={(r) => setOpen(r.je.id)} rowKey={(r) => r.line.id} cols={[
          { header: 'Date', cell: (r) => r.je.date }, { header: 'Entry', cell: (r) => <span className="mono">{r.je.id}</span> }, { header: 'Entity', cell: (r) => ent(r.je.entityId) },
          { header: 'Memo', cell: (r) => r.line.memo || r.je.memo }, { header: 'Source', cell: (r) => <span className="muted small">{r.je.source.type.replace('_', ' ')}</span> },
          { header: 'Debit', num: true, cell: (r) => (r.line.debit ? fmt(r.line.debit) : ''), foot: fmt(rows.reduce((a, r) => a + r.line.debit, 0)) },
          { header: 'Credit', num: true, cell: (r) => (r.line.credit ? fmt(r.line.credit) : ''), foot: fmt(rows.reduce((a, r) => a + r.line.credit, 0)) },
          { header: 'Balance', num: true, cell: (r) => <Money v={r.run} />, foot: rows.length ? <Money v={rows[rows.length - 1].run} /> : '' },
        ]} />
      </Card>
      {open && <JeView id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function ChartOfAccounts() {
  const { s, scope, run, go } = useCtx();
  const [entityId, setEntityId] = useState(scope[0]); const [f, setF] = useState({ number: '', name: '', type: 'expense' as AccountType });
  const eid = scope.includes(entityId) ? entityId : scope[0];
  const rows = s.accounts.filter((a) => a.entityId === eid).sort((a, b) => a.number.localeCompare(b.number));
  return (
    <div className="grid">
      <PageHead title="Chart of Accounts" sub="Each legal entity owns its own chart. New entities start from a real-estate template and can diverge from there.">
        <select value={eid} onChange={(e) => setEntityId(e.target.value)}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select>
      </PageHead>
      <Card title="Add account" pad>
        <div className="form-grid">
          <Field label="Number (4 digits)"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="6150" /></Field>
          <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Snow Removal" /></Field>
          <Field label="Type"><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as AccountType })}>{['asset', 'liability', 'equity', 'revenue', 'expense'].map((t) => <option key={t}>{t}</option>)}</select></Field>
          <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={() => { run('account.create', { entityId: eid, ...f }, 'Account added').then((r) => { if (r !== undefined) setF({ number: '', name: '', type: 'expense' }); }); }}>Add account</button></div>
        </div>
      </Card>
      <Card>
        <Table rows={rows} onRow={(a) => go('gl', { entityId: eid, number: a.number })} cols={[
          { header: 'Number', cell: (a) => <span className="mono">{a.number}</span> }, { header: 'Name', cell: (a) => a.name }, { header: 'Type', cell: (a) => a.type },
          { header: 'Control role', cell: (a) => (a.role ? <Badge>{a.role.replace('_', ' ')}</Badge> : '') }, { header: 'Balance', num: true, cell: (a) => <Money v={accountBalance(s, a.id)} /> },
          { header: 'Status', cell: (a) => (a.active ? <Badge tone="ok">active</Badge> : <Badge>inactive</Badge>) },
          { header: '', cell: (a) => <button className="btn sm" onClick={(e) => { e.stopPropagation(); run('account.setActive', { id: a.id, active: !a.active }); }}>{a.active ? 'Deactivate' : 'Activate'}</button> },
        ]} />
      </Card>
    </div>
  );
}

interface DraftLine { accountNumber: string; debit: string; credit: string; memo: string }
export function JournalEntries() {
  const { s, scope, params, run, asOf, toast } = useCtx();
  const [open, setOpen] = useState<ID | null>((params.je as ID) ?? null);
  const [q, setQ] = useState(''); const [src, setSrc] = useState('all'); const [creating, setCreating] = useState<'je' | 'ic' | null>(null);
  const rows = useMemo(() => s.journal.filter((j) => scope.includes(j.entityId) && (src === 'all' || j.source.type === src) && (!q || (j.id + j.memo).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)), [s.journal, scope, q, src]);
  const total = (j: JournalEntry) => j.lines.reduce((a, l) => a + l.debit, 0);
  return (
    <div className="grid">
      <PageHead title="Journal Entries" sub="Every posting in scope, newest first. System entries are created by bills, payments, invoices, receipts and transfers; manual entries are posted here.">
        <button className="btn" onClick={() => setCreating('ic')}>Intercompany transfer</button><button className="btn primary" onClick={() => setCreating('je')}>New journal entry</button>
      </PageHead>
      <div className="row"><input placeholder="Search memo or entry id" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
        <select value={src} onChange={(e) => setSrc(e.target.value)}><option value="all">All sources</option>{['manual', 'opening', 'bill', 'bill_payment', 'ar_invoice', 'ar_receipt', 'intercompany', 'loan_draw', 'bank', 'reversal', 'interest', 'placed_in_service', 'depreciation', 'asset_disposal', 'recurring', 'year_end_close'].map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select>
        <span className="muted small">{rows.length} entries</span>
        <CopyCsv toast={toast} header={['Entry', 'Date', 'Entity', 'Memo', 'Source', 'Amount']} rows={rows.map((j) => [j.id, j.date, s.entities.find((e) => e.id === j.entityId)?.name ?? '', j.memo, j.source.type, total(j) / 100])} /></div>
      <Card>
        <Table rows={rows.slice(0, 300)} onRow={(j) => setOpen(j.id)} rowKey={(j) => j.id} cols={[
          { header: 'Entry', cell: (j) => <span className="mono">{j.id}</span> }, { header: 'Date', cell: (j) => j.date }, { header: 'Entity', cell: (j) => s.entities.find((e) => e.id === j.entityId)?.name },
          { header: 'Memo', cell: (j) => j.memo }, { header: 'Source', cell: (j) => <Badge>{j.source.type.replace('_', ' ')}</Badge> }, { header: 'Kind', cell: (j) => (j.kind !== 'standard' ? <Badge tone="info">{j.kind}</Badge> : j.reversedById ? <Badge tone="warn">reversed</Badge> : '') },
          { header: 'Amount', num: true, cell: (j) => fmt(total(j)) },
        ]} />
        {rows.length > 300 && <p className="muted small" style={{ padding: 10 }}>Showing the newest 300 of {rows.length}. Narrow the search to see older entries.</p>}
      </Card>
      {open && <JeView id={open} onClose={() => setOpen(null)} />}
      {creating === 'je' && <NewEntry onClose={() => setCreating(null)} onPosted={(id) => { setCreating(null); setOpen(id); }} />}
      {creating === 'ic' && <IcTransfer onClose={() => setCreating(null)} />}
    </div>
  );
}

function NewEntry({ onClose, onPosted }: { onClose: () => void; onPosted: (id: ID) => void }) {
    const { s, scope, run, asOf, toast } = useCtx();
    const [entityId, setEntityId] = useState(scope[0]); const [date, setDate] = useState(asOf); const [memo, setMemo] = useState(''); const [kind, setKind] = useState<'standard' | 'adjusting'>('standard'); const [autoReverse, setAutoReverse] = useState(false);
    const [lines, setLines] = useState<DraftLine[]>([{ accountNumber: '6600', debit: '', credit: '', memo: '' }, { accountNumber: '1000', debit: '', credit: '', memo: '' }]);
    const parse = (v: string) => { try { return v.trim() ? toCents(v) : 0; } catch { return NaN; } };
    const dr = lines.reduce((a, l) => a + parse(l.debit), 0), cr = lines.reduce((a, l) => a + parse(l.credit), 0);
    const accounts = s.accounts.filter((a) => a.entityId === entityId && a.active).sort((a, b) => a.number.localeCompare(b.number));
    const set = (i: number, p: Partial<DraftLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
    const post = () => {
      if (Number.isNaN(dr) || Number.isNaN(cr)) return toast('One of the amounts is not a valid dollar amount', 'error');
      run<{ id: string }>('journal.postManual', { entityId, date, memo, kind, autoReverse, lines: lines.filter((l) => l.debit.trim() || l.credit.trim()).map((l) => ({ accountNumber: l.accountNumber, debit: parse(l.debit), credit: parse(l.credit), memo: l.memo || undefined })) }, 'Journal entry posted').then((je) => { if (je) onPosted(je.id); });
    };
    return (
      <Modal wide title="New journal entry" onClose={onClose} foot={<><span className={dr === cr && dr > 0 ? 'pos' : 'neg'} style={{ marginRight: 'auto' }}>Debits {fmt(dr || 0)} · Credits {fmt(cr || 0)} · {dr === cr ? 'in balance' : `out of balance by ${fmt(Math.abs(dr - cr) || 0)}`}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={post}>Post entry</button></>}>
        <div className="form-grid">
          <Field label="Entity"><select value={entityId} onChange={(e) => setEntityId(e.target.value)}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
          <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Type"><select value={kind} onChange={(e) => setKind(e.target.value as 'standard' | 'adjusting')}><option value="standard">Standard</option><option value="adjusting">Adjusting</option></select></Field>
          <Field label="Memo"><input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="What this entry records" /></Field>
          <label className="row"><input type="checkbox" checked={autoReverse} onChange={(e) => setAutoReverse(e.target.checked)} /> Also post the reversal on the first day of the next month (for accruals)</label>
        </div>
        <table><thead><tr><th>Account</th><th>Line memo</th><th className="num">Debit</th><th className="num">Credit</th><th /></tr></thead><tbody>
          {lines.map((l, i) => <tr key={i}>
            <td><select value={l.accountNumber} onChange={(e) => set(i, { accountNumber: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.number}>{a.number} {a.name}</option>)}</select></td>
            <td><input value={l.memo} onChange={(e) => set(i, { memo: e.target.value })} style={{ width: '100%' }} /></td>
            <td className="num"><input className="num" style={{ width: 120 }} value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} placeholder="0.00" inputMode="decimal" /></td>
            <td className="num"><input className="num" style={{ width: 120 }} value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} placeholder="0.00" inputMode="decimal" /></td>
            <td>{lines.length > 2 && <button className="btn sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td></tr>)}
        </tbody></table>
        <div><button className="btn sm" onClick={() => setLines([...lines, { accountNumber: accounts[0]?.number ?? '1000', debit: '', credit: '', memo: '' }])}>Add line</button></div>
        <p className="muted small">The engine rejects an entry that does not balance, that falls in a closed period ({s.closedThrough[entityId] ? `closed through ${s.closedThrough[entityId]}` : 'none closed'}), or that uses an inactive account.</p>
      </Modal>
    );
  }
function IcTransfer({ onClose }: { onClose: () => void }) {
    const { s, scope, run, asOf, toast } = useCtx();
    const [f, setF] = useState({ fromEntityId: scope[0], toEntityId: scope[1] ?? scope[0], amount: '', date: asOf, memo: '' });
    return (
      <Modal title="Intercompany transfer" onClose={onClose} foot={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => {
        let amount = 0; try { amount = toCents(f.amount); } catch { return toast('Enter a valid amount', 'error'); }
        run('intercompany.transfer', { ...f, amount }, 'Posted to both entities').then((r) => { if (r !== undefined) onClose(); }); }}>Post both entries</button></>}>
        <p className="muted" style={{ margin: 0 }}>Moves cash between two legal entities as an intercompany advance. One balanced entry is posted in each entity's ledger (Due from / Due to); if either fails, neither is kept.</p>
        <div className="form-grid">
          <Field label="From entity (lender)"><select value={f.fromEntityId} onChange={(e) => setF({ ...f, fromEntityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
          <Field label="To entity (borrower)"><select value={f.toEntityId} onChange={(e) => setF({ ...f, toEntityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
          <Field label="Amount"><input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="50,000.00" inputMode="decimal" /></Field>
          <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Purpose"><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Working capital advance" /></Field>
        </div>
      </Modal>
    );
  }

export function MonthEndClose() {
  const { s, scope, run, asOf, toast, go } = useCtx();
  const [through, setThrough] = useState(asOf.slice(0, 7));
  const checks = controlChecks(s, scope), ic = intercompanyBalances(s).filter((p) => scope.includes(p.a) || scope.includes(p.b));
  const ent = (id: string) => s.entities.find((e) => e.id === id)?.name;
  return (
    <div className="grid">
      <PageHead title="Month-End Close" sub="Lock periods and confirm the sub-ledgers tie to the general ledger before you do. Posting into a closed period is refused by the engine." />
      <Card title="Period status by entity" right={<><input type="month" value={through} onChange={(e) => setThrough(e.target.value)} aria-label="Close through" /><button className="btn primary" onClick={async () => { for (const id of scope) if ((await run('period.close', { entityId: id, through })) === undefined) return; toast(`Closed through ${through} for ${scope.length} entities`); }}>Close all in scope through {through}</button></>}>
        <Table rows={scope} cols={[
          { header: 'Entity', cell: (id) => ent(id) }, { header: 'Closed through', cell: (id) => (s.closedThrough[id] ? <Badge tone="ok">{s.closedThrough[id]}</Badge> : <Badge>nothing closed</Badge>) },
          { header: 'Trial balance', cell: (id) => { const tb = trialBalance(s, [id]); return tb.balanced ? <Badge tone="ok">in balance · {fmt(tb.totalDebit, { cents: false })}</Badge> : <Badge tone="bad">out of balance</Badge>; } },
          { header: '', cell: (id) => <div className="row"><button className="btn sm" onClick={() => run('period.close', { entityId: id, through }, `Closed through ${through}`)}>Close through {through}</button>
            <button className="btn sm" onClick={() => { const [y, m] = (s.closedThrough[id] ?? through).split('-').map(Number); const prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); run('period.reopen', { entityId: id, through: prev }, 'Reopened one month'); }}>Reopen last month</button></div> },
        ]} />
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Closing requires the controller role. Reopening requires the executive role.</p>
      </Card>
      <Card title={`Accruals for ${through}`} right={<span className="muted small">A checklist for the person closing. It does not block the close.</span>}>
        <Table rows={accrualChecklist(s, scope, through).filter((r) => r.status !== 'not_needed')} empty="No project in scope has unbilled contract value at this month-end." cols={[
          { header: 'Project', cell: (r) => r.project.name },
          { header: 'Accrual', cell: (r) => (r.status === 'posted' ? (r.billedSince ? <Badge tone="bad">posted, but billed since: void and redo</Badge> : <Badge tone="ok">posted</Badge>) : r.status === 'submitted' ? <Badge tone="warn">waiting for approval</Badge> : r.status === 'draft' ? <Badge tone="warn">draft, not submitted</Badge> : <Badge tone="bad">not prepared</Badge>) },
          { header: 'Amount', num: true, cell: (r) => (r.total ? <Money v={r.total} /> : '') },
          { header: '', cell: (r) => <button className="btn sm" onClick={() => go('accruals', { project: r.project.id, period: r.period })}>Open worksheet</button> }]} />
      </Card>
      <Card title="Tie-out checks" right={<span className="muted small">Sub-ledger totals compared with their control accounts</span>}>
        <Table rows={checks} cols={[{ header: 'Check', cell: (c) => c.label }, { header: 'Sub-ledger', num: true, cell: (c) => <Money v={c.subledger} /> }, { header: 'General ledger', num: true, cell: (c) => <Money v={c.ledger} /> },
          { header: 'Difference', num: true, cell: (c) => <Money v={c.difference} /> }, { header: '', cell: (c) => (c.difference === 0 ? <Badge tone="ok">ties</Badge> : <Badge tone="bad">investigate</Badge>) }]} />
      </Card>
      <Card title="Intercompany balances">
        <Table rows={ic} empty="No intercompany balances in scope." cols={[{ header: 'Lender', cell: (p) => ent(p.a) }, { header: 'Borrower', cell: (p) => ent(p.b) }, { header: 'Due from (lender books)', num: true, cell: (p) => <Money v={p.receivable} /> },
          { header: 'Due to (borrower books)', num: true, cell: (p) => <Money v={p.payable} /> }, { header: '', cell: (p) => (p.inBalance ? <Badge tone="ok">agrees</Badge> : <Badge tone="bad">out of balance</Badge>) }]} />
      </Card>
    </div>
  );
}
