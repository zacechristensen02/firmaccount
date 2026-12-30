# Development checklist

Status as of the Phase 1 build. The same statuses appear in the app under Administration → Settings, generated from
`src/ui/nav.ts`.

## Functional acceptance (section 26 of the brief)

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 1 | Create and switch between legal entities | Done | Administration → Entities; entity selector |
| 2 | Create a development project | Done | Development → Projects |
| 3 | Establish a project budget | Done | Development → Development Budgets |
| 4 | Create a vendor | Done | Accounts Payable → Vendors |
| 5 | Create a construction contract | Done | Development → Contracts |
| 6 | Upload or enter a vendor invoice | **Enter only.** Typed, or pasted text with field extraction. No file upload or OCR. | Accounts Payable → New bill |
| 7 | Assign to entity, project, cost code | Done | New bill |
| 8 | Review AI classification recommendations | Done (rules engine, not an LLM) | New bill |
| 9 | Approve the invoice | Done, with tiers and separation of duties | Bill detail |
| 10 | Record a simulated payment | Done | Bill detail |
| 11 | Update actual costs and commitments | Done; incurred cost read from the ledger | Development Budgets |
| 12 | Reconcile payment to a bank transaction | Done (simulated bank feed) | Banking → Reconciliation |
| 13 | View the accounting entries | Done | Bill detail → entry links; Journal Entries |
| 14 | Updated development budget report | Done, with Copy CSV | Development Budgets |
| 15 | Ask the AI assistant about it | Done (rules engine) | AI Assistant |

Automated tests (`npm test`, 74 passing): balanced entries · entity isolation · duplicate invoice prevention · payment
application · intercompany · budget calculations · commitment calculations · bank reconciliation · approval permissions ·
financial-statement reconciliation · plus atomicity, idempotency, audit-chain tamper detection, AI guardrails, and 24 server
and database tests (below).

## Server build (branch `server-build`)

| Step | Status |
| --- | --- |
| 1. Apply migrations to Supabase | **Not done** — no project available. Migrations apply cleanly to local Postgres. |
| 2. Tables for every sub-ledger | **Done.** 32 tables, multi-tenant keys, entity-scoped foreign keys, integer cents. |
| 3. Supabase Auth sign-in | **Written, never run.** Sign-in screen with email + password and an authenticator-code step. No project to test against. Linking a sign-in to an application user is a manual database step; there is no admin screen for it. |
| 4. Writes only through server functions | **Done and tested locally.** 35 commands, one transaction each, row-level security read-only, direct writes revoked. Edge Function wrapper written but never run. |
| 4b. Reads | **Done and tested locally.** `app_snapshot()` returns what the caller may read in one call. |
| 5. Switch the app to the database | **Done and tested locally.** Every screen now writes through named commands via one store interface. Demo mode is the default; `VITE_DATA_MODE=supabase` selects database mode. The Supabase network calls themselves are untested. |
| 6. Demo company in the database | **Loader done and tested locally**; not run against Supabase. |
| 7. Two-user tests against the database | **Done locally** (five users, two tenants) on PGlite. Not yet repeated on Supabase. |

Verified locally only: row-level security uses a stand-in for Supabase's `auth.uid()`. It has the same contract, but the
policies must be re-checked on a real project before any real data is entered.

## Completed

- Double-entry engine: balanced posting, integer-cent amounts, per-entity ledgers and charts of accounts, period locking,
  idempotent and atomic posting, reversal-only corrections, hash-chained audit log.
- Multi-entity: eight fictional entities, entity selector and groups, entity-scoped access, intercompany transfers with
  paired entries, consolidated statements with intercompany and investment eliminations.
- Accounts payable: inbox with all nine statuses, coding to account / project / cost code / contract, multi-line bills,
  hard duplicate block and soft duplicate flag, overbilling and budget-overrun flags, W-9 and insurance flags, configurable
  approval tiers, separation of duties, retainage withholding, partial payments, scheduling, aging, vendor bank
  verification gate.
- Accounts receivable: customers and tenants, invoices, receipts applied across invoices, unapplied cash, aging,
  prioritized collections list with reminder drafts.
- Banking and reconciliation: accounts per entity, restricted cash, CSV import with duplicate skipping, manual entry,
  match suggestions with confidence and reasons, accept / reject / manual match / post-and-match, unmatch, reconciliation
  proof.
- Development: projects, cost codes, budgets and revisions, contracts with schedule of values, change orders with
  approval, full budget table (all columns in the brief), cost-code drill-down, job-cost detail, contract summaries.
- Reporting: balance sheet, income statement with prior-period comparison, trial balance, GL detail with running balance,
  date ranges, entity filters, drill-down, sub-ledger tie-out checks.
- Executive dashboard: 19 metrics and 7 charts computed from the ledger, each with drill-down; book vs. estimate labeled.
- Administration: entities, role and entity access editing, approval tiers, audit log with chain verification, AI
  recommendation history, global search / command palette (Ctrl-K), light and dark themes, responsive layout.

## Partially implemented

- Month-end close: period lock and tie-outs only; no close checklist, accrual suggestions or year-end closing entries.
- Consolidation: no noncontrolling interests, equity method, or intercompany profit elimination.
- Retainage: withheld and reported; no release workflow.
- Purchase orders: recorded as a contract type; no three-way match.
- Property portfolio, rent roll, tenants, debt: read-only views over real data; no lease abstracts, escalations, CAM,
  amortization schedules or covenant definitions.
- Budget vs. actual: development only; no operating budgets.
- Exports: Copy CSV only.

## Simulated (clearly labeled in the app)

- **Sign-in.** A user switcher stands in for authentication.
- **Payments.** Recorded in the books only; no money moves.
- **Bank feed.** Generates the bank's side of ledger cash movements.
- **AI.** Classification, extraction, reconciliation suggestions, collections drafts and the assistant are deterministic
  rules. No language model is called.
- **Persistence.** Browser local storage.

## Planned (not started)

Phase 2: construction draws and draw packages, lien waivers, retainage release, forecast overrides.
Phase 3: fixed assets and depreciation, capitalized interest, CIP transfers, recurring entries, statement of cash flows,
year-end close, cash-basis reporting.
Phase 4: leases, CAM/NNN reconciliation, operating expense budgets, amortization and covenants, capital calls,
distributions, investor accounts, waterfalls, cash-flow forecasting, portfolio analytics, custom saved reports.
Platform: Supabase database and authentication, server-side API, document storage and OCR, email intake, live LLM provider,
all third-party integrations, PDF/Excel export, customizable dashboards, notifications delivery, vendor credit memos,
1099 reporting, cross-entity bill allocation, payment voids.

## Known limitations

- In the browser demo all authorization runs in the browser, so nothing is protected from a user with developer tools.
  The server build enforces the same rules server-side and in the database, but it is not deployed and the UI does not
  use it yet.
- Database mode has no live updates: another person's change appears after your next action or a reload.
- "Close all in scope" and "Accept all ≥ 90%" now run one command per item, so a refusal part-way leaves the earlier
  items done (each item is still atomic). Previously the whole batch was one unit.
- AI recommendation logging is a separate command after the action it describes; if it fails the action still stands.
- The server loads an organization's full data set for every command. Fine at this scale; must be narrowed before
  volumes grow.
- Local storage is single-device and can be cleared by the browser. Do not enter real data.
- "Today" is the device's local date; every as-of figure uses it.
- Run-rate NOI multiplies the last three complete months by four; DSCR and LTV use that and management value estimates.
  Loan agreements usually define these differently.
- The 90-day cash projection in the assistant is a simple roll-forward with stated assumptions, not a forecast model.
- Deviations from the preferred stack: Vite instead of Next.js (no server exists yet to justify it), hand-written CSS
  instead of Tailwind/shadcn (smaller, no build plugins). Both are easy to change when the server build starts.
- Not audited. No SOC 2, regulatory, or production-readiness claim.
