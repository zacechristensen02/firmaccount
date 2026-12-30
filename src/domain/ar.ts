// Accounts receivable: customers/tenants, invoices, receipts with application, unapplied cash, aging.
import { accountByRole, assertAccess, assertRole, audit, daysBetween, fail, must, nextId } from './core';
import { AGING_LABELS, bucketOf, type AgingBucket } from './ap';
import { postEntry } from './ledger';
import { fmt, type Cents } from './money';
import type { ArInvoice, Customer, ID, ISODate, Receipt, State, User } from './types';

export function createCustomer(s: State, actor: User, input: Omit<Customer, 'id'>): Customer {
  assertAccess(actor, input.entityId); assertRole(actor, 'create customers', 'accounting', 'controller', 'pm');
  if (!input.name.trim()) fail('name_required', 'Customer name is required');
  if (s.customers.some((c) => c.entityId === input.entityId && c.name.toLowerCase() === input.name.trim().toLowerCase())) fail('duplicate_customer', 'Customer already exists in this entity');
  const c: Customer = { ...input, name: input.name.trim(), id: nextId(s, 'CUS') };
  s.customers.push(c);
  audit(s, actor.id, 'customer.create', c.name, { entityId: c.entityId, ref: c.id });
  return c;
}

export interface InvoiceInput { customerId: ID; date: ISODate; dueDate: ISODate; description: string; lines: ArInvoice['lines'] }
export function createInvoice(s: State, actor: User, input: InvoiceInput): ArInvoice {
  const c = must(s.customers.find((x) => x.id === input.customerId), 'Customer');
  assertAccess(actor, c.entityId); assertRole(actor, 'create invoices', 'accounting', 'controller');
  if (!input.lines.length || input.lines.some((l) => !Number.isSafeInteger(l.amount) || l.amount <= 0)) fail('bad_lines', 'An invoice needs positive line amounts');
  for (const l of input.lines) {
    const a = must(s.accounts.find((x) => x.entityId === c.entityId && x.number === l.accountNumber), `Account ${l.accountNumber}`);
    if (a.type !== 'revenue') fail('not_revenue', `Invoice lines must use revenue accounts; ${a.number} is ${a.type}`);
  }
  const id = nextId(s, 'INV'), total = input.lines.reduce((a, l) => a + l.amount, 0);
  const je = postEntry(s, actor, {
    entityId: c.entityId, date: input.date, memo: `Invoice ${id} — ${c.name}`, source: { type: 'ar_invoice', id }, idempotencyKey: `invoice:${id}`,
    lines: [{ accountNumber: accountByRole(s, c.entityId, 'ar').number, debit: total, memo: c.name }, ...input.lines.map((l) => ({ accountNumber: l.accountNumber, credit: l.amount, memo: l.description, propertyId: c.propertyId }))],
  });
  const inv: ArInvoice = { id, entityId: c.entityId, customerId: c.id, number: id, date: input.date, dueDate: input.dueDate, description: input.description, lines: input.lines, total, received: 0, status: 'open', jeId: je.id, createdBy: actor.id };
  s.arInvoices.push(inv);
  return inv;
}

export interface ReceiptInput { customerId: ID; date: ISODate; amount: Cents; bankAccountId: ID; reference: string; applications: { invoiceId: ID; amount: Cents }[] }
/** Dr Cash; Cr A/R for the applied portion; Cr Unapplied Customer Cash for anything left over. */
export function receivePayment(s: State, actor: User, input: ReceiptInput): Receipt {
  const c = must(s.customers.find((x) => x.id === input.customerId), 'Customer');
  assertAccess(actor, c.entityId); assertRole(actor, 'record receipts', 'accounting', 'controller');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) fail('bad_amount', 'Receipt amount must be positive');
  const bank = must(s.bankAccounts.find((x) => x.id === input.bankAccountId), 'Bank account');
  if (bank.entityId !== c.entityId) fail('commingling', 'Receipts must be deposited to a bank account of the invoicing entity');
  let applied = 0;
  for (const a of input.applications) {
    const inv = must(s.arInvoices.find((x) => x.id === a.invoiceId), 'Invoice');
    if (inv.customerId !== c.id) fail('wrong_customer', `Invoice ${inv.number} belongs to a different customer`);
    if (a.amount <= 0 || a.amount > inv.total - inv.received) fail('over_application', `Cannot apply ${fmt(a.amount)} to ${inv.number}; open balance is ${fmt(inv.total - inv.received)}`);
    applied += a.amount;
  }
  if (applied > input.amount) fail('over_application', `Applications (${fmt(applied)}) exceed the receipt (${fmt(input.amount)})`);
  const unapplied = input.amount - applied, id = nextId(s, 'RCT');
  const cash = must(s.accounts.find((x) => x.id === bank.accountId), 'Cash account');
  const lines = [{ accountNumber: cash.number, debit: input.amount, memo: `${c.name} ${input.reference}` } as { accountNumber: string; debit?: Cents; credit?: Cents; memo: string }];
  if (applied > 0) lines.push({ accountNumber: accountByRole(s, c.entityId, 'ar').number, credit: applied, memo: c.name });
  if (unapplied > 0) lines.push({ accountNumber: accountByRole(s, c.entityId, 'unapplied_cash').number, credit: unapplied, memo: `Unapplied — ${c.name}` });
  const je = postEntry(s, actor, { entityId: c.entityId, date: input.date, memo: `Receipt ${id} — ${c.name}`, lines, source: { type: 'ar_receipt', id }, idempotencyKey: `receipt:${id}` });
  for (const a of input.applications) {
    const inv = s.arInvoices.find((x) => x.id === a.invoiceId)!;
    inv.received += a.amount; if (inv.received === inv.total) inv.status = 'paid';
  }
  const r: Receipt = { id, entityId: c.entityId, customerId: c.id, date: input.date, amount: input.amount, bankAccountId: bank.id, reference: input.reference, applications: input.applications, unapplied, jeId: je.id };
  s.receipts.push(r);
  audit(s, actor.id, 'receipt.record', `${c.name} ${fmt(input.amount)} (applied ${fmt(applied)}, unapplied ${fmt(unapplied)})`, { entityId: c.entityId, ref: id });
  return r;
}

export const invoiceOpen = (i: ArInvoice): Cents => i.total - i.received;
export function arAging(s: State, entityIds: ID[], asOf: ISODate): AgingBucket[] {
  const out = AGING_LABELS.map((label) => ({ label, amount: 0, ids: [] as ID[] }));
  for (const i of s.arInvoices) {
    if (!entityIds.includes(i.entityId) || invoiceOpen(i) <= 0) continue;
    const k = out[bucketOf(daysBetween(i.dueDate, asOf))]; k.amount += invoiceOpen(i); k.ids.push(i.id);
  }
  return out;
}
