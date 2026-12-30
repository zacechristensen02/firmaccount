// Shared primitives: ids, authorization, tamper-evident audit log, chart-of-accounts template.
import { DomainError, type Account, type AccountRole, type AccountType, type ID, type Role, type State, type User } from './types';

export function nextId(s: State, prefix: string): ID {
  s.seq[prefix] = (s.seq[prefix] ?? 0) + 1;
  return `${prefix}-${String(s.seq[prefix]).padStart(5, '0')}`;
}
export const fail = (code: string, msg: string): never => { throw new DomainError(code, msg); };
export function must<T>(x: T | undefined | null, what: string): T {
  if (x === undefined || x === null) throw new DomainError('not_found', `${what} not found`);
  return x;
}
/** Today's date in the viewer's local time zone (not UTC), as YYYY-MM-DD. */
export const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const addDays = (d: string, n: number): string => {
  const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

// ---------- Authorization (enforced inside every domain operation, not in the UI) ----------
export const user = (s: State, id: ID): User => must(s.users.find((u) => u.id === id), `User ${id}`);
export const canAccess = (u: User, entityId: ID): boolean => u.entityIds === 'all' || u.entityIds.includes(entityId);
export const hasRole = (u: User, ...roles: Role[]): boolean => u.roles.includes('admin') || roles.some((r) => u.roles.includes(r));
export function assertAccess(u: User, entityId: ID): void {
  if (!canAccess(u, entityId)) fail('forbidden_entity', `${u.name} does not have access to entity ${entityId}`);
}
export function assertRole(u: User, action: string, ...roles: Role[]): void {
  if (!hasRole(u, ...roles)) fail('forbidden_role', `${u.name} (${u.roles.join(', ')}) is not permitted to ${action}`);
}
/** Entities the user may see, intersected with a requested scope. */
export const visibleEntityIds = (s: State, u: User, scope?: ID[]): ID[] =>
  s.entities.map((e) => e.id).filter((id) => canAccess(u, id) && (!scope || scope.includes(id)));

// ---------- SHA-256 (synchronous, dependency-free) for the hash-chained audit log ----------
const K = new Uint32Array(64);
(() => {
  let n = 0;
  for (let c = 2; n < 64; c++) {
    let p = true;
    for (let i = 2; i * i <= c; i++) if (c % i === 0) { p = false; break; }
    if (p) K[n++] = (Math.cbrt(c) * 2 ** 32) >>> 0;
  }
})();
export function sha256(msg: string): string {
  const bytes = new TextEncoder().encode(msg);
  const len = bytes.length, total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total); buf.set(bytes); buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor((len * 8) / 2 ** 32)); dv.setUint32(total - 4, (len * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

export function audit(s: State, userId: ID, action: string, detail: string, opts: { entityId?: ID; ref?: string } = {}): void {
  const prev = s.audit[s.audit.length - 1];
  const seq = (prev?.seq ?? 0) + 1, at = new Date().toISOString(), prevHash = prev?.hash ?? 'GENESIS';
  const hash = sha256([seq, at, userId, action, opts.entityId ?? '', opts.ref ?? '', detail, prevHash].join('|'));
  s.audit.push({ seq, at, userId, action, detail, entityId: opts.entityId, ref: opts.ref, prevHash, hash });
}
/** Recomputes the chain. Returns the first broken sequence number, or null if intact. */
export function verifyAuditChain(s: State): number | null {
  let prevHash = 'GENESIS';
  for (const e of s.audit) {
    const h = sha256([e.seq, e.at, e.userId, e.action, e.entityId ?? '', e.ref ?? '', e.detail, prevHash].join('|'));
    if (e.prevHash !== prevHash || e.hash !== h) return e.seq;
    prevHash = e.hash;
  }
  return null;
}

// ---------- Chart of accounts template (instantiated per entity; each entity owns its own copy) ----------
export const COA_TEMPLATE: [string, string, AccountType, AccountRole?][] = [
  ['1000', 'Operating Cash', 'asset', 'cash'],
  ['1010', 'Restricted Cash', 'asset', 'restricted_cash'],
  ['1200', 'Accounts Receivable', 'asset', 'ar'],
  ['1300', 'Due from Affiliates', 'asset', 'ic_receivable'],
  ['1400', 'Prepaid Expenses', 'asset'],
  ['1450', 'Real Estate Inventory — Held for Sale', 'asset', 'inventory'],
  ['1500', 'Land', 'asset', 'land'],
  ['1510', 'Construction in Progress', 'asset', 'cip'],
  ['1600', 'Buildings & Improvements', 'asset', 'building'],
  ['1690', 'Accumulated Depreciation', 'asset', 'accum_dep'],
  ['1800', 'Investment in Subsidiaries', 'asset', 'investment'],
  ['2000', 'Accounts Payable', 'liability', 'ap'],
  ['2050', 'Retainage Payable', 'liability', 'retainage'],
  ['2100', 'Accrued Liabilities', 'liability'],
  ['2150', 'Unapplied Customer Cash', 'liability', 'unapplied_cash'],
  ['2200', 'Tenant Security Deposits', 'liability', 'deposits'],
  ['2300', 'Due to Affiliates', 'liability', 'ic_payable'],
  ['2500', 'Construction Loan Payable', 'liability', 'debt'],
  ['2600', 'Mortgage Notes Payable', 'liability', 'debt'],
  ['3000', 'Contributed Capital', 'equity', 'capital'],
  ['3100', 'Distributions', 'equity', 'distributions'],
  ['3200', 'Retained Earnings', 'equity', 'retained_earnings'],
  ['4000', 'Rental Revenue', 'revenue', 'rental_revenue'],
  ['4100', 'Tenant Reimbursements (CAM/NNN)', 'revenue', 'rental_revenue'],
  ['4200', 'Development Fee Revenue', 'revenue', 'other_revenue'],
  ['4300', 'Management Fee Revenue', 'revenue', 'other_revenue'],
  ['6000', 'Property Operating Expenses', 'expense', 'opex'],
  ['6100', 'Repairs & Maintenance', 'expense', 'opex'],
  ['6200', 'Property Taxes', 'expense', 'opex'],
  ['6300', 'Property Insurance', 'expense', 'opex'],
  ['6400', 'Property Management Fees', 'expense', 'opex'],
  ['6500', 'Professional Fees', 'expense', 'ga'],
  ['6600', 'General & Administrative', 'expense', 'ga'],
  ['6700', 'Bank Fees', 'expense', 'ga'],
  ['7000', 'Interest Expense', 'expense', 'interest'],
  ['7100', 'Depreciation Expense', 'expense', 'depreciation'],
  ['7900', 'Loss (Gain) on Disposal of Assets', 'expense', 'disposal'],
];
export const accountId = (entityId: ID, number: string): ID => `${entityId}:${number}`;
export function instantiateCoa(s: State, entityId: ID): void {
  for (const [number, name, type, role] of COA_TEMPLATE) {
    if (!s.accounts.some((a) => a.id === accountId(entityId, number)))
      s.accounts.push({ id: accountId(entityId, number), entityId, number, name, type, role, active: true });
  }
}
export const account = (s: State, entityId: ID, number: string): Account =>
  must(s.accounts.find((a) => a.id === accountId(entityId, number)), `Account ${number} in entity ${entityId}`);
export const accountByRole = (s: State, entityId: ID, role: AccountRole): Account =>
  must(s.accounts.find((a) => a.entityId === entityId && a.role === role), `Account with role ${role} in ${entityId}`);
