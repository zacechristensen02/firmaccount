# Firmaccount (working name)

AI-native accounting and financial operations for commercial real estate developers. **Phase 1 build** — a working
financial-operations MVP on a real double-entry engine, with the development (job-cost) workflow connected end to end.
**Phase 2** adds retainage release, lien waiver tracking, construction draws, a draw review agent and forecast overrides.

> All demo data is fictional. Payments and bank feeds are simulated. This is not production-ready and makes no
> compliance claims. See [CHECKLIST.md](CHECKLIST.md) for exactly what is complete, partial, simulated and planned.

To rename the product, change the brand text in `src/ui/App.tsx` and `index.html`. The browser storage keys keep the earlier ledgerline prefix so saved demo data still loads; they are set in
`src/domain/store.ts`.

## Run it

Requires Node 20+.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 308 tests: accounting engine (42), Phase 2 (35), Phase 3 (36), AP corrections (24), commitment control (22), cash forecast (22), month-end accruals (19), gap closure (25), Phase 4 equity, debt, leases, waterfall, operating budgets, cash forecast, transfers and reports (51), server and database (24), database mode in the browser (8)
npm run build      # type-check, then static build into dist/
npm run preview    # serve the build
```

There is nothing else to configure for the demo: it runs entirely in the browser and saves to local storage.
Reset it under Administration → Settings.

## Try the full workflow (about five minutes)

1. **Administration → Entities** — create an entity, or pick one in the entity selector at the top.
2. **Development → Projects** — create a project; then set budget lines on **Development Budgets**.
3. **Accounts Payable → Vendors** — create a vendor (starts with unverified bank details).
4. **Development → Contracts** — create a contract for that vendor with a schedule of values.
5. **Accounts Payable → New bill** — choose the vendor, type a description, review the AI coding recommendation, apply it,
   enter the invoice number and amount, then *Save and submit for approval*.
6. Use **Signed in as** (top right) to switch to a user with the required role and **Approve**. The person who entered the
   bill cannot approve it. Approval posts Dr Construction in Progress / Cr Accounts Payable (and Retainage Payable).
7. Switch to the controller and **Record simulated payment** (check works for unverified vendors; ACH needs verification).
8. **Banking → Run simulated bank feed**, then **Reconcile** and accept the suggested match.
9. Open the bill again to see both journal entries; open **Development Budgets** to see incurred cost and remaining
   commitments move; ask the **AI Assistant** “What is the status of invoice …?”.

Phase 2, using the demo data on Payson Flex Industrial:

10. **Development → Retainage** — see withheld, released and held retainage by contract. Request a release (all, half, a
    percentage or an amount), then switch to a controller or executive who did not request it and approve. The release
    becomes a payable (`RET-…`) in Accounts Payable.
11. **Retainage → Lien waivers** — record or mark waivers received. Paying a contractor pay application without one shows
    a warning you must tick to proceed.
12. **Development → Construction Draws** — open draft draw #4, review the five package views, acknowledge the missing
    waiver, submit (controller or executive), record lender approval, then record funding. Funding posts the loan advance.
    The **Agent review** tab lists mismatches between the draw and the project records; **New draw** shows the agent's
    suggested invoices and why others were left out.
13. **Development → Project Forecasting** — override the cost to complete on a cost code with a reason and see the
    calculated and overridden forecasts side by side. Clear it to return to the calculation.
14. **Development → Capitalized Interest** — review November's interest on the Payson loan (days, balance, rate, amount),
    choose interest reserve or cash, and post it. December appears next and can be posted once the month has ended.
15. **Development → Place in Service** — as Morgan, place Payson in service: ask for a suggested split, adjust it until
    it equals Construction in Progress, and propose. Switch to Riley (controller) to approve; the entry posts and the
    components appear in the register.
16. **Accounting → Fixed Assets** — see the register tie to the ledger, post November depreciation for Geneva and
    Freedom on the **Monthly depreciation** tab, and dispose of an asset to see the gain or loss.
17. **Reporting → Financial Statements → Cash flows** — the indirect-method statement for any date range, with a check
    line proving beginning cash plus net change equals ending cash. Narrow the entity selector to see one entity.
18. **Accounting → Recurring Entries** — review and post the software accrual that is due (it posts its own reversal for
    1 January), or create a recurring entry of your own.
19. **Accounting → Month-End Close → Year-end close** — the demo year cannot be closed yet and the page says why. To try it:
    create an entity, post a journal entry dated in 2025, lock months through 2025-12, set the fiscal year to 2025 and
    close it as Riley. Ask to reopen it, then approve as Jordan (executive).
20. **Accounts Payable → open a paid bill → Void** — as Riley, void a payment with a reason. The bill reopens and can be paid
    again. If the bank already shows the payment cleared you must acknowledge it, and the bank item appears under
    **Reconciliation → Needs review**.
21. **Accounts Payable → Credits and back-charges** — approve the general contractor back-charge as Riley and apply it to a
    bill; or enter a credit memo as Avery and approve it as someone else.
22. **Accounting → Vendor Compliance** — see who is on hold. Open Clearview Janitorial's December bill: payment is blocked
    until the W-9 is marked received or a controller overrides with a reason.
23. **Development → Construction Draws → open a draw → Lender form** — the draw as an application summary and continuation
    sheet, with a badge showing it ties to the draw package. **Copy as CSV**, or **Print view** and then your browser's
    Print command.
24. **Reporting → 1099 Vendor Totals** — payments by 1099 vendor and paying entity for the year. A working report, not tax
    advice.
25. **Development → Potential Change Orders** — log exposure that is not yet a change order, then convert one into a pending
    change order as Morgan. **Project Forecasting** shows the forecast with and without open exposure.
26. **Development → Budget Transfers** — as Riley, approve the transfer from contingency to Site Work and watch the forecast
    variance go to zero while the total budget stays the same. The **Budget log** and **Contingency** tabs show the trail.
27. **Development → Buyout** — budget against awards by cost code, savings and overruns, and unbought budget. Mark
    landscaping fully bought out as Morgan.
28. **Accounts Payable → open RB-ROCK-01** — the schedule-of-values check shows the line is already fully billed. Nobody
    can approve it until Riley (controller) records an override with a reason; then it is approved as usual.
29. **Development → Cash Forecast** — Payson's remaining cost by month (change the Tilt-Up spread as Morgan; the months must
    add up), how each month would be funded between equity and the loan, and whether the interest reserve lasts (it does,
    with about $40,862 to spare). As Riley, lower committed equity to $4,000,000 to see a projected shortfall. These are
    planning projections, not lender calculations; nothing here posts. The **In-balance test** tab shows remaining sources
    against remaining uses line by line ($135,000 in balance; $43,000 with open potential change orders), and **Sources and
    uses** gives the project statement with its ledger tie-outs, Copy CSV and a print view.
30. **Accounting → Month-End Accruals** — December's worksheet for Payson is waiting for approval: percent complete by
    contract line, less what has been billed. As Riley, **Approve and post**: the accrual posts on 2026-12-31 and its reversal
    on 2027-01-01. The **Register** tab shows it outstanding at month-end and tied to the ledger. Void it with a reason to
    see the reversing entries. Set the month to 2026-11 and prepare one from scratch as Morgan. **Suggest work in place**
    fills empty lines from invoices in approval (rules, not a language model; nothing is saved). The **True-up** tab compares
    posted accruals with the billing that followed, and **Month-End Close** shows each project's accrual status.
31. **Development → Development Budgets** — after approving the December accrual, set **As of** to 2026-12-31: actual cost
    includes the accrual in its own column and the forecast at completion does not move.
32. **Development → Purchase Orders** — VG-PO-001 shows ordered, received and billed. Invoice BCE-702 (Accounts Payable) is
    held because it is for more than has been received; receive another $12,000 as Morgan and it can be approved.
33. **Development → Cash Forecast → Projected funding** — set a payment lag, a lender holdback, or a what-if rate change
    (one point up makes the interest reserve run out).
34. **Accounts Payable → open a paid payroll bill (KPS-…)** — as Riley, allocate part of it to another entity; Month-End Close
    shows the intercompany balance agreeing.
35. **Construction Draws → the December draw → Lender form** — $120,000 of steel shows as stored materials; mark some as
    installed.
36. **Reporting → Financial Statements → Cash basis** — revenue collected and expenses paid beside the accrual figures, with
    the bridge between them.
37. **Administration → Data Import** — as Riley, load the example on each tab: add accounts to a chart, post opening
    balances to a new entity (create one under Entities first; existing entities already have theirs), and set a project's
    budget from a file. Try an unbalanced file to see it refused.
38. **Capital → Investor Accounts** — the equity vehicle's three fictional investors, their commitments and capital accounts.
39. **Capital → Capital Calls** — as Avery, record money received on call #1; as Riley prepare a second call and as Jordan
    issue it (the preparer cannot).
40. **Capital → Distributions** — as Jordan approve the proposed distribution, then as Riley record it as paid. Simulated: it
    posts to the ledger and moves no money.
41. **Capital → Debt Management** — below the loan list: Geneva's amortization schedule and balloon. As Avery, record the
    January payment; as Riley, void it. Switch the loan to Freedom to see a covenant that does not pass, and save that test
    with a note.
42. **Real Estate → Rent Roll and Leases** — the five leases; under **Bill a month**, as Avery create January's invoices.
43. **Real Estate → CAM and NNN Reconciliation** — Geneva's draft for July to December. As Riley, approve it: two tenants
    are invoiced and one credit is carried, which comes off that tenant's February estimate.
44. **Real Estate → Waterfall and Preferred Return** — Duke Equity Partners' terms and what each investor is owed. Try
    $6,000,000 to see every tier. Then on **Distributions**, approve #1 as Jordan, pay it as Riley, and propose another:
    it starts from what #1 paid.
45. **Properties → Operating Budgets** — Geneva's 2026 budget against the ledger; as Avery, save a note on the account that
    is over. Switch the year to 2027: the draft budget, and under **Recoveries and CAM estimates** what it implies for
    each tenant's monthly estimate.
46. **Reporting → Cash Flow Forecasting** — twelve months for all entities, and which ones fall short. Open Freedom Office:
    its loan matures in September. As Avery, add a planned receipt and watch the months below minimum change.
47. **Real Estate → Transfers Between Entities** — the $1,000,000 contribution into Valley Grove requested by Avery. As
    Riley, approve it: three entries post, one in each entity. The requested transfers also show in the cash forecast.
48. **Reporting → Portfolio Analytics** — properties and projects on one page. Then **Saved Reports and Packages**: open a
    saved report, switch to Taylor to see it narrow to three entities, and on **Packages** open the month-end package,
    record it as produced and open the print view.

Phase 3 follows general accounting practice. It has not been reviewed by a CPA and makes no claim of GAAP or tax compliance.

Demo users: Avery (AP), Morgan (project manager), Riley (controller), Jordan (executive), Taylor (property accountant,
restricted to three entities), Sam (administrator).

## Environment variables

**None are required for the browser demo.** The server build reads only the Edge Function secrets below; the rest are
reserved and not read anywhere yet:

| Variable | Used for | Where it may live |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Supabase client (public, RLS-protected) | client |
| `SUPABASE_DB_URL` | Edge Function's database connection (provided by Supabase) | **server only** |
| `APP_ORIGIN` | allowed browser origin for the Edge Function | server |
| `ANTHROPIC_API_KEY` | Claude provider behind `src/ai/provider.ts` | **server only** |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | live bank feeds | **server only** |

Never put a server-only key in a `VITE_` variable: Vite inlines those into the browser bundle.

## Server build (written and tested locally; not yet deployed)

The browser demo above still works exactly as before and is the default. Alongside it, the `server-build` branch adds
the database, the server-side write path, and a database mode for the app. Everything in this section runs today against a local Postgres engine in the tests; **nothing has been applied to a
hosted Supabase project yet.**

- `db/migrations/0001_core_ledger.sql` — organizations (tenants), users, entities, per-entity chart of accounts, journal
  entries and lines with posting triggers (balance, immutability, period lock, idempotency), append-only audit log.
- `db/migrations/0002_subledgers.sql` — vendors, bills, bill lines and approvals, payments, customers, invoices, receipts,
  bank accounts and transactions, projects, cost codes, budgets and revisions, contracts, change orders, loans,
  properties, approval tiers, AI recommendation log.
- `db/migrations/0003_row_level_security.sql` — read-only access for signed-in users, limited to their organization and
  their entity list. No write policies exist and write privileges are revoked, so the browser cannot change any table.
- `server/execute.ts` — runs one command for one signed-in person in one transaction: lock the organization, identify
  the caller from their auth id, load state, run the engine, write only what changed, roll back on any refusal.
- `server/repository.ts` — maps engine state to rows and back.
- `supabase/functions/command/index.ts` — the Edge Function wrapper (verifies the JWT, calls `executeCommand`).
  **Written but never run**: it needs a Supabase project.
- `db/migrations/0004_snapshot.sql` — `app_snapshot()`: one call that returns every row the signed-in person may read.
- `db/migrations/0005_phase2_draws_retainage_waivers.sql` — Phase 2 tables and rules, and the snapshot updated to include them.
- `src/commands.ts` — the closed list of 136 operations (shared by the browser demo and the server).
- `db/migrations/0006_forecast_overrides.sql` — forecast override columns on budget lines.
- `db/migrations/0007_phase3_interest_fixed_assets.sql` — interest accruals, placed-in-service transfers, fixed assets and depreciation runs.
- `db/migrations/0008_phase3_close_recurring.sql` — year-end closes, recurring templates, and the closing-entry exception to the period lock.
- `db/migrations/0009_ap_corrections_compliance.sql` — payment voids, vendor credits and their applications, compliance rules.
- `db/migrations/0010_commitment_control.sql` — potential change orders, budget transfers, and the check that a transfer balances.
- `db/migrations/0011_buyout_sov_override.sql` — buyout marks on budget lines and schedule-of-values overrides on bills.
- `db/migrations/0012_cash_forecast.sql` — saved monthly spreads, the loan funding rule and committed equity (projection inputs only).
- `db/migrations/0013_month_end_accruals.sql` — accrual worksheets and their lines, frozen once posted.
- `db/migrations/0014_gap_closure.sql` — forecast payment lag and lender holdback, and append-only purchase-order receipts.
- `db/migrations/0015_allocations_stored.sql` — cross-entity bill allocations and stored-material entries.
- `db/migrations/0016_phase4_investor_equity.sql` — investors, commitments, capital calls and receipts, distributions.
- `db/migrations/0017_phase4_debt.sql` — loan repayment terms, loan payments, covenants and saved covenant tests.
- `db/migrations/0018_phase4_leases_cam.sql` — leases, months billed on them, and CAM/NNN reconciliations.
- `db/migrations/0019_phase4_waterfall.sql` — waterfall terms and the tier detail of distributions.
- `db/migrations/0020_phase4_operating_budgets.sql` — operating budgets, their lines, and variance notes.
- `db/migrations/0021_phase4_portfolio_cash.sql` — planned cash items and minimum cash by entity.
- `db/migrations/0022_phase4_entity_transfers.sql` — contributions and distributions between an entity and its owner entities.
- `db/migrations/0023_phase4_saved_reports.sql` — saved report definitions, packages and the record of packages produced.
- `src/data/` — `AppStore`, the single interface every screen uses. `LocalAppStore` runs commands in the browser (demo);
  `RemoteAppStore` sends them to the server and reloads the snapshot. `supabase.ts` is the Supabase glue and
  `src/ui/RemoteGate.tsx` the sign-in screen (email + password, authenticator code if enrolled) — **both written but
  never run**, for the same reason.

### Two modes, one flag

| | Demo mode (default) | Database mode |
| --- | --- | --- |
| Turn on | nothing to set | `VITE_DATA_MODE=supabase` plus the URL and anon key (see `.env.example`) |
| Sign-in | user switcher (simulated) | Supabase Auth |
| Writes | engine runs in the browser | Edge Function → engine → Postgres, one transaction per command |
| Reads | local storage | `app_snapshot()` under row-level security |
| Other people's changes | n/a | appear after your next action or a page reload (no live push yet) |

`tests/remote.test.ts` (8 tests) drives the browser-side store against that same local database as different people:
a full-access user sees exactly what the server holds, a restricted user receives only their entities, refusals change
nothing, and the demo store accepts the identical commands.

`tests/server.test.ts` (24 tests) applies the migrations, loads the demo company through the engine, and proves — as
five different signed-in users and two tenants — approvals, entity isolation, row-level security, the no-direct-writes
rule, rollback, and the database constraints with the application bypassed.

### When a Supabase project is available

```bash
npm i -g supabase
supabase link --project-ref <ref>
supabase db push                                  # applies db/migrations 0001–0023 in order (copy them to supabase/migrations first)
npm run build:function                            # bundles the engine into supabase/functions/command/engine.js
supabase functions deploy command
supabase secrets set APP_ORIGIN=https://<your-app-host>
```

Then: create users in Supabase Auth and link each to an `app_users` row (`auth_user_id`); load the demo organization
(`loadDemoOrganization` in `server/execute.ts`) or create a real one; build the app with `VITE_DATA_MODE=supabase`.
Before trusting it: sign in as two different users and confirm each sees only their entities, and that a direct table
write from the browser console is refused.
Use a dedicated project: the table names (`accounts`, `projects`, `journal_entries` …) collide with other apps.

## Deploy

The build is static (`dist/`). Any static host works: Vercel, Netlify, Cloudflare Pages, S3 + CloudFront, or Supabase
Storage. `vite.config.ts` sets `base: './'` so it can be served from a sub-path. Until authentication and a server exist,
do not host it anywhere with real data — everything a visitor enters stays in their own browser, and nothing is protected.

## Layout

```
src/domain/   accounting engine and business rules (no UI, no framework)
  money.ts      integer-cent arithmetic       ledger.ts    posting, reversal, periods, statements
  ap.ts         bills, approvals, payments    ar.ts        invoices, receipts, aging
  retainage.ts  retainage release             waivers.ts   lien waiver status and checks
  draws.ts      construction draws and the draw package
  banking.ts    bank txns, reconciliation,    projects.ts  budgets, contracts, change orders,
                intercompany                               cost-to-complete report
  metrics.ts    dashboard figures, tie-outs   admin.ts     entities, users, approval tiers
  core.ts       ids, authorization, audit     store.ts     atomic transactions, persistence adapters
  seed.ts       fictional company, built by running transactions through the engine
src/ai/       invoice coding, Q&A and draw review engines behind a provider interface (rules engine today)
src/ui/       React application (pages/, components.tsx, nav.ts drives navigation and the checklist)
src/commands.ts  the 136 named operations
src/data/     AppStore (demo + database implementations), row mapping, Supabase glue
server/       transactional executor and persistence (framework-free; tested on PGlite)
supabase/     Edge Function wrapper (not yet deployed)
db/migrations Postgres schema and row-level security
tests/        engine.test.ts (42), phase2.test.ts (35), server.test.ts (24), remote.test.ts (8)
docs/         ARCHITECTURE.md
```
