// Construction loan interest. Each month's interest is calculated from the loan's ledger balance day by day, shown to a
// person with its working, and posted only when that person says so. While the project is under construction the
// interest is added to the project's cost (Construction in Progress, Financing Costs); from the placed-in-service date
// it is an expense. General accounting practice only — not reviewed by a CPA.
import { accountId, addDays, assertAccess, assertRole, audit, fail, must, nextId, today } from './core';
import { loanPosition } from './draws';
import { periodOf, isPeriodClosed, postEntry, roleBalance, type LineInput } from './ledger';
import { fmt, type Cents } from './money';
import type { ID, InterestAccrual, InterestSegment, ISODate, Loan, Project, State, User } from './types';

/** Day-count convention: actual days in the month over a 360-day year, the usual basis for construction loans. */
export const DAY_BASIS = 360;
/** Interest on a balance held for a number of days: balance × rate × days ÷ 360, rounded to the cent. */
export const interestFor = (balance: Cents, rateBps: number, days: number): Cents => (balance > 0 ? Math.round((balance * rateBps * days) / (10000 * DAY_BASIS)) : 0);
export const isPeriod = (p: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
export const periodStart = (p: string): ISODate => `${p}-01`;
export const periodEnd = (p: string): ISODate => { const [y, m] = p.split('-').map(Number); return `${p}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
export const nextPeriod = (p: string, n = 1): string => { const [y, m] = p.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
export const monthsBetween = (a: string, b: string): number => { const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number); return (by - ay) * 12 + (bm - am); };
/** A month can be posted once it is over, so its balances can no longer change underneath the calculation. */
export const periodEnded = (p: string): boolean => periodEnd(p) < today();

export interface InterestPreview {
  loan: Loan; project?: Project; period: string; rateBps: number; days: number; segments: InterestSegment[];
  amount: Cents; capitalized: Cents; expensed: Cents; openingBalance: Cents; closingBalance: Cents;
  /** set when this month is already in the ledger */ posted?: InterestAccrual; /** why it cannot be posted right now, if it cannot */ blocker?: string;
}
const projectFor = (s: State, loan: Loan): Project | undefined => s.projects.find((p) => p.loanId === loan.id);
/** Interest capitalized and paid from the interest reserve, i.e. added to the loan balance without a draw. */
export const reserveInterest = (s: State, loanId: ID): Cents => s.interestAccruals.filter((a) => a.loanId === loanId && a.paidFrom === 'reserve').reduce((x, a) => x + a.amount, 0);

/** The month's interest with its working: one row per run of days on which the balance (and the capitalize/expense treatment) did not change. */
export function interestPreview(s: State, loanId: ID, period: string, rateBps?: number): InterestPreview {
  const loan = must(s.loans.find((l) => l.id === loanId), 'Loan');
  if (!isPeriod(period)) fail('bad_period', `"${period}" is not a month (YYYY-MM)`);
  const posted = s.interestAccruals.find((a) => a.loanId === loanId && a.period === period);
  const project = projectFor(s, loan), rate = posted?.rateBps ?? rateBps ?? loan.rateBps;
  const from = periodStart(period), to = periodEnd(period), acct = accountId(loan.entityId, loan.accountNumber);
  // This month's own interest posting is left out, so the calculation is the same before and after it is posted.
  const own = new Set(s.interestAccruals.filter((a) => a.loanId === loanId && a.period === period).map((a) => a.jeId));
  const moves = new Map<ISODate, Cents>(); let balance = 0;
  for (const je of s.journal) { if (je.entityId !== loan.entityId || own.has(je.id) || je.date > to) continue;
    for (const l of je.lines) if (l.accountId === acct) { const d = l.credit - l.debit; if (je.date < from) balance += d; else moves.set(je.date, (moves.get(je.date) ?? 0) + d); } }
  const openingBalance = balance, segments: InterestSegment[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    balance += moves.get(day) ?? 0;                                             // a day earns interest on its end-of-day balance
    const capitalized = !!project && (!project.placedInServiceDate || day < project.placedInServiceDate);
    const last = segments[segments.length - 1];
    if (last && last.balance === balance && last.capitalized === capitalized) { last.toDate = day; last.days++; }
    else segments.push({ fromDate: day, toDate: day, days: 1, balance, interest: 0, capitalized });
  }
  for (const g of segments) g.interest = interestFor(g.balance, rate, g.days);
  const sum = (f: (g: InterestSegment) => boolean) => segments.filter(f).reduce((a, g) => a + g.interest, 0);
  const amount = sum(() => true), capitalized = sum((g) => g.capitalized);
  const later = s.interestAccruals.find((a) => a.loanId === loanId && a.period > period);
  const blocker = posted ? `Already posted (${posted.jeId})` : loan.kind !== 'construction' ? 'Only construction loans accrue interest here'
    : !periodEnded(period) ? `${period} has not ended; it can be posted from ${addDays(to, 1)}`
    : later ? `${later.period} is already posted; an earlier month cannot be added after it`
    : isPeriodClosed(s, loan.entityId, to) ? `${period} is closed for this entity` : amount <= 0 ? 'No balance outstanding, so no interest' : undefined;
  return { loan, project, period, rateBps: rate, days: segments.reduce((a, g) => a + g.days, 0), segments, amount, capitalized, expensed: amount - capitalized, openingBalance, closingBalance: balance, posted, blocker };
}

/** Months with a balance that have not been posted yet, oldest first, through the current month. */
export function interestDue(s: State, loanId: ID): string[] {
  const loan = must(s.loans.find((l) => l.id === loanId), 'Loan'), acct = accountId(loan.entityId, loan.accountNumber);
  const first = s.journal.filter((j) => j.entityId === loan.entityId && j.lines.some((l) => l.accountId === acct)).map((j) => j.date).sort()[0];
  if (!first || loan.kind !== 'construction') return [];
  const out: string[] = [], done = new Set(s.interestAccruals.filter((a) => a.loanId === loanId).map((a) => a.period));
  for (let p = periodOf(first); p <= periodOf(today()); p = nextPeriod(p)) if (!done.has(p)) out.push(p);
  return out;
}

export interface PostInterestInput { loanId: ID; period: string; paidFrom: 'reserve' | 'cash'; /** the amount the person reviewed; posting is refused if the calculation no longer matches it */ expectedAmount: Cents; rateBps?: number }
export function postInterest(s: State, actor: User, input: PostInterestInput): InterestAccrual {
  const loan = must(s.loans.find((l) => l.id === input.loanId), 'Loan');
  assertAccess(actor, loan.entityId); assertRole(actor, 'post loan interest', 'accounting', 'controller');
  if (input.paidFrom !== 'reserve' && input.paidFrom !== 'cash') fail('bad_input', 'Interest is paid from the interest reserve or from cash');
  if (input.rateBps !== undefined && (!Number.isSafeInteger(input.rateBps) || input.rateBps <= 0 || input.rateBps > 5000)) fail('bad_rate', 'Rate must be between 0.01% and 50%');
  const p = interestPreview(s, loan.id, input.period, input.rateBps);
  if (p.blocker) fail(p.posted ? 'already_posted' : 'cannot_post', `${loan.collateral} ${input.period}: ${p.blocker}`);
  if (p.amount !== input.expectedAmount) fail('stale_preview', `The calculation is now ${fmt(p.amount)}, not the ${fmt(input.expectedAmount)} that was reviewed. Review it again before posting.`);
  if (input.paidFrom === 'reserve') { const pos = loanPosition(s, loan.id); if (p.amount > pos.available) fail('over_availability', `Adding ${fmt(p.amount)} to the loan would exceed remaining availability of ${fmt(pos.available)}`); }
  else if (p.amount > roleBalance(s, [loan.entityId], ['cash'])) fail('insufficient_cash', `Operating cash is less than the ${fmt(p.amount)} of interest`);
  const id = nextId(s, 'INT'), lines: LineInput[] = [];
  if (p.capitalized > 0) {
    const code = s.costCodes.find((c) => c.category === 'financing') ?? fail('no_cost_code', 'No Financing Costs cost code exists to carry capitalized interest');
    lines.push({ accountNumber: '1510', debit: p.capitalized, memo: `Capitalized interest ${input.period}`, projectId: p.project!.id, costCodeId: code.id });
  }
  if (p.expensed > 0) lines.push({ accountNumber: '7000', debit: p.expensed, memo: `Interest expense ${input.period}`, projectId: p.project?.id });
  lines.push(input.paidFrom === 'reserve' ? { accountNumber: loan.accountNumber, credit: p.amount, memo: `Interest reserve ${input.period}` } : { accountNumber: '1000', credit: p.amount, memo: `LOAN INTEREST ${input.period}` });
  const je = postEntry(s, actor, { entityId: loan.entityId, date: periodEnd(input.period), memo: `Construction loan interest ${input.period} — ${loan.lender}`, kind: 'adjusting', source: { type: 'interest', id }, idempotencyKey: `interest:${loan.id}:${input.period}`, lines });
  const a: InterestAccrual = { id, loanId: loan.id, entityId: loan.entityId, projectId: p.project?.id, period: input.period, rateBps: p.rateBps, days: p.days, amount: p.amount, capitalized: p.capitalized, expensed: p.expensed,
    paidFrom: input.paidFrom, segments: p.segments, jeId: je.id, postedBy: actor.id, postedAt: new Date().toISOString() };
  s.interestAccruals.push(a);
  audit(s, actor.id, 'interest.post', `${loan.collateral} ${input.period}: ${fmt(p.amount)} at ${(p.rateBps / 100).toFixed(2)}% (${fmt(p.capitalized)} capitalized, ${fmt(p.expensed)} expensed), paid from ${input.paidFrom}`, { entityId: loan.entityId, ref: id });
  return a;
}
