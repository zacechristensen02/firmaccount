# Firmaccount (working name)

AI-native accounting and financial operations for commercial real estate developers. **Phase 1 build** — a working
financial-operations MVP on a real double-entry engine, with the development (job-cost) workflow connected end to end.

> All demo data is fictional. Payments and bank feeds are simulated. This is not production-ready and makes no
> compliance claims. See [CHECKLIST.md](CHECKLIST.md) for exactly what is complete, partial, simulated and planned.

To rename the product, change the brand text in `src/ui/App.tsx` and `index.html`. The browser storage keys keep the earlier ledgerline prefix so saved demo data still loads; they are set in
`src/domain/store.ts`.

## Run it

Requires Node 20+.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 51 tests: accounting engine + Postgres schema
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

Demo users: Avery (AP), Morgan (project manager), Riley (controller), Jordan (executive), Taylor (property accountant,
restricted to three entities), Sam (administrator).

## Environment variables

**None are required for this build.** The following are reserved for the server build and are not read anywhere yet:

| Variable | Used for | Where it may live |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Supabase client (public, RLS-protected) | client |
| `SUPABASE_SERVICE_ROLE_KEY` | server-side posting functions | **server only** |
| `ANTHROPIC_API_KEY` | Claude provider behind `src/ai/provider.ts` | **server only** |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | live bank feeds | **server only** |

Never put a server-only key in a `VITE_` variable: Vite inlines those into the browser bundle.

## Database (Supabase / Postgres)

The schema is written and tested but **not applied to any hosted database**.

- `db/migrations/0001_core_ledger.sql` — entities, per-entity chart of accounts, journal entries and lines with posting
  triggers (balance, immutability, period lock, idempotency), bills with duplicate prevention and separation-of-duties
  trigger, bank transactions, append-only audit log, trial-balance view. Covered by `tests/schema.test.ts`, which runs it
  on PGlite (Postgres compiled to WebAssembly).
- `db/migrations/0002_row_level_security.sql` — entity-scoped RLS policies using `auth.uid()`. Needs Supabase's `auth`
  schema, so it is **not** covered by tests. Review before applying.

When a project slot is free:

```bash
npm i -g supabase
supabase link --project-ref <ref>
supabase db push            # or paste the two files into the SQL editor, in order
```

Then implement `PersistenceAdapter` (`src/domain/store.ts`) against Supabase, move every write behind server functions
that call the domain modules (they are framework-free TypeScript and run unchanged in Node or Deno), and replace the
user switcher with Supabase Auth. `docs/ARCHITECTURE.md` lists the steps and the tables still to add.

## Deploy

The build is static (`dist/`). Any static host works: Vercel, Netlify, Cloudflare Pages, S3 + CloudFront, or Supabase
Storage. `vite.config.ts` sets `base: './'` so it can be served from a sub-path. Until authentication and a server exist,
do not host it anywhere with real data — everything a visitor enters stays in their own browser, and nothing is protected.

## Layout

```
src/domain/   accounting engine and business rules (no UI, no framework)
  money.ts      integer-cent arithmetic       ledger.ts    posting, reversal, periods, statements
  ap.ts         bills, approvals, payments    ar.ts        invoices, receipts, aging
  banking.ts    bank txns, reconciliation,    projects.ts  budgets, contracts, change orders,
                intercompany                               cost-to-complete report
  metrics.ts    dashboard figures, tie-outs   admin.ts     entities, users, approval tiers
  core.ts       ids, authorization, audit     store.ts     atomic transactions, persistence adapters
  seed.ts       fictional company, built by running transactions through the engine
src/ai/       recommendation + Q&A engines behind a provider interface (rules engine today)
src/ui/       React application (pages/, components.tsx, nav.ts drives navigation and the checklist)
db/migrations Postgres schema for Supabase
tests/        engine.test.ts (42 tests), schema.test.ts (9 tests)
docs/         ARCHITECTURE.md
```
