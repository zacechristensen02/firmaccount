# Architecture

## Layers

```
┌──────────────────────────────────────────────────────────────┐
│ UI (src/ui)            React pages; call ctx.run(name, input) │
├──────────────────────────────────────────────────────────────┤
│ AppStore (src/data)    demo: engine in the browser            │
│ + commands.ts          database: server function, then reload │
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
function. That migration is now in place: screens call named commands, and the store decides whether they run in the browser or
on the server inside a database transaction.

The server layer now exists (`server/`, `src/commands.ts`): a closed command list, a transactional executor, and a state-to-rows mapping,
tested on a local Postgres. It is not deployed. The UI reaches it through `RemoteAppStore` when built with
`VITE_DATA_MODE=supabase`; otherwise `LocalAppStore` runs the same commands in the browser.

Not built yet: integration services, background workers, object storage.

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
  | Retainage release approved | Retainage Payable 2050 | A/P 2000 (a payable, paid like any bill) |
  | Construction draw funded | Cash 1000 | Construction Loan Payable 2500 |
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

## Native accounting (Phase 3)

General accounting practice; not reviewed by a CPA. Book figures only.

- **Interest** (`domain/interest.ts`): `interestPreview` rebuilds the loan's end-of-day balance for each day of the month
  from the ledger, groups days into runs with the same balance and treatment, and computes
  `round(balance × rate × days ÷ 360)` per run. `postInterest` requires the reviewed amount and refuses if it no longer
  matches. Entry: Dr 1510 (project, Financing Costs) and/or Dr 7000, Cr the loan (reserve) or Cr 1000 (cash).
- **Placed in service** (`domain/fixedAssets.ts`): a `ServiceTransfer` is proposed, then approved by a controller who did
  not propose it. Its total is the project's CIP balance at proposal and is re-checked at approval. The credit to 1510
  carries the project but no cost code, so the cost report by code (which reads project + cost code lines) is unchanged;
  the CIP tie-out is therefore "cost reports less approved transfers".
- **Depreciation**: the schedule is a pure function of the asset (`scheduledAccumulated(asset, month)`), so a run's amount
  is always "schedule through this month less what is already posted". That makes skipped months catch up, makes a
  repeat run post nothing, and ends every asset exactly at cost with no rounding drift.
- **Cash flows** (`domain/cashflow.ts`): one pass over journal lines gives each non-cash account's change for the range.
  Every balance-sheet account is assigned to a section (by control role, otherwise by type), so the sections must sum to
  the change in cash; ending cash is accumulated separately from the cash accounts, which makes `check` a real test.
  Payables are split into construction and operating by the invoice each posting or payment belongs to.
- **Year-end close** (`domain/yearEnd.ts`): the closing entry has kind `closing`. `incomeStatement` and `cashFlow` skip
  that kind; the balance sheet and trial balance include it. `postEntry` takes an internal flag to post into a locked
  month; no command exposes it, and the database allows it only for `kind = 'closing'`, which constraints tie to the
  year-end source and a 31 December date.
- **Recurring entries** (`domain/recurring.ts`): a template stores lines; "due" is computed (occurrences to date that are
  neither posted nor skipped) and nothing is stored until a person posts. An occurrence's idempotency key is
  `recurring:<template>:<month>`. Auto-reversal posts the mirror entry on the first of the next month in the same
  transaction.
- **Tie-outs**: register cost = Land + Buildings; register accumulated = Accumulated Depreciation; funded draws +
  reserve interest = the construction loan balance.

## Payables corrections (`domain/apCorrections.ts`)

- **Void**: the payment keeps its row and entry; a mirror entry is posted with `source = payment_void` and linked by
  `reversesId`. `bill.paid` falls, so the open-bills tie-out follows the ledger.
- **Vendor credit**: `openBalance(bill) = total − retainage − paid − credited`. Approval posts the credit; applying it only
  moves value between the credit and a bill, so the Accounts Payable tie-out is "open bills less unapplied credits".
- **Back-charge**: contract summaries, the cost report's billed-on-contract and the retainage position each subtract
  approved credits coded to the contract, so they are derived, not stored.
- **Lender form and 1099 totals** (`domain/lenderForm.ts`): two pure read functions. The form rebuilds the draw by
  schedule-of-values line from the draw's invoices and returns `ties`, six comparisons against `drawPackage`.
- **Compliance**: `complianceIssues(vendor, date)` is the single check used by the payment engine, the payment form and
  the compliance page, so they cannot disagree.

## Commitment control (`domain/commitments.ts`)

Budget and planning records; nothing here reaches the ledger.

- **Potential change orders** add one figure to the cost report, `exposure`, and two derived ones
  (`forecastWithExposure`, `varianceWithExposure`). No other field of the report reads them.
- **Budget transfers** are stored as a transfer record plus two budget revisions carrying its id, so every existing
  reader of revised budget picks them up unchanged. A deferred database trigger checks the pair balances at commit.
- **Buyout** is derived from the cost report plus one stored fact per budget line: that a person marked it bought out.
- **Line control** (`sovLineCheck` in `domain/ap.ts`) is evaluated inside `approveBill`, before any approval is
  recorded, so no role can approve past a line; `overrideSovLine` is a separate controller-only command.
- **Contingency** is derived from the budget log and the cost report each time; nothing about it is stored except the
  project's alert level.


## Cash forecast (`domain/cashForecast.ts`)

Projection only. The saved inputs are `costSpreads` (months per cost code, with the cost to complete they were built for
as `basis`), `Loan.fundingRule` / `loanShareBps`, and `Project.committedEquity`. Everything else is computed on read:
`spreadView` and `monthlyCost` place cost to complete (from `budgetReport`) in months and flag a saved spread whose basis
no longer equals the cost to complete; `fundingForecast` walks the months, splitting each month's payments between equity
and loan under the rule, capping loan funding plus interest at availability, and projecting interest with `interestFor`
from `domain/interest.ts` (the function posted interest uses). No function in this module calls `postEntry` or writes a
budget, commitment or draw. `inBalanceTest` (remaining uses by cost code against loan availability and equity still to
come, with and without open potential change orders) and `sourcesAndUses` (to date from the ledger, remaining, total, with
tie-outs) are read-only functions over the same figures and save nothing. A cleared spread is kept as an emptied `mode: 'default'` record rather than deleted, because
the database layer saves changes by comparing records and has no delete path.


## Investor equity (`domain/equity.ts`)

`investors` are outside parties; `equityCommitments` hold each one's commitment, ownership share and assigned opening capital
in an entity. `createCapitalCall` / `issueCapitalCall` write a call and post nothing; `receiveCapital` posts Dr cash, Cr 3000
(source `capital_receipt`) and updates the call line. `proposeDistribution` / `decideDistribution` post nothing;
`payDistribution` checks the bank account's ledger balance and posts Dr 3100, Cr cash (source `distribution`);
`voidDistribution` posts the opposite. `capitalAccounts` and `equityTieOut` are read-only. Separation of duties (preparer
versus issuer, proposer versus approver) is enforced in the engine and again by database check constraints.

## Debt (`domain/debt.ts`)

Repayment terms live on the `Loan` (`amortMonths`, `scheduleStart`, `scheduledPayment`). `loanSchedule` is computed on read
from the ledger balance the day before the first tracked payment; recorded payments replace their scheduled rows.
`recordLoanPayment` takes a month of interest on the ledger balance (`monthInterest`, 30/360), posts Dr 7000 and the loan
account, Cr cash (source `loan_payment`), and refuses out-of-order payments and an account without the cash.
`checkCovenant` computes a covenant from the books using integer cross-multiplication for the pass test;
`saveCovenantTest` stores the figures as an append-only snapshot.

## Leases and CAM (`domain/leases.ts`)

A `Lease` is a record of terms; `baseRentFor` and `camEstimateFor` compute a month's charges. `billMonth` calls the ordinary
`createInvoice` for each lease not yet billed and records a `LeaseBilling` linking lease, month and invoice (the invoice
tables are unchanged). `prepareCam` reads recoverable expenses from the ledger and saves a draft `CamReconciliation`;
`approveCam` re-checks it against the books, calls `createInvoice` for tenants that owe and sets `creditRemaining` on
tenants over-billed, which `billMonth` then nets against later estimates. Field names avoid SQL reserved words
(`startDate`, `fromDate`) because the row mapping builds column lists without quoting.

## Waterfall (`domain/waterfall.ts`)

`WaterfallTerms` is one record per entity. `waterfallPositions` rebuilds each investor's capital balance over time from
commitments, capital receipts and paid distributions and accrues the preferred return by the day; nothing is stored.
`waterfallAllocation` is a pure read that divides an amount through the tiers using `prorate` (exact integer split,
leftover cents to the largest fractions). `proposeDistribution` in `equity.ts` calls it when the entity has terms and saves
the tier amounts on the distribution and its lines; `waterfallStale` re-runs it at approval and payment. The module does
not import `equity.ts`, so the dependency runs one way.

## Operating budgets (`domain/opBudget.ts`)

An `OperatingBudget` holds twelve monthly amounts per account for an entity and year, with a draft → approved → superseded
life. `budgetVsActual` is a read: two calls to `incomeStatement` (the month, and the year to date) joined to the approved
budget's lines, so its totals equal the income statement by construction. `recoveryCheck` joins the budget's recoverable
accounts to the NNN leases. Months are stored as a JSON array of twelve integers on each line.

## Portfolio cash forecast (`domain/portfolioCash.ts`)

`entityCashForecast` is a read that assembles signed monthly lines from other modules' own functions (`invoiceOpen`,
`openBalance`, `baseRentFor`, `approvedBudget`, `loanSchedule`, `fundingForecast`) rather than recomputing them, so each
line agrees with the page it comes from. `portfolioCashForecast` adds the entity results. Only planned items and minimum
cash are stored; the forecast itself never is.

## Transfers between entities (`domain/transfers.ts`)

An `EntityTransfer` is split by `Entity.owners`. `transferCheck` is the single list of reasons a transfer cannot post
(bank accounts, cash on the date, closed months, changed ownership); `decideTransfer` runs it before the first
`postEntry`, so the three or more entries are all-or-nothing even outside a store transaction. Entries carry source type
`entity_transfer` and the counterparty entity on the equity and investment lines, which is what the consolidation
eliminates on.

## Reports (`domain/reports.ts`)

`runReport(state, definition, asOf, reader)` turns a definition into a `ReportTable` (columns, rows, notes) by calling the
same function the report's own page calls, after cutting the entity list down to what the reader can access. A numeric
cell is an amount in cents; anything else is text. `SavedReport` and `ReportPackage` are definitions only. `recordPackage`
stores a `PackageRun` with a fingerprint (a non-cryptographic hash of the tables), not the tables. The UI for these is
`ui/pages/savedreports.tsx`; `ui/pages/reports.tsx` is the financial statements page.

## Gap closure

`budgetReport(s, projectId, { asOf })` cuts every dated record off at a date; `accrued` and `accruedOnContracts` on each row
carry month-end accruals so that work accrued on contract lines reduces remaining commitments instead of inflating the
forecast. `fundingForecast` reads `Project.paymentLagMonths` and `Loan.forecastHoldback` (saved projection inputs) and an
unsaved `rateShiftBps` option. `domain/purchaseOrders.ts` holds append-only `poReceipts`; `poBillCheck` is called by
`approveBill`, which refuses a bill for more than has been received on a purchase order line. `domain/allocations.ts` posts
a pair of intercompany entries (source `bill_allocation`) to move part of a posted, non-project bill line to another entity,
and keeps append-only `storedEntries` that `lenderApplication` reads for its stored-materials column. `domain/cashBasis.ts`
is a pure function that derives a cash-basis income statement from payments, receipts and entries that moved cash.
`domain/imports.ts` has three layers per importer: `read…` (CSV text to rows), `preview…` (rows checked against the books,
no changes) and `import…` (a command that re-runs the preview and then calls the existing `createAccount`, `postEntry` or
`setBudget`, or refuses the whole file).

## Month-end accruals (`domain/accruals.ts`)

An `AccrualWorksheet` per project and month holds lines of earned (percent complete × contract line, or an entered value)
less billed through month-end. `saveAccrual` and `submitAccrual` only write the worksheet. `approveAccrual` re-checks that
billing has not moved since the save, then calls `postEntry` (source `accrual`, dated month-end: Dr 1510 by cost code, Cr
2100) and `postAutoReversal` (first day of the next month) in the same atomic command. `voidAccrual` posts the opposite of
both entries on the same dates and marks the worksheet voided; nothing is edited or deleted. Because both entries exist as
soon as the accrual is approved, undated reports (`budgetReport`, the forecast) net to zero and dated statements show the
accrual at month-end. `accrualRegister` computes what is outstanding at a date and ties it to the entries' effect on 2100. `accrualTrueUp` and
`accrualChecklist` are read-only reports. `ai/accrualAgent.ts` (`suggestAccruals`) is a pure function of fixed rules that
returns suggested work in place with reasons; the page copies them into empty form fields and a person saves.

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

## Server write path (server/)

```
browser ── POST {name, input} + JWT ──▶ Edge Function ──▶ executeCommand(db, {authUserId}, name, input)
                                                            BEGIN
                                                            who  = app_users where auth_user_id = JWT subject
                                                            lock organizations row (one command at a time per tenant)
                                                            before = loadState(org)          -- rows → engine State
                                                            after  = engine function(before) -- same code as the browser demo
                                                            persistChanges(before, after)    -- only changed rows
                                                            COMMIT   (any refusal → ROLLBACK, nothing saved)
browser ── SELECT via Supabase client ──▶ Postgres with row-level security (read-only)
```

- The client sends a command name and input. It never sends a user id, an organization id, or a row to write.
- Commands are a fixed list (`src/commands.ts`), shared with demo mode so both paths accept exactly the same operations. Unknown names and unexpected input fields are rejected.
- Journal entries are inserted as drafts, then flipped to posted in a separate statement so the database trigger
  re-checks balance, line count and period lock independently of the engine.
- Journal entries and audit events are append-only in the mapping as well as in the database.
- Known limit: the whole organization is loaded per command. Narrow this to the entities a command touches before data
  volumes grow.

## Database schema (db/migrations)

85 tables in twenty-three files. Primary keys are `(org_id, id)`; every foreign key carries `org_id`, so cross-tenant
references are impossible. Entity-scoped tables carry `entity_id` in composite foreign keys, so a journal line cannot use
another entity's account and a bill cannot be paid from another entity's bank account. Row ids are the engine's text ids.
Money is `BIGINT` cents. Column names are the snake_case of the fields in `src/domain/types.ts`.

Database-level rules (all tested with the application bypassed): balanced posting, posted-entry immutability, period
lock, idempotency key uniqueness, duplicate vendor invoice index, separation-of-duties trigger, one approval per person
per bill, no overpayment, no payment before posting, one bank item per ledger line, append-only audit log, read-only
row-level security with write privileges revoked.

## Roadmap

1. **Server build (finishes Phase 1 properly):** schema, command layer and tests are done locally. Remaining: apply to
   Supabase and deploy the function; verify sign-in and row-level security on the real project; an admin screen for
   linking sign-ins to users; live updates; document storage for invoice files.
2. **Phase 2:** built — retainage release, lien waiver tracking, construction draws, draw review agent, forecast
   overrides. Remaining: lender templates, PO matching, forecast cash-flow curves.
3. **Phase 3:** built — capitalized interest, placing in service, fixed assets and depreciation, cash-flow statement,
   year-end close, recurring and auto-reversing entries. Remaining: NCI, cash-basis reporting, non-calendar fiscal years.
4. **Phase 4:** leases and rent escalations, CAM/NNN, debt amortization and covenants, capital accounts, calls,
   distributions, waterfalls, forecasting.
5. **Integrations**, in order of leverage: Plaid (bank feeds) → email/OCR intake → QuickBooks Online (integration mode) →
   Procore → payments provider with dual authorization.
