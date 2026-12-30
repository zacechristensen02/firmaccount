import { useState } from 'react';
import { canAccess, verifyAuditChain } from '../../domain/core';
import { roleBalance } from '../../domain/ledger';
import { fmt, toCents } from '../../domain/money';
import type { ApprovalTier, EntityKind, Role } from '../../domain/types';
import { Badge, Card, CopyCsv, Field, Money, PageHead, Status, Table, Tabs } from '../components';
import { useCtx } from '../ctx';
import { ALL_NAV } from '../nav';

const ROLES: Role[] = ['accounting', 'pm', 'controller', 'executive', 'admin'];
const access = (e: string[] | 'all') => (e === 'all' ? { all: true } : { ids: e });

export function AdminEntities() {
  const { s, me, run, setScopeKey, asOf } = useCtx();
  const [f, setF] = useState({ name: '', kind: 'spe' as EntityKind, description: '' });
  return (
    <div className="grid">
      <PageHead title="Entities" sub="Each legal entity has its own chart of accounts, ledger, bank accounts, periods and access list. Balances are never shared between entities; money moves only through intercompany entries." />
      <Card><Table rows={s.entities.filter((e) => canAccess(me, e.id))} onRow={(e) => setScopeKey(e.id)} cols={[
        { header: 'Entity', cell: (e) => <><strong>{e.name}</strong> {e.fictional && <Badge tone="warn">fictional</Badge>}<div className="muted small">{e.description}</div></> }, { header: 'Type', cell: (e) => e.kind },
        { header: 'Ownership', cell: (e) => e.owners.map((o) => `${o.ownerEntityId ? s.entities.find((x) => x.id === o.ownerEntityId)?.name : o.ownerName} ${o.bps / 100}%`).join(' · ') },
        { header: 'Cash', num: true, cell: (e) => <Money v={roleBalance(s, [e.id], ['cash'], { to: asOf })} cents={false} /> }, { header: 'Closed through', cell: (e) => s.closedThrough[e.id] ?? '—' }, { header: 'Accounts', num: true, cell: (e) => s.accounts.filter((a) => a.entityId === e.id).length },
      ]} /><p className="muted small" style={{ padding: '0 14px 10px' }}>Click an entity to switch the whole application to it.</p></Card>
      <Card title="Create entity" pad><div className="form-grid">
        <Field label="Legal name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Example Yard SPE" /></Field>
        <Field label="Type"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as EntityKind })}><option value="spe">Single-purpose entity</option><option value="parent">Parent / holding</option><option value="development">Development company</option><option value="management">Management company</option><option value="investment">Investment vehicle / JV</option></select></Field>
        <Field label="Description"><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="field"><span>&nbsp;</span><button className="btn primary" onClick={() => { run<{ id: string }>('entity.create', f, 'Entity created with its own chart of accounts').then((e) => { if (e) { setF({ ...f, name: '', description: '' }); setScopeKey(e.id); } }); }}>Create entity</button></div>
      </div><p className="muted small" style={{ marginBottom: 0 }}>Requires controller or executive. Users with a restricted entity list do not gain access automatically. Recording ownership percentages for new entities is planned.</p></Card>
    </div>
  );
}

export function AdminUsers() {
  const { s, me, run } = useCtx();
  const isAdmin = me.roles.includes('admin');
  return (
    <div className="grid">
      <PageHead title="Users and Permissions" sub="Roles decide what a person may do; the entity list decides where. Both are checked inside the accounting engine on every operation, not just hidden in the interface." />
      <div className="note warn"><strong>Sign-in is simulated.</strong> There is no authentication in this build: the “Signed in as” menu in the top bar switches between demo users so you can exercise separation of duties. Real authentication (Supabase Auth with MFA) is the first step of connecting a database.</div>
      <Card><Table rows={s.users} cols={[{ header: 'User', cell: (u) => <><strong>{u.name}</strong>{u.id === me.id && <> <Badge tone="ok">you</Badge></>}<div className="muted small">{u.title}</div></> },
        { header: 'Roles', cell: (u) => <div className="row">{ROLES.map((r) => <label key={r} className="row small"><input type="checkbox" disabled={!isAdmin} checked={u.roles.includes(r)} onChange={(e) => run('user.updateAccess', { userId: u.id, roles: e.target.checked ? [...u.roles, r] : u.roles.filter((x) => x !== r), entityIds: access(u.entityIds) }, 'Roles updated')} />{r}</label>)}</div> },
        { header: 'Entity access', cell: (u) => <div className="row"><label className="row small"><input type="checkbox" disabled={!isAdmin} checked={u.entityIds === 'all'} onChange={(e) => run('user.updateAccess', { userId: u.id, roles: u.roles, entityIds: access(e.target.checked ? 'all' : s.entities.map((x) => x.id)) }, 'Access updated')} />All entities</label>
          {u.entityIds !== 'all' && s.entities.map((e) => <label key={e.id} className="row small"><input type="checkbox" disabled={!isAdmin} checked={(u.entityIds as string[]).includes(e.id)} onChange={(ev) => run('user.updateAccess', { userId: u.id, roles: u.roles, entityIds: access(ev.target.checked ? [...(u.entityIds as string[]), e.id] : (u.entityIds as string[]).filter((x) => x !== e.id)) }, 'Access updated')} />{e.name}</label>)}</div> }]} />
        {!isAdmin && <p className="muted small" style={{ padding: '0 14px 10px' }}>Only an administrator can change roles and access. Switch to Sam Ito to edit.</p>}</Card>
      <Card title="What each role can do" pad><ul className="plain">
        <li><strong>accounting</strong> — enter and submit bills, approve bills in the lowest tier, record payments and receipts, create invoices, post manual journal entries, reconcile.</li>
        <li><strong>pm</strong> — create projects, budgets, contracts and change orders; enter bills; approve bills in project-manager tiers.</li>
        <li><strong>controller</strong> — everything in accounting, plus: approve in controller tiers, verify vendor bank details, approve change orders and budget revisions, reverse entries, close periods, intercompany transfers, chart of accounts.</li>
        <li><strong>executive</strong> — approve top-tier bills, change orders and budget revisions; reopen closed periods; create entities; record payments.</li>
        <li><strong>admin</strong> — manage users and permissions. Administrators can also perform any role-restricted action; grant this role sparingly.</li>
      </ul><p className="muted small" style={{ marginBottom: 0 }}>Always enforced: the person who entered a bill cannot approve it, and one person cannot satisfy two approval roles on the same bill.</p></Card>
    </div>
  );
}

export function AdminWorkflows() {
  const { s, run, toast } = useCtx();
  const [tiers, setTiers] = useState(s.approvalTiers.map((t) => ({ upTo: t.upTo === null ? '' : (t.upTo / 100).toFixed(2), roles: t.roles, label: t.label })));
  const save = () => { let parsed: ApprovalTier[]; try { parsed = tiers.map((t, i) => ({ upTo: i === tiers.length - 1 ? null : toCents(t.upTo), roles: t.roles, label: t.label })); } catch { return toast('Each limit must be a valid dollar amount', 'error'); } run('workflow.setTiers', { tiers: parsed }, 'Approval tiers saved — applies to bills submitted from now on'); };
  return (
    <div className="grid">
      <PageHead title="Approval Workflows" sub="Vendor bills are routed by amount. Every role listed on a tier must approve, each from a different person, before the bill posts to the ledger." />
      <Card title="Bill approval tiers" right={<><button className="btn sm" onClick={() => setTiers([...tiers.slice(0, -1), { upTo: '', roles: ['controller'], label: 'New tier' }, tiers[tiers.length - 1]])}>Add tier</button><button className="btn primary sm" onClick={save}>Save tiers</button></>}>
        <div className="table-wrap"><table><thead><tr><th>Invoice total</th><th>Label</th><th>Required approver roles (all must approve)</th><th /></tr></thead><tbody>
          {tiers.map((t, i) => <tr key={i}>
            <td>{i === tiers.length - 1 ? <span>Above {tiers[i - 1]?.upTo ? fmt(Number(tiers[i - 1].upTo.replace(/,/g, '')) * 100 || 0, { cents: false }) : 'previous tier'}</span> : <span className="row">Up to $<input className="num" style={{ width: 120 }} value={t.upTo} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? { ...x, upTo: e.target.value } : x)))} /></span>}</td>
            <td><input value={t.label} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} style={{ width: '100%' }} /></td>
            <td><div className="row">{(['accounting', 'pm', 'controller', 'executive'] as Role[]).map((r) => <label key={r} className="row small"><input type="checkbox" checked={t.roles.includes(r)} onChange={(e) => setTiers(tiers.map((x, j) => (j === i ? { ...x, roles: e.target.checked ? [...x.roles, r] : x.roles.filter((y) => y !== r) } : x)))} />{r}</label>)}</div></td>
            <td>{tiers.length > 2 && i !== tiers.length - 1 && <button className="btn sm" onClick={() => setTiers(tiers.filter((_, j) => j !== i))}>Remove</button>}</td></tr>)}
        </tbody></table></div>
        <p className="muted small" style={{ padding: '0 14px 10px' }}>Requires controller or executive. Bills already awaiting approval keep the routing they were submitted with.</p>
      </Card>
      <Card title="Controls that are always on" pad><ul className="plain">
        <li>Separation of duties: the person who enters a bill cannot approve it; one person cannot fill two approval roles on one bill.</li>
        <li>Duplicate vendor invoice numbers are blocked; same vendor + same amount within 7 days is flagged.</li>
        <li>ACH and wire payments are blocked until a controller verifies the vendor's bank details.</li>
        <li>A bill can only be paid from a bank account of its own legal entity, never from restricted cash, and never for more than its open balance.</li>
        <li>Posted journal entries cannot be edited or deleted; closed periods reject new postings.</li>
      </ul><p className="muted small" style={{ marginBottom: 0 }}>Planned: rules by entity, project, vendor and budget availability; dual authorization on payments; escalation and reminder rules; transaction limits per user.</p></Card>
    </div>
  );
}

const INTEGRATIONS: [string, [string, 'simulated' | 'planned' | 'live', string][]][] = [
  ['Built in', [['CSV bank import', 'live', 'Parses pasted CSV in the browser. No external service.'], ['Simulated bank feed', 'simulated', 'Generates the bank side of ledger cash movements for testing reconciliation.'], ['AI rules engine', 'simulated', 'Local pattern-matching engine. No model provider is called.'], ['Browser storage', 'live', 'Demo persistence in this browser only.']]],
  ['Database and auth', [['Supabase (Postgres + Auth)', 'planned', 'Schema and RLS migrations are written and tested against PGlite; no project is connected. Needs SUPABASE_URL and keys.']]],
  ['AI providers', [['Claude (Anthropic API)', 'planned', 'Provider interface exists (src/ai/provider.ts). Needs a server-side key; never placed in client code.']]],
  ['Accounting', [['QuickBooks Online', 'planned', 'Integration mode: sync bills, payments and journal entries.'], ['Sage Intacct', 'planned', ''], ['Xero', 'planned', ''], ['NetSuite', 'planned', '']]],
  ['Property management', [['Yardi', 'planned', ''], ['AppFolio', 'planned', ''], ['Re-Leased', 'planned', ''], ['Buildium', 'planned', '']]],
  ['Construction', [['Procore', 'planned', 'Commitments, change orders, pay applications.'], ['Autodesk Construction Cloud', 'planned', '']]],
  ['Banking and payments', [['Plaid', 'planned', 'Live bank feeds to replace the simulated feed.'], ['Modern Treasury', 'planned', 'Payment initiation with dual authorization.'], ['Stripe', 'planned', '']]],
  ['Documents and communication', [['Google Drive', 'planned', ''], ['Microsoft OneDrive', 'planned', ''], ['Dropbox', 'planned', ''], ['Gmail / Outlook invoice intake', 'planned', 'Email-to-inbox with OCR.'], ['Slack / Teams', 'planned', 'Approval notifications.']]],
];
export function AdminIntegrations() {
  return (
    <div className="grid">
      <PageHead title="Integrations" sub="An honest catalogue. Nothing external is connected in this build, so there are no Connect buttons here — only what exists locally and what is planned." />
      {INTEGRATIONS.map(([group, items]) => <Card key={group} title={group}><Table rows={items} cols={[{ header: 'Integration', cell: (i) => i[0], width: 280 }, { header: 'Status', cell: (i) => <Status s={i[1]} />, width: 110 }, { header: 'Notes', cell: (i) => <span className="muted">{i[2]}</span> }]} /></Card>)}
      <p className="note">Status meanings — <strong>live</strong>: works against a real service or fully locally; <strong>sandbox</strong>: connected to a provider's test environment (none yet); <strong>simulated</strong>: behaviour is imitated locally and labeled; <strong>planned</strong>: not built.</p>
    </div>
  );
}

export function AdminAudit() {
  const { s, toast } = useCtx();
  const [tab, setTab] = useState<'audit' | 'ai'>('audit'); const [q, setQ] = useState(''); const [check, setCheck] = useState<null | 'ok' | number>(null);
  const rows = [...s.audit].reverse().filter((e) => !q || (e.action + e.detail + (e.ref ?? '')).toLowerCase().includes(q.toLowerCase()));
  const name = (id: string) => s.users.find((u) => u.id === id)?.name ?? id;
  return (
    <div className="grid">
      <PageHead title="Audit Logs" sub="Every state-changing operation appends an event. Each event's hash covers its contents and the previous event's hash, so an edit or deletion anywhere breaks the chain." />
      <Tabs value={tab} onChange={setTab} tabs={[['audit', `Activity log (${s.audit.length})`], ['ai', `AI recommendation history (${s.aiLog.length})`]]} />
      {tab === 'audit' && <>
        <div className="row"><input placeholder="Filter by action, detail or reference" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 300 }} />
          <button className="btn" onClick={() => { const r = verifyAuditChain(s); setCheck(r === null ? 'ok' : r); }}>Verify hash chain</button>
          {check === 'ok' && <Badge tone="ok">Chain intact — {s.audit.length} events verified (SHA-256)</Badge>}{typeof check === 'number' && <Badge tone="bad">Chain broken at event #{check}</Badge>}
          <CopyCsv toast={toast} header={['Seq', 'At', 'User', 'Action', 'Reference', 'Detail', 'Hash']} rows={rows.map((e) => [e.seq, e.at, name(e.userId), e.action, e.ref ?? '', e.detail, e.hash])} /></div>
        <Card><Table rows={rows.slice(0, 250)} rowKey={(e) => String(e.seq)} cols={[{ header: '#', cell: (e) => e.seq }, { header: 'When (UTC)', cell: (e) => <span className="nowrap">{e.at.slice(0, 19).replace('T', ' ')}</span> }, { header: 'User', cell: (e) => name(e.userId) }, { header: 'Action', cell: (e) => <span className="mono">{e.action}</span> },
          { header: 'Reference', cell: (e) => <span className="mono">{e.ref ?? ''}</span> }, { header: 'Detail', cell: (e) => e.detail }, { header: 'Hash', cell: (e) => <span className="mono faint" title={e.hash}>{e.hash.slice(0, 10)}…</span> }]} />
          {rows.length > 250 && <p className="muted small" style={{ padding: 10 }}>Showing the newest 250 of {rows.length}.</p>}</Card>
        <p className="note">Tamper-evident, not tamper-proof: in this browser-only build the log lives in local storage, where someone with access to the device could replace the whole log. In the database build the table is append-only (enforced by trigger) and the latest hash should be anchored outside the database.</p></>}
      {tab === 'ai' && <Card><Table rows={[...s.aiLog].reverse()} empty="No AI activity yet. Enter a bill, reconcile a bank account or ask the assistant a question." cols={[{ header: 'When (UTC)', cell: (e) => e.at.slice(0, 19).replace('T', ' ') }, { header: 'Agent', cell: (e) => e.agent }, { header: 'Subject', cell: (e) => e.subject },
        { header: 'Recommendation / answer', cell: (e) => e.recommendation }, { header: 'Confidence', num: true, cell: (e) => (e.outcome === 'info' ? '—' : `${Math.round(e.confidence * 100)}%`) }, { header: 'Human decision', cell: (e) => <Badge tone={e.outcome === 'accepted' ? 'ok' : e.outcome === 'rejected' ? 'bad' : e.outcome === 'modified' ? 'warn' : undefined}>{e.outcome === 'info' ? 'question answered' : e.outcome}</Badge> }]} /></Card>}
    </div>
  );
}

const LIMITS = [
  'Persistence is this browser\'s local storage: single device, single user at a time, clearable by the browser. It is a stand-in for the Postgres schema in db/migrations, which has not been applied to a hosted database.',
  'No real authentication, MFA, sessions, rate limiting or server-side API. All checks run in the browser, which a determined user could bypass; the same rules are implemented as database constraints and triggers for the server build.',
  'No AI model is connected. Classification, reconciliation suggestions, collections drafts and the assistant are deterministic rules.',
  'No documents: no uploads, OCR, PDF invoices, lien waivers or attachments. Invoice intake is typed or pasted text.',
  'Payments and bank feeds are simulated. Nothing connects to a bank or payment provider.',
  'Statement of cash flows, year-end close, depreciation, capitalized interest, recurring entries and cash-basis reporting are not built.',
  'Consolidation eliminates intercompany advances and investment-versus-capital only. Noncontrolling interests, equity-method investments and intercompany profit are not handled.',
  'A bill belongs to one legal entity. Splitting one invoice across entities, vendor credit memos, retainage release and voiding a payment are not built.',
  'Exports are Copy-CSV only; PDF and Excel export are not built. Dashboards are not customizable.',
  'Not production-ready and not audited. No SOC 2, GAAP-compliance or regulatory claim is made.',
];
export function AdminSettings() {
  const { s, store, toast, go } = useCtx();
  const [confirm, setConfirm] = useState(false);
  const order = ['live', 'partial', 'simulated', 'planned'] as const;
  const label = { live: 'Completed', partial: 'Partially implemented', simulated: 'Simulated', planned: 'Planned' };
  return (
    <div className="grid">
      <PageHead title="Settings" sub="Build status, storage and demo data." />
      <Card title="Build checklist" right={<span className="muted small">{order.map((o) => `${ALL_NAV.filter((n) => n.status === o).length} ${label[o].toLowerCase()}`).join(' · ')}</span>}>
        {order.map((o) => <div key={o}><div style={{ padding: '10px 14px 4px' }}><h3 style={{ margin: 0 }}>{label[o]}</h3></div>
          <Table rows={ALL_NAV.filter((n) => n.status === o)} onRow={(n) => go(n.id)} cols={[{ header: 'Module', cell: (n) => <>{n.group} › <strong>{n.label}</strong></>, width: 300 }, { header: 'What works today', cell: (n) => <span className="muted">{n.note}</span> }]} /></div>)}
      </Card>
      <Card title="Known limitations" pad><ul className="plain">{LIMITS.map((l) => <li key={l}>{l}</li>)}</ul></Card>
      <Card title="Data" pad>
        <dl className="kv"><dt>Storage</dt><dd>{store.label}</dd><dt>Size</dt><dd>{(JSON.stringify(s).length / 1024).toFixed(0)} KB · {s.journal.length} journal entries · {s.bills.length} bills · {s.audit.length} audit events</dd><dt>Company</dt><dd>Fictional demonstration group (8 entities)</dd></dl>
        <div className="row" style={{ marginTop: 10 }}>
          {!confirm ? <button className="btn danger" onClick={() => setConfirm(true)}>Reset demo data…</button> : <><span>This discards everything you entered in this browser and restores the original demo company.</span><button className="btn danger" onClick={() => { store.resetDemo?.(); setConfirm(false); toast('Demo data restored'); }}>Yes, reset</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></>}
          <button className="btn" onClick={() => navigator.clipboard.writeText(JSON.stringify(s)).then(() => toast('Full data set copied as JSON'), () => toast('Clipboard is not available', 'error'))}>Copy all data as JSON</button>
        </div>
      </Card>
    </div>
  );
}
