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
  | 'rental_revenue' | 'other_revenue' | 'opex' | 'interest' | 'depreciation' | 'ga';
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
  | 'manual' | 'opening' | 'bill' | 'bill_payment' | 'ar_invoice' | 'ar_receipt' | 'intercompany' | 'reversal' | 'bank' | 'loan_draw';
export interface JournalEntry {
  id: ID; entityId: ID; date: ISODate; memo: string;
  kind: 'standard' | 'adjusting' | 'reversing' | 'opening';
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
}
export interface Payment {
  id: ID; entityId: ID; billId: ID; date: ISODate; amount: Cents; method: 'ach' | 'check' | 'wire';
  reference: string; bankAccountId: ID; jeId: ID; createdBy: ID; simulated: true;
}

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
}

export interface Project {
  id: ID; entityId: ID; name: string; location: string; propertyType: string; acres: number; sf: number;
  managerUserId: ID; startDate: ISODate; targetCompletion: ISODate; lender?: string; loanId?: ID;
  status: 'planning' | 'active' | 'complete';
}
export type CostCategory = 'land' | 'soft' | 'hard' | 'financing' | 'contingency';
export interface CostCode { id: ID; code: string; name: string; category: CostCategory }
export interface BudgetLine {
  id: ID; projectId: ID; costCodeId: ID; original: Cents;
  revisions: { id: ID; amount: Cents; date: ISODate; memo: string; approvedBy: ID }[];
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

export interface Loan {
  id: ID; entityId: ID; lender: string; kind: 'construction' | 'permanent'; commitment: Cents;
  rateBps: number; floating: boolean; maturity: ISODate; monthlyDebtService: Cents; accountNumber: string; collateral: string;
}
export interface Property {
  id: ID; entityId: ID; name: string; type: string; sf: number;
  /** Management ESTIMATE of market value. Never posted to the ledger. */
  estMarketValue: Cents; valuationNote: string;
}

export interface ApprovalTier { upTo: Cents | null; roles: Role[]; label: string }
export interface AuditEvent { seq: number; at: string; userId: ID; action: string; entityId?: ID; ref?: string; detail: string; prevHash: string; hash: string }
export interface AiLogEntry { id: ID; at: string; agent: string; subject: string; recommendation: string; confidence: number; outcome: 'pending' | 'accepted' | 'modified' | 'rejected' | 'info' }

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
  approvalTiers: ApprovalTier[];
  audit: AuditEvent[]; aiLog: AiLogEntry[];
}

export class DomainError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'DomainError'; }
}
