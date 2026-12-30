import { createContext, useContext, type ReactNode } from 'react';
import type { Store } from '../domain/store';
import type { ID, State, User } from '../domain/types';

export interface Ctx {
  store: Store; s: State; me: User;
  /** Entity ids currently in scope (selection ∩ the user's access). */
  scope: ID[]; scopeKey: string; setScopeKey(k: string): void; scopeLabel: string;
  asOf: string; page: string; params: Record<string, unknown>;
  go(page: string, params?: Record<string, unknown>): void;
  /** Runs a domain operation atomically; shows the error and returns undefined if it is refused. */
  act<T>(fn: (draft: State, actor: User) => T, okMessage?: string): T | undefined;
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
