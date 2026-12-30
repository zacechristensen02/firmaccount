// The one interface the UI talks to. Two implementations:
//   LocalAppStore   demo mode — the engine runs in the browser and saves to local storage
//   RemoteAppStore  database mode — commands go to the server; state is whatever row-level security lets this person read
// Both accept the same named commands (src/commands.ts), so every screen works unchanged in either mode.
import { runCommand } from '../commands';
import { seedState } from '../domain/seed';
import { LocalStorageAdapter, Store, type PersistenceAdapter } from '../domain/store';
import { DomainError, type ID, type State } from '../domain/types';
import { assembleState, type RawRows } from './mapping';

export type RunResult = { ok: true; result: unknown } | { ok: false; code: string; message: string };
export interface AppStore {
  readonly mode: 'local' | 'remote';
  readonly label: string;
  getState(): State;
  subscribe(fn: () => void): () => void;
  /** Executes one named command. Never throws for a refusal; returns it. */
  run(name: string, input: unknown): Promise<RunResult>;
  /** Demo mode only: act as another demo user / restore the demo company. Absent when real sign-in is in use. */
  switchUser?(id: ID): void;
  resetDemo?(): void;
  /** Database mode only. */
  signOut?(): Promise<void>;
}

export class LocalAppStore implements AppStore {
  readonly mode = 'local' as const;
  private store: Store;
  constructor(adapter: PersistenceAdapter = new LocalStorageAdapter()) { this.store = new Store(adapter.load() ?? seedState(), adapter); }
  get label() { return this.store.storageLabel; }
  getState = () => this.store.getState();
  subscribe = (fn: () => void) => this.store.subscribe(fn);
  async run(name: string, input: unknown): Promise<RunResult> {
    try {
      // Clone the input so the command layer validates exactly what a server would receive over the wire.
      return { ok: true, result: this.store.transact((d, actor) => runCommand(d, actor, name, structuredClone(input))) ?? null };
    } catch (e) {
      if (e instanceof DomainError) return { ok: false, code: e.code, message: e.message };
      return { ok: false, code: 'unexpected', message: `Unexpected error: ${(e as Error).message}` };
    }
  }
  switchUser(id: ID) { this.store.transact((d) => { if (d.users.some((u) => u.id === id)) d.currentUserId = id; }); }
  resetDemo() { this.store.replace(seedState()); }
}

/** What database mode needs from the outside world. The Supabase implementation is in supabase.ts; tests supply their own. */
export interface Backend {
  /** Rows the signed-in person may read (the app_snapshot() database function). */
  snapshot(): Promise<RawRows & { me?: { id: string; org_id: string } | null }>;
  /** Sends a command to the server-side function. */
  command(name: string, input: unknown): Promise<RunResult>;
  signOut?(): Promise<void>;
}

export class RemoteAppStore implements AppStore {
  readonly mode = 'remote' as const;
  readonly label = 'Supabase database (row-level security)';
  private state: State | null = null;
  private listeners = new Set<() => void>();
  constructor(private backend: Backend) {}
  /** Loads state for the signed-in person. Throws if they are not linked to a user in any organization. */
  async refresh(): Promise<void> {
    const raw = await this.backend.snapshot();
    if (!raw.me) throw new DomainError('no_membership', 'This sign-in is not linked to a user in any organization. Ask an administrator to grant access.');
    const next = assembleState(raw);
    next.currentUserId = raw.me.id;
    this.state = next;
    this.listeners.forEach((l) => l());
  }
  getState = (): State => { if (!this.state) throw new Error('RemoteAppStore used before refresh()'); return this.state; };
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  async run(name: string, input: unknown): Promise<RunResult> {
    let r: RunResult;
    try { r = await this.backend.command(name, input); } catch (e) { return { ok: false, code: 'network', message: `Could not reach the server: ${(e as Error).message}` }; }
    // The server is the source of truth: after every accepted command, re-read what this person can see.
    if (r.ok) { try { await this.refresh(); } catch (e) { return { ok: false, code: 'refresh_failed', message: `Saved, but reloading failed: ${(e as Error).message}` }; } }
    return r;
  }
  signOut = async () => { await this.backend.signOut?.(); };
}
