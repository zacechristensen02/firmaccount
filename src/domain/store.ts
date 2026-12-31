// Application state container. All writes go through transact(), which is the unit of atomicity:
// the operation runs against a deep copy and is committed only if it finishes without throwing.
import { user } from './core';
import type { State, User } from './types';

export const SCHEMA_VERSION = 20;

export function emptyState(): State {
  return {
    version: SCHEMA_VERSION, seq: {}, users: [], currentUserId: '', entities: [], accounts: [], journal: [], closedThrough: {}, idempotency: {},
    vendors: [], customers: [], bills: [], payments: [], arInvoices: [], receipts: [], bankAccounts: [], bankTxns: [],
    projects: [], costCodes: [], budgetLines: [], contracts: [], changeOrders: [], loans: [], properties: [],
    retainageReleases: [], lienWaivers: [], draws: [],
    interestAccruals: [], serviceTransfers: [], fixedAssets: [], depreciationRuns: [], yearCloses: [], recurringTemplates: [], vendorCredits: [], potentialChanges: [], budgetTransfers: [], costSpreads: [], accrualWorksheets: [], poReceipts: [], billAllocations: [], storedEntries: [], leases: [], leaseBillings: [], camReconciliations: [], loanPayments: [], covenants: [], covenantTests: [], investors: [], equityCommitments: [], capitalCalls: [], capitalReceipts: [], distributions: [], waterfallTerms: [], operatingBudgets: [], varianceNotes: [], cashPlanItems: [], cashMinimums: [], entityTransfers: [], savedReports: [], reportPackages: [], packageRuns: [], complianceRules: [],   // a rule with no row behaves as "warn"
    approvalTiers: [], audit: [], aiLog: [],
  };
}

/** Storage boundary. The hosted demo uses browser storage; a Supabase/Postgres adapter implements the same interface. */
export interface PersistenceAdapter { load(): State | null; save(s: State): void; clear(): void; readonly label: string }

export class MemoryAdapter implements PersistenceAdapter {
  label = 'In-memory (not saved)'; private s: State | null = null;
  load() { return this.s; } save(s: State) { this.s = s; } clear() { this.s = null; }
}
export class LocalStorageAdapter implements PersistenceAdapter {
  label = 'This browser (localStorage)';
  constructor(private key = 'ledgerline.state.v' + SCHEMA_VERSION) {}
  load(): State | null {
    try {
      const raw = localStorage.getItem(this.key);
      if (raw) { const s = JSON.parse(raw) as State; return s.version === SCHEMA_VERSION ? s : null; }
      // Data saved by an earlier build is carried forward: it gains the newer collections, empty. Entries it already
      // holds are untouched. "Reset demo data" loads the current demo company instead.
      for (const v of [19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3]) {
        const old = localStorage.getItem('ledgerline.state.v' + v);
        if (!old) continue;
        const s = JSON.parse(old) as State;
        if (s.version !== v) continue;
        return { ...emptyState(), ...s, version: SCHEMA_VERSION };
      }
      return null;
    } catch { return null; }
  }
  save(s: State): void { try { localStorage.setItem(this.key, JSON.stringify(s)); } catch { /* storage unavailable: app keeps working in memory */ } }
  clear(): void { try { localStorage.removeItem(this.key); } catch { /* ignore */ } }
}

export class Store {
  private listeners = new Set<() => void>();
  constructor(private state: State, private adapter: PersistenceAdapter = new MemoryAdapter()) {}
  getState = (): State => this.state;
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  get storageLabel(): string { return this.adapter.label; }
  /** Atomic write. `fn` receives a private draft and the acting user; throwing discards every change it made. */
  transact<T>(fn: (draft: State, actor: User) => T): T {
    const draft = structuredClone(this.state);
    const result = fn(draft, user(draft, draft.currentUserId));
    this.state = draft;
    this.adapter.save(draft);
    this.listeners.forEach((l) => l());
    return result;
  }
  replace(next: State): void { this.state = next; this.adapter.save(next); this.listeners.forEach((l) => l()); }
}
