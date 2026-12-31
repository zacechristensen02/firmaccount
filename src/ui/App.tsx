import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { canAccess, today, user } from '../domain/core';
import type { AppStore } from '../data/appStore';
import { Badge, Modal } from './components';
import { CtxProvider, SCOPE_GROUPS, useCtx, type Ctx } from './ctx';
import { ALL_NAV, NAV, navItem } from './nav';
import { AdminAudit, AdminEntities, AdminIntegrations, AdminSettings, AdminUsers, AdminWorkflows } from './pages/admin';
import { Vendor1099, VendorCompliance } from './pages/apx';
import { Assistant } from './pages/assistant';
import { Banking, Reconciliation } from './pages/banking';
import { BudgetTransfers, Buyout, PotentialChanges } from './pages/commit';
import { Dashboard } from './pages/dashboard';
import { CashForecast } from './pages/forecast';
import { MonthEndAccruals } from './pages/accruals';
import { DataImport } from './pages/imports';
import { CamReconciliationPage, LeaseRentRoll, Leases } from './pages/leases';
import { OperatingBudgets } from './pages/opbudget';
import { PortfolioCash } from './pages/portfoliocash';
import { EntityTransfers } from './pages/transfers';
import { PortfolioAnalyticsPage, SavedReports } from './pages/savedreports';
import { CapitalCalls, Distributions, Waterfall, EquityContributions, InvestorAccounts } from './pages/equity';
import { Budgets, ChangeOrders, Contracts, JobCosting, Projects } from './pages/development';
import { Draws, Forecasting, Retainage } from './pages/phase2';
import { CapitalizedInterest, FixedAssets, PlaceInService, RecurringEntries, YearEndClose } from './pages/phase3';
import { ChartOfAccounts, GeneralLedger, JournalEntries, MonthEndClose } from './pages/ledger';
import { Notifications, Tasks } from './pages/overview';
import { Payables } from './pages/payables';
import { Debt, Portfolio, RentRoll } from './pages/realestate';
import { Receivables } from './pages/receivables';
import { Statements } from './pages/reports';

const PAGES: Record<string, () => ReactNode> = {
  dashboard: () => <Dashboard />, tasks: () => <Tasks />, notifications: () => <Notifications />, assistant: () => <Assistant />,
  gl: () => <GeneralLedger />, coa: () => <ChartOfAccounts />, journal: () => <JournalEntries />, 'ap-inbox': () => <Payables />, ar: () => <Receivables />,
  banking: () => <Banking />, reconciliation: () => <Reconciliation />, close: () => <div className="grid"><MonthEndClose /><YearEndClose /></div>, 'fixed-assets': () => <FixedAssets />, compliance: () => <VendorCompliance />, 'potential-changes': () => <PotentialChanges />, 'budget-transfers': () => <BudgetTransfers />, buyout: () => <Buyout />, 'cash-forecast': () => <CashForecast />, accruals: () => <MonthEndAccruals />, 'data-import': () => <DataImport />, leases: () => <Leases />, cam: () => <CamReconciliationPage />, investors: () => <InvestorAccounts />, 'capital-calls': () => <CapitalCalls />, distributions: () => <Distributions />, opex: () => <OperatingBudgets />, analytics: () => <PortfolioAnalyticsPage />, 'custom-reports': () => <SavedReports />, 'entity-transfers': () => <EntityTransfers />, 'cash-flow-forecasting': () => <PortfolioCash />, waterfall: () => <Waterfall />, equity: () => <EquityContributions />, 'vendor-1099': () => <Vendor1099 />, recurring: () => <RecurringEntries />,
  'cap-interest': () => <CapitalizedInterest />, 'in-service': () => <PlaceInService />,
  projects: () => <Projects />, budgets: () => <Budgets />, bva: () => <Budgets />, forecasting: () => <Forecasting />, 'job-costing': () => <JobCosting />,
  contracts: () => <Contracts />, 'purchase-orders': () => <Contracts only="po" />, 'change-orders': () => <ChangeOrders />, retainage: () => <Retainage />, draws: () => <Draws />,
  portfolio: () => <Portfolio />, tenants: () => <RentRoll />, 'rent-roll': () => <LeaseRentRoll />, debt: () => <Debt />,
  statements: () => <Statements />, consolidated: () => <Statements consolidated />,
  entities: () => <AdminEntities />, users: () => <AdminUsers />, workflows: () => <AdminWorkflows />, integrations: () => <AdminIntegrations />, audit: () => <AdminAudit />, 'admin-settings': () => <AdminSettings />,
};
const hashPage = () => { const h = location.hash.replace('#', ''); return navItem(h) ? h : 'dashboard'; };

export function App({ store }: { store: AppStore }) {
  const s = useSyncExternalStore(store.subscribe, store.getState);
  const me = user(s, s.currentUserId);
  const [scopeKey, setScopeKey] = useState('all');
  const [route, setRoute] = useState<{ page: string; params: Record<string, unknown> }>({ page: hashPage(), params: {} });
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 900);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => { try { return (localStorage.getItem('ledgerline.theme') as 'light' | 'dark') || 'light'; } catch { return 'light'; } });
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'ok' | 'error' }[]>([]);
  const [palette, setPalette] = useState(false);
  const toastId = useRef(0);

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('ledgerline.theme', theme); } catch { /* ignore */ } }, [theme]);
  useEffect(() => { const h = () => setRoute((r) => (r.page === hashPage() ? r : { page: hashPage(), params: {} })); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); } }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);

  const toast = useCallback((msg: string, kind: 'ok' | 'error' = 'ok') => {
    const id = ++toastId.current; setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  const go = useCallback((page: string, params: Record<string, unknown> = {}) => {
    setRoute({ page, params }); if (location.hash !== '#' + page) location.hash = page;
    if (window.innerWidth < 900) setCollapsed(true);
    document.querySelector('.content')?.scrollTo(0, 0);
  }, []);
  const run = useCallback(async <T,>(name: string, input: unknown, ok?: string): Promise<T | undefined> => {
    const r = await store.run(name, input);
    if (!r.ok) { toast(r.message, 'error'); return undefined; }
    if (ok) toast(ok);
    return (r.result ?? null) as T;
  }, [store, toast]);

  const scope = useMemo(() => {
    const wanted = scopeKey === 'all' ? s.entities.map((e) => e.id) : SCOPE_GROUPS.find((g) => g.key === scopeKey)?.ids ?? [scopeKey];
    return wanted.filter((id) => s.entities.some((e) => e.id === id) && canAccess(me, id));
  }, [scopeKey, s.entities, me]);
  const scopeLabel = scopeKey === 'all' ? (me.entityIds === 'all' ? 'All entities (consolidated)' : 'All entities I can access') : SCOPE_GROUPS.find((g) => g.key === scopeKey)?.label.replace('Group: ', '') ?? s.entities.find((e) => e.id === scopeKey)?.name ?? scopeKey;
  const ctx: Ctx = { store, s, me, scope, scopeKey, setScopeKey, scopeLabel, asOf: today(), page: route.page, params: route.params, go, run, toast };
  const item = navItem(route.page)!;
  const render = Object.prototype.hasOwnProperty.call(PAGES, route.page) ? PAGES[route.page] : null;

  return (
    <CtxProvider value={ctx}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <nav className="sidebar" aria-label="Main navigation" hidden={collapsed}>
          <div className="brand"><span className="brand-mark">F</span>Firmaccount <span className="faint small" style={{ fontWeight: 400 }}>working name</span></div>
          {NAV.map((g) => (
            <div className="nav-group" key={g.group}>
              <div>{g.group}</div>
              {g.items.map((i) => (
                <button key={i.id} className={`nav-item ${route.page === i.id ? 'active' : ''}`} onClick={() => go(i.id)} title={i.note}>
                  <span>{i.label}</span>{i.status === 'planned' && <span className="tag">planned</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="main">
          <div className="demo-banner">{store.mode === 'local' ? 'Demo mode: fictional data saved in this browser only. ' : 'Database mode. '}All demo companies, people, lenders, tenants and amounts are invented. Payments and bank feeds are simulated — no money moves.</div>
          <header className="topbar">
            <button className="btn" onClick={() => setCollapsed((c) => !c)} aria-label="Toggle navigation">☰</button>
            <select value={scopeKey} onChange={(e) => setScopeKey(e.target.value)} aria-label="Entity scope" style={{ maxWidth: 260 }}>
              <option value="all">{me.entityIds === 'all' ? 'All entities (consolidated)' : 'All entities I can access'}</option>
              <optgroup label="Legal entities">{s.entities.filter((e) => canAccess(me, e.id)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>
              <optgroup label="Groups">{SCOPE_GROUPS.filter((g) => g.ids.some((id) => canAccess(me, id))).map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}</optgroup>
            </select>
            <button className="btn muted" onClick={() => setPalette(true)} style={{ minWidth: 200, textAlign: 'left' }}>Search or jump to… <span className="faint">Ctrl K</span></button>
            <span className="spacer" />
            <span className="muted small">As of {ctx.asOf}</span>
            <button className="btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? 'Dark' : 'Light'}</button>
            {store.switchUser ? (
              <label className="row small"><span className="muted">Signed in as (simulated)</span>
                <select value={me.id} onChange={(e) => { store.switchUser!(e.target.value); setScopeKey('all'); }} aria-label="Switch user">
                  {s.users.map((u) => <option key={u.id} value={u.id}>{u.name} — {u.title}</option>)}
                </select>
              </label>
            ) : (
              <span className="row small"><span className="muted">Signed in as</span> <strong>{me.name}</strong>{store.signOut && <button className="btn sm" onClick={() => store.signOut!().then(() => location.reload())}>Sign out</button>}</span>
            )}
          </header>
          <main className="content">
            {render ? render() : <Planned id={route.page} />}
            {render && item.status !== 'live' && <p className="note" style={{ marginTop: 16 }}><Badge tone={item.status === 'planned' ? undefined : 'info'}>{item.status}</Badge> {item.note}</p>}
          </main>
        </div>
      </div>
      {palette && <Palette onClose={() => setPalette(false)} />}
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>{t.msg}</div>)}</div>
    </CtxProvider>
  );
}

function Planned({ id }: { id: string }) {
    const n = navItem(id)!;
    return (
      <div>
        <div className="page-head"><div><h1>{n.label}</h1><p>This module is not built yet. It is listed so the product map is complete, and it contains no controls that pretend to work.</p></div><Badge>planned</Badge></div>
        <div className="card pad"><h3>What is planned</h3><p style={{ margin: 0 }}>{n.note}</p></div>
      </div>
    );
  }

function Palette({ onClose }: { onClose: () => void }) {
    const { s, me, go, setScopeKey } = useCtx();
    const [q, setQ] = useState('');
    const results = useMemo(() => {
      const t = q.trim().toLowerCase(); if (!t) return ALL_NAV.slice(0, 8).map((n) => ({ label: n.label, kind: n.group, run: () => go(n.id) }));
      const vis = (id: string) => canAccess(me, id);
      const out: { label: string; kind: string; run: () => void }[] = [];
      for (const n of ALL_NAV) if (n.label.toLowerCase().includes(t)) out.push({ label: n.label, kind: 'Page', run: () => go(n.id) });
      for (const v of s.vendors) if (v.name.toLowerCase().includes(t)) out.push({ label: v.name, kind: 'Vendor', run: () => go('ap-inbox', { tab: 'vendors', q: v.name }) });
      for (const b of s.bills) if (vis(b.entityId) && (b.invoiceNumber.toLowerCase().includes(t) || b.id.toLowerCase().includes(t))) out.push({ label: `${b.invoiceNumber} — ${s.vendors.find((v) => v.id === b.vendorId)?.name}`, kind: 'Bill', run: () => go('ap-inbox', { bill: b.id }) });
      for (const c of s.customers) if (vis(c.entityId) && c.name.toLowerCase().includes(t)) out.push({ label: c.name, kind: 'Customer', run: () => go('ar', { q: c.name }) });
      for (const p of s.projects) if (vis(p.entityId) && p.name.toLowerCase().includes(t)) out.push({ label: p.name, kind: 'Project', run: () => go('budgets', { project: p.id }) });
      for (const c of s.contracts) if (vis(c.entityId) && (c.number.toLowerCase().includes(t) || c.title.toLowerCase().includes(t))) out.push({ label: `${c.number} — ${c.title}`, kind: 'Contract', run: () => go('contracts', { contract: c.id }) });
      for (const j of s.journal) if (vis(j.entityId) && (j.id.toLowerCase() === t || j.memo.toLowerCase().includes(t))) out.push({ label: `${j.id} — ${j.memo}`, kind: 'Journal entry', run: () => go('journal', { je: j.id }) });
      for (const e of s.entities) if (vis(e.id) && e.name.toLowerCase().includes(t)) out.push({ label: e.name, kind: 'Entity scope', run: () => setScopeKey(e.id) });
      return out.slice(0, 14);
    }, [q, s, me, go, setScopeKey]);
    return (
      <Modal title="Search and commands" onClose={onClose}>
        <input autoFocus placeholder="Type a page, vendor, invoice number, project, contract, journal entry…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) { results[0].run(); onClose(); } }} />
        <div>{results.length === 0 && <p className="muted">No matches.</p>}
          {results.map((r, i) => <button key={i} className="nav-item" onClick={() => { r.run(); onClose(); }}><span>{r.label}</span><span className="tag">{r.kind}</span></button>)}</div>
      </Modal>
    );
  }
