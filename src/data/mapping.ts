// How the engine's State maps to database tables. Shared by the server (which reads and writes rows) and by the
// browser in database mode (which only assembles rows it was allowed to read).
// Column names are the snake_case of the TypeScript field names, so this file only lists each collection's table,
// its child tables, and the few fields that are stored differently.
import { emptyState, SCHEMA_VERSION } from '../domain/store';
import type { State } from '../domain/types';

export type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Child { field: string; table: string; fk: string; /** replace: delete + reinsert when the parent changes. append: only new rows are ever written. */ mode: 'replace' | 'append' }
export interface Collection {
  key: keyof State; table: string; idField?: string; children?: Child[];
  /** append-only at the application layer: a change to an existing row is refused before it reaches the database */
  frozen?: boolean;
  toRow?(o: Obj, s: State): Obj; fromRow?(o: Obj, s: State): Obj;
}

export const snake = (k: string) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const KEEP_NULL = new Set(['upTo']);
export function toDb(o: Obj): Obj { const r: Obj = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined) r[snake(k)] = v; return r; }
export function fromDb(r: Obj): Obj {
  const o: Obj = {};
  for (const [k, v] of Object.entries(r)) { const key = camel(k); if (k === 'org_id' || k === 'ord' || k === 'position') continue; if (v !== null || KEEP_NULL.has(key)) o[key] = v; }
  return o;
}

// Order matters: a collection may only reference collections listed before it (foreign keys).
export const COLLECTIONS: Collection[] = [
  { key: 'users', table: 'app_users' }, // auth_user_id is managed outside the engine and never read or written here
  { key: 'entities', table: 'entities', children: [{ field: 'owners', table: 'entity_ownership', fk: 'entity_id', mode: 'replace' }],
    toRow: (o, s) => ({ ...o, closedThrough: s.closedThrough[o.id] ?? null }),
    fromRow: (o, s) => { if (o.closedThrough) s.closedThrough[o.id] = o.closedThrough; delete o.closedThrough; return o; } },
  { key: 'accounts', table: 'accounts' },
  { key: 'vendors', table: 'vendors' },
  { key: 'properties', table: 'properties' },
  { key: 'customers', table: 'customers' },
  { key: 'loans', table: 'loans' },
  { key: 'costCodes', table: 'cost_codes' },
  { key: 'projects', table: 'projects' },
  { key: 'budgetLines', table: 'budget_lines', children: [{ field: 'revisions', table: 'budget_revisions', fk: 'budget_line_id', mode: 'append' }] },
  { key: 'contracts', table: 'contracts', children: [{ field: 'lines', table: 'contract_lines', fk: 'contract_id', mode: 'replace' }] },
  { key: 'changeOrders', table: 'change_orders' },
  { key: 'costSpreads', table: 'cost_spreads', children: [{ field: 'months', table: 'cost_spread_months', fk: 'spread_id', mode: 'replace' }] },
  { key: 'potentialChanges', table: 'potential_changes' },
  { key: 'budgetTransfers', table: 'budget_transfers' },
  { key: 'journal', table: 'journal_entries', frozen: true, children: [{ field: 'lines', table: 'journal_lines', fk: 'entry_id', mode: 'append' }],
    // `reversedById` is derived from the reversing entry's reverses_id, so the original row is never touched.
    toRow: (o) => { const { source, reversedById: _derived, ...rest } = o; return { ...rest, sourceType: source.type, sourceId: source.id ?? null }; },
    fromRow: (o) => { const { sourceType, sourceId, status: _status, ...rest } = o; return { ...rest, source: sourceId ? { type: sourceType, id: sourceId } : { type: sourceType } }; } },
  { key: 'poReceipts', table: 'po_receipts', frozen: true },
  { key: 'accrualWorksheets', table: 'accrual_worksheets', children: [{ field: 'lines', table: 'accrual_lines', fk: 'worksheet_id', mode: 'replace' }] },
  { key: 'bills', table: 'bills', children: [{ field: 'lines', table: 'bill_lines', fk: 'bill_id', mode: 'append' }, { field: 'approvals', table: 'bill_approvals', fk: 'bill_id', mode: 'replace' }] },
  { key: 'billAllocations', table: 'bill_allocations' },
  { key: 'storedEntries', table: 'stored_entries', frozen: true },
  { key: 'bankAccounts', table: 'bank_accounts' },
  { key: 'payments', table: 'payments' },
  { key: 'loanPayments', table: 'loan_payments' },
  { key: 'covenants', table: 'covenants' },
  { key: 'covenantTests', table: 'covenant_tests', frozen: true },
  { key: 'investors', table: 'investors' },
  { key: 'equityCommitments', table: 'equity_commitments' },
  { key: 'waterfallTerms', table: 'waterfall_terms' },
  { key: 'capitalCalls', table: 'capital_calls', children: [{ field: 'lines', table: 'capital_call_lines', fk: 'call_id', mode: 'replace' }] },
  { key: 'capitalReceipts', table: 'capital_receipts', frozen: true },
  { key: 'distributions', table: 'distributions', children: [{ field: 'lines', table: 'distribution_lines', fk: 'distribution_id', mode: 'replace' }] },
  { key: 'vendorCredits', table: 'vendor_credits', children: [{ field: 'lines', table: 'vendor_credit_lines', fk: 'credit_id', mode: 'append' }, { field: 'approvals', table: 'vendor_credit_approvals', fk: 'credit_id', mode: 'replace' }, { field: 'applications', table: 'vendor_credit_applications', fk: 'credit_id', mode: 'append' }] },
  { key: 'complianceRules', table: 'compliance_rules' },
  { key: 'lienWaivers', table: 'lien_waivers' },
  { key: 'retainageReleases', table: 'retainage_releases' },
  { key: 'draws', table: 'draws', children: [{ field: 'items', table: 'draw_items', fk: 'draw_id', mode: 'replace' }] },
  { key: 'interestAccruals', table: 'interest_accruals', children: [{ field: 'segments', table: 'interest_accrual_segments', fk: 'accrual_id', mode: 'append' }] },
  { key: 'serviceTransfers', table: 'service_transfers', children: [{ field: 'components', table: 'service_transfer_components', fk: 'transfer_id', mode: 'replace' }] },
  { key: 'fixedAssets', table: 'fixed_assets' },
  { key: 'depreciationRuns', table: 'depreciation_runs', children: [{ field: 'lines', table: 'depreciation_run_lines', fk: 'run_id', mode: 'append' }] },
  { key: 'yearCloses', table: 'year_closes' },
  { key: 'recurringTemplates', table: 'recurring_templates', children: [{ field: 'lines', table: 'recurring_template_lines', fk: 'template_id', mode: 'append' }] },
  { key: 'arInvoices', table: 'ar_invoices', children: [{ field: 'lines', table: 'ar_invoice_lines', fk: 'invoice_id', mode: 'append' }] },
  { key: 'leases', table: 'leases' },
  { key: 'leaseBillings', table: 'lease_billings', frozen: true },
  { key: 'operatingBudgets', table: 'operating_budgets', children: [{ field: 'lines', table: 'operating_budget_lines', fk: 'budget_id', mode: 'replace' }] },
  { key: 'varianceNotes', table: 'variance_notes' },
  { key: 'cashPlanItems', table: 'cash_plan_items' },
  { key: 'cashMinimums', table: 'cash_minimums' },
  { key: 'entityTransfers', table: 'entity_transfers', children: [{ field: 'lines', table: 'entity_transfer_lines', fk: 'transfer_id', mode: 'replace' }] },
  { key: 'savedReports', table: 'saved_reports' },
  { key: 'reportPackages', table: 'report_packages' },
  { key: 'packageRuns', table: 'package_runs', frozen: true },
  { key: 'camReconciliations', table: 'cam_reconciliations', children: [{ field: 'lines', table: 'cam_lines', fk: 'reconciliation_id', mode: 'replace' }] },
  { key: 'receipts', table: 'receipts', children: [{ field: 'applications', table: 'receipt_applications', fk: 'receipt_id', mode: 'append' }] },
  { key: 'bankTxns', table: 'bank_transactions' },
  { key: 'audit', table: 'audit_log', idField: 'seq', frozen: true },
  { key: 'aiLog', table: 'ai_recommendations' },
];

/** Every table name that holds State, with the ORDER BY that makes loading deterministic. */
export const TABLE_ORDER: [table: string, orderBy: string][] = [
  ...COLLECTIONS.flatMap((c): [string, string][] => [[c.table, c.idField === 'seq' ? 'seq' : 'ord'], ...(c.children ?? []).map((ch): [string, string] => [ch.table, `${ch.fk}, position`])]),
  ['approval_tiers', 'position'], ['id_sequences', 'prefix'],
];

/** Raw rows as stored (snake_case), keyed by table name. Rows must already be in TABLE_ORDER order. */
export type RawRows = Record<string, Obj[] | undefined>;

/** Builds an engine State from raw rows. Pure: no I/O, so it runs the same on the server and in the browser. */
export function assembleState(raw: RawRows): State {
  const s = emptyState(); s.version = SCHEMA_VERSION;
  for (const c of COLLECTIONS) {
    const id = snake(c.idField ?? 'id');
    const kidRows: Record<string, Map<string, Obj[]>> = {};
    for (const ch of c.children ?? []) {
      const m = new Map<string, Obj[]>();
      for (const row of raw[ch.table] ?? []) {
        const r = { ...row }, k = r[ch.fk]; delete r[ch.fk]; if (ch.table === 'journal_lines') delete r.entity_id;
        (m.get(k) ?? m.set(k, []).get(k)!).push(fromDb(r));
      }
      kidRows[ch.field] = m;
    }
    (s[c.key] as unknown as Obj[]) = (raw[c.table] ?? []).map((row) => {
      const r = { ...row }; if (c.table === 'app_users') delete r.auth_user_id;
      let o = fromDb(r);
      for (const ch of c.children ?? []) o[ch.field] = kidRows[ch.field].get(r[id]) ?? [];
      if (c.fromRow) o = c.fromRow(o, s);
      return o;
    });
  }
  // Derived fields
  for (const je of s.journal) { if (je.reversesId) { const orig = s.journal.find((j) => j.id === je.reversesId); if (orig) orig.reversedById = je.id; } if (je.idempotencyKey) s.idempotency[je.idempotencyKey] = je.id; }
  for (const r of raw.id_sequences ?? []) s.seq[r.prefix] = Number(r.value);
  s.approvalTiers = (raw.approval_tiers ?? []).map((r) => fromDb(r)) as State['approvalTiers'];
  return s;
}

/** Splits an engine object into its own row and its child rows, in database shape. */
export function splitRow(c: Collection, o: Obj, s: State): { row: Obj; kids: Record<string, Obj[]> } {
  const kids: Record<string, Obj[]> = {}; const flat: Obj = { ...(c.toRow ? c.toRow(o, s) : o) };
  for (const ch of c.children ?? []) { kids[ch.field] = flat[ch.field] ?? []; delete flat[ch.field]; }
  return { row: toDb(flat), kids };
}
