// Single source of truth for navigation AND for the build checklist shown under Administration → Settings.
export type BuildStatus = 'live' | 'partial' | 'simulated' | 'planned';
export interface NavItem { id: string; label: string; status: BuildStatus; note: string }
export const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Overview', items: [
    { id: 'dashboard', label: 'Executive Dashboard', status: 'live', note: 'All metrics computed from the ledger; every tile drills to records. Dashboards are not user-customizable yet.' },
    { id: 'tasks', label: 'My Tasks', status: 'live', note: 'Approvals and reviews waiting on the signed-in user.' },
    { id: 'notifications', label: 'Notifications', status: 'live', note: 'Alerts derived from live data (overdue items, flags, maturities). No email or push delivery.' },
    { id: 'assistant', label: 'AI Assistant', status: 'simulated', note: 'Rule-based engine over real application data with sources and calculations. No language model connected.' },
  ] },
  { group: 'Accounting', items: [
    { id: 'gl', label: 'General Ledger', status: 'live', note: 'Account detail with running balances, per entity or consolidated.' },
    { id: 'coa', label: 'Chart of Accounts', status: 'live', note: 'Per-entity chart; add and deactivate accounts.' },
    { id: 'journal', label: 'Journal Entries', status: 'live', note: 'Manual, adjusting and reversing entries; an entry can be marked to reverse on the first day of the next month.' },
    { id: 'recurring', label: 'Recurring Entries', status: 'live', note: 'Monthly, quarterly or annual templates. Each occurrence is listed on its date and posts only when a person reviews and posts it (amounts can be adjusted per occurrence) or is skipped with a reason; optional automatic reversal next month. Templates cannot be edited after saving, only paused.' },
    { id: 'ap-inbox', label: 'Accounts Payable', status: 'live', note: 'Inbox, coding, duplicate checks, tiered approvals, simulated payments, payment voids and reissues, vendor credit memos and back-charges applied against bills, aging, vendors. OCR, email intake and invoice documents are planned. Credits cannot be un-applied.' },
    { id: 'compliance', label: 'Vendor Compliance', status: 'live', note: 'W-9 and insurance certificate dates by vendor; rules set to off, warn or block at payment, with acknowledged warnings and controller overrides recorded. Tracks dates only: no documents are stored or read, and nothing is sent to vendors.' },
    { id: 'ar', label: 'Accounts Receivable', status: 'live', note: 'Customers, invoices, receipts with application, unapplied cash, aging, collection drafts. Recurring invoices and late fees are planned.' },
    { id: 'banking', label: 'Banking', status: 'simulated', note: 'Accounts, transactions, CSV import and a clearly labeled simulated bank feed. No live bank connection.' },
    { id: 'reconciliation', label: 'Reconciliation', status: 'live', note: 'Suggested matches with confidence and reasons; accept, reject, or categorize bank-only items.' },
    { id: 'fixed-assets', label: 'Fixed Assets', status: 'live', note: 'Asset register by entity tied to the ledger, straight-line monthly depreciation run (previewed, posted by a person, once per month per entity), disposals with gain or loss. Book depreciation only; tax depreciation and cost segregation are out of scope. Not reviewed by a CPA.' },
    { id: 'close', label: 'Month-End Close', status: 'live', note: 'Period locking, control-account tie-out checks including the fixed asset register, and year-end close to Retained Earnings with executive-approved reopening. Calendar fiscal year only. A close checklist and accrual suggestions are planned. Not reviewed by a CPA.' },
  ] },
  { group: 'Development', items: [
    { id: 'projects', label: 'Projects', status: 'live', note: 'Create projects and see cost-to-complete rollups.' },
    { id: 'budgets', label: 'Development Budgets', status: 'live', note: 'Budget table with commitments, incurred cost, forecast and variance; drill into any cost code. Budget revisions change the project total; transfers between cost codes are on Budget Transfers. Buyout tracking is planned.' },
    { id: 'job-costing', label: 'Job Costing', status: 'live', note: 'Ledger lines by project and cost code.' },
    { id: 'contracts', label: 'Contracts', status: 'live', note: 'Contracts with schedule of values, billed, paid and retainage, net of back-charges; a flag when a contract is overbilled in total. Refusing a bill that overbills one schedule-of-values line, and buyout tracking, are planned.' },
    { id: 'purchase-orders', label: 'Purchase Orders', status: 'partial', note: 'Purchase orders are recorded as a contract type; three-way matching is planned.' },
    { id: 'change-orders', label: 'Change Orders', status: 'live', note: 'Pending → approved or rejected with role-restricted approval. A change order can also start as a potential change order and be converted. Owner change orders and change order documents are planned.' },
    { id: 'potential-changes', label: 'Potential Change Orders', status: 'live', note: 'Log of known exposure not yet a change order, with estimate and likelihood; update, drop with a reason, or convert once into a pending change order. Shown beside the forecast; never part of commitments. Not weighted by likelihood. Posts nothing to the ledger.' },
    { id: 'budget-transfers', label: 'Budget Transfers', status: 'live', note: 'Transfers between cost codes that leave the project total unchanged, proposed by a project manager and approved by a controller, limited by what is committed or spent; budget log from original to revised; contingency drawdown with a per-project alert level. Posts nothing to the ledger.' },
    { id: 'draws', label: 'Construction Draws', status: 'live', note: 'Draw requests from approved invoices, loan and equity split, availability limits, submit → lender approval → funding (posts to the ledger), draw package with CSV copy, and the same draw in a generic lender layout (application summary and continuation sheet by schedule-of-values line, with a print view) that ties to the package. Stored materials are not tracked. Lender-specific templates, PDF or Excel files and attached documents are planned.' },
    { id: 'retainage', label: 'Retainage', status: 'live', note: 'Withheld, released and held retainage by contract; full or partial release with approval, creating a payable; lien waiver status tracking with acknowledged warnings. Waiver documents are not stored.' },
    { id: 'cap-interest', label: 'Capitalized Interest', status: 'live', note: 'Monthly construction loan interest from the daily ledger balance (actual/360), shown with its working; capitalized to the project while under construction and expensed from the placed-in-service date; paid from the interest reserve or cash; posted by a person. Rate changes within a month are entered by hand. Not reviewed by a CPA.' },
    { id: 'in-service', label: 'Place in Service', status: 'live', note: 'Moves a project out of Construction in Progress into land and building components with useful lives, or into inventory held for sale; suggested split from cost codes; must equal the balance exactly; controller approval. Sale of inventory (cost of sales) is planned.' },
    { id: 'forecasting', label: 'Project Forecasting', status: 'live', note: 'Calculated versus overridden cost-to-complete by cost code, with reasons, plus open potential exposure shown beside the forecast and never added to it. Monthly cash-flow curves are planned.' },
  ] },
  { group: 'Properties', items: [
    { id: 'portfolio', label: 'Property Portfolio', status: 'partial', note: 'Property list with book value vs. estimated market value and NOI. Read-only.' },
    { id: 'tenants', label: 'Tenants', status: 'partial', note: 'Tenants are AR customers linked to a property.' },
    { id: 'leases', label: 'Leases', status: 'planned', note: 'Phase 4: lease abstracts, escalations, free rent, TI allowances.' },
    { id: 'rent-roll', label: 'Rent Roll', status: 'partial', note: 'Derived from tenant records and open invoices. Read-only.' },
    { id: 'opex', label: 'Operating Expenses', status: 'planned', note: 'Phase 4. Operating expenses are visible today in the income statement by entity.' },
    { id: 'cam', label: 'CAM and NNN Reconciliation', status: 'planned', note: 'Phase 4.' },
  ] },
  { group: 'Capital', items: [
    { id: 'debt', label: 'Debt Management', status: 'partial', note: 'Loan list with ledger balances, availability, maturities and run-rate DSCR. Amortization schedules and covenant definitions are planned.' },
    { id: 'equity', label: 'Equity Contributions', status: 'planned', note: 'Phase 4. Contributed capital is visible in the ledger (account 3000).' },
    { id: 'capital-calls', label: 'Capital Calls', status: 'planned', note: 'Phase 4.' },
    { id: 'distributions', label: 'Distributions', status: 'planned', note: 'Phase 4. Distributions are currently posted as journal entries (account 3100).' },
    { id: 'investors', label: 'Investor Accounts', status: 'planned', note: 'Phase 4.' },
    { id: 'waterfalls', label: 'Investment Waterfalls', status: 'planned', note: 'Phase 4.' },
  ] },
  { group: 'Reporting', items: [
    { id: 'statements', label: 'Financial Statements', status: 'live', note: 'Balance sheet, income statement, trial balance and statement of cash flows (indirect method, with a reconciliation check) for any date range, by entity or consolidated, with drill-down. Not reviewed by a CPA; no claim of GAAP compliance. PDF export and comparative balance sheets are planned.' },
    { id: 'consolidated', label: 'Consolidated Reporting', status: 'partial', note: 'Consolidation with intercompany and investment eliminations. Noncontrolling interests and equity-method JVs are planned.' },
    { id: 'bva', label: 'Budget vs. Actual', status: 'partial', note: 'Development budget vs. actual is live. Operating budgets are planned.' },
    { id: 'cash-forecast', label: 'Cash Flow Forecasting', status: 'planned', note: 'Phase 4. A simple 90-day roll-forward is available from the AI Assistant.' },
    { id: 'analytics', label: 'Portfolio Analytics', status: 'planned', note: 'Phase 4.' },
    { id: 'vendor-1099', label: '1099 Vendor Totals', status: 'live', note: 'Payments by 1099 vendor and paying entity for a calendar year, net of voided payments, with a missing W-9 flag and CSV copy. A working report only: no thresholds, boxes, form generation or filing. Not tax advice; not reviewed by a CPA.' },
    { id: 'custom-reports', label: 'Custom Reports', status: 'planned', note: 'Saved report configurations and PDF/Excel export are planned; tables offer Copy CSV today.' },
  ] },
  { group: 'Administration', items: [
    { id: 'entities', label: 'Entities', status: 'live', note: 'Create entities (each gets its own chart of accounts and ledger).' },
    { id: 'users', label: 'Users and Permissions', status: 'simulated', note: 'Roles and entity access are enforced by the engine. Sign-in is simulated by a user switcher — there is no real authentication.' },
    { id: 'workflows', label: 'Approval Workflows', status: 'live', note: 'Editable amount tiers. Rules by vendor, project or budget availability, escalations and reminders are planned.' },
    { id: 'integrations', label: 'Integrations', status: 'planned', note: 'Catalogue with honest statuses. Nothing is connected.' },
    { id: 'audit', label: 'Audit Logs', status: 'live', note: 'Hash-chained, verifiable activity log plus AI recommendation history.' },
    { id: 'admin-settings', label: 'Settings', status: 'live', note: 'Build checklist, storage, reset demo data.' },
  ] },
];
export const ALL_NAV = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })));
export const navItem = (id: string) => ALL_NAV.find((n) => n.id === id);
