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

Automated tests (`npm test`, 308 passing): balanced entries · entity isolation · duplicate invoice prevention · payment
application · intercompany · budget calculations · commitment calculations · bank reconciliation · approval permissions ·
financial-statement reconciliation · plus atomicity, idempotency, audit-chain tamper detection, AI guardrails, 24 server
and database tests, 35 Phase 2 tests, 36 Phase 3 tests, 24 AP corrections tests, 22 commitment control tests, 22 cash forecast tests, 19 month-end accrual tests, 25 gap-closure tests and 51 Phase 4 tests (below).

## Server build (branch `server-build`)

| Step | Status |
| --- | --- |
| 1. Apply migrations to Supabase | **Not done** — no project available. Migrations apply cleanly to local Postgres. |
| 2. Tables for every sub-ledger | **Done.** 53 tables (10 added in Phase 3, 5 in AP corrections, 2 in commitment control; earlier versions of this file undercounted), multi-tenant keys, entity-scoped foreign keys, integer cents. |
| 3. Supabase Auth sign-in | **Written, never run.** Sign-in screen with email + password and an authenticator-code step. No project to test against. Linking a sign-in to an application user is a manual database step; there is no admin screen for it. |
| 4. Writes only through server functions | **Done and tested locally.** 35 commands, one transaction each, row-level security read-only, direct writes revoked. Edge Function wrapper written but never run. |
| 4b. Reads | **Done and tested locally.** `app_snapshot()` returns what the caller may read in one call. |
| 5. Switch the app to the database | **Done and tested locally.** Every screen now writes through named commands via one store interface. Demo mode is the default; `VITE_DATA_MODE=supabase` selects database mode. The Supabase network calls themselves are untested. |
| 6. Demo company in the database | **Loader done and tested locally**; not run against Supabase. |
| 7. Two-user tests against the database | **Done locally** (five users, two tenants) on PGlite. Not yet repeated on Supabase. |

Verified locally only: row-level security uses a stand-in for Supabase's `auth.uid()`. It has the same contract, but the
policies must be re-checked on a real project before any real data is entered.

## Phase 2 — development accounting (branch `phase-2`)

| Step | Status |
| --- | --- |
| 1. Retainage release | **Done.** By contract; all, half, a percentage or an amount; partial releases; controller or executive approval by someone other than the requester; never more than is held, counting requests awaiting approval. Approval posts Dr Retainage Payable / Cr Accounts Payable as a payable that ages and is paid through the normal flow. |
| 2. Lien waivers | **Done as status tracking.** Conditional / unconditional, progress / final, per pay application and per contract. A missing waiver warns on payment, retainage release and draw submission; the approver ticks an acknowledgement, which is stored and written to the audit log. No documents are stored. |
| 3. Construction draws | **Done.** Draw belongs to a project and its construction loan; eligible invoices only (approved, on the project, not in another draw) with the reason shown when excluded; loan / equity split; cannot exceed availability (checked at create, edit, submit and funding; open draws reserve availability); draft → submitted → lender approved → funded; funding posts Dr Cash / Cr Construction Loan Payable; five-view draw package with CSV copy. Demo draws now run through this workflow, not manual journal entries. |
| 4. AI Construction Draw Agent | **Done (rules engine, not an LLM).** Suggests which invoices to include with a reason for each, explains every exclusion, proposes the loan request, and lowers its confidence when waivers are missing. A review tab on each draw lists missing waivers and ten kinds of mismatch with the project records (amount changed, over budget, overbilled schedule of values, pending change orders, dating, vendor insurance and W-9, equity position, earlier draws not paid through). Read-only by construction: it exposes two functions and no command. What it suggested and whether the person kept it is logged. |
| 5. Forecast overrides | **Done.** Project manager, controller or executive can replace the calculated cost to complete on a cost code, with a required reason. Calculated and overridden figures are shown side by side; only forecast and variance change. Flows into the budget, dashboard and assistant. Clearable. Not seeded in the demo data — add one to see it. |

Works in both demo mode and database mode (13 new commands, migrations 0005 and 0006). Tested: release math and limits, draw
eligibility, availability limits, funding posts a balanced entry, an invoice cannot be in two draws (engine and database),
and every sub-ledger tie-out still equals the ledger after each workflow.

Limits of what was built:
- "Submit to lender" records the decision; nothing is transmitted. No lender connection, lender templates, PDF or Excel.
- Lender rules are not modeled: equity-first funding, interest reserve, retainage holdbacks by the lender, eligibility by cost code.
- "Equity funded to date" is derived (project costs paid less loan funded). It is not a capital-account figure.
- A lien waiver requirement applies to general-contractor and subcontract pay applications only; the rule is not configurable yet.
- A funded draw cannot be reversed in the app. A construction loan can only be attached to a project in the demo data.
- Budget "Paid" by cost code excludes released retainage payments (they carry no cost code).
- A forecast override is a fixed number: it does not move when new invoices or change orders arrive, so it can go stale.
- The draw agent's checks are fixed rules; it does not read documents and does not know lender-specific requirements.
- Fixed while building this: removing a bank match (or any cleared field) was not being saved as removed in database mode.
  Demo mode was unaffected.
- Demo data saved in a browser before Phase 2 is kept, but has no draw records; its loan draws remain journal entries
  and the draw screen says so. "Reset demo data" loads the new demo.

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

## Phase 3 — native accounting (branch `phase-3`)

All six steps are built.

**This follows general accounting practice. It has not been reviewed by a CPA, and makes no claim of GAAP or tax
compliance. Book figures only: tax depreciation and cost segregation are out of scope.**

| Step | Status | Where |
|---|---|---|
| 1. Capitalized interest during construction | **Done** | Development → Capitalized Interest |
| 2. Placing a project in service | **Done** | Development → Place in Service |
| 3. Fixed asset register and depreciation | **Done** | Accounting → Fixed Assets |
| 4. Statement of cash flows | **Done** | Reporting → Financial Statements → Cash flows |
| 5. Year-end close | **Done** | Accounting → Month-End Close |
| 6. Recurring and auto-reversing entries | **Done** | Accounting → Recurring Entries; Journal Entries → New journal entry |

What works:
- Interest: each month is calculated from the loan's daily ledger balance (actual days ÷ 360) and shown with its working
  (days, balance, rate, amount). Capitalized to Construction in Progress under Financing Costs while the project is under
  construction; expensed from the placed-in-service date, split within the month if the date falls inside it. Paid from the
  interest reserve (adds to the loan, limited by availability) or from cash. A person posts it; the amount they reviewed
  travels with the command and a changed calculation is refused. One posting per loan per month.
- Place in service: one person proposes, a controller other than that person approves. Components must total the project's
  Construction in Progress balance to the cent; land is never depreciated; the split can be suggested from cost codes with
  reasons and edited freely. Approval posts one entry, creates one register asset per component, and leaves the project's
  cost report by cost code unchanged. Held-for-sale projects go to inventory (1450) with no assets.
- Fixed assets: register by entity with cost, in-service date, life, method, accumulated depreciation and net book value.
  Straight-line by month from the in-service month, ending exactly at cost. The monthly run lists every asset before
  posting, posts one entry per entity, and cannot post a month twice; skipped months are caught up and flagged. Disposal
  removes cost and accumulated depreciation and records the gain or loss. The two stabilized demo properties are in the
  register and tie to their ledger balances.
- Two new tie-outs on Month-End Close: register cost and register accumulated depreciation.

- Cash flows: indirect method for any date range, by entity or consolidated (intercompany eliminated). Ending cash is read
  from the ledger and compared with beginning cash plus the three sections; the check line is tested at zero for every
  entity, the whole group and a partial group over six date ranges, before and after every Phase 3 workflow. Construction
  cost is shown when paid; the unpaid part, interest added to the loan, and transfers out of Construction in Progress are
  listed as non-cash items.
- Year-end close: one closing entry per entity per calendar year moves revenue and expense to Retained Earnings (3200),
  dated 31 December. Refused while the year is unfinished, any month is unlocked, the prior year is unclosed, or any
  tie-out check fails. Income statements for a closed year are unchanged. Reopening is requested with a reason and
  approved by a different person with the executive role; approval reverses the closing entry.
- Recurring entries: monthly, quarterly or annual templates. Each occurrence is listed on its date and posts only when a
  person posts it (amounts adjustable per occurrence) or skips it with a reason. An accrual, recurring or manual, can be
  marked to reverse on the first day of the next month; both entries post together or not at all. The demo's property tax
  accrual is now a template with its six months posted from it.
- Fourteen new commands in Phase 3 (62 in total), working in demo mode and database mode; migrations 0007 and 0008.

Limits of what was built:
- The fiscal year is the calendar year. Distributions are not closed to retained earnings. There is no income summary
  account and no 13th period for audit adjustments.
- In the demo company no year can be closed yet: 2026 has not ended and its last two months are open. The page shows why.
- The database lets a closing entry post into locked months; it is limited to entries the year-end workflow creates,
  dated 31 December.
- Cash flow statement: interest and taxes paid are not shown separately; restricted cash is combined with cash; unpaid
  construction cost is identified by invoice, so construction cost entered by journal entry counts as paid.
- A recurring entry's accounts and amounts cannot be edited after saving (pause it and create a new one). Templates are
  fixed amounts; there are no formulas or allocations.
- An auto-reversal is posted immediately with a date in the next month, so it appears in the journal as a future-dated
  entry until that day; reports dated before it do not include it.
- A month can be posted only after it has ended, so December cannot be posted until January 1.
- One rate per month. A floating rate that resets mid-month is entered as a single rate by hand; there is no rate index feed.
- Interest is calculated for construction loans only. Permanent loan interest is still posted by journal entry.
- Capitalization stops at the placed-in-service date only. Suspended construction, or interest above the project's
  qualifying cost, is not handled.
- Useful lives are defaults a person confirms (39 / 20 / 15 / 10 years). They are conventions, not advice.
- Depreciation is full-month straight-line only: no mid-month convention, no salvage value, no other methods.
- No partial disposals, impairments, or asset transfers between entities. Disposing of inventory (cost of sales) is not built.
- An asset's cost and life cannot be edited after it is listed; a mistake is corrected by disposal and re-listing.
- "List an existing asset" posts nothing and is limited by the ledger balance; it does not check the asset is real.
- After a project is placed in service, later costs coded to it land in Construction in Progress again and need a
  second transfer.
- Demo data saved in a browser before Phase 3 is kept but has no interest or asset records. "Reset demo data" loads the new demo.

Demo figures that moved (consolidated, all dates): total assets $56,519,598.00 → $56,138,695.91; net income
$865,568.00 → $474,291.95 (four months of depreciation, $391,276.05); accumulated depreciation $2,300,000.00 →
$2,691,276.05; Payson loan balance $2,600,000.00 → $2,610,373.96 and availability $6,800,000.00 → $6,789,626.04 (two months
of interest, $10,373.96, added from the interest reserve); Construction in Progress $9,917,400.00 → $9,927,773.96.
NOI, the Payson budget, forecast and variance are unchanged. Steps 4–6 moved no figures.

## AP corrections and compliance (branch `ap-corrections`)

All five steps are built.

| Step | Status | Where |
|---|---|---|
| 1. Payment voids and reissues | **Done** | Accounts Payable → open a bill → Void; Reconciliation → Needs review |
| 2. Vendor credit memos and back-charges | **Done** | Accounts Payable → Credits and back-charges |
| 3. Compliance holds | **Done** | Accounting → Vendor Compliance; the payment form on a bill |
| 4. Draw package in the lender layout | **Done** | Development → Construction Draws → open a draw → Lender form |
| 5. 1099 totals | **Done** | Reporting → 1099 Vendor Totals |

What works:
- Void: a controller voids a payment with a reason and date. The exact reverse of the payment entry is posted, the bill
  reopens, and the payment row and both entries stay on record. A payment already matched to a bank item needs an extra
  acknowledgement and that bank item is marked for review until a controller resolves it. A voided payment cannot be
  voided again; paying again is a new payment.
- Credits: a credit memo or back-charge is coded like a bill, approved under the same amount tiers (never by the person
  who entered it), and posted on approval (Dr Accounts Payable, Cr the coded cost). It is applied against open bills of
  the same vendor and entity, never beyond the bill or the credit. What is left unapplied shows as a negative in AP aging,
  and aging still equals the ledger.
- Back-charge: must be against one contract of that vendor and cannot exceed what was billed on it. It reduces the
  contract's billed-to-date and project cost, and takes the contract's retainage share out of Retainage Payable.
- Compliance: W-9 on file and insurance certificate expiry per vendor (a certificate is expected only of vendors with a
  contract, checked against the payment date). Each rule is off, warn or block. Warn needs an acknowledgement; block needs
  a controller's override with a reason. Both are recorded on the payment and in the audit log. The Vendor Compliance page
  lists what is missing, expired, or expiring within 30 days.
- Lender form: any draw shown as an application-for-payment summary (nine numbered lines, plus the loan and equity split)
  and a continuation sheet by schedule-of-values line: scheduled value, previous applications, this period, stored
  materials, total completed, percent, balance to finish, retainage. Six totals are compared with the existing draw
  package and shown as "ties"; tests hold them equal for every demo draw, for a draw with costs outside contracts, and
  after a void and a back-charge. Copy as CSV, and a print view that prints only the sheet.
- 1099 totals: payments by 1099 vendor and paying entity for a calendar year, by payment date, leaving out voided payments,
  with a missing W-9 flag, an optional minimum-total filter, and CSV copy.
- Steps 4 and 5 are read-only views: no new commands, tables or migrations.
- Eight new commands (70 in total), in demo mode and database mode; migration 0009.

Limits of what was built:
- A void does not contact a bank: it is a bookkeeping correction. No stop-payment, no check register, no positive pay.
- A credit application cannot be undone, and an approved credit cannot be reversed in the app.
- A back-charge's retainage share is the contract rate, limited to retainage still held and not already requested for release.
- Compliance tracks dates and a yes/no flag only. No documents are stored or read; no reminders are sent to vendors.
- Insurance is one expiry date per vendor: no policy types, limits, or additional-insured checks.
- Compliance rules apply to the whole organization, not per entity, project or vendor.
- The rule in force when a payment is made is what counts; changing a rule later does not revisit earlier payments.
- Lender form: a generic layout, not any organization's official form; not signed or certified. Stored materials are shown once someone records
  them on an invoice line (gap closure, step 5). Vendor credits and back-charges are not part of a draw and do not appear. Scheduled values for
  costs outside contracts are taken from the budget. No PDF or Excel file is produced. Printing relies on the browser's
  own Print command, which may not isolate the sheet inside an embedded preview.
- **1099 totals are a working report, not tax advice, and not reviewed by a CPA.** They do not decide who must receive a
  form, apply any reporting threshold, separate payment types, exclude card payments or corporations, or produce or file
  a form. A voided payment is left out even if it was voided in a later year.

Demo data: Freedom's December utilities check is voided and reissued; a $600 insurance credit memo is approved and applied
at Geneva; a $12,000 back-charge to the general contractor is approved by the project manager and waits for the
controller; Clearview Janitorial is on a compliance hold (no W-9, rule set to block).

Demo figures that moved: Geneva insurance expense $44,400.00 → $43,800.00, so consolidated NOI $1,461,120.00 →
$1,461,720.00 and net income $474,291.95 → $474,891.95; Accounts Payable $1,407,650.00 → $1,407,050.00. Cash, total
assets, the Payson budget and loan are unchanged (the reissued check replaces the voided one; the back-charge is not yet
posted).

## Commitment and budget control (branch `commitment-control`)

All five steps are built.

**These are budget and planning records. None of them posts to the general ledger or changes a financial statement.**

| Step | Status | Where |
|---|---|---|
| 1. Potential change orders | **Done** | Development → Potential Change Orders; Project Forecasting |
| 2. Budget transfers | **Done** | Development → Budget Transfers |
| 3. Contingency drawdown | **Done** | Development → Budget Transfers → Contingency |
| 4. Buyout tracking | **Done** | Development → Buyout |
| 5. Schedule-of-values line control | **Done** | Accounts Payable → open a bill awaiting approval |

What works:
- Potential change orders: a log per project with cost code, optional contract, estimate (negative for an expected
  credit), likelihood, and who raised it. Open items show on Project Forecasting as a "potential exposure" column, with
  forecast and variance shown with and without it. They never change commitments or the forecast used (tested by removing
  them and comparing). An item can be re-estimated, dropped with a reason, or converted once into a pending change order
  that then follows the existing approval.
- Budget transfers: a project manager or controller proposes; a different person with the controller role approves.
  Approval writes two equal and opposite budget revisions, so the project total cannot change. A transfer cannot take a
  cost code below what is committed or spent, counting other transfers already waiting, and this is re-checked at approval.
  The budget log shows original, transfers in and out, other revisions, and revised budget for every cost code.
- Contingency: starting amount, each transfer out with its reason and approver, transfers back in, anything charged
  directly, remaining, and remaining as a percent of forecast cost still to complete. An alert level per project
  (default 5%) flags the tab and the report when remaining falls below it.
- Buyout: by cost code, revised budget against awarded value (contracts plus approved change orders), with savings or
  overrun, status, and the unbought budget still exposed to pricing. A cost code is fully bought out only when a project
  manager marks it; savings are counted only then, while an award above budget shows as an overrun immediately.
- Schedule-of-values line control: for each contract line a bill draws on, the bill window shows line value with approved
  change orders, billed before, approved back-charges, what is left, and this bill. A bill that goes past a line cannot
  be approved by anyone until a controller records an override with a reason, which is kept on the bill and in the audit
  log and cannot be edited. The override is not an approval. The existing contract-total flag is unchanged.
- Ten new commands in this build (80 in total), in demo mode and database mode; migrations 0010 and 0011. The database checks when a save
  commits that every transfer is exactly two balancing revisions on its two cost codes.

Limits of what was built:
- Exposure is shown at its full estimate. It is not weighted by likelihood and is never added to the forecast used.
- A converted item's change order can be priced differently from the estimate; the estimate is kept on the item only.
- "Committed or spent" for a transfer is the larger of revised commitments and incurred cost plus remaining commitments.
  Pending change orders and open exposure do not hold budget back.
- A transfer cannot be reversed; move the budget back with another transfer. Transfers are within one project only.
- Contingency is whatever is budgeted on cost codes in the Contingency category. There is one pool per project: no
  separate owner, design or construction contingency.
- The alert is a display flag. It does not block anything and sends no notification.
- Budget revisions that change the project total still exist on Development Budgets and need only a controller or executive.
- Buyout compares against the revised budget, so a contingency transfer into a cost code reduces its overrun. There is no
  record of the budget as it stood on the award date, no bid comparison and no award workflow.
- The line limit subtracts approved back-charges from what is left on a line, as specified. A back-charge also reduces
  net billed on the contract elsewhere in the app, so the two views differ by design; confirm this is the treatment you want.
- The line limit is enforced by the command engine. The database stores and protects the override but does not
  recalculate the limit itself.
- A bill coded to a contract for a cost code that is not on that contract's schedule of values is treated as overbilling a
  line worth zero.
- Review flags stored on a bill are from when it was entered; the schedule-of-values table in the bill window is live.

Demo data: two open potential change orders ($28,000 medium, $64,000 low); CO-02 now starts as a potential change order
that was converted; $18,000 moved from contingency to Utilities and approved; $45,000 from contingency to Site Work
awaiting the controller; thirteen cost codes marked fully bought out and landscaping left partly bought out; one contractor
invoice (RB-ROCK-01, $15,000 on Excavation, already 100% billed) awaiting approval that overbills its line.

Demo figures that moved: Payson budget by cost code, and one more bill awaiting approval ($15,000, not posted). Utilities $420,000 → $438,000 and Contingency $500,000 →
$482,000. Total budget ($14,020,000), forecast ($14,065,000), variance (−$45,000), commitments and every ledger balance
are unchanged. Approving the waiting transfer brings the forecast to $14,020,000 and the variance to zero.

## Loan and cash forecast (branch `loan-forecast`)

All five steps are built. **Everything here is a planning projection, not a lender calculation, and
has not been reviewed by a CPA. A lender's own in-balance test may differ.** Nothing in this build posts to the general
ledger, changes the budget or changes commitments; each tab says so.

| Step | Status | Where |
|---|---|---|
| 1. Monthly cost to complete | **Done** | Development → Cash Forecast → Monthly cost |
| 2. Projected funding | **Done** | Development → Cash Forecast → Projected funding |
| 3. Interest reserve | **Done** | Development → Cash Forecast → Interest reserve |
| 4. Loan-in-balance test | **Done** | Development → Cash Forecast → In-balance test |
| 5. Sources and uses statement | **Done** (CSV copy and print view; no PDF or Excel file) | Development → Cash Forecast → Sources and uses |

- **Monthly cost.** Each cost code's cost to complete is placed in months. With nothing saved, it is spread evenly from
  the current month to target completion and follows the forecast. A project manager, controller or executive can save a
  spread: even between two chosen months, or each month typed by hand. Saved months must equal the cost to complete to the
  cent or the save is refused. When the cost to complete later changes, or saved months fall into the past, the spread is
  **flagged and left exactly as saved**; the difference is shown and counted as "not placed in a month" until a person
  re-spreads it. Nothing is rescaled. Past months show incurred cost from the ledger beside the projection.
- **Projected funding.** Per future month: cost to be paid, retainage withheld and released, the equity part, the loan
  part, and any shortfall. Equity + loan + shortfall equals the amount to be paid every month. A funding rule per loan
  (equity first until committed equity is in, or a fixed loan share) is set by a controller or executive and is used only
  for this projection. Projected loan funding plus projected interest never exceeds remaining availability. Committed
  equity is entered by a controller or executive; until it is, budget less loan commitment is assumed and labeled as
  assumed. Equity contributed to date is project cost paid that loan draws did not fund.
- **Interest reserve.** Monthly interest on the projected balance at the rate on file, using the same actual/360 function
  as posted interest, compared with what is left in the Financing Costs budget. Shows the month the reserve runs out or the
  surplus at completion.
- **In-balance test.** Line by line: for each cost code, cost incurred but not yet paid plus forecast cost to complete.
  Against that: loan commitment not yet funded plus committed equity not yet contributed. The result is sources less uses,
  shown on the current forecast and again with every open potential change order counted in full. Change orders awaiting
  approval are not in the forecast, so they are shown as a third figure rather than left out silently. If the interest
  projection is higher than the Financing Costs forecast, the difference is added to uses as its own line. Read-only: it
  saves nothing.
- **Sources and uses.** One statement per project: to date (ledger), remaining (projection) and total at completion.
  Five tie-outs are shown on the page: uses to date equal project cost in the ledger; the loan balance in the ledger equals
  funded draws plus interest added to the loan; unpaid cost equals open approved bills plus retainage held; sources to date
  equal uses to date; total sources equal total uses. When sources fall short the statement shows a "funding gap" line
  rather than forcing a balance. Copy CSV and a print view.
- Four new commands (84 in total), in demo mode and database mode; migration 0012 (2 tables, 55 in total). The database
  itself refuses a saved spread whose months do not equal its basis or fall outside its range.
- Tests (22): the in-balance result equals sources less uses, line by line; sources and uses tie to the ledger and
  still tie after interest is posted; a shortfall shows as a funding gap; months equal cost to complete; a changed forecast is flagged, not rescaled; loan funding never exceeds
  availability; loan plus equity plus shortfall equals cost to be paid each month; projected interest equals the existing
  interest calculation for a month with a known balance; forecast commands leave the ledger and budget untouched; plus the
  server and database path. All existing tie-outs and the cash flow check are still zero.
- Demo figures moved: none in the ledger or the statements. New forecast records only (Payson: nine saved spreads, one by
  hand on Tilt-Up; equity-first rule; $4,800,000 committed equity).

Assumptions and limits of the projection, as built:
- Cost is paid in the month it is projected (no payment lag). Bills already approved are paid in the first month.
- Retainage is withheld at each contract's rate on its cost codes and all released in the final month.
- Interest: a full month on the opening balance plus half a month on that month's loan funding; no rate changes even on a
  floating loan; interest is added to the loan. Interest for past months not yet posted is included in the first month.
- Financing cost codes are left out of projected cost and replaced by projected interest, so loan fees still to come on
  those codes are not projected. "Reserve remaining" is the whole remaining Financing Costs budget, fees included.
- Under the fixed-share rule the loan does not pick up the balance when equity runs out; the difference shows as a shortfall.
- Open potential change orders are not in the monthly projection or the sources and uses statement; the in-balance test
  shows the result with and without them, at full value whatever their likelihood.
- The in-balance test does not look at timing, and treats the whole remaining loan commitment as available (no lender
  holdbacks, borrowing-base limits, per-line lender budgets or draw conditions). It is in balance by $135,000 on the demo,
  while the month-by-month projection ends with $175,862 of availability; the $40,862 difference is the interest reserve
  surplus, because the test uses the Financing Costs forecast and the projection uses calculated interest.
- Equity to date is derived (project cost paid that loan draws did not fund), not read from capital accounts; investor
  capital accounts are Phase 4.
- "This month" comes from the computer's clock, so the demo's saved spreads will be flagged as needing a re-spread once
  the months they use have passed.
- One construction loan per project is projected. No draw timing, lender fees, or equity calls by investor.

## Month-end accruals (branch `month-end-accruals`)

All five steps are built. Accruals follow general accounting practice and **have not been reviewed
by a CPA**; no claim of GAAP or tax compliance is made. Percent complete is entered by a person; the system does not
estimate it.

| Step | Status | Where |
|---|---|---|
| 1. Accrual worksheet | **Done** | Accounting → Month-End Accruals → Worksheet |
| 2. Approval, posting with automatic reversal, voiding | **Done** | same page |
| 3. Accrual register and tie-out | **Done** | Accounting → Month-End Accruals → Register |
| 4. Suggested work in place (rules; a person reviews and saves) | **Done** | Worksheet → Suggest work in place |
| 5. Accrued-versus-billed true-up report and a close checklist item | **Done** | Month-End Accruals → True-up; Month-End Close |

- **Worksheet.** One per project and month. Every executed contract line is listed with its scheduled value (including
  approved change orders), what has been billed through month-end (posted bills dated on or before it, less approved
  credits) and invoices still in approval. A project manager, accountant or controller enters percent complete or the value
  of work in place; the accrual is that value less billed, never below zero. Work in place above the contract line is
  refused. Cost not under a contract can be added with a description and an amount. Saving and submitting post nothing.
- **Approval and posting.** A controller or executive who did not prepare or submit it approves. Approval posts one entry
  dated the last day of the month (debit Construction in Progress by cost code, credit Accrued Liabilities) and its reversal
  dated the first day of the next month, both or neither. It is refused if the month is closed, or if billing or the contract
  value has changed since the worksheet was saved; in that case it is sent back and saved again, never recalculated silently.
- **Voiding.** A posted accrual is never edited. A controller voids it with a reason, which posts reversing entries on the
  same two dates; the worksheet and all four entries stay on file and a new worksheet can be prepared. Accrual entries
  cannot be reversed from the Journal Entries page.
- **Register.** Every worksheet with its status, entries and dates; the amount outstanding at any as-of date ties to what
  those entries put on Accrued Liabilities. It lists projects with unbilled contract value and no worksheet for the month
  (a reminder, not a block on closing) and flags a posted accrual when billing dated in its month is posted afterwards.
- **Suggestions.** "Suggest work in place" fills empty worksheet lines from three facts: invoices dated in the month that
  are entered but not yet approved, a monthly forecast someone saved for that cost code (only when one contract carries the
  cost code), and the work in place on the last posted accrual. Each suggestion shows its reason. A suggestion above the
  contract line is capped and says so. These are fixed rules, not a language model; the function can only read, lines that
  already have a figure are left alone, and nothing is saved until a person uses Save draft.
- **True-up.** For each posted accrual line: billing on the same contract line that was dated in the month but posted after
  the accrual, plus billing dated after month-end up to a chosen date (by default the end of the next month), and the
  difference. Read-only, with Copy CSV.
- **Close checklist.** Month-End Close lists each project's accrual status for the month being closed (not prepared, draft,
  waiting for approval, posted, or posted but billed since). It is a reminder and does not block closing.
- Five new commands (89 in total), in demo mode and database mode; migration 0013 (2 tables, 57 in total). The database
  refuses changes to a posted worksheet or its lines, a second live worksheet for the same project and month, an approver
  who prepared it, a line whose accrual is not earned less billed, and an accrual entry that differs from the worksheet total.
- Tests (19): suggestions change nothing and carry reasons; true-up arithmetic; the checklist never blocks a close;
  accrual equals earned less billed; posting dates, accounts and balance; the preparer cannot approve; a closed
  month and changed billing are refused; voiding nets every month to zero; the register ties on every date; the job cost
  report, forecast and in-balance test are unchanged; all existing tie-outs and the cash flow check are still zero; plus the
  server and database path.
- Demo figures moved: none. The demo has December's Payson worksheet ($929,350) submitted and waiting for the controller;
  nothing is posted until it is approved.

Limits, as built:
- Because the reversal posts together with the accrual, reports that are not dated (job cost, budget, forecast, in-balance
  test) never show the accrual. It shows on the balance sheet and trial balance dated at month-end.
- Projects with cost already placed in service are refused; accrue those with a journal entry.
- One accrued-liabilities account (2100) and one construction-in-progress account (1510) are used. No accrual of retainage,
  no accruals for operating properties. Suggestions cover only the three signals above; with none of them there is no
  suggestion, and the true-up cannot tell next month's new work apart from billing of the accrued work.
- A bill dated in the month and posted after the accrual is flagged on the register, not corrected automatically.

## Gap closure (branch `gap-closure`)

Closing the gaps left by earlier builds, outside Phase 4 and the Supabase go-live. All seven steps are built.

| Step | Status | Where |
|---|---|---|
| 1. Job cost as of a date | **Done** | Development → Development Budgets (As of); Job Costing (Through) |
| 2. Forecast payment lag, lender holdback, rate what-if | **Done** | Development → Cash Forecast → Projected funding |
| 3. Purchase-order receipts and matching | **Done** | Development → Purchase Orders; bill approval |
| 4. A bill's cost allocated to another entity | **Done** for cost not charged to a project | Accounts Payable → open a posted bill |
| 5. Stored materials on draws | **Done** | Construction Draws → open a draw → Lender form |
| 6. Cash-basis income statement | **Done** (derived report) | Reporting → Financial Statements → Cash basis |
| 7. Data import: chart of accounts, opening balances, budgets from CSV | **Done** | Administration → Data Import |

- **Job cost as of a date.** The budget report takes an optional date. Ledger entries, bills (invoice date), payments,
  credits, contracts, change orders, budget revisions and potential change orders are cut off at it. A month-end accrual
  shows in actual cost on its month-end, in its own column; work accrued on contract lines is taken out of remaining
  commitments so the forecast at completion does not move. With no date the report is exactly as before.
- **Forecast inputs.** A payment lag of 0 to 3 months per project (project manager, controller or executive) and a lender
  holdback per loan (controller or executive), both used only by the projection. A rate what-if (percentage points up or
  down) recalculates projected interest on screen and is never saved. The holdback also comes out of sources in the
  in-balance test and the sources and uses statement.
- **Purchase orders.** Receipts are recorded by value against a purchase order line. Ordered, received and billed are shown
  side by side. A bill on a purchase order cannot be approved for more than has been received; recording the receipt lets it
  through. Receipts cannot exceed the order and are never edited (a negative receipt with a note corrects one). Received and
  not billed feeds the accrual worksheet's suggestions. Receipts do not post to the ledger.
- **Allocation to another entity.** A controller with access to both entities moves part of a posted bill line to another
  entity. Two entries post together: the paying entity records a receivable from the other entity in place of the cost; the
  other entity records the cost and a payable back. Intercompany balances agree and the consolidated result does not change.
  Limited to what is left on the line. Reversed only by posting the opposite entries. The vendor is still paid by the
  paying entity; settling the balance uses the existing intercompany transfer.
- **Stored materials.** Part of a draw invoice line can be recorded as materials stored and not yet installed, with where
  they are. What is stored at the draw date shows in the lender form's stored-materials column and is left out of the two
  work-in-place columns; the amount billed and the payment requested do not change and the form still ties to the draw
  package. A negative entry marks materials installed. Records only; nothing posts.
- **Cash-basis income statement.** Worked out from the accrual records: an expense counts when its bill is paid (each
  payment spread over the bill's lines), revenue when the invoice is collected, any other entry only if it moved cash. Shown
  beside the accrual figures with a four-line bridge; the bridge's accrual column must equal accrual net income and its cash
  column cash-basis net income, and both are tested for every entity and period tried.
- **Data import.** Three importers, each read from a pasted or chosen CSV file with a row-by-row preview. Nothing changes
  until Import is pressed, and each import goes in whole or not at all. Chart of accounts: adds accounts, never renames or
  removes one. Opening balances: must balance to the cent (nothing is plugged), post one opening entry, and can be done
  once per entity until that entry is reversed; rows on control accounts are allowed with a note that their tie-out will
  differ until the detail is entered. Project budget: sets original budgets by cost code and refuses a line that already
  has revisions. File content is stored as plain text and never interpreted.
- Nine new commands (98 in total), in demo mode and database mode; migrations 0014 and 0015 (3 tables, 60 in total). The
  database keeps receipts and stored-material entries append-only and allows an allocation only to be marked reversed.
- Tests (25): CSV reading, each importer's preview, all-or-nothing behavior and limits; allocation entries, limits and reversal; stored materials in the lender form; the cash-basis statement
  reconciles; the dated report equals the ledger at each date and is unchanged without a date; an accrual shows at
  month-end without moving the forecast; lag, holdback and what-if arithmetic; receipt limits and the approval block; plus
  the server and database path. All existing tie-outs and the cash flow check are still zero.
- Demo figures moved: none in the ledger. The December draw's lender form now shows $120,000 of structural steel as stored
  materials (work this period on that line is $310,000 instead of $430,000; the total is unchanged). Valley Grove has a new purchase order (VG-PO-001, $64,000 committed, $40,000
  received) and one more invoice awaiting approval (BCE-702, $52,000), which is held because it is for $12,000 more than
  has been received.

Limits, as built:
- The dated report uses each record's own date and its current status, and forecast overrides are not dated, so it is not
  a perfect reconstruction of what was known on that day. Only Development Budgets and Job Costing take a date; Project
  Forecasting, Buyout and the cash forecast do not.
- With a payment lag the projection runs that many months past completion, so total projected interest goes up.
- The holdback is one amount per loan; per-line lender budgets and draw conditions are not modeled. The rate is held level.
- Purchase-order receipts are by value, not quantity or item; there is no receiving document or packing-slip attachment.
- Allocation covers cost that is not charged to a project or contract (overhead, insurance, professional fees). Project
  cost cannot be moved to another entity this way. There is no allocation at bill entry and no saved allocation template.
- Stored materials are amounts on invoice lines, not an inventory of items; there is no bill of sale, insurance
  certificate or storage photo attached. An entry dated after a draw's date does not change that draw's form.
- The cash-basis statement is a derived management report, not a second set of books, not a tax return, and not reviewed by
  a CPA. Payments are spread over a bill's lines in proportion; cost allocated to another entity counts for neither entity
  until settled; there is no cash-basis balance sheet.
- Import covers three things only. Not imported: vendors, customers, open bills and invoices, contracts, retainage by
  contract, fixed assets, bank history, cost codes, or another accounting system's export format. So a company moving in
  with open payables or receivables would bring them in as opening balances on the control accounts and then enter the open
  items by hand; until then those tie-outs show a difference. Files are limited to 500 rows and 500 KB. In the demo, imported
  data is saved in the browser only.

## Phase 4, part A — investor equity (branch `phase-4`)

Phase 4 is being built in parts. Part A (investor equity) steps 1–3 are built; parts B (debt), C (leases and CAM), D (waterfalls), E (operating budgets), F (portfolio cash forecast), G (transfers between entities) and H (analytics, saved reports and packages) follow below.
Capital accounts follow general practice and **have not been reviewed by a CPA or securities counsel**.

| Step | Status | Where |
|---|---|---|
| 1. Investors, commitments and capital accounts | **Done** | Capital → Investor Accounts; Equity Contributions |
| 2. Capital calls and receipts | **Simulated** (posts to the ledger; no notices sent, no money moves) | Capital → Capital Calls |
| 3. Distributions | **Simulated** (posts to the ledger; no money moves) | Capital → Distributions |

- **Investors and commitments.** Outside investors, each with a commitment and an ownership percentage in an entity.
  Ownership cannot pass 100%. Capital already in the ledger before investor records were kept can be assigned to investors
  by a person, up to what the Contributed Capital account holds. Setting a commitment posts nothing.
- **Capital accounts.** Per investor: capital assigned, contributions on calls, distributions, ownership share of book
  income, ending balance, with the entries behind each movement. Together they equal the entity's contributed capital less
  distributions plus earnings.
- **Capital calls.** Split by uncalled commitment and never more than it. A controller or executive prepares; an executive
  who did not prepare it issues it. Each receipt posts Dr cash, Cr Contributed Capital into the calling entity's own bank
  account; the call closes when everything is received. A call with receipts cannot be voided.
- **Distributions.** Split by ownership percentage. A controller or executive proposes; an executive who did not propose
  it approves or rejects; a controller records it as paid, which posts Dr Distributions, Cr cash. Refused when the bank
  account does not hold the cash, when it is a restricted account, when ownership on record is not 100%, or when a return
  of capital is more than the investor put in. A paid distribution is voided only by posting the opposite entry.
- No step can be started by an AI agent; every one is a person's command with a role check.
- Ten new commands (108 in total), in demo mode and database mode; migration 0016 (7 tables, 67 in total). The database
  itself keeps ownership at or under 100%, call lines equal to the call total and to its receipts, receipts unchangeable,
  the preparer from issuing and the proposer from approving, and a distribution's terms fixed once proposed.
- Tests (10): commitments and limits; call split, issue rule and receipts; distribution approval, cash check, payment and
  void; capital accounts add up to the entity's equity; tie-outs; plus the server and database path. All existing tie-outs
  and the cash flow check are still zero.
- Demo figures moved: none. The equity vehicle (E-DEP) now has three fictional investors with $8,000,000 committed and its
  existing $5,135,000 of capital assigned to them; a $500,000 capital call is issued and a $120,000 distribution is waiting
  for approval. Neither posts until money is recorded.

Limits, as built:
- Investors are outside parties. An entity owned by other entities in these books (the property entities) has no investors
  on record here; capital between entities still goes through intercompany and investment entries, and a two-sided capital
  call between entities is not built.
- Everything is split by a single ownership percentage: no classes of interest, preferred return, promote or waterfall.
- "Share of income" is ownership times the entity's own book net income. It is not a tax allocation, and an investment
  vehicle that holds its subsidiaries at cost shows no income from them.
- No investor notices, statements to send, K-1s, subscription documents, or investor sign-in.
- Whether a distribution is allowed under the operating agreement, loan covenants or law is not checked.
- The project cash forecast still takes committed equity as a figure a person enters; it is not linked to these records.

## Phase 4, part B — debt (branch `phase-4`)

Steps 1–3 are built. The schedule and the covenant figures are management's calculations: **the lender's statement and the
loan agreement's definitions govern**, and none of this has been reviewed by a CPA or counsel.

| Step | Status | Where |
|---|---|---|
| 1. Repayment terms and amortization schedule | **Done** | Capital → Debt Management → Loan detail |
| 2. Recording scheduled loan payments | **Simulated** (posts to the ledger; no money moves) | same page, schedule |
| 3. Covenants and saved covenant tests | **Done** (management definitions) | same page, covenants |

- **Terms and schedule.** For a permanent loan a controller or executive sets months of amortization (0 for interest only),
  the first payment tracked here and the monthly payment (a level payment is worked out when left blank; a payment that
  does not cover the first month's interest is refused). The schedule runs monthly to maturity from the ledger balance,
  with whatever is left shown as a balloon. It shows the balance it expects today against the ledger, and any payments due
  and not recorded.
- **Payments.** Accounting or a controller records the next scheduled payment: interest is a month on the loan's ledger
  balance, the rest is principal, paid from the borrower's own bank account, and refused when that account does not hold the
  cash. Payments are recorded in order. Only the latest can be voided, by a reversing entry, and then recorded again.
- **Covenants.** Minimum debt service coverage, maximum loan to value, minimum debt yield and minimum liquidity, each with
  a threshold and a testing frequency. The page works each one out from the books and shows pass or fail and the cushion.
  A controller or executive saves a test as a snapshot; a test that does not pass needs a note. A covenant is retired, not
  edited, and its saved tests keep the threshold they were run against.
- Six new commands (114 in total), in demo mode and database mode; migration 0017 (3 tables, 70 in total). The database
  keeps loan payments and covenants from being edited or deleted, saved tests append-only, one live payment per due date,
  and each payment's entry equal to the payment.
- Tests (7): schedule arithmetic to the cent and the balloon; terms limits; payment posting, order, cash check, void and
  re-record; covenant calculations; saved-test rules; plus the server and database path. All existing tie-outs and the cash
  flow check are still zero.
- Demo figures moved: none. Geneva and Freedom have terms on file (payments unchanged at $112,025 and $38,567, first tracked
  payment January 2027) and five covenants between them; no payment or test is recorded. Freedom's liquidity covenant does
  not pass ($419,998 against $500,000), and its loan matures in September 2027 with a $5.8 million balloon.

Limits, as built:
- 30/360 monthly interest at the rate on file. No rate resets for floating loans, escrows, late charges, prepayment,
  extensions or refinancing. Debt service recorded before this build as ordinary entries is not on the schedule.
- Covenant inputs are fixed: annualized NOI is the last three full months times four, value is management's estimate, and
  liquidity is today's unrestricted cash whatever date is chosen. No add-backs, cure rights, reporting deadlines or
  compliance certificate.
- Construction loans get covenants but not a repayment schedule.

## Phase 4, part C — leases and CAM (branch `phase-4`)

Steps 1–3 are built. Lease terms are what a person entered, not a reading of the lease document; rent and recoveries
follow common practice and **have not been reviewed by a CPA or counsel**.

| Step | Status | Where |
|---|---|---|
| 1. Leases and rent roll | **Done** | Real Estate → Leases; Rent Roll |
| 2. Billing a month from leases | **Done** (invoices are not sent to tenants) | Real Estate → Leases → Bill a month |
| 3. CAM / NNN reconciliation | **Done** (one pool, one fixed share) | Real Estate → CAM and NNN Reconciliation |

- **Leases.** Suite, area, term, first-year base rent, a yearly percentage increase on the anniversary, free-rent months,
  NNN or gross, share of expenses (defaults to suite area over building area), monthly estimate and deposit. A lease cannot
  reuse a suite for the same dates, and leases cannot add up to more than the building or more than 100% of expenses.
  Terms are not edited: a lease is ended early with a reason and a new one recorded. Recording a lease posts nothing.
- **Rent roll.** Leases in force on the as-of date with the rent in effect that month, rent per square foot, next increase,
  occupancy, and weighted lease term remaining.
- **Billing a month.** For a property and month, one invoice per lease for base rent and the expense estimate, by the day
  in a first or last part-month. All created together or none. A lease is billed once per month, and a tenant already
  invoiced for rent that month by hand is skipped.
- **Reconciliation.** For a period of up to a year: recoverable expenses from the ledger on chosen expense accounts, each
  NNN tenant's share (pool × share × days occupied), less the estimates billed. Accounting prepares a draft; a controller
  who did not prepare it approves. Approval invoices each tenant that owes; a credit is carried and comes off that tenant's
  next estimates until used. A draft is refused if expenses, billing or leases changed after it was prepared.
- Six new commands (120 in total), in demo mode and database mode; migration 0018 (4 tables, 74 in total). The database
  keeps lease terms from being edited, a lease from being billed twice for a month, the billing equal to its invoice, an
  approved reconciliation fixed, and the preparer from approving.
- Tests (8): rent steps, free rent and part months; rent roll totals; lease limits; billing once and skipping hand-invoiced
  months; reconciliation arithmetic, approval, credits applied to later billing, staleness; plus the server and database
  path. All existing tie-outs are still zero.
- Demo figures moved: none. Each of the five tenants now has a lease matching the rent already invoiced, and Geneva has a
  draft reconciliation for July to December 2026 (expenses $233,700; Northwind owes $10,266.93, Cobalt $1,770.96, Alpine is
  due a credit of $8,737.89). Nothing is posted until January is billed or the reconciliation is approved.

Limits, as built:
- One yearly percentage increase; no fixed steps, CPI increases, percentage rent, options, TI allowances or straight-line
  rent. One expense pool and one fixed share per tenant; no base year or expense stop, caps, gross-up for vacancy,
  administrative fee, or separate tax and insurance pools.
- Expenses are taken for the whole entity, so reconciliation works for an entity that owns one property.
- A credit is not posted when the reconciliation is approved; it lowers revenue when it comes off later estimates. An
  approved reconciliation cannot be reversed from the page.
- The security deposit is a recorded term; receiving or refunding it is a journal entry. No late fees. No invoice delivery.
- Operating expense budgets are not built yet.

## Phase 4, part D — waterfalls and preferred returns (branch `phase-4`)

Steps 1–3 are built. The terms are what a person typed in, not a reading of an operating agreement; the method follows
common practice for a simple preferred-return waterfall and **has not been reviewed by a CPA or counsel**.

| Step | Status | Where |
|---|---|---|
| 1. Waterfall terms for an entity | **Done** | Real Estate → Waterfall and Preferred Return |
| 2. Preferred return statement | **Done** (computed, posts nothing) | same page |
| 3. Distributions divided by the waterfall | **Done** (payment is simulated) | Real Estate → Distributions |

- **Terms.** One set per entity: an annual preferred return, the date capital on record starts earning, an optional
  catch-up, a promote, and which investor is the sponsor. Set by a controller or executive. The tier order is fixed:
  preferred return owed, capital not yet returned, the catch-up, then the promote with the rest shared by ownership.
  Terms cannot be changed once a distribution has been divided under them.
- **Preferred return.** Simple interest on unreturned capital by the day over 365, not compounded, from the day capital
  was received until the day it is paid back. The statement shows capital contributed, returned and unreturned, and
  preferred return accrued, paid and owed for each investor, with the periods behind each figure. It is not a liability
  in the ledger.
- **Distributions.** For an entity with terms in use, a distribution is divided tier by tier as of its date and the tier
  amounts are saved with it. Approval and payment work as before (an executive who did not propose it; a controller
  records payment), and the payment posts the same entry, Dr Distributions / Cr cash. One waterfall distribution is open
  at a time and they go in date order, because each is divided from the ones paid before it. A distribution is refused at
  approval or payment if capital or distributions on record changed after it was divided.
- **Try an amount.** A calculator on the waterfall page shows how far any amount reaches through the tiers. It saves nothing.
- One new command (`waterfall.setTerms`, 121 in total), in demo mode and database mode; migration 0019 (1 table, 75 in
  total, and tier columns on distributions). The database keeps terms fixed once used, each line's parts equal to its
  amount, the lines equal to each tier, the tiers equal to the total, and one open waterfall distribution per entity.
- Tests (7): the exact split and the daily accrual; an amount through every tier; the catch-up reaching the promote share
  of profit; two distributions in order with capital returned; the rules and a stale division; commands; and the server
  and database path. All existing tie-outs are still zero.
- Demo figures moved: none in the ledger. Duke Equity Partners now has fictional terms (8% preferred return from
  1 July 2026, no catch-up, 20% promote to the sponsor). The proposed $120,000 distribution is now divided by the
  waterfall, all to preferred return; the three investors' amounts are the same as before ($60,000, $36,000, $24,000).

Limits, as built:
- One preferred return rate, simple and cumulative. No compounding, IRR or equity-multiple hurdles, more than one promote
  tier, classes of investor with different terms, clawback or sponsor true-up, and no choice of tier order.
- Terms cannot be amended part-way through; they can only be changed while no distribution has used them.
- The waterfall divides cash. Book income is still shared by ownership percentage on Investor Accounts; there is no
  income allocation by the waterfall and nothing here is a tax allocation.
- A distribution of profit paid before the terms were in use is counted as preferred return paid.
- Capital returned through the waterfall posts to Distributions (3100) like any other distribution, not to Contributed
  Capital (3000).
- Entities owned by other entities in the books (the property entities) are still not covered.

## Phase 4, part E — operating budgets (branch `phase-4`)

Steps 1–3 are built. A budget is a plan a person enters; nothing in this part posts to the ledger. It follows common
practice and **has not been reviewed by a CPA**.

| Step | Status | Where |
|---|---|---|
| 1. Yearly operating budget by account and month | **Done** | Properties → Operating Budgets → Budget |
| 2. Budget vs actual from the ledger | **Done** | Properties → Operating Budgets → Budget vs actual |
| 3. Variance notes, and recoveries against lease estimates | **Done** | same page |

- **Budget.** For an entity and year: twelve monthly amounts for each revenue and expense account. Accounting, a controller
  or a project manager saves a draft (one per year at a time); a controller or executive who did not prepare it approves it.
  An approved budget is never edited: a new draft replaces it once approved and the earlier version is kept as superseded.
  A button fills the grid with the average month of the current year's actuals as a starting point.
- **Budget vs actual.** For a month and the year to date: budget, actual from the ledger and variance by account, with
  revenue, operating expenses, net operating income and net income, the annual budget, and an outlook (actual to date plus
  the budget for the months left). Only the approved budget is used. Net operating income and net income equal the income
  statement for the same dates.
- **Variance notes.** An account is marked over budget when it is unfavorable for the year to date by at least $1,000 and
  5% of its budget. A person can save a note against the account and month; the page counts how many are explained.
  Nothing is marked for a month after the as-of date.
- **Recoveries against lease estimates.** Budgeted recoverable expenses per budgeted month, each NNN tenant's share, and
  the monthly estimate in its lease, with the difference. A comparison only; it does not change a lease.
- Four new commands (125 in total), in demo mode and database mode; migration 0020 (3 tables, 78 in total). The database
  keeps one draft and one approved budget per entity and year, twelve whole-cent amounts per line on revenue and expense
  accounts only, an approved budget fixed apart from becoming superseded, and the preparer from approving.
- Tests (4): budget vs actual against the income statement; drafts, approval, supersession and the rules; notes and the
  recovery check; and the server and database path. All existing tie-outs are still zero.
- Demo figures moved: none. Geneva has an approved 2026 budget for July to December (net operating income $8,400 under
  budget for the year to date, with Repairs & Maintenance $7,200 over) and a draft 2027 budget whose recoverable expenses
  are $2,400 a month more than the estimates in its leases.

Limits, as built:
- One budget per entity and year by general ledger account. No budgets by property within an entity, by suite or per square
  foot, no reforecast versions kept side by side, no seasonality or growth-rate tools, and no import from a spreadsheet.
- The outlook is arithmetic, not a forecast. Actuals are whatever has been posted, so a month before depreciation or
  accruals are run looks favorable.
- Variance notes are not required by the month-end close checklist.
- The recovery check uses the default recoverable accounts and each lease's fixed share, like the CAM reconciliation.

## Phase 4, part F — portfolio cash flow forecast (branch `phase-4`)

Steps 1–3 are built. This is a planning projection from records already in the books. It posts nothing, pays nothing,
is not a lender calculation and **has not been reviewed by a CPA**.

| Step | Status | Where |
|---|---|---|
| 1. Twelve-month cash forecast for an entity | **Done** | Reporting → Cash Flow Forecasting |
| 2. Portfolio roll-up and minimum-cash warnings | **Done** | same page |
| 3. Planned items and minimum cash a person sets | **Done** | same page, with an entity selected |

- **Entity forecast.** Starts from unrestricted cash in the ledger on the as-of date and runs the next twelve months:
  open receivables and non-project payables by due date; rent and expense estimates from leases (skipping any month
  already billed); operating expenses and other revenue from the approved operating budget, or the average of the last
  three months where there is none; loan payments from the repayment schedule, including the balance due at maturity;
  the equity share of project cost from the project funding forecast; capital calls issued and not yet received;
  distributions approved and not yet paid. Each entity lists where its figures came from.
- **Portfolio.** The entity forecasts added together, and a table of each entity's lowest month-end against its minimum.
  The page says how many entities fall short even when the total does not.
- **Planned items and minimums.** Accounting, a controller or an executive adds a dated receipt or payment with a
  description; it is removed rather than edited. A controller or executive sets the minimum cash an entity should keep.
  A "rent collected %" box is a what-if that is never saved.
- Three new commands (128 in total), in demo mode and database mode; migration 0021 (2 tables, 80 in total). The database
  keeps planned items from being edited or deleted and one minimum per entity.
- Tests (5): an entity's lines and arithmetic; the budget and billed-month rules and the what-if; the maturity, project
  and minimum flags and the roll-up; the records and their rules; and the server and database path. Tie-outs still zero.
- Demo figures moved: none. Minimum cash is set for Geneva ($250,000), Freedom ($500,000) and Valley Grove ($250,000),
  and Geneva has one planned payment ($185,000 roof work in April 2027). The forecast shows Freedom's loan balance of
  about $5.8 million falling due in September 2027 and Valley Grove needing about $810,000 a month of equity.

Limits, as built:
- No cash moving between entities: distributions from property entities to their owners, capital into project entities
  and intercompany settlements are not modeled, so one entity's surplus does not cover another's shortfall.
- Timing is assumed: rent collected in the month billed, expenses paid in the month budgeted, anything overdue in the
  first month. The forecast starts with the month after the as-of date, so it is meant to be run as of a month-end.
- Not included unless added as planned items: income taxes, leasing costs, tenant improvements, sales and refinancings,
  credits from a CAM reconciliation, and proposed distributions. Restricted cash is left out.
- Without an approved budget the expense line is an average of recent actuals, which carries any one-off cost forward.
- No saved scenarios, no weekly view, and no comparison of an earlier forecast with what happened.

## Phase 4, part G — transfers between entities (branch `phase-4`)

Steps 1–3 are built. Owners carry their investment at cost, which is common practice for these structures; this
**has not been reviewed by a CPA**, and whether an operating agreement or loan permits a transfer is not checked.

| Step | Status | Where |
|---|---|---|
| 1. Contributions from owner entities | **Done** (simulated: no money moves) | Real Estate → Transfers Between Entities |
| 2. Distributions to owner entities, and voids | **Done** (simulated) | same page |
| 3. Requested transfers in the cash forecast; tie-outs | **Done** | Reporting → Cash Flow Forecasting; same page |

- **Request.** For an entity wholly owned by other entities in the books, accounting or a controller requests a
  contribution or a distribution with a date, amount and reason. It is split by recorded ownership. Nothing posts.
- **Approval.** A controller or executive who did not request it, with access to every entity involved, approves it.
  Approval posts one entry in the entity (cash against Contributed Capital or Distributions, by owner) and one in each
  owner (Investments against cash), all dated the same day and all carrying the transfer's id. Everything is checked
  first, so it posts in every entity or in none: each payer must hold the cash on that date and the month must be open.
- **Void.** A request is withdrawn; a posted transfer is reversed with the opposite entries in every entity (controller).
- **Cash forecast.** A requested transfer appears on both sides, in the entity and in each owner, and adds to zero
  across the portfolio. Once posted it is in the cash balances instead.
- **Tie-outs.** Posted transfers against the entity's equity entries and against the owners' investment entries. The
  consolidated balance sheet still eliminates to zero after a transfer.
- Three new commands (131 in total), in demo mode and database mode; migration 0022 (2 tables, 82 in total). The database
  keeps the terms and split fixed, the requester from deciding, the shares at 100% and equal to the total, and a posted
  transfer tied to one entry in the entity and one in each owner.
- Tests (5): the split and both sides of the forecast; approval and elimination; a distribution and the refusals; withdrawal
  and reversal; and the server and database path. All existing tie-outs are still zero.
- Demo figures moved: none. Two requests are waiting for approval and post nothing: a $1,000,000 contribution into Valley
  Grove (Duke Holdings $800,000, Duke Equity Partners $200,000) and a $300,000 distribution from Geneva.

Limits, as built:
- Every transfer is split by ownership. A contribution from one owner only, which would change ownership, is not supported,
  and neither are loans between entities (those remain journal entries).
- One bank account per entity is used: its first unrestricted account.
- Entities with outside investors are not covered here; they use Capital Calls and Distributions.
- The forecast still does not decide transfers for you: it shows requested ones, not what would be needed to cover a shortfall.

## Phase 4, part H — portfolio analytics, saved reports and packages (branch `phase-4`)

Steps 1–3 are built. None of this adds accounting: every figure comes from a function another page already uses.
A management summary, **not reviewed by a CPA**, and not a valuation or lender report.

| Step | Status | Where |
|---|---|---|
| 1. Portfolio analytics | **Done** | Reporting → Portfolio Analytics |
| 2. Saved reports | **Done** (nine standard reports) | Reporting → Saved Reports and Packages |
| 3. Report packages and a record of production | **Done** (print view; no files) | same page, Packages tab |

- **Analytics.** Operating properties: occupancy, rent, lease term left, annualized NOI, debt, coverage, debt yield, loan
  to estimated value, cash, lowest forecast cash against the minimum, and covenants passing or failing. Projects: budget,
  cost to date, cost to complete, forecast at completion, variance, loan available.
- **Saved reports.** A name, one of nine reports (income statement, balance sheet, trial balance, operating budget vs
  actual, rent roll, payables aging, receivables aging, cash forecast, portfolio analytics), the entities, and a period
  counted back from the as-of date. It holds no figures: opening it runs it on the books as they stand. Each reader sees
  only the entities they have access to, and the report says when some were left out. Not edited; removed and saved again.
- **Packages.** A named set of saved reports opened together, with a print view. "Record as produced" stores who, when,
  as of what date, and a fingerprint of the figures; a later run shows whether the figures are the same.
- Five new commands (136 in total), in demo mode and database mode; migration 0023 (3 tables, 85 in total). The database
  keeps saved reports from being edited or deleted, packages pointing at saved reports, and the production log append-only.
- Tests (5): analytics against the pages they come from; each report against its source and the reader's access; the rules;
  the fingerprint; and the server and database path. All existing tie-outs are still zero.
- Demo figures moved: none. Six saved reports and a "Month-end package" are seeded as definitions.

Limits, as built:
- The reports are the standard ones. There is no builder for custom columns, formulas, filters or comparisons between periods.
- No PDF or Excel file is produced and nothing is sent to anyone; printing is the browser's Print command, and tables copy as CSV.
- A production record does not store the figures. The fingerprint detects a change; it does not say what changed.
- NOI is the last three complete months times four, not a twelve-month figure. No IRR, equity multiple or other returns.
- Saved reports are visible to everyone in the organization (the definitions, not figures outside their access).

## Planned (not started)

Import remainder: vendors, customers, open bills and invoices, contracts, fixed assets and bank history; mapping from
another accounting system's export.
Other gaps: lender-specific draw templates, non-calendar fiscal years, noncontrolling interests, retainage and
operating-property accruals, per-line lender budgets, charted forecast curves.
Phase 4 remainder: waterfalls beyond a single preferred return and promote,
loans and uneven contributions between entities, a custom report builder, PDF and Excel export.
Platform (deferred or not possible here): running on Supabase with real sign-in, document storage and OCR, email intake,
a live language model, all third-party integrations (bank feeds, payments), PDF and Excel files, customizable dashboards,
notification delivery.
Not something software can close: review by a CPA, and an independent security review.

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
