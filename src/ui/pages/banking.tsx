import { BankReviewItems } from './apx';
import { useMemo, useState } from 'react';
import { cashLines, reconSummary, suggestMatches } from '../../domain/banking';
import { fmt, toCents } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, Confidence, Field, Money, PageHead, Table } from '../components';
import { useCtx } from '../ctx';
import { JeView } from './ledger';

function useBank() {
  const { s, scope, params } = useCtx();
  const banks = s.bankAccounts.filter((b) => scope.includes(b.entityId));
  const [bankId, setBankId] = useState<ID>((params.bank as ID) ?? banks[0]?.id ?? '');
  const id = banks.some((b) => b.id === bankId) ? bankId : banks[0]?.id ?? '';
  return { banks, bankId: id, setBankId, bank: banks.find((b) => b.id === id) };
}
const BankPicker = ({ banks, value, onChange }: { banks: { id: ID; name: string; last4: string; entityId: ID }[]; value: ID; onChange: (id: ID) => void }) => {
  const { s } = useCtx();
  return <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Bank account">{banks.map((b) => <option key={b.id} value={b.id}>{s.entities.find((e) => e.id === b.entityId)?.name} — {b.name} ••{b.last4}</option>)}</select>;
};

export function Banking() {
  const { s, scope, run, go, asOf, toast } = useCtx();
  const { banks, bankId, setBankId, bank } = useBank();
  const [csv, setCsv] = useState(''); const [m, setM] = useState({ date: asOf, description: '', amount: '' });
  const [nb, setNb] = useState({ entityId: scope[0], name: '', institution: '', last4: '', restricted: false });
  const txns = s.bankTxns.filter((t) => t.bankAccountId === bankId).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  return (
    <div className="grid">
      <PageHead title="Banking" sub="Bank accounts by entity and the transactions each bank has reported. Book balances come from the ledger; bank balances are the sum of reported transactions." />
      <div className="note warn"><strong>No bank is connected.</strong> Transactions arrive three ways in this build: CSV import, manual entry, or the simulated feed, which invents the bank's side of ledger cash movements so reconciliation can be exercised. Simulated items are labeled.</div>
      <Card title="Bank accounts">
        <Table rows={banks} onRow={(b) => setBankId(b.id)} rowClass={(b) => (b.id === bankId ? 'subtotal' : '')} cols={[
          { header: 'Entity', cell: (b) => s.entities.find((e) => e.id === b.entityId)?.name }, { header: 'Account', cell: (b) => <>{b.name} ••{b.last4} {b.restricted && <Badge tone="warn">restricted</Badge>}</> }, { header: 'Institution', cell: (b) => b.institution },
          ...(['bookBalance', 'bankBalance'] as const).map((k) => ({ header: k === 'bookBalance' ? 'Book balance' : 'Bank balance', num: true, cell: (b: (typeof banks)[number]) => <Money v={reconSummary(s, b.id)[k]} />, foot: <Money v={banks.reduce((a, b) => a + reconSummary(s, b.id)[k], 0)} /> })),
          { header: 'To reconcile', num: true, cell: (b) => { const r = reconSummary(s, b.id), n = r.outstanding.length + r.unmatchedBank.length; return n ? <button className="link" onClick={(e) => { e.stopPropagation(); go('reconciliation', { bank: b.id }); }}>{n} item{n > 1 ? 's' : ''}</button> : <Badge tone="ok">reconciled</Badge>; } },
        ]} />
      </Card>
      {bank && <>
        <Card title={`Transactions — ${bank.name}`} right={<><BankPicker banks={banks} value={bankId} onChange={setBankId} /><button className="btn" onClick={() => { run<number>('bank.simulateFeed', { bankAccountId: bankId }).then((n) => { if (n !== undefined) toast(n ? `${n} simulated bank transaction${n > 1 ? 's' : ''} added` : 'Nothing to simulate: every ledger cash line already has a bank item'); }); }}>Run simulated bank feed</button><button className="btn primary" onClick={() => go('reconciliation', { bank: bankId })}>Reconcile</button></>}>
          <Table rows={txns.slice(0, 200)} rowKey={(t) => t.id} empty="No bank transactions yet. Run the simulated feed, import a CSV, or add one manually." cols={[{ header: 'Date', cell: (t) => t.date }, { header: 'Description', cell: (t) => t.description }, { header: 'Source', cell: (t) => <Badge tone={t.source === 'simulated_feed' ? 'warn' : undefined}>{t.source.replace('_', ' ')}</Badge> },
            { header: 'Status', cell: (t) => (t.matchedLineId ? <Badge tone="ok">matched</Badge> : <Badge tone="warn">unmatched</Badge>) }, { header: 'Amount', num: true, cell: (t) => <Money v={t.amount} color /> }]} />
        </Card>
        <div className="grid g2">
          <Card title="Add a bank transaction manually" pad><div className="form-grid">
            <Field label="Date"><input type="date" value={m.date} onChange={(e) => setM({ ...m, date: e.target.value })} /></Field>
            <Field label="Description"><input value={m.description} onChange={(e) => setM({ ...m, description: e.target.value })} /></Field>
            <Field label="Amount (negative = money out)"><input value={m.amount} onChange={(e) => setM({ ...m, amount: e.target.value })} placeholder="-1250.00" /></Field>
            <div className="field"><span>&nbsp;</span><button className="btn" onClick={() => { let amount = 0; try { amount = toCents(m.amount); } catch { return toast('Enter a valid amount', 'error'); } run('bank.addTxn', { bankAccountId: bankId, date: m.date, description: m.description, amount }, 'Bank transaction added').then((r) => { if (r !== undefined) setM({ ...m, description: '', amount: '' }); }); }}>Add</button></div>
          </div></Card>
          <Card title="Import CSV" pad>
            <textarea rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'date,description,amount\n2026-12-22,"CHECK 1042 ACME PAVING",-27000.00\n2026-12-23,DEPOSIT,12500.00'} />
            <div className="row" style={{ marginTop: 8 }}><button className="btn" disabled={!csv.trim()} onClick={() => { run<{ imported: number; skipped: string[] }>('bank.importCsv', { bankAccountId: bankId, text: csv }).then((r) => { if (r) { toast(`${r.imported} imported, ${r.skipped.length} skipped${r.skipped[0] ? ` — ${r.skipped[0]}` : ''}`, r.skipped.length ? 'error' : 'ok'); if (r.imported) setCsv(''); } }); }}>Import rows</button>
              <span className="muted small">Three columns: date (YYYY-MM-DD), description, amount. Quote values that contain commas. Exact duplicates are skipped.</span></div>
          </Card>
        </div></>}
      <Card title="Add bank account" pad><div className="form-grid">
        <Field label="Entity"><select value={nb.entityId} onChange={(e) => setNb({ ...nb, entityId: e.target.value })}>{scope.map((id) => <option key={id} value={id}>{s.entities.find((e) => e.id === id)?.name}</option>)}</select></Field>
        <Field label="Account name"><input value={nb.name} onChange={(e) => setNb({ ...nb, name: e.target.value })} /></Field>
        <Field label="Institution"><input value={nb.institution} onChange={(e) => setNb({ ...nb, institution: e.target.value })} /></Field>
        <Field label="Last 4 digits"><input value={nb.last4} maxLength={4} onChange={(e) => setNb({ ...nb, last4: e.target.value.replace(/\D/g, '') })} /></Field>
        <label className="row"><input type="checkbox" checked={nb.restricted} onChange={(e) => setNb({ ...nb, restricted: e.target.checked })} /> Restricted cash</label>
        <div><button className="btn" onClick={() => { run('bank.createAccount', nb, 'Bank account added').then((r) => { if (r !== undefined) setNb({ ...nb, name: '', institution: '', last4: '' }); }); }}>Add account</button></div>
      </div><p className="muted small" style={{ marginBottom: 0 }}>Each bank account maps to one cash GL account in its own entity (1000 operating or 1010 restricted). Only the last four digits are stored.</p></Card>
    </div>
  );
}

export function Reconciliation() {
  const { s, run, me, toast } = useCtx();
  const { banks, bankId, setBankId, bank } = useBank();
  const [dismissed, setDismissed] = useState<string[]>([]); const [je, setJe] = useState<ID | null>(null);
  const [manual, setManual] = useState<Record<ID, ID>>({}); const [cat, setCat] = useState<Record<ID, string>>({});
  const sum = useMemo(() => (bank ? reconSummary(s, bankId) : null), [s, bankId, bank]);
  const suggestions = useMemo(() => (bank ? suggestMatches(s, bankId) : []), [s, bankId, bank]);
  if (!bank || !sum) return <div><PageHead title="Reconciliation" /><p className="muted">No bank accounts in this scope.</p></div>;
  const live = suggestions.filter((m) => !dismissed.includes(m.txn.id + m.candidate.line.id));
  const suggestedTxn = new Set(live.map((m) => m.txn.id));
  const noSuggestion = sum.unmatchedBank.filter((t) => !suggestedTxn.has(t.id));
  const matched = s.bankTxns.filter((t) => t.bankAccountId === bankId && t.matchedLineId).sort((a, b) => (b.matchedAt ?? '').localeCompare(a.matchedAt ?? '')).slice(0, 15);
  const lines = cashLines(s, bankId);
  const expense = s.accounts.filter((a) => a.entityId === bank.entityId && a.active && (a.type === 'expense' || a.type === 'revenue')).sort((a, b) => a.number.localeCompare(b.number));
  const log = (subject: string, rec: string, confidence: number, outcome: 'accepted' | 'rejected') => { run('ai.log', { agent: 'Reconciliation (rules-v1)', subject, recommendation: rec, confidence, outcome }); };
  return (
    <div className="grid">
      <PageHead title="Reconciliation" sub="Match what the bank reported to what the books recorded. Matching links the two records; it never changes a posted journal entry.">
        <BankPicker banks={banks} value={bankId} onChange={(id) => { setBankId(id); setDismissed([]); }} />
      </PageHead>
      <div className="kpis">
        {[['Book balance (ledger)', sum.bookBalance], ['Less: uncleared ledger items', -sum.outstandingTotal], ['Adjusted book balance', sum.bookBalance - sum.outstandingTotal], ['Bank balance (reported)', sum.bankBalance], ['Less: unmatched bank items', -sum.unmatchedBankTotal], ['Adjusted bank balance', sum.bankBalance - sum.unmatchedBankTotal]].map(([l, v]) =>
          <div className="kpi" key={l as string} style={{ cursor: 'default' }}><div className="label">{l}</div><div className="value" style={{ fontSize: 16 }}>{fmt(v as number)}</div></div>)}
        <div className="kpi" style={{ cursor: 'default' }}><div className="label">Unexplained difference</div><div className="value" style={{ fontSize: 16 }}>{sum.difference === 0 ? <span className="pos">$0.00 ✓</span> : <span className="neg">{fmt(sum.difference)}</span>}</div></div>
      </div>
      <Card title={`Suggested matches (${live.length})`} right={<><Badge>rules engine · no LLM</Badge>{live.filter((m) => m.confidence >= 0.9).length > 1 && <button className="btn sm" onClick={async () => { for (const m of live.filter((x) => x.confidence >= 0.9)) { if ((await run('bank.acceptMatch', { txnId: m.txn.id, lineId: m.candidate.line.id })) === undefined) return; log(m.txn.id, `Match to ${m.candidate.je.id}`, m.confidence, 'accepted'); } toast('High-confidence matches accepted'); }}>Accept all ≥ 90%</button>}</>}>
        <Table rows={live} rowKey={(m) => m.txn.id} empty={sum.unmatchedBank.length ? 'No ledger line has the same amount as the remaining bank items.' : 'Nothing to match. Bank items arrive from Banking → simulated feed, CSV or manual entry.'} cols={[
          { header: 'Bank transaction', cell: (m) => <><div>{m.txn.date} · {m.txn.description}</div><div className="muted small">{m.txn.id}</div></> },
          { header: 'Ledger entry', cell: (m) => <><div>{m.candidate.je.date} · {m.candidate.je.memo}</div><button className="link mono small" onClick={() => setJe(m.candidate.je.id)}>{m.candidate.je.id}</button></> },
          { header: 'Amount', num: true, cell: (m) => <Money v={m.txn.amount} color /> },
          { header: 'Why', cell: (m) => <><Confidence v={m.confidence} /><ul className="plain small muted">{m.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></> },
          { header: '', cell: (m) => <div className="row"><button className="btn sm primary" onClick={() => run('bank.acceptMatch', { txnId: m.txn.id, lineId: m.candidate.line.id }, 'Matched').then((r) => { if (r !== undefined) log(m.txn.id, `Match to ${m.candidate.je.id}`, m.confidence, 'accepted'); })}>Accept</button>
            <button className="btn sm" onClick={() => { setDismissed([...dismissed, m.txn.id + m.candidate.line.id]); log(m.txn.id, `Match to ${m.candidate.je.id}`, m.confidence, 'rejected'); }}>Reject</button></div> },
        ]} />
      </Card>
      <Card title={`Bank items without a suggestion (${noSuggestion.length})`} right={<span className="muted small">Match by hand, or post the missing entry (fees, interest)</span>}>
        <Table rows={noSuggestion} rowKey={(t) => t.id} empty="None." cols={[{ header: 'Date', cell: (t) => t.date }, { header: 'Description', cell: (t) => t.description }, { header: 'Amount', num: true, cell: (t) => <Money v={t.amount} color /> },
          { header: 'Match to ledger line', cell: (t) => { const opts = sum.outstanding.filter((l) => l.signed === t.amount); return opts.length ? <div className="row"><select value={manual[t.id] ?? ''} onChange={(e) => setManual({ ...manual, [t.id]: e.target.value })}><option value="">Select…</option>{opts.map((l) => <option key={l.line.id} value={l.line.id}>{l.je.date} {l.je.memo.slice(0, 40)}</option>)}</select><button className="btn sm" disabled={!manual[t.id]} onClick={() => run('bank.acceptMatch', { txnId: t.id, lineId: manual[t.id] }, 'Matched')}>Match</button></div> : <span className="muted small">No uncleared ledger line for this amount</span>; } },
          { header: 'Or post as', cell: (t) => <div className="row"><select value={cat[t.id] ?? '6700'} onChange={(e) => setCat({ ...cat, [t.id]: e.target.value })}>{expense.map((a) => <option key={a.id} value={a.number}>{a.number} {a.name}</option>)}</select><button className="btn sm" onClick={() => run('bank.categorize', { txnId: t.id, accountNumber: cat[t.id] ?? '6700', memo: t.description.replace(/\s*\[SIMULATED.*\]/, '') }, 'Entry posted and matched')}>Post and match</button></div> }]} />
      </Card>
      <Card title={`Uncleared ledger items (${sum.outstanding.length})`} right={<span className="muted small">Outstanding checks and deposits in transit</span>}>
        <Table rows={sum.outstanding} rowKey={(l) => l.line.id} onRow={(l) => setJe(l.je.id)} empty="Every ledger cash line has cleared the bank." cols={[{ header: 'Date', cell: (l) => l.je.date }, { header: 'Entry', cell: (l) => <span className="mono">{l.je.id}</span> }, { header: 'Memo', cell: (l) => l.je.memo }, { header: 'Amount', num: true, cell: (l) => <Money v={l.signed} color />, foot: <Money v={sum.outstandingTotal} /> }]} />
      </Card>
      <BankReviewItems bankId={bankId} />
      <Card title="Recently matched">
        <Table rows={matched} rowKey={(t) => t.id} empty="No matches yet." cols={[{ header: 'Bank date', cell: (t) => t.date }, { header: 'Description', cell: (t) => t.description }, { header: 'Amount', num: true, cell: (t) => <Money v={t.amount} color /> },
          { header: 'Ledger entry', cell: (t) => { const l = lines.find((x) => x.line.id === t.matchedLineId); return l ? <button className="link mono" onClick={() => setJe(l.je.id)}>{l.je.id}</button> : ''; } },
          { header: 'Matched by', cell: (t) => s.users.find((u) => u.id === t.matchedBy)?.name }, { header: '', cell: (t) => <button className="btn sm" disabled={!me.roles.includes('controller') && !me.roles.includes('admin')} title="Controller only" onClick={() => run('bank.unmatch', { txnId: t.id }, 'Match removed')}>Unmatch</button> }]} />
      </Card>
      {je && <JeView id={je} onClose={() => setJe(null)} />}
    </div>
  );
}
