// Phase 4, part D: distribution waterfalls. Terms for an entity (a preferred return, return of capital, an optional
// catch-up and a promote), each investor's position under them, and the division of a distribution tier by tier.
// Everything here is computed from the capital and distribution records; nothing in this file posts to the ledger.
// The terms are what a person entered. They are not read from an operating agreement and have not been reviewed by
// a CPA or counsel; an agreement with compounding, IRR hurdles, clawbacks or several classes will not match.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import type { Cents } from './money';
import type { Distribution, EquityCommitment, ID, ISODate, Investor, State, User, WaterfallTerms } from './types';

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const daysBetween = (a: ISODate, b: ISODate) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const later = (a: ISODate, b: ISODate) => (a > b ? a : b);
const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const YEAR_BPS = 365 * 10000;
/** Split an amount in proportion to weights, exactly: whole cents first, then the leftover cents to the largest fractions. */
export function prorate(total: Cents, weights: number[]): Cents[] {
  const w = weights.reduce((a, x) => a + BigInt(x), 0n); if (w === 0n || total === 0) return weights.map(() => 0);
  const parts = weights.map((x) => Number((BigInt(total) * BigInt(x)) / w)), frac = weights.map((x, i) => ({ i, r: (BigInt(total) * BigInt(x)) % w }));
  let left = total - sum(parts);
  for (const f of frac.sort((a, b) => (b.r > a.r ? 1 : b.r < a.r ? -1 : a.i - b.i))) { if (left <= 0) break; parts[f.i] += 1; left -= 1; }
  return parts;
}
/** The terms in force for an entity, if it has any. */
export const waterfallTerms = (s: State, entityId: ID): WaterfallTerms | undefined => s.waterfallTerms.find((t) => t.entityId === entityId && t.active);
const liveWaterfall = (d: Distribution) => d.kind === 'waterfall' && (d.status === 'proposed' || d.status === 'approved' || d.status === 'paid');

export interface TermsInput { entityId: ID; active: boolean; prefRateBps: number; startDate: ISODate; catchUpBps: number; promoteBps: number; sponsorInvestorId: ID; note?: string }
/** Set or change an entity's waterfall terms. Records only. Refused once a distribution has been divided under them. */
export function setWaterfallTerms(s: State, actor: User, input: TermsInput): WaterfallTerms {
  const entity = must(s.entities.find((e) => e.id === input.entityId), 'Entity'); assertAccess(actor, input.entityId); assertRole(actor, 'set waterfall terms', 'controller', 'executive');
  const int = (n: number) => Number.isInteger(n);
  if (typeof input.active !== 'boolean') fail('bad_input', 'Say whether the waterfall is in use');
  if (!int(input.prefRateBps) || input.prefRateBps < 0 || input.prefRateBps > 3000) fail('bad_percent', 'The preferred return is between 0% and 30% a year');
  if (!isDate(input.startDate)) fail('bad_date', `Invalid date "${input.startDate}"`);
  if (!int(input.promoteBps) || input.promoteBps < 0 || input.promoteBps > 9000) fail('bad_percent', 'The promote is between 0% and 90%');
  if (!int(input.catchUpBps) || input.catchUpBps < 0 || input.catchUpBps > 10000) fail('bad_percent', 'The catch-up is between 0% and 100%');
  if (input.catchUpBps > 0 && input.catchUpBps <= input.promoteBps) fail('bad_catch_up', 'A catch-up has to give the sponsor a larger share than the promote, or the sponsor never catches up. Use 0 for no catch-up.');
  const sponsor = must(s.investors.find((i) => i.id === input.sponsorInvestorId), 'Investor');
  if (!s.equityCommitments.some((c) => c.entityId === entity.id && c.investorId === sponsor.id)) fail('not_an_investor', `${sponsor.name} is not on record in ${entity.name}. Add it under Investor Accounts first (a commitment of zero is allowed).`);
  const used = s.distributions.find((d) => d.entityId === entity.id && liveWaterfall(d));
  if (used) fail('terms_in_use', `Distribution #${used.number} was divided under the current terms, so they can no longer be changed here`);
  const now = new Date().toISOString(), text = `${input.prefRateBps / 100}% preferred return from ${input.startDate}, ${input.catchUpBps ? `${input.catchUpBps / 100}% catch-up, ` : 'no catch-up, '}${input.promoteBps / 100}% promote to ${sponsor.name}`;
  let t = s.waterfallTerms.find((x) => x.entityId === entity.id);
  const values = { active: input.active, prefRateBps: input.prefRateBps, startDate: input.startDate, catchUpBps: input.catchUpBps, promoteBps: input.promoteBps, sponsorInvestorId: sponsor.id, note: input.note?.trim() || undefined, updatedBy: actor.id, updatedAt: now };
  if (t) Object.assign(t, values); else { t = { id: nextId(s, 'WFT'), entityId: entity.id, ...values }; s.waterfallTerms.push(t); }
  audit(s, actor.id, 'waterfall.terms', `${entity.name}: ${input.active ? text : 'waterfall switched off; distributions go by ownership'}`, { entityId: entity.id, ref: t.id });
  return t;
}

export interface PrefPeriod { fromDate: ISODate; toDate: ISODate; days: number; balance: Cents; accrued: Cents }
export interface WaterfallPosition {
  investor: Investor; commitment: EquityCommitment; contributed: Cents; returned: Cents; unreturned: Cents;
  prefAccrued: Cents; prefPaid: Cents; prefUnpaid: Cents; /** catch-up and promote received as sponsor */ promoteReceived: Cents; /** received by ownership share after the earlier tiers */ byOwnership: Cents; periods: PrefPeriod[];
}
export interface WaterfallPositions { terms: WaterfallTerms; asOf: ISODate; rows: WaterfallPosition[]; contributed: Cents; unreturned: Cents; prefAccrued: Cents; prefPaid: Cents; prefUnpaid: Cents; promoteReceived: Cents;
  /** preferred return paid through waterfall distributions, and the total of their catch-up tiers */ waterfallPref: Cents; catchUpTier: Cents }
/**
 * Each investor's position on a date, from paid distributions only. Capital earns the preferred return from the day it
 * is received (or the terms' start date, if later) until the day it is paid back. A distribution of profit paid before
 * the waterfall was in use counts as preferred return paid; a return of capital counts as capital returned.
 */
export function waterfallPositions(s: State, entityId: ID, asOf: ISODate): WaterfallPositions {
  const terms = must(waterfallTerms(s, entityId), 'Waterfall terms'), paid = s.distributions.filter((d) => d.entityId === entityId && d.status === 'paid' && d.payDate! <= asOf);
  const rows = s.equityCommitments.filter((c) => c.entityId === entityId).map((c): WaterfallPosition => {
    const investor = must(s.investors.find((i) => i.id === c.investorId), 'Investor'), line = (d: Distribution) => d.lines.find((l) => l.investorId === c.investorId);
    const receipts = s.capitalReceipts.filter((r) => r.entityId === entityId && r.investorId === c.investorId && r.date <= asOf);
    const events: { date: ISODate; amount: Cents }[] = [...(c.openingContributed ? [{ date: terms.startDate, amount: c.openingContributed }] : []), ...receipts.map((r) => ({ date: later(r.date, terms.startDate), amount: r.amount }))];
    let returned = 0, prefPaid = 0, promoteReceived = 0, byOwnership = 0;
    for (const d of paid) { const l = line(d); if (!l) continue;
      const capital = d.kind === 'return_of_capital' ? l.amount : d.kind === 'waterfall' ? l.capital ?? 0 : 0;
      if (capital) { returned += capital; events.push({ date: later(d.payDate!, terms.startDate), amount: -capital }); }
      prefPaid += d.kind === 'profit' ? l.amount : d.kind === 'waterfall' ? l.pref ?? 0 : 0;
      if (d.kind === 'waterfall') { promoteReceived += (l.catchUp ?? 0) + (l.promote ?? 0); byOwnership += l.byOwnership ?? 0; } }
    events.sort((a, b) => a.date.localeCompare(b.date));
    const periods: PrefPeriod[] = []; let balance = 0, centDays = 0, from: ISODate | undefined;
    const close = (to: ISODate) => { if (from && to > from && balance > 0) { const days = daysBetween(from, to); centDays += balance * days; periods.push({ fromDate: from, toDate: to, days, balance, accrued: Math.round((balance * days * terms.prefRateBps) / YEAR_BPS) }); } };
    for (const e of events) { if (e.date > asOf) break; close(e.date); balance += e.amount; from = e.date; }
    close(asOf);
    const contributed = c.openingContributed + sum(receipts.map((r) => r.amount)), prefAccrued = Math.round((centDays * terms.prefRateBps) / YEAR_BPS);
    return { investor, commitment: c, contributed, returned, unreturned: contributed - returned, prefAccrued, prefPaid, prefUnpaid: Math.max(0, prefAccrued - prefPaid), promoteReceived, byOwnership, periods };
  }).sort((a, b) => b.contributed - a.contributed || a.investor.name.localeCompare(b.investor.name));
  const tot = (f: (r: WaterfallPosition) => number) => sum(rows.map(f)), wf = paid.filter((d) => d.kind === 'waterfall');
  return { terms, asOf, rows, contributed: tot((r) => r.contributed), unreturned: tot((r) => r.unreturned), prefAccrued: tot((r) => r.prefAccrued), prefPaid: tot((r) => r.prefPaid), prefUnpaid: tot((r) => r.prefUnpaid), promoteReceived: tot((r) => r.promoteReceived),
    waterfallPref: sum(wf.map((d) => d.tierPref ?? 0)), catchUpTier: sum(wf.map((d) => d.tierCatchUp ?? 0)) };
}

export interface WaterfallLine { investorId: ID; amount: Cents; pref: Cents; capital: Cents; catchUp: Cents; promote: Cents; byOwnership: Cents }
export interface WaterfallAllocation { terms: WaterfallTerms; date: ISODate; total: Cents; tierPref: Cents; tierCapital: Cents; tierCatchUp: Cents; tierResidual: Cents; lines: WaterfallLine[]; positions: WaterfallPositions }
/**
 * Divide an amount on a date: (1) preferred return owed, in proportion to what each investor is owed; (2) capital not
 * yet returned, in proportion; (3) the catch-up, if any, until the sponsor has the promote share of all profit paid
 * so far; (4) the remainder, the promote to the sponsor and the rest by ownership. A read: it changes nothing.
 */
export function waterfallAllocation(s: State, entityId: ID, date: ISODate, total: Cents): WaterfallAllocation {
  if (!isDate(date)) fail('bad_date', `Invalid date "${date}"`);
  if (!Number.isSafeInteger(total) || total <= 0) fail('bad_amount', 'The distribution must be for more than zero');
  const positions = waterfallPositions(s, entityId, date), { terms, rows } = positions, own = rows.map((r) => r.commitment.ownershipBps);
  if (sum(own) !== 10000) fail('ownership_incomplete', `Recorded ownership in this entity adds up to ${sum(own) / 100}%, not 100%. The last tier is shared by ownership, so every owner has to be on record first.`);
  const sponsor = rows.findIndex((r) => r.investor.id === terms.sponsorInvestorId); if (sponsor < 0) fail('not_an_investor', 'The sponsor named in the waterfall terms is no longer on record in this entity');
  const lines = rows.map((r): WaterfallLine => ({ investorId: r.investor.id, amount: 0, pref: 0, capital: 0, catchUp: 0, promote: 0, byOwnership: 0 }));
  const give = (key: 'pref' | 'capital' | 'byOwnership', amount: Cents, weights: number[]) => prorate(amount, weights).forEach((x, i) => { lines[i][key] += x; });
  let left = total;
  const tierPref = Math.min(left, positions.prefUnpaid); give('pref', tierPref, rows.map((r) => r.prefUnpaid)); left -= tierPref;
  const tierCapital = Math.min(left, positions.unreturned); give('capital', tierCapital, rows.map((r) => r.unreturned)); left -= tierCapital;
  let tierCatchUp = 0;
  if (terms.catchUpBps > 0 && left > 0) {
    const target = Math.floor((terms.promoteBps * (positions.waterfallPref + tierPref)) / (terms.catchUpBps - terms.promoteBps));
    tierCatchUp = Math.min(left, Math.max(0, target - positions.catchUpTier));
    const [toSponsor, shared] = prorate(tierCatchUp, [terms.catchUpBps, 10000 - terms.catchUpBps]); lines[sponsor].catchUp = toSponsor; give('byOwnership', shared, own); left -= tierCatchUp;
  }
  const tierResidual = left;
  if (tierResidual > 0) { const [toSponsor, shared] = prorate(tierResidual, [terms.promoteBps, 10000 - terms.promoteBps]); lines[sponsor].promote = toSponsor; give('byOwnership', shared, own); }
  for (const l of lines) l.amount = l.pref + l.capital + l.catchUp + l.promote + l.byOwnership;
  return { terms, date, total, tierPref, tierCapital, tierCatchUp, tierResidual, lines: lines.filter((l) => l.amount > 0), positions };
}
/** A distribution divided under the waterfall still matches the records it was divided from. */
export function waterfallStale(s: State, d: Distribution): boolean {
  if (d.kind !== 'waterfall' || !waterfallTerms(s, d.entityId)) return d.kind === 'waterfall';
  const a = waterfallAllocation(s, d.entityId, d.date, d.total), key = (l: { investorId: ID; amount: Cents; pref?: Cents; capital?: Cents; catchUp?: Cents; promote?: Cents; byOwnership?: Cents }) => [l.investorId, l.amount, l.pref ?? 0, l.capital ?? 0, l.catchUp ?? 0, l.promote ?? 0, l.byOwnership ?? 0].join('|');
  return a.lines.map(key).sort().join(';') !== d.lines.map(key).sort().join(';');
}
export const describeTerms = (s: State, t: WaterfallTerms): string => `${t.prefRateBps / 100}% preferred return (simple, from ${t.startDate}); return of capital; ${t.catchUpBps ? `${t.catchUpBps / 100}% catch-up to the sponsor; ` : ''}then ${t.promoteBps / 100}% to ${s.investors.find((i) => i.id === t.sponsorInvestorId)?.name ?? 'the sponsor'} and ${(10000 - t.promoteBps) / 100}% by ownership`;
