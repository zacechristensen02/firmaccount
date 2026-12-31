import type { Cents } from './money';

export type ID = string;
export type ISODate = string; // YYYY-MM-DD
export type Role = 'accounting' | 'pm' | 'controller' | 'executive' | 'admin';

export interface User { id: ID; name: string; title: string; roles: Role[]; entityIds: ID[] | 'all' }

export type EntityKind = 'parent' | 'development' | 'management' | 'investment' | 'spe';
export interface Entity {
  id: ID; name: string; kind: EntityKind; description: string;
  /** Ownership in basis points (10000 = 100%). Owners outside the group are named, not linked. */
  owners: { ownerEntityId?: ID; ownerName?: string; bps: number }[];
  fictional: boolean;
}

export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type AccountRole =
  | 'cash' | 'restricted_cash' | 'ar' | 'ic_receivable' | 'land' | 'cip' | 'building' | 'accum_dep' | 'investment'
  | 'ap' | 'retainage' | 'unapplied_cash' | 'deposits' | 'ic_payable' | 'debt' | 'capital' | 'distributions'
  | 'rental_revenue' | 'other_revenue' | 'opex' | 'interest' | 'depreciation' | 'ga' | 'inventory' | 'disposal' | 'retained_earnings';
export interface Account {
  id: ID; entityId: ID; number: string; name: string; type: AccountType; role?: AccountRole; active: boolean;
}

export interface JournalLine {
  id: ID; accountId: ID; debit: Cents; credit: Cents; memo?: string;
  projectId?: ID; costCodeId?: ID; propertyId?: ID;
  /** Set on intercompany / investment / capital lines so consolidation can eliminate them. */
  counterpartyEntityId?: ID;
}
export type JournalSource =
  | 'manual' | 'opening' | 'bill' | 'bill_payment' | 'ar_invoice' | 'ar_receipt' | 'intercompany' | 'reversal' | 'bank' | 'loan_draw'
  | 'interest' | 'placed_in_service' | 'depreciation' | 'asset_disposal' | 'year_end_close' | 'recurring' | 'payment_void' | 'vendor_credit' | 'accrual' | 'bill_allocation' | 'capital_receipt' | 'distribution' | 'loan_payment' | 'entity_transfer';
export interface JournalEntry {
  id: ID; entityId: ID; date: ISODate; memo: string;
  /** closing = a year-end closing entry or its reversal: left out of income statements, included everywhere else */
  kind: 'standard' | 'adjusting' | 'reversing' | 'opening' | 'closing';
  source: { type: JournalSource; id?: ID };
  lines: JournalLine[];
  postedAt: string; postedBy: ID; idempotencyKey?: string;
  reversesId?: ID; reversedById?: ID;
}

export interface Vendor {
  id: ID; name: string; category: string; w9OnFile: boolean; coiExpires?: ISODate;
  bankVerified: boolean; is1099: boolean; defaultAccountNumber?: string;
}
export interface Customer { id: ID; name: string; type: 'tenant' | 'customer'; entityId: ID; propertyId?: ID; monthlyRent?: Cents; leaseEnd?: ISODate }

export type BillStatus =
  | 'received' | 'processing' | 'needs_review' | 'awaiting_approval' | 'approved' | 'scheduled' | 'paid' | 'disputed' | 'rejected';
export interface BillLine { id: ID; accountNumber: string; amount: Cents; description: string; projectId?: ID; costCodeId?: ID; contractId?: ID }
export interface Approval { role: Role; userId: ID; at: string }
export interface Bill {
  id: ID; entityId: ID; vendorId: ID; invoiceNumber: string; invoiceDate: ISODate; dueDate: ISODate; description: string;
  lines: BillLine[]; total: Cents; retainageBps: number; retainageHeld: Cents;
  status: BillStatus; createdBy: ID; createdAt: string;
  requiredRoles: Role[]; approvals: Approval[]; jeId?: ID; paid: Cents;
  scheduledFor?: ISODate; flags: string[]; note?: string; sourceText?: string;
  /** Set on the payable created when retainage is released: Dr Retainage Payable, Cr Accounts Payable. */
  kind?: 'retainage_release'; releaseId?: ID;
  /** Vendor credits applied against this bill. Reduces what is still owed without a payment. */
  credited?: Cents;
  /** A controller's reason for letting this bill go to approval although it overbills a schedule-of-values line. */
  sovOverrideReason?: string; sovOverrideBy?: ID; sovOverrideAt?: string;
}
export interface Payment {
  id: ID; entityId: ID; billId: ID; date: ISODate; amount: Cents; method: 'ach' | 'check' | 'wire';
  reference: string; bankAccountId: ID; jeId: ID; createdBy: ID; simulated: true;
  /** True when the payer chose to pay although a required lien waiver was not on file. */
  waiverAcknowledged?: boolean;
  /** Paid although a compliance rule set to "warn" was not met. */ complianceAcknowledged?: boolean;
  /** A controller's reason for paying although a compliance rule set to "block" was not met. */ complianceOverride?: string;
  /** Set together when the payment is voided. The payment record and its entry are kept; a reversing entry is posted. */
  voidedBy?: ID; voidedAt?: string; voidDate?: ISODate; voidReason?: string; voidJeId?: ID; /** voided although the bank shows it cleared */ voidedAfterClearing?: boolean;
}
export interface CreditLine { accountNumber: string; amount: Cents; description: string; projectId?: ID; costCodeId?: ID; contractId?: ID }
/**
 * A credit from a vendor (credit memo) or a charge back to a contractor (back-charge). Posting reduces what is owed:
 * Dr Accounts Payable (and Retainage Payable for a back-charge), Cr the coded cost. It is then applied against open bills.
 */
export interface VendorCredit {
  id: ID; entityId: ID; vendorId: ID; number: string; date: ISODate; description: string; kind: 'credit_memo' | 'back_charge'; contractId?: ID;
  lines: CreditLine[]; total: Cents; /** back-charge only: the part taken out of retainage held on the contract */ retainageReduced: Cents;
  status: 'awaiting_approval' | 'approved' | 'rejected'; requiredRoles: Role[]; approvals: Approval[]; createdBy: ID; createdAt: string; jeId?: ID; note?: string;
  applications: { billId: ID; amount: Cents; date: ISODate; appliedBy: ID }[]; applied: Cents;
}
export type ComplianceMode = 'off' | 'warn' | 'block';
/** w9 = a W-9 must be on file; coi = a vendor with a contract must have an unexpired insurance certificate. */
export interface ComplianceRule { id: 'w9' | 'coi'; mode: ComplianceMode }

export interface ArInvoice {
  id: ID; entityId: ID; customerId: ID; number: string; date: ISODate; dueDate: ISODate; description: string;
  lines: { accountNumber: string; amount: Cents; description: string }[]; total: Cents; received: Cents;
  status: 'open' | 'paid' | 'disputed'; jeId: ID; createdBy: ID;
}
export interface Receipt {
  id: ID; entityId: ID; customerId: ID; date: ISODate; amount: Cents; bankAccountId: ID; reference: string;
  applications: { invoiceId: ID; amount: Cents }[]; unapplied: Cents; jeId: ID;
}

export interface BankAccount { id: ID; entityId: ID; name: string; institution: string; last4: string; accountId: ID; restricted: boolean }
export interface BankTxn {
  id: ID; bankAccountId: ID; date: ISODate; amount: Cents; description: string;
  source: 'simulated_feed' | 'csv' | 'manual'; simulatedFromLineId?: ID;
  matchedLineId?: ID; matchedBy?: ID; matchedAt?: string;
  /** Why a person needs to look at this item again (for example its payment was voided after it cleared). */
  needsReview?: string;
}

export interface Project {
  id: ID; entityId: ID; name: string; location: string; propertyType: string; acres: number; sf: number;
  managerUserId: ID; startDate: ISODate; targetCompletion: ISODate; lender?: string; loanId?: ID;
  status: 'planning' | 'active' | 'complete';
  /** Set when the project's cost is first moved out of Construction in Progress. Interest is expensed from this date. */
  placedInServiceDate?: ISODate; disposition?: 'operating' | 'held_for_sale';
  /** Warn when remaining contingency is below this share of cost still to complete, in basis points. Default 500 (5%). */
  contingencyAlertBps?: number;
  /** Equity the owners have committed to the project, entered by a person. When not set, the forecast assumes budget less loan commitment. */
  committedEquity?: Cents; /** projection only: months between cost being incurred and being paid (0 to 3) */ paymentLagMonths?: number;
}
export type CostCategory = 'land' | 'soft' | 'hard' | 'financing' | 'contingency';
export interface CostCode { id: ID; code: string; name: string; category: CostCategory }
export interface BudgetLine {
  id: ID; projectId: ID; costCodeId: ID; original: Cents;
  revisions: { id: ID; amount: Cents; date: ISODate; memo: string; approvedBy: ID; /** set when the revision is one side of a budget transfer */ transferId?: ID }[];
  /** A person has said no more contracts are coming on this cost code: it is fully bought out. */
  buyoutComplete?: boolean; buyoutBy?: ID; buyoutAt?: string;
  /** A person's estimate of cost still to come, replacing the calculated figure. All four fields are set together or not at all. */
  forecastToComplete?: Cents; forecastReason?: string; forecastBy?: ID; forecastAt?: string;
}
export interface Contract {
  id: ID; projectId: ID; entityId: ID; vendorId: ID; number: string; title: string;
  type: 'gc' | 'subcontract' | 'consultant' | 'po'; lines: { costCodeId: ID; amount: Cents }[];
  retainageBps: number; status: 'draft' | 'executed' | 'closed'; date: ISODate;
}
export interface ChangeOrder {
  id: ID; contractId: ID; number: string; costCodeId: ID; amount: Cents; description: string;
  status: 'pending' | 'approved' | 'rejected'; date: ISODate; decidedBy?: ID;
}

/** Retainage released from a contract. Approval turns it into a payable that ages and is paid like any other bill. */
export interface RetainageRelease {
  id: ID; contractId: ID; entityId: ID; date: ISODate; amount: Cents; note: string;
  status: 'pending' | 'approved' | 'rejected'; requestedBy: ID; decidedBy?: ID; decidedAt?: string;
  billId?: ID; waiverAcknowledged?: boolean;
}
/** Lien waiver status only — no document is stored. Linked to a pay application (bill), a contract, or both. */
export interface LienWaiver {
  id: ID; entityId: ID; vendorId: ID; billId?: ID; contractId?: ID;
  type: 'conditional' | 'unconditional'; scope: 'progress' | 'final';
  amount: Cents; throughDate: ISODate; status: 'requested' | 'received'; receivedDate?: ISODate; note?: string; recordedBy: ID;
}
/** A construction loan draw request. `items` are the invoices it covers, at the net amount payable for each. */
export interface Draw {
  id: ID; projectId: ID; entityId: ID; loanId: ID; number: number; date: ISODate;
  status: 'draft' | 'submitted' | 'lender_approved' | 'funded' | 'void';
  items: { billId: ID; amount: Cents }[];
  /** Portion requested from the lender; the rest of the draw total is funded with equity. */
  loanAmount: Cents; note: string; createdBy: ID;
  submittedBy?: ID; submittedAt?: string; waiversAcknowledged?: boolean;
  lenderApprovedDate?: ISODate; lenderApprovedBy?: ID; fundedDate?: ISODate; fundedBy?: ID; jeId?: ID;
}

export interface InterestSegment { fromDate: ISODate; toDate: ISODate; days: number; balance: Cents; interest: Cents; capitalized: boolean }
/** One month of interest on a construction loan, as reviewed and posted by a person. */
export interface InterestAccrual {
  id: ID; loanId: ID; entityId: ID; projectId?: ID; period: string; rateBps: number; days: number;
  amount: Cents; /** added to Construction in Progress */ capitalized: Cents; /** charged to interest expense (after the project is in service) */ expensed: Cents;
  /** reserve = added to the loan balance; cash = paid from the operating account */ paidFrom: 'reserve' | 'cash';
  segments: InterestSegment[];
  jeId: ID; postedBy: ID; postedAt: string;
}
export type AssetCategory = 'land' | 'structure' | 'roof' | 'systems' | 'site' | 'tenant_improvements' | 'other';
export interface TransferComponent { name: string; category: AssetCategory; amount: Cents; /** 0 for land */ usefulLifeMonths: number }
/** Moving a project's cost out of Construction in Progress: proposed by one person, approved by a controller. */
export interface ServiceTransfer {
  id: ID; projectId: ID; entityId: ID; date: ISODate; disposition: 'operating' | 'held_for_sale';
  status: 'pending' | 'approved' | 'rejected'; components: TransferComponent[]; total: Cents; note: string;
  proposedBy: ID; decidedBy?: ID; decidedAt?: string; jeId?: ID;
}
export interface FixedAsset {
  id: ID; entityId: ID; projectId?: ID; propertyId?: ID; transferId?: ID; name: string; category: AssetCategory; accountNumber: string;
  cost: Cents; inServiceDate: ISODate; /** 0 = not depreciated (land) */ usefulLifeMonths: number;
  /** Depreciation already taken before this register started tracking the asset, through `openingAsOf` (YYYY-MM). */
  openingAccumulated: Cents; openingAsOf: string;
  status: 'active' | 'disposed'; disposedDate?: ISODate; proceeds?: Cents; gainLoss?: Cents; disposalJeId?: ID;
}
export interface DepreciationRun { id: ID; entityId: ID; period: string; total: Cents; lines: { assetId: ID; amount: Cents }[]; jeId: ID; postedBy: ID; postedAt: string }

/** One fiscal year of one entity closed to retained earnings. Reopening needs a request and a separate executive's approval. */
export interface YearClose {
  id: ID; entityId: ID; fiscalYear: number; status: 'closed' | 'reopen_requested' | 'reopened'; netIncome: Cents; jeId: ID; closedBy: ID; closedAt: string;
  reopenReason?: string; reopenRequestedBy?: ID; reopenedBy?: ID; reopenedAt?: string; reversalJeId?: ID;
}
export interface TemplateLine { accountNumber: string; debit: Cents; credit: Cents; memo?: string; projectId?: ID; costCodeId?: ID; propertyId?: ID }
/** A journal entry that repeats. It never posts by itself: each occurrence waits for a person to review and post (or skip) it. */
export interface RecurringTemplate {
  id: ID; entityId: ID; name: string; memo: string; frequency: 'monthly' | 'quarterly' | 'annual'; /** 1–31; a month with fewer days uses its last day */ dayOfMonth: number;
  startPeriod: string; endPeriod?: string; /** also post the reversal on the first day of the following month */ autoReverse: boolean; active: boolean;
  lines: TemplateLine[]; /** occurrences a person chose not to post */ skipped: string[]; createdBy: ID; createdAt: string;
}

/** Cost exposure that is known about but is not yet a change order. A planning record: it never touches commitments or the ledger. */
export interface PotentialChange {
  id: ID; projectId: ID; entityId: ID; costCodeId: ID; contractId?: ID; description: string; /** the best current estimate; may be negative for an expected credit */ amount: Cents;
  likelihood: 'low' | 'medium' | 'high'; status: 'open' | 'converted' | 'dropped'; date: ISODate; raisedBy: ID; raisedAt: string;
  changeOrderId?: ID; closedBy?: ID; closedAt?: string; /** why it was dropped */ note?: string;
}
/** Budget moved from one cost code to another inside a project. The project's total budget does not change. */
export interface BudgetTransfer {
  id: ID; projectId: ID; entityId: ID; fromCostCodeId: ID; toCostCodeId: ID; amount: Cents; date: ISODate; reason: string;
  status: 'pending' | 'approved' | 'rejected'; proposedBy: ID; decidedBy?: ID; decidedAt?: string; note?: string;
}

/** How one cost code's cost still to come is spread over future months. A forecast record: it posts nothing. */
export interface CostSpread {
  id: ID; projectId: ID; entityId: ID; costCodeId: ID; /** even = equal months between start and end; manual = amounts typed in; default = cleared, back to the automatic even spread */ mode: 'even' | 'manual' | 'default';
  startPeriod: string; endPeriod: string; months: { period: string; amount: Cents }[];
  /** the cost to complete these months were built to add up to */ basis: Cents; updatedBy: ID; updatedAt: string;
}

export interface Loan {
  id: ID; entityId: ID; lender: string; kind: 'construction' | 'permanent'; commitment: Cents;
  rateBps: number; floating: boolean; maturity: ISODate; monthlyDebtService: Cents; accountNumber: string; collateral: string;
  /** How projected draws are split between loan and equity. Used by the cash forecast only; it does not control real draws. Default equity_first. */
  /** projection only: commitment the lender is expected to hold back until completion; taken out of availability in the cash forecast and in-balance test, never out of real draws */ forecastHoldback?: Cents;
  /** Repayment terms for a permanent loan, set by a person: months of amortization (0 = interest only), the first payment tracked here, and the monthly payment. */
  amortMonths?: number; scheduleStart?: ISODate; scheduledPayment?: Cents;
  fundingRule?: 'equity_first' | 'loan_share'; /** for loan_share: the loan's part of each month's funding, in basis points */ loanShareBps?: number;
}
export interface Property {
  id: ID; entityId: ID; name: string; type: string; sf: number;
  /** Management ESTIMATE of market value. Never posted to the ledger. */
  estMarketValue: Cents; valuationNote: string;
}

export interface ApprovalTier { upTo: Cents | null; roles: Role[]; label: string }
export interface AuditEvent { seq: number; at: string; userId: ID; action: string; entityId?: ID; ref?: string; detail: string; prevHash: string; hash: string }
export interface AiLogEntry { id: ID; at: string; agent: string; subject: string; recommendation: string; confidence: number; outcome: 'pending' | 'accepted' | 'modified' | 'rejected' | 'info' }

/** One line of a month-end accrual: work done on a contract line (or other cost) that has not been billed yet. */
export interface AccrualLine {
  costCodeId: ID; /** absent for cost that is not under a contract */ contractId?: ID; description?: string;
  /** contract line plus approved change orders when saved; 0 when there is no contract */ scheduled: Cents; /** percent complete entered, in basis points */ pctBps?: number;
  /** value of work in place at month-end */ earned: Cents; /** posted bills dated on or before month-end, less approved credits */ billed: Cents; /** earned − billed, never below zero */ amount: Cents;
}
/** A project's accrual for one month. Posting it debits Construction in Progress and credits Accrued Liabilities at month-end, and reverses that on the first day of the next month. */
export interface AccrualWorksheet {
  id: ID; projectId: ID; entityId: ID; period: string; status: 'draft' | 'submitted' | 'posted' | 'voided'; lines: AccrualLine[]; total: Cents;
  preparedBy: ID; preparedAt: string; submittedBy?: ID; submittedAt?: string; /** why it was sent back, until it is submitted again */ returnNote?: string;
  approvedBy?: ID; approvedAt?: string; jeId?: ID; reversalJeId?: ID;
  voidedBy?: ID; voidedAt?: string; voidReason?: string; voidJeId?: ID; voidReversalJeId?: ID;
}
/** A tenant's lease of a suite: term, rent and how operating expenses are recovered. */
export interface Lease {
  id: ID; customerId: ID; entityId: ID; propertyId: ID; suite: string; sf: number; startDate: ISODate; endDate: ISODate;
  /** monthly base rent in the first lease year */ baseRent: Cents; /** yearly increase on each anniversary, in basis points */ escalationBps: number; /** months from the start with no base rent */ freeRentMonths: number;
  /** nnn: the tenant pays its share of recoverable operating expenses; gross: it does not */ recovery: 'nnn' | 'gross'; /** the tenant's share of recoverable expenses, in basis points */ proRataBps: number; /** monthly estimate billed toward that share */ camEstimate: Cents;
  securityDeposit: Cents; note?: string; status: 'active' | 'ended'; createdBy: ID; createdAt: string; endedBy?: ID; endReason?: string;
}
/** One month billed on a lease: the link between the lease and the invoice that was created for it. */
export interface LeaseBilling { id: ID; leaseId: ID; entityId: ID; period: string; invoiceId: ID; baseRent: Cents; cam: Cents; /** reconciliation credit used against this month's estimate */ creditApplied: Cents; billedBy: ID }
export interface CamLine { leaseId: ID; customerId: ID; proRataBps: number; occupiedDays: number; /** the tenant's share of the pool for the days it occupied */ share: Cents; /** estimates billed in the period */ billed: Cents; /** share − billed: positive is owed by the tenant, negative is a credit to it */ balance: Cents; /** the invoice raised for a balance owed */ invoiceId?: ID; /** credit not yet used against later billing */ creditRemaining: Cents }
/** Year-end (or period-end) comparison of what recoverable expenses actually cost with what tenants were billed in estimates. */
export interface CamReconciliation {
  id: ID; propertyId: ID; entityId: ID; fromDate: ISODate; toDate: ISODate; /** expense accounts treated as recoverable */ accounts: string[]; /** their total for the period, from the ledger */ pool: Cents; lines: CamLine[];
  status: 'draft' | 'approved' | 'discarded'; preparedBy: ID; preparedAt: string; approvedBy?: ID; approvedAt?: string;
}
/** A scheduled loan payment recorded as paid: Dr Interest Expense and the loan, Cr cash. Simulated: no money moves. */
export interface LoanPayment {
  id: ID; loanId: ID; entityId: ID; dueDate: ISODate; date: ISODate; interest: Cents; principal: Cents; amount: Cents; bankAccountId: ID; jeId: ID; recordedBy: ID; simulated: true;
  voidedBy?: ID; voidReason?: string; voidJeId?: ID;
}
export type CovenantKind = 'dscr_min' | 'ltv_max' | 'debt_yield_min' | 'liquidity_min';
/** A financial covenant on a loan. Ratios are held in basis points of the ratio (1.25x = 12500, 65% = 6500); liquidity is in cents. */
export interface Covenant { id: ID; loanId: ID; entityId: ID; kind: CovenantKind; threshold: number; frequency: 'quarterly' | 'annual'; note?: string; active: boolean; createdBy: ID; createdAt: string; retiredBy?: ID }
/** A covenant test a person ran and saved: the figures as they stood. Never edited. */
export interface CovenantTest { id: ID; covenantId: ID; loanId: ID; entityId: ID; asOf: ISODate; value: number; threshold: number; numerator: Cents; denominator: Cents; pass: boolean; note?: string; testedBy: ID; testedAt: string }
/** An outside party that holds an interest in one or more entities. Not a user and not an entity in these books. */
export interface Investor { id: ID; name: string; kind: 'individual' | 'trust' | 'fund' | 'sponsor'; contact?: string; fictional: true; createdBy: ID; createdAt: string }
/** One investor's stake in one entity: how much they have committed and their ownership share. */
export interface EquityCommitment {
  id: ID; entityId: ID; investorId: ID; committed: Cents; /** share of distributions and earnings, in basis points */ ownershipBps: number; date: ISODate;
  /** capital already in the ledger before investor records were kept, assigned to this investor by a person; no posting */ openingContributed: Cents; updatedBy: ID; updatedAt: string;
}
export interface CapitalCallLine { investorId: ID; amount: Cents; received: Cents }
/** A request to investors to fund part of their commitments. Posts nothing itself; each receipt against it posts. */
export interface CapitalCall {
  id: ID; entityId: ID; number: number; date: ISODate; dueDate: ISODate; purpose: string; total: Cents; lines: CapitalCallLine[];
  status: 'draft' | 'issued' | 'closed' | 'void'; createdBy: ID; createdAt: string; issuedBy?: ID; issuedAt?: string; voidedBy?: ID; voidReason?: string;
}
/** Cash received from an investor against a capital call: Dr cash, Cr Contributed Capital. Simulated: no money moves. */
export interface CapitalReceipt { id: ID; callId: ID; investorId: ID; entityId: ID; date: ISODate; amount: Cents; bankAccountId: ID; reference: string; jeId: ID; recordedBy: ID; simulated: true }
/** `pref` to `byOwnership` are set only on a waterfall distribution and add up to `amount`. */
export interface DistributionLine { investorId: ID; amount: Cents; /** preferred return */ pref?: Cents; /** return of capital */ capital?: Cents; /** sponsor's share of the catch-up tier */ catchUp?: Cents; /** sponsor's promote on the remainder */ promote?: Cents; /** shared by ownership, in the catch-up tier and the remainder */ byOwnership?: Cents }
export interface OperatingBudgetLine { accountNumber: string; /** twelve amounts, January to December */ months: Cents[] }
/** A yearly operating budget for an entity, by revenue and expense account and month. A plan: it posts nothing. */
export interface OperatingBudget {
  id: ID; entityId: ID; year: number; version: number; status: 'draft' | 'approved' | 'superseded' | 'discarded'; lines: OperatingBudgetLine[]; note?: string;
  preparedBy: ID; preparedAt: string; approvedBy?: ID; approvedAt?: string;
}
/** A person's explanation of a budget variance on one account for one month. An empty note means it was cleared. */
export interface VarianceNote { id: ID; entityId: ID; period: string; accountNumber: string; note: string; notedBy: ID; notedAt: string }
export interface EntityTransferLine { ownerEntityId: ID; bps: number; amount: Cents }
/**
 * Capital moving between an entity and the entities that own it, split by ownership: a contribution in, or a distribution out.
 * Requested by one person and approved by another; approval posts one entry in the entity and one in each owner. Simulated: no money moves.
 */
export interface EntityTransfer {
  id: ID; entityId: ID; number: number; kind: 'contribution' | 'distribution'; date: ISODate; total: Cents; memo: string; lines: EntityTransferLine[];
  status: 'requested' | 'posted' | 'rejected' | 'void'; requestedBy: ID; requestedAt: string; decidedBy?: ID; decidedAt?: string; decisionNote?: string;
  postDate?: ISODate; jeIds?: ID[]; voidedBy?: ID; voidReason?: string; voidJeIds?: ID[]; simulated: true;
}
export type ReportType = 'income_statement' | 'balance_sheet' | 'trial_balance' | 'budget_vs_actual' | 'rent_roll' | 'ap_aging' | 'ar_aging' | 'cash_forecast' | 'portfolio';
export type ReportPeriod = 'month' | 'quarter' | 'ytd';
/** A named report definition: which report, which entities and which period relative to the as-of date. It holds no figures; opening it runs the report on the books as they stand. */
export interface SavedReport { id: ID; name: string; type: ReportType; /** empty means every entity the reader can see */ entityIds: ID[]; period: ReportPeriod; status: 'active' | 'removed'; createdBy: ID; createdAt: string; removedBy?: ID; removedAt?: string }
/** A named set of saved reports produced together, such as a month-end or lender package. */
export interface ReportPackage { id: ID; name: string; reportIds: ID[]; status: 'active' | 'removed'; createdBy: ID; createdAt: string; removedBy?: ID; removedAt?: string }
/** A record that a package was produced: who, when, as of what date, and a fingerprint of the figures so a later run can be compared. The figures themselves are not stored. */
export interface PackageRun { id: ID; packageId: ID; asOf: ISODate; reportCount: number; fingerprint: string; note?: string; producedBy: ID; producedAt: string }
/** A cash receipt or payment a person expects and wants in the cash forecast. A plan only: it posts nothing and pays nothing. */
export interface CashPlanItem { id: ID; entityId: ID; date: ISODate; direction: 'in' | 'out'; amount: Cents; description: string; status: 'active' | 'removed'; createdBy: ID; createdAt: string; removedBy?: ID; removedAt?: string }
/** The unrestricted cash an entity is meant to keep on hand; the forecast flags months that end below it. */
export interface CashMinimum { id: ID; entityId: ID; minimum: Cents; updatedBy: ID; updatedAt: string }
/** How an entity's distributions are divided: preferred return, return of capital, an optional catch-up, then a split with a promote. Entered by a person from the operating agreement; one set per entity. */
export interface WaterfallTerms {
  id: ID; entityId: ID; active: boolean; /** simple annual rate on unreturned capital, actual days over 365, not compounded */ prefRateBps: number; /** capital already contributed earns from this date */ startDate: ISODate;
  /** sponsor's share of the catch-up tier; 0 for no catch-up */ catchUpBps: number; /** sponsor's share after the earlier tiers */ promoteBps: number; sponsorInvestorId: ID; note?: string; updatedBy: ID; updatedAt: string;
}
/** Cash paid out to investors by ownership share: Dr Distributions, Cr cash, posted when it is paid. Simulated: no money moves. */
export interface Distribution {
  id: ID; entityId: ID; number: number; date: ISODate; kind: 'return_of_capital' | 'profit' | 'waterfall'; memo: string; total: Cents; lines: DistributionLine[];
  /** waterfall distributions only: the amount in each tier; they add up to the total */ tierPref?: Cents; tierCapital?: Cents; tierCatchUp?: Cents; tierResidual?: Cents;
  status: 'proposed' | 'approved' | 'paid' | 'rejected' | 'void'; proposedBy: ID; proposedAt: string; approvedBy?: ID; approvedAt?: string; decisionNote?: string;
  paidBy?: ID; paidAt?: string; payDate?: ISODate; bankAccountId?: ID; jeId?: ID; voidedBy?: ID; voidReason?: string; voidJeId?: ID; simulated: true;
}
/** Part of a posted bill's cost moved to another entity: the paying entity records a receivable from it, and it records the cost and a payable back. */
export interface BillAllocation {
  id: ID; billId: ID; lineId: ID; /** the entity that owns the bill */ entityId: ID; toEntityId: ID; amount: Cents; toAccountNumber: string; date: ISODate; memo: string;
  status: 'posted' | 'reversed'; jeFromId: ID; jeToId: ID; createdBy: ID; createdAt: string;
  reversedBy?: ID; reversedAt?: string; reverseReason?: string; reverseDate?: ISODate; revFromId?: ID; revToId?: ID;
}
/** Materials billed on a draw invoice that are stored and not yet installed. Append-only: a positive amount stores, a negative amount marks them installed. */
export interface StoredEntry { id: ID; billId: ID; lineId: ID; entityId: ID; projectId: ID; date: ISODate; amount: Cents; location?: string; note?: string; recordedBy: ID; recordedAt: string }
/** Goods or services received against a purchase order. Append-only; a mistake is corrected with a negative receipt. */
export interface PoReceipt { id: ID; contractId: ID; entityId: ID; costCodeId: ID; date: ISODate; /** may be negative to correct an earlier receipt */ amount: Cents; note?: string; receivedBy: ID; receivedAt: string }
export interface State {
  version: number; seq: Record<string, number>;
  users: User[]; currentUserId: ID;
  entities: Entity[]; accounts: Account[]; journal: JournalEntry[];
  closedThrough: Record<ID, string>; // entityId -> 'YYYY-MM' (inclusive)
  idempotency: Record<string, ID>;
  vendors: Vendor[]; customers: Customer[];
  bills: Bill[]; payments: Payment[]; arInvoices: ArInvoice[]; receipts: Receipt[];
  bankAccounts: BankAccount[]; bankTxns: BankTxn[];
  projects: Project[]; costCodes: CostCode[]; budgetLines: BudgetLine[]; contracts: Contract[]; changeOrders: ChangeOrder[];
  loans: Loan[]; properties: Property[];
  retainageReleases: RetainageRelease[]; lienWaivers: LienWaiver[]; draws: Draw[];
  interestAccruals: InterestAccrual[]; serviceTransfers: ServiceTransfer[]; fixedAssets: FixedAsset[]; depreciationRuns: DepreciationRun[];
  yearCloses: YearClose[]; recurringTemplates: RecurringTemplate[];
  vendorCredits: VendorCredit[]; complianceRules: ComplianceRule[];
  potentialChanges: PotentialChange[]; budgetTransfers: BudgetTransfer[]; costSpreads: CostSpread[]; accrualWorksheets: AccrualWorksheet[]; poReceipts: PoReceipt[]; billAllocations: BillAllocation[]; storedEntries: StoredEntry[];
  leases: Lease[]; leaseBillings: LeaseBilling[]; camReconciliations: CamReconciliation[];
  loanPayments: LoanPayment[]; covenants: Covenant[]; covenantTests: CovenantTest[];
  investors: Investor[]; equityCommitments: EquityCommitment[]; capitalCalls: CapitalCall[]; capitalReceipts: CapitalReceipt[]; distributions: Distribution[]; waterfallTerms: WaterfallTerms[]; operatingBudgets: OperatingBudget[]; varianceNotes: VarianceNote[]; cashPlanItems: CashPlanItem[]; cashMinimums: CashMinimum[]; entityTransfers: EntityTransfer[]; savedReports: SavedReport[]; reportPackages: ReportPackage[]; packageRuns: PackageRun[];
  approvalTiers: ApprovalTier[];
  audit: AuditEvent[]; aiLog: AiLogEntry[];
}

export class DomainError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'DomainError'; }
}
