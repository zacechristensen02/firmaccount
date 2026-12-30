# Architecture

## Layers

```
┌──────────────────────────────────────────────────────────────┐
│ UI (src/ui)            React pages; calls ctx.act(fn)         │
├──────────────────────────────────────────────────────────────┤
│ Application services   Store.transact(): one atomic unit of   │
│ (src/domain/store.ts)  work, then persist, then notify        │
├──────────────────────────────────────────────────────────────┤
│ Domain modules         ap · ar · banking · projects · admin   │
│ (src/domain/*.ts)      permission checks + business rules     │
├──────────────────────────────────────────────────────────────┤
│ Accounting engine      ledger.ts: postEntry() is the ONLY     │
│                        writer of journal lines                │
├──────────────────────────────────────────────────────────────┤
│ Reporting              ledger.ts statements, metrics.ts,      │
│                        projects.budgetReport — all derived    │
├──────────────────────────────────────────────────────────────┤
│ AI services (src/ai)   pure functions: read state, return     │
│                        suggestions; no write access           │
├──────────────────────────────────────────────────────────────┤
│ Persistence            PersistenceAdapter: LocalStorage today,│
│                        Supabase/Postgres next (db/migrations) │
└──────────────────────────────────────────────────────────────┘
```

The domain and AI layers import nothing from React or the browser, so they run unchanged in a Node or Deno server
function. That is the intended migration path: the UI stops calling `store.transact` and calls an API that runs the same
functions against Postgres inside a database transaction.

Not built yet: integration services, background workers, object storage, a server-side authorization layer.

## Accounting transaction model

- **Money** is integer cents (`money.ts`). Parsing rejects more than two decimals; allocation distributes remainder cents
  so parts always sum to the whole. No float ever reaches the ledger. Postgres uses `BIGINT`.
- **Journal entry** = header (entity, date, memo, kind, source, idempotency key) + lines (account, debit or credit, optional
  project / cost code / counterparty entity). `postEntry` enforces: entity access, valid date, open period, ≥ 2 lines,
  each line one-sided and non-negative whole cents, account belongs to the entry's entity and is active, debits = credits.
- **Immutability.** There is no update or delete path for posted entries. `reverseEntry` posts a linked mirror entry.
  Entries created by a workflow (bill, payment, receipt…) can only be corrected from that workflow so sub-ledgers stay in
  step.
- **Atomicity.** `Store.transact` runs the operation on a deep copy of state and swaps it in only if nothing throws. An
  intercompany transfer posts two entries in two ledgers; if the second fails the first is discarded (tested).
- **Idempotency.** Every system posting carries a key (`bill:<id>`, `payment:<id>`, `ict:<id>:from`). A repeated key
  returns the existing entry. Postgres enforces `unique (entity_id, idempotency_key)`.
- **Sub-ledger → ledger postings**

  | Event | Debit | Credit |
  | --- | --- | --- |
  | Bill fully approved | cost / expense lines (CIP 1510 for project costs) | A/P 2000 (net) + Retainage Payable 2050 |
  | Bill payment | A/P 2000 | Cash 1000 |
  | Customer invoice | A/R 1200 | revenue lines |
  | Customer receipt | Cash 1000 | A/R 1200 (applied) + Unapplied Cash 2150 |
  | Intercompany advance | lender: Due from 1300 · borrower: Cash | lender: Cash · borrower: Due to 2300 |
  | Bank-only item | expense (or Cash) | Cash (or income) |

- **Statements are queries.** Balance sheet, income statement, trial balance, dashboard tiles and the Actual column of the
  budget report all aggregate journal lines at render time. `metrics.controlChecks` compares each sub-ledger total with
  its control account; tests assert every difference is zero after every workflow.
- **Consolidation.** Lines on intercompany (1300/2300), investment (1800) and capital (3000/3100) accounts carry the
  counterparty entity. When both sides are inside the selected group, those lines are eliminated.

## Development cost model

Three measures are kept apart so nothing is double counted:

- **Committed** = executed contract values + approved change orders.
- **Incurred** = ledger lines tagged project + cost code (posted on bill approval).
- **Paid** = payments applied to those bills, pro-rated across bill lines.

```
remaining commitments  = max(0, revised commitments − billed against contracts)
uncommitted forecast   = max(0, revised budget − revised commitments − incurred outside contracts)
forecast at completion = incurred + remaining commitments + uncommitted forecast
variance               = revised budget − forecast at completion
```

Approving a bill moves cost from remaining commitment to incurred and leaves the forecast unchanged; paying it changes
neither (tested). Pending change orders are displayed but excluded until approved.

## Authorization

`core.ts` — every domain operation calls `assertAccess(user, entityId)` and `assertRole(user, action, ...roles)` before
doing anything. The UI uses the same `approvalBlocker()` function the engine uses, so a button and the rule behind it
cannot disagree. In this build these checks run in the browser; in the server build they run server-side and are backed
by RLS (read) and constraints/triggers (write).

## AI

`src/ai/provider.ts` defines `AiProvider` (classify bill, extract invoice, answer question). The shipped provider is a
rules engine. Design constraints that hold for any provider:

1. Agent functions take state and return a suggestion object. They are never passed a store or a write function.
2. Recommendations carry confidence and reasons; the human decision (accepted / modified / rejected) is logged.
3. Document text is data. `extractInvoice` reports instruction-like sentences to the reviewer and does nothing else with
   them.
4. The assistant computes numbers with the same reporting functions the UI uses, limited to entities the asker can see,
   and returns calculation steps, sources, assumptions and the as-of date. Unknown questions get a refusal, not a guess.

To add Claude: implement `AiProvider` in a server function, give the model tools that wrap `metrics.ts`,
`projects.budgetReport`, etc., and require every figure in the reply to come from a tool result.

## Database schema (db/migrations)

Implemented: `organizations`, `entities`, `entity_ownership`, `app_users`, `user_entity_access`, `accounts`,
`journal_entries`, `journal_lines`, `vendors`, `bills`, `bill_approvals`, `bank_accounts`, `bank_transactions`,
`audit_log`, view `trial_balance`. Composite foreign keys `(account_id, entity_id)` and `(entry_id, entity_id)` make
cross-entity postings impossible at the database level.

Still to add before the server build reaches parity with the in-browser engine: `bill_lines`, `payments`, `customers`,
`ar_invoices`, `ar_invoice_lines`, `receipts`, `receipt_applications`, `projects`, `cost_codes`, `budget_lines`,
`budget_revisions`, `contracts`, `contract_lines`, `change_orders`, `loans`, `properties`, `approval_tiers`,
`ai_recommendations`. Their shapes are the TypeScript interfaces in `src/domain/types.ts`.

## Roadmap

1. **Server build (finishes Phase 1 properly):** apply migrations to Supabase; add the remaining tables; Supabase Auth with
   MFA; server functions wrapping the domain modules; `SupabaseAdapter`; document storage for invoice files.
2. **Phase 2:** construction draws (eligibility, draw packages, lender templates), lien waivers, retainage release,
   forecast overrides, PO matching.
3. **Phase 3:** fixed assets and depreciation, CIP capitalization and transfers, capitalized interest, recurring and
   auto-reversing entries, cash-flow statement, year-end close, NCI.
4. **Phase 4:** leases and rent escalations, CAM/NNN, debt amortization and covenants, capital accounts, calls,
   distributions, waterfalls, forecasting.
5. **Integrations**, in order of leverage: Plaid (bank feeds) → email/OCR intake → QuickBooks Online (integration mode) →
   Procore → payments provider with dual authorization.
