import { createContext, useContext, type ReactNode } from 'react';
import type { AppStore } from '../data/appStore';
import type { ID, State, User } from '../domain/types';

export interface Ctx {
  store: AppStore; s: State; me: User;
  /** Entity ids currently in scope (selection ∩ the user's access). */
  scope: ID[]; scopeKey: string; setScopeKey(k: string): void; scopeLabel: string;
  asOf: string; page: string; params: Record<string, unknown>;
  go(page: string, params?: Record<string, unknown>): void;
  /**
   * Runs one named command (see src/commands.ts) atomically, in the browser (demo mode) or on the server (database mode).
   * Resolves to the command's result — null for commands that return nothing — or to undefined if it was refused,
   * in which case the reason has already been shown to the user.
   */
  run<T = unknown>(name: string, input: unknown, okMessage?: string): Promise<T | undefined>;
  toast(msg: string, kind?: 'ok' | 'error'): void;
}
const C = createContext<Ctx | null>(null);
export const CtxProvider = ({ value, children }: { value: Ctx; children: ReactNode }) => <C.Provider value={value}>{children}</C.Provider>;
export const useCtx = (): Ctx => { const c = useContext(C); if (!c) throw new Error('No context'); return c; };

export const SCOPE_GROUPS: { key: string; label: string; ids: ID[] }[] = [
  { key: 'grp:properties', label: 'Group: Operating properties', ids: ['E-GENEVA', 'E-FREEDOM'] },
  { key: 'grp:development', label: 'Group: Development projects', ids: ['E-PAYSON', 'E-VG'] },
  { key: 'grp:services', label: 'Group: Service companies', ids: ['E-DEV', 'E-MGMT'] },
];
