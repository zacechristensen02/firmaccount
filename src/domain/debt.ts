// Phase 4, part B: debt. Repayment terms and an amortization schedule for permanent loans, recording scheduled payments
// (interest and principal), and financial covenants with saved test results. The schedule and the covenant figures are
// calculations for management; a lender's own statement and the loan agreement's definitions govern. Recording a payment
// posts to the ledger and moves no money. Nothing here can be started by an AI agent.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { unrestrictedCash } from './equity';
import { accountBalance, incomeStatement, postEntry } from './ledger';
import { loanBalance, trailingQuarter } from './metrics';
import { fmt, type Cents } from './money';
import type { Covenant, CovenantKind, CovenantTest, ID, ISODate, Loan, LoanPayment, State, User } from './types';

export const INTEREST_ACCOUNT = '7000';
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const loanOf = (s: State, id: ID): Loan => must(s.loans.find((l) => l.id === id), 'Loan');
const addMonths = (d: ISODate, n: number): ISODate => { const [y, m, day] = d.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`; };
const dayBefore = (d: ISODate): ISODate => new Date(Date.parse(d + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
/** One month of interest on a balance: a twelfth of the annual rate (30/360). */
export const monthInterest = (balance: Cents, rateBps: number): Cents => Math.round((balance * rateBps) / 120000);
/** The level monthly payment that repays `principal` over `months` at `rateBps`, to the cent. */
export function levelPayment(principal: Cents, rateBps: number, months: number): Cents {
  if (months <= 0) return monthInterest(principal, rateBps);
  const r = rateBps / 120000; return r === 0 ? Math.ceil(principal / months) : Math.ceil((principal * r) / (1 - Math.pow(1 + r, -months)));
}
const livePayments = (s: State, loanId: ID): LoanPayment[] => s.loanPayments.filter((p) => p.loanId === loanId && !p.voidJeId);

// ---------------------------------------------------------------- Terms and schedule
export interface TermsInput { loanId: ID; /** months over which the loan amortizes; 0 for interest only */ amortMonths: number; /** due date of the first payment tracked here */ scheduleStart: ISODate; /** monthly payment; worked out as a level payment when left out */ payment?: Cents }
/** The balance the schedule starts from: the loan's ledger balance on the day before the first tracked payment. */
export const startingPrincipal = (s: State, loan: Loan): Cents => (loan.scheduleStart ? loanBalance(s, loan, dayBefore(loan.scheduleStart)) + livePayments(s, loan.id).filter((p) => p.date < loan.scheduleStart!).reduce((a, p) => a + p.principal, 0) : loanBalance(s, loan));
export function setLoanTerms(s: State, actor: User, input: TermsInput): Loan {
  const loan = loanOf(s, input.loanId); assertAccess(actor, loan.entityId); assertRole(actor, 'set loan terms', 'controller', 'executive');
  if (loan.kind !== 'permanent') fail('not_permanent', 'Repayment terms are for permanent loans. Interest on a construction loan is posted from Capitalized Interest.');
  if (!isDate(input.scheduleStart) || input.scheduleStart > loan.maturity) fail('bad_date', 'The first payment date must be a date on or before maturity');
  if (!Number.isInteger(input.amortMonths) || input.amortMonths < 0 || input.amortMonths > 480) fail('bad_input', 'Amortization is between 0 (interest only) and 480 months');
  if (livePayments(s, loan.id).length && input.scheduleStart !== loan.scheduleStart) fail('has_payments', 'Payments have been recorded on this schedule, so its first payment date cannot change');
  const principal = loanBalance(s, loan, dayBefore(input.scheduleStart)), firstInterest = monthInterest(principal, loan.rateBps);
  const payment = input.amortMonths === 0 ? firstInterest : input.payment ?? levelPayment(principal, loan.rateBps, input.amortMonths);
  if (!Number.isSafeInteger(payment) || payment <= 0) fail('bad_amount', 'The payment must be more than zero');
  if (input.amortMonths > 0 && payment <= firstInterest) fail('payment_below_interest', `A payment of ${fmt(payment)} does not cover the first month's interest of ${fmt(firstInterest)}, so the loan would never pay down`);
  audit(s, actor.id, 'loan.terms', `${loan.collateral}: ${input.amortMonths === 0 ? 'interest only' : `${input.amortMonths}-month amortization`}, ${fmt(payment)} a month from ${input.scheduleStart}`, { entityId: loan.entityId, ref: loan.id });
  loan.amortMonths = input.amortMonths; loan.scheduleStart = input.scheduleStart; loan.scheduledPayment = payment; loan.monthlyDebtService = payment;
  return loan;
}
export interface ScheduleRow { n: number; due: ISODate; opening: Cents; payment: Cents; interest: Cents; principal: Cents; balance: Cents; /** the last row repays whatever is left */ balloon: boolean; recorded?: LoanPayment }
export interface LoanSchedule { loan: Loan; hasTerms: boolean; startingPrincipal: Cents; rows: ScheduleRow[]; totalInterest: Cents; balloon: Cents;
  /** balance the schedule expects once every payment due on or before `asOf` is made */ scheduledBalance: Cents; ledgerBalance: Cents; /** ledger − scheduled; not zero when a due payment is unrecorded or the balance moved another way */ difference: Cents; pastDue: ScheduleRow[]; next?: ScheduleRow }
/** The schedule from the first tracked payment to maturity, at the rate on file. Recorded payments show their actual split. */
export function loanSchedule(s: State, loanId: ID, asOf: ISODate): LoanSchedule {
  const loan = loanOf(s, loanId), ledgerBalance = loanBalance(s, loan, asOf), paid = livePayments(s, loanId);
  if (!loan.scheduleStart || loan.scheduledPayment === undefined) return { loan, hasTerms: false, startingPrincipal: ledgerBalance, rows: [], totalInterest: 0, balloon: 0, scheduledBalance: ledgerBalance, ledgerBalance, difference: 0, pastDue: [] };
  const start = startingPrincipal(s, loan), rows: ScheduleRow[] = []; let bal = start;
  for (let n = 0; n < 600 && bal > 0; n++) {
    const due = addMonths(loan.scheduleStart, n); if (due > loan.maturity) break;
    const rec = paid.find((p) => p.dueDate === due), last = addMonths(loan.scheduleStart, n + 1) > loan.maturity;
    const interest = rec ? rec.interest : monthInterest(bal, loan.rateBps), principal = rec ? rec.principal : last ? bal : Math.min(bal, Math.max(0, loan.scheduledPayment - interest));
    rows.push({ n: n + 1, due, opening: bal, payment: interest + principal, interest, principal, balance: bal - principal, balloon: !rec && last && principal > Math.max(0, loan.scheduledPayment - interest), recorded: rec }); bal -= principal;
  }
  const dueBy = rows.filter((r) => r.due <= asOf), scheduledBalance = dueBy.length ? dueBy[dueBy.length - 1].balance : start, lastRow = rows[rows.length - 1];
  return { loan, hasTerms: true, startingPrincipal: start, rows, totalInterest: rows.reduce((a, r) => a + r.interest, 0), balloon: lastRow?.balloon ? lastRow.principal : 0, scheduledBalance, ledgerBalance, difference: ledgerBalance - scheduledBalance,
    pastDue: dueBy.filter((r) => !r.recorded), next: rows.find((r) => !r.recorded) };
}

// ---------------------------------------------------------------- Payments
/** Record the next scheduled payment as paid. Interest is a month on the loan's ledger balance; the rest of the payment is principal. */
export function recordLoanPayment(s: State, actor: User, input: { loanId: ID; dueDate: ISODate; date: ISODate; bankAccountId: ID }): LoanPayment {
  const loan = loanOf(s, input.loanId); assertAccess(actor, loan.entityId); assertRole(actor, 'record loan payments', 'accounting', 'controller');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  const sch = loanSchedule(s, loan.id, input.date); if (!sch.hasTerms) fail('no_terms', 'Set this loan\'s repayment terms first');
  const row = sch.rows.find((r) => r.due === input.dueDate); if (!row) fail('not_scheduled', `No payment is scheduled for ${input.dueDate}`);
  if (row!.recorded) fail('already_recorded', `The payment due ${input.dueDate} is already recorded (${row!.recorded.jeId})`);
  if (sch.next && sch.next.due !== input.dueDate) fail('out_of_order', `The payment due ${sch.next.due} has not been recorded yet. Payments are recorded in order.`);
  const bank = must(s.bankAccounts.find((b) => b.id === input.bankAccountId), 'Bank account');
  if (bank.entityId !== loan.entityId) fail('commingling', 'A loan payment is made from a bank account of the borrower');
  const balance = loanBalance(s, loan, input.date), interest = monthInterest(balance, loan.rateBps), lastRow = sch.rows[sch.rows.length - 1].due === row!.due;
  const principal = lastRow ? balance : Math.min(balance, Math.max(0, loan.scheduledPayment! - interest)), amount = interest + principal;
  if (amount <= 0) fail('nothing_due', 'Nothing is due on this loan');
  const cashBal = accountBalance(s, bank.accountId, input.date);
  if (cashBal < amount) fail('insufficient_cash', `${bank.name} holds ${fmt(cashBal)} on ${input.date}; the payment is ${fmt(amount)}`);
  const cash = must(s.accounts.find((a) => a.id === bank.accountId), 'Cash account'), id = nextId(s, 'LPY');
  const je = postEntry(s, actor, { entityId: loan.entityId, date: input.date, memo: `Loan payment due ${row!.due}, ${loan.lender}`, source: { type: 'loan_payment', id },
    lines: [{ accountNumber: INTEREST_ACCOUNT, debit: interest, memo: `Interest, ${(loan.rateBps / 100).toFixed(2)}% on ${fmt(balance)}` }, ...(principal > 0 ? [{ accountNumber: loan.accountNumber, debit: principal, memo: 'Principal' }] : []), { accountNumber: cash.number, credit: amount, memo: loan.lender }] });
  const p: LoanPayment = { id, loanId: loan.id, entityId: loan.entityId, dueDate: row!.due, date: input.date, interest, principal, amount, bankAccountId: bank.id, jeId: je.id, recordedBy: actor.id, simulated: true };
  s.loanPayments.push(p);
  audit(s, actor.id, 'loan.payment', `${loan.collateral}: payment due ${row!.due} recorded, ${fmt(interest)} interest and ${fmt(principal)} principal (${je.id}); simulated, no money moved`, { entityId: loan.entityId, ref: p.id });
  return p;
}
/** Take back the most recent recorded payment by posting the opposite entry. */
export function voidLoanPayment(s: State, actor: User, input: { paymentId: ID; date: ISODate; reason: string }): LoanPayment {
  const p = must(s.loanPayments.find((x) => x.id === input.paymentId), 'Loan payment'); assertAccess(actor, p.entityId); assertRole(actor, 'void loan payments', 'controller');
  if (p.voidJeId) fail('already_void', 'This payment has already been voided');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (!input.reason?.trim()) fail('reason_required', 'Say why the payment is being voided');
  const later = livePayments(s, p.loanId).filter((x) => x.dueDate > p.dueDate); if (later.length) fail('not_latest', 'Only the most recent recorded payment can be voided');
  const je = must(s.journal.find((j) => j.id === p.jeId), 'Entry');
  const v = postEntry(s, actor, { entityId: p.entityId, date: input.date, memo: `Void of loan payment due ${p.dueDate}: ${input.reason.trim()}`, kind: 'reversing', source: { type: 'loan_payment', id: p.id },
    lines: je.lines.map((l) => ({ accountNumber: l.accountId.split(':')[1], debit: l.credit, credit: l.debit, memo: l.memo })) });
  p.voidedBy = actor.id; p.voidReason = input.reason.trim(); p.voidJeId = v.id;
  audit(s, actor.id, 'loan.payment_void', `Payment due ${p.dueDate} voided (${v.id}): ${p.voidReason}`, { entityId: p.entityId, ref: p.id });
  return p;
}

// ---------------------------------------------------------------- Covenants
export const COVENANT_LABEL: Record<CovenantKind, string> = { dscr_min: 'Debt service coverage, minimum', ltv_max: 'Loan to value, maximum', debt_yield_min: 'Debt yield, minimum', liquidity_min: 'Liquidity, minimum' };
export function setCovenant(s: State, actor: User, input: { loanId: ID; kind: CovenantKind; threshold: number; frequency: 'quarterly' | 'annual'; note?: string }): Covenant {
  const loan = loanOf(s, input.loanId); assertAccess(actor, loan.entityId); assertRole(actor, 'set covenants', 'controller', 'executive');
  if (!(input.kind in COVENANT_LABEL)) fail('bad_input', 'Unknown kind of covenant');
  if (input.frequency !== 'quarterly' && input.frequency !== 'annual') fail('bad_input', 'A covenant is tested quarterly or annually');
  if (!Number.isSafeInteger(input.threshold) || input.threshold <= 0) fail('bad_amount', 'The threshold must be more than zero');
  if (input.kind === 'ltv_max' && input.threshold > 10000) fail('bad_percent', 'Loan to value is at most 100%');
  if (input.kind === 'debt_yield_min' && input.threshold > 10000) fail('bad_percent', 'Debt yield is a percentage');
  if (s.covenants.some((c) => c.loanId === loan.id && c.kind === input.kind && c.active)) fail('duplicate_covenant', 'This loan already has an active covenant of that kind. Retire it first to change the threshold.');
  const c: Covenant = { id: nextId(s, 'COV'), loanId: loan.id, entityId: loan.entityId, kind: input.kind, threshold: input.threshold, frequency: input.frequency, note: input.note?.trim() || undefined, active: true, createdBy: actor.id, createdAt: new Date().toISOString() };
  s.covenants.push(c); audit(s, actor.id, 'covenant.set', `${loan.collateral}: ${COVENANT_LABEL[c.kind]} ${formatCovenant(c.kind, c.threshold)}, tested ${c.frequency}`, { entityId: c.entityId, ref: c.id });
  return c;
}
export function retireCovenant(s: State, actor: User, input: { covenantId: ID }): Covenant {
  const c = must(s.covenants.find((x) => x.id === input.covenantId), 'Covenant'); assertAccess(actor, c.entityId); assertRole(actor, 'retire covenants', 'controller', 'executive');
  if (!c.active) fail('not_active', 'This covenant is already retired');
  c.active = false; c.retiredBy = actor.id; audit(s, actor.id, 'covenant.retire', `${COVENANT_LABEL[c.kind]} ${formatCovenant(c.kind, c.threshold)} retired; its saved tests stay on file`, { entityId: c.entityId, ref: c.id });
  return c;
}
export const formatCovenant = (kind: CovenantKind, v: number): string => (kind === 'liquidity_min' ? fmt(v) : kind === 'dscr_min' ? `${(v / 10000).toFixed(2)}x` : `${(v / 100).toFixed(2)}%`);
export interface CovenantCheck { covenant: Covenant; asOf: ISODate; /** in the covenant's own units; undefined when it cannot be worked out */ value?: number; numerator: Cents; denominator: Cents; pass?: boolean; /** how far the value is on the passing side of the threshold, same units; negative when failing */ cushion?: number; basis: string; lastTest?: CovenantTest }
/** Work a covenant out from the books as they stand. Read-only. */
export function checkCovenant(s: State, covenantId: ID, asOf: ISODate): CovenantCheck {
  const c = must(s.covenants.find((x) => x.id === covenantId), 'Covenant'), loan = loanOf(s, c.loanId), q = trailingQuarter(asOf);
  const noi = incomeStatement(s, [loan.entityId], q.from, q.to).noi * 4, balance = loanBalance(s, loan, asOf), lastTest = [...s.covenantTests].reverse().find((t) => t.covenantId === c.id);
  const ratio = (num: Cents, den: Cents, min: boolean, basis: string): CovenantCheck => { if (den <= 0) return { covenant: c, asOf, numerator: num, denominator: den, basis: `${basis} Cannot be worked out: the denominator is zero.`, lastTest };
    const value = Math.round((num * 10000) / den), pass = min ? num * 10000 >= c.threshold * den : num * 10000 <= c.threshold * den; return { covenant: c, asOf, value, numerator: num, denominator: den, pass, cushion: min ? value - c.threshold : c.threshold - value, basis, lastTest }; };
  const period = `net operating income for ${q.from} to ${q.to} times four`;
  if (c.kind === 'dscr_min') return ratio(noi, loan.monthlyDebtService * 12, true, `Annualized NOI (${period}) ÷ twelve scheduled payments of ${fmt(loan.monthlyDebtService)}.`);
  if (c.kind === 'debt_yield_min') return ratio(noi, balance, true, `Annualized NOI (${period}) ÷ the loan balance in the ledger.`);
  if (c.kind === 'ltv_max') { const prop = s.properties.find((p) => p.entityId === loan.entityId); return ratio(balance, prop?.estMarketValue ?? 0, false, `Loan balance in the ledger ÷ ${prop ? `management's estimated value of ${prop.name}` : 'property value (none on file)'}. Not an appraisal.`); }
  const cash = unrestrictedCash(s, loan.entityId);
  return { covenant: c, asOf, value: cash, numerator: cash, denominator: 0, pass: cash >= c.threshold, cushion: cash - c.threshold, basis: 'Unrestricted cash in the borrower\'s bank accounts, from the ledger, today (not as of an earlier date).', lastTest };
}
/** Save the result of a covenant test as it stands. A person does this; the saved test is never changed. */
export function saveCovenantTest(s: State, actor: User, input: { covenantId: ID; asOf: ISODate; note?: string }): CovenantTest {
  const c = must(s.covenants.find((x) => x.id === input.covenantId), 'Covenant'); assertAccess(actor, c.entityId); assertRole(actor, 'save covenant tests', 'controller', 'executive');
  if (!c.active) fail('not_active', 'This covenant is retired');
  if (!isDate(input.asOf)) fail('bad_date', `Invalid date "${input.asOf}"`);
  const k = checkCovenant(s, c.id, input.asOf); if (k.value === undefined || k.pass === undefined) fail('not_testable', k.basis);
  if (k.pass === false && !input.note?.trim()) fail('note_required', 'This test does not pass. Add a note saying what is being done about it before saving.');
  const t: CovenantTest = { id: nextId(s, 'CVT'), covenantId: c.id, loanId: c.loanId, entityId: c.entityId, asOf: input.asOf, value: k.value!, threshold: c.threshold, numerator: k.numerator, denominator: k.denominator, pass: k.pass!, note: input.note?.trim() || undefined, testedBy: actor.id, testedAt: new Date().toISOString() };
  s.covenantTests.push(t);
  audit(s, actor.id, 'covenant.test', `${COVENANT_LABEL[c.kind]}: ${formatCovenant(c.kind, t.value)} against ${formatCovenant(c.kind, t.threshold)} as of ${t.asOf}, ${t.pass ? 'passes' : 'DOES NOT PASS'}${t.note ? `: ${t.note}` : ''}`, { entityId: c.entityId, ref: t.id });
  return t;
}
export const loanCovenants = (s: State, loanId: ID, asOf: ISODate): CovenantCheck[] => s.covenants.filter((c) => c.loanId === loanId && c.active).map((c) => checkCovenant(s, c.id, asOf));
/** Recorded loan payments against the ledger: principal on the loan account and interest on Interest Expense from these entries. */
export function debtTieOut(s: State, entityIds: ID[]): { label: string; register: Cents; ledger: Cents; difference: Cents }[] {
  return s.loans.filter((l) => entityIds.includes(l.entityId) && s.loanPayments.some((p) => p.loanId === l.id)).flatMap((l) => {
    const live = livePayments(s, l.id), acct = (n: string) => s.accounts.find((a) => a.entityId === l.entityId && a.number === n)?.id;
    const mine = new Set(s.loanPayments.filter((p) => p.loanId === l.id).map((p) => p.id)), sum = (n: string) => s.journal.filter((j) => j.source.type === 'loan_payment' && j.source.id && mine.has(j.source.id)).reduce((a, j) => a + j.lines.filter((x) => x.accountId === acct(n)).reduce((y, x) => y + x.debit - x.credit, 0), 0);
    const pr = live.reduce((a, p) => a + p.principal, 0), it = live.reduce((a, p) => a + p.interest, 0);
    return [{ label: `${l.collateral}: principal recorded vs entries on the loan account (${l.accountNumber})`, register: pr, ledger: sum(l.accountNumber), difference: pr - sum(l.accountNumber) }, { label: `${l.collateral}: interest recorded vs entries on Interest Expense (${INTEREST_ACCOUNT})`, register: it, ledger: sum(INTEREST_ACCOUNT), difference: it - sum(INTEREST_ACCOUNT) }];
  });
}
