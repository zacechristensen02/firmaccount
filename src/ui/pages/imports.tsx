// Data import: chart of accounts, opening balances and project budgets from CSV. Paste or choose a file, check the
// preview, then import. Nothing changes until the Import button is pressed, and each import is all or nothing.
import { useState } from 'react';
import { MAX_ROWS, previewAccounts, previewBalances, previewBudget, readAccounts, readBalances, readBudget } from '../../domain/imports';
import { fmt } from '../../domain/money';
import type { ID } from '../../domain/types';
import { Badge, Card, Field, PageHead, Tabs } from '../components';
import { useCtx } from '../ctx';

const EXAMPLE = {
  accounts: 'Number,Name,Type\n1150,Escrow Deposits,asset\n2400,Deferred Revenue,liability\n6950,Software Subscriptions,expense\n',
  balances: 'Account,Debit,Credit\n1000,"250,000.00",\n1400,"12,000.00",\n2100,,"8,500.00"\n3000,,"253,500.00"\n',
  budget: 'Cost code,Budget\n01-100,"1,500,000.00"\n02-100,"180,000.00"\n03-100,"420,000.00"\n09-100,"95,000.00"\n',
} as const;
const TONE = { new: 'ok', exists: 'info', same: 'info', change: 'warn', ok: 'ok', error: 'bad' } as const, WORD = { new: 'will be added', exists: 'already there', same: 'no change', change: 'will change', ok: 'ok', error: 'problem' } as const;

function Source({ text, setText, example }: { text: string; setText: (t: string) => void; example: string }) {
  const { toast } = useCtx();
  const pick = (f?: File) => { if (!f) return; if (f.size > 500_000) return toast('That file is larger than 500 KB', 'error'); f.text().then(setText, () => toast('The file could not be read', 'error')); };
  return (<>
    <div className="row" style={{ flexWrap: 'wrap' }}><input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} aria-label="Choose a CSV file" />
      <button className="btn sm" onClick={() => setText(example)}>Load an example</button>{text && <button className="btn sm" onClick={() => setText('')}>Clear</button>}
      <span className="muted small">The file is read in your browser. Up to {MAX_ROWS} rows.</span></div>
    <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} style={{ width: '100%', fontFamily: 'var(--mono, monospace)', fontSize: 12 }} placeholder="…or paste CSV here, with the column names in the first row" aria-label="CSV text" />
  </>);
}

export function DataImport() {
  const { s, me, scope, run, asOf } = useCtx();
  const [tab, setTab] = useState<'accounts' | 'balances' | 'budget'>('accounts');
  const entities = s.entities.filter((e) => scope.includes(e.id)), projects = s.projects.filter((p) => scope.includes(p.entityId));
  const [entityId, setEntityId] = useState<ID>(entities[0]?.id ?? ''); const [projectId, setProjectId] = useState<ID>(projects[0]?.id ?? ''); const [date, setDate] = useState(asOf);
  const [text, setText] = useState({ accounts: '', balances: '', budget: '' });
  // Always update from the latest value and for a named tab, so a finished import clears its own box and no other.
  const setFor = (key: 'accounts' | 'balances' | 'budget') => (t: string) => setText((prev) => ({ ...prev, [key]: t })), set = setFor(tab);
  const has = (...roles: string[]) => me.roles.includes('admin') || roles.some((r) => me.roles.includes(r as never));
  const ent = entities.find((e) => e.id === entityId) ?? entities[0], proj = projects.find((p) => p.id === projectId) ?? projects[0];

  const acc = readAccounts(text.accounts), accP = ent ? previewAccounts(s, ent.id, acc.rows) : [];
  const bal = readBalances(text.balances), balP = ent ? previewBalances(s, ent.id, date, bal.rows) : undefined;
  const bud = readBudget(text.budget), budP = proj ? previewBudget(s, proj.id, bud.rows) : [];
  const errs = (list: { status: string }[]) => list.filter((r) => r.status === 'error').length;
  const Problems = ({ list }: { list: string[] }) => (list.length ? <div className="note warn">{list.map((e) => <div key={e}>{e}</div>)}</div> : null);

  return (
    <div className="grid">
      <PageHead title="Data Import" sub="Bring starting data in from CSV: a chart of accounts, opening balances, and project budgets. Check the preview first. Nothing changes until you press Import, and each import either goes in whole or not at all." />
      {!ent && <div className="note warn">No entity is selected at the top of the page.</div>}
      <Tabs value={tab} onChange={setTab} tabs={[['accounts', 'Chart of accounts'], ['balances', 'Opening balances'], ['budget', 'Project budget']]} />

      {tab === 'accounts' && <Card title="Chart of accounts" pad>
        <div className="form-grid"><Field label="Entity"><select value={ent?.id} onChange={(e) => setEntityId(e.target.value)} aria-label="Entity">{entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field></div>
        <Source text={text.accounts} setText={set} example={EXAMPLE.accounts} /><Problems list={text.accounts ? acc.errors : []} />
        {accP.length > 0 && <><div className="table-wrap"><table><thead><tr><th>Row</th><th>Number</th><th>Name</th><th>Type</th><th>Result</th></tr></thead><tbody>
          {accP.map((r) => <tr key={r.line}><td className="muted">{r.line}</td><td className="mono">{r.number}</td><td>{r.name}</td><td>{r.type}</td><td><Badge tone={TONE[r.status]}>{WORD[r.status]}</Badge> <span className="small">{r.message}</span></td></tr>)}</tbody></table></div>
          <div className="row"><button className="btn primary" disabled={!has('controller') || errs(accP) > 0 || acc.errors.length > 0 || !accP.some((r) => r.status === 'new')} title={has('controller') ? '' : 'Controller'}
            onClick={() => run<{ created: number; skipped: number }>('import.accounts', { entityId: ent!.id, rows: acc.rows.map((r) => ({ number: r.number, name: r.name, type: r.type })) }, 'Chart of accounts imported').then((r) => { if (r !== undefined) setFor('accounts')(''); })}>Import {accP.filter((r) => r.status === 'new').length} new account{accP.filter((r) => r.status === 'new').length === 1 ? '' : 's'}</button>
            <span className="small">{errs(accP) > 0 ? <Badge tone="bad">{errs(accP)} row{errs(accP) === 1 ? '' : 's'} to fix first</Badge> : <span className="muted">{accP.filter((r) => r.status === 'exists').length} already in the chart and left as they are</span>}</span></div></>}
        <p className="muted small" style={{ marginBottom: 0 }}>Columns: <strong>Number</strong> (four digits), <strong>Name</strong>, and optionally <strong>Type</strong>. Numbers starting with 1 are assets, 2 liabilities, 3 equity, 4 revenue, and anything else expenses. Every entity already has the standard chart; this adds accounts to it. Existing accounts are never renamed or removed by an import. Needs the controller role.</p>
      </Card>}

      {tab === 'balances' && <Card title="Opening balances" pad>
        <div className="form-grid"><Field label="Entity"><select value={ent?.id} onChange={(e) => setEntityId(e.target.value)} aria-label="Entity">{entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
          <Field label="Balances as of"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="As of date" /></Field></div>
        <Source text={text.balances} setText={set} example={EXAMPLE.balances} /><Problems list={text.balances ? [...bal.errors, ...(balP?.blockers ?? [])] : (balP?.existing ? [balP.blockers[0]] : [])} />
        {balP && balP.rows.length > 0 && <><div className="table-wrap"><table><thead><tr><th>Row</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th><th>Result</th></tr></thead><tbody>
          {balP.rows.map((r) => <tr key={r.line}><td className="muted">{r.line}</td><td><span className="mono">{r.accountNumber}</span> {r.name}</td><td className="num">{r.debit ? fmt(r.debit) : ''}</td><td className="num">{r.credit ? fmt(r.credit) : ''}</td><td><Badge tone={r.warning ? 'warn' : TONE[r.status]}>{r.warning ? 'ok, with a note' : WORD[r.status]}</Badge> <span className="small">{r.message || r.warning}</span></td></tr>)}</tbody>
          <tfoot><tr><td colSpan={2}>Total {balP.totalDebit === balP.totalCredit ? <Badge tone="ok">balances</Badge> : <Badge tone="bad">out by {fmt(Math.abs(balP.totalDebit - balP.totalCredit))}</Badge>}</td><td className="num">{fmt(balP.totalDebit)}</td><td className="num">{fmt(balP.totalCredit)}</td><td /></tr></tfoot></table></div>
          <div className="row"><button className="btn primary" disabled={!has('controller') || errs(balP.rows) > 0 || bal.errors.length > 0 || balP.blockers.length > 0} title={has('controller') ? '' : 'Controller'}
            onClick={() => run('import.openingBalances', { entityId: ent!.id, date, rows: bal.rows.map((r) => ({ accountNumber: r.accountNumber, debit: r.debit, credit: r.credit })) }, 'Opening balances posted as one opening entry').then((r) => { if (r !== undefined) setFor('balances')(''); })}>Post opening balances of {fmt(balP.totalDebit)}</button>
            <span className="muted small">Posts one journal entry of kind “opening”, dated {date}, to {ent?.name}.</span></div></>}
        <p className="muted small" style={{ marginBottom: 0 }}>Columns: <strong>Account</strong> (the number; a name after it is ignored), <strong>Debit</strong>, <strong>Credit</strong>. Each row has one or the other, as a positive amount. Debits must equal credits to the cent: nothing is plugged to make it balance. An entity can have opening balances once; to replace them, reverse the opening entry under Journal Entries and import again. This <strong>posts to the general ledger</strong>. Needs the controller role. Sub-ledger detail (open bills, open invoices, retainage by contract) is not imported, so balances on those control accounts will not tie to their sub-ledgers until that detail is entered.</p>
      </Card>}

      {tab === 'budget' && <Card title="Project budget" pad>
        {!proj && <div className="note warn">There is no project in the entities selected at the top of the page. Choose another entity there, or create the project first under Projects.</div>}
        <div className="form-grid"><Field label="Project"><select value={proj?.id} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
        <Source text={text.budget} setText={set} example={EXAMPLE.budget} /><Problems list={text.budget ? bud.errors : []} />
        {budP.length > 0 && <><div className="table-wrap"><table><thead><tr><th>Row</th><th>Cost code</th><th className="num">Budget now</th><th className="num">In the file</th><th>Result</th></tr></thead><tbody>
          {budP.map((r) => <tr key={r.line}><td className="muted">{r.line}</td><td><span className="mono">{r.code}</span> {r.name}</td><td className="num">{r.current !== undefined ? fmt(r.current) : ''}</td><td className="num">{fmt(r.amount)}</td><td><Badge tone={TONE[r.status]}>{WORD[r.status]}</Badge> <span className="small">{r.message}</span></td></tr>)}</tbody>
          <tfoot><tr><td colSpan={3}>Total in the file</td><td className="num">{fmt(budP.reduce((a, r) => a + r.amount, 0))}</td><td /></tr></tfoot></table></div>
          <div className="row"><button className="btn primary" disabled={!has('pm', 'controller', 'executive') || errs(budP) > 0 || bud.errors.length > 0 || !budP.some((r) => r.status === 'new' || r.status === 'change')} title={has('pm', 'controller', 'executive') ? '' : 'Project manager, controller or executive'}
            onClick={() => run('import.budget', { projectId: proj!.id, rows: bud.rows.map((r) => ({ code: r.code, amount: r.amount })) }, 'Budget imported').then((r) => { if (r !== undefined) setFor('budget')(''); })}>Set {budP.filter((r) => r.status === 'new' || r.status === 'change').length} budget line{budP.filter((r) => r.status === 'new' || r.status === 'change').length === 1 ? '' : 's'}</button>
            {budP.some((r) => r.status === 'change') && <Badge tone="warn">{budP.filter((r) => r.status === 'change').length} existing original budget{budP.filter((r) => r.status === 'change').length === 1 ? '' : 's'} will change</Badge>}</div></>}
        <p className="muted small" style={{ marginBottom: 0 }}>Columns: <strong>Cost code</strong> (such as 03-100; a name after it is ignored) and <strong>Budget</strong>. Sets the original budget for each cost code on the project. Cost codes are not created by import. A line that already has budget revisions is locked and is refused, not overwritten. Budgets do not post to the general ledger. Needs the project manager, controller or executive role.</p>
      </Card>}
      <p className="muted small" style={{ margin: 0 }}>What is in a file is treated as data only: names and descriptions are stored as plain text. Not imported here: vendors, customers, open bills and invoices, contracts, bank history, or anything from another accounting system's export format. In this demo, imported data is saved in this browser only.</p>
    </div>
  );
}
