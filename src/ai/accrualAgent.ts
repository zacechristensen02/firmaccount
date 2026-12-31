// Suggests the value of work in place for a month-end accrual worksheet, line by line, from facts already in the system.
// A pure read: it returns suggestions with their reasons and has no way to save, submit or post anything. A person
// reviews each figure on the worksheet and saves it. These are fixed rules, not a language model.
import { billedThrough, inApproval, scheduledValue } from '../domain/accruals';
import { receivedOnPo } from '../domain/purchaseOrders';
import { spreadView, thisPeriod } from '../domain/cashForecast';
import { periodEnd } from '../domain/interest';
import { fmt, type Cents } from '../domain/money';
import type { ID, State } from '../domain/types';

export interface AccrualSuggestion { contractId: ID; costCodeId: ID; /** suggested value of work in place at month-end */ earned: Cents; pctBps: number; /** earned − billed */ accrual: Cents; reasons: string[] }
export interface AccrualSuggestions { lines: AccrualSuggestion[]; notes: string[] }
export function suggestAccruals(s: State, projectId: ID, period: string, now = thisPeriod()): AccrualSuggestions {
  const end = periodEnd(period), out: AccrualSuggestion[] = [], notes: string[] = [];
  const contracts = s.contracts.filter((c) => c.projectId === projectId && c.status !== 'draft');
  const prior = s.accrualWorksheets.filter((w) => w.projectId === projectId && w.status === 'posted' && w.period < period).sort((a, b) => b.period.localeCompare(a.period))[0];
  for (const c of contracts) for (const ccId of [...new Set(c.lines.map((l) => l.costCodeId))]) {
    const scheduled = scheduledValue(s, c.id, ccId), billed = billedThrough(s, c.id, ccId, end), code = s.costCodes.find((x) => x.id === ccId);
    if (scheduled <= 0 || !code) continue;
    const reasons: string[] = []; let earned = billed;
    const pending = inApproval(s, c.id, ccId, end);
    if (pending > 0 && c.type !== 'po') { earned = Math.max(earned, billed + pending); reasons.push(`${fmt(pending)} of invoices dated on or before ${end} are entered but not yet approved`); }
    // On a purchase order the receipt is the evidence of work in place; an invoice for more than was received is not.
    const received = c.type === 'po' ? receivedOnPo(s, c.id, ccId) : 0;
    if (received > earned) { earned = received; reasons.push(`${fmt(received)} has been received on purchase order ${c.number}`); }
    const last = prior?.lines.find((l) => l.contractId === c.id && l.costCodeId === ccId);
    if (last && last.earned > earned) { earned = last.earned; reasons.push(`the ${prior!.period} accrual had ${fmt(last.earned)} of work in place, and work in place does not go down`); }
    // A spread someone saved for this cost code says how much cost they expect in the month. Used only when one contract carries the cost code.
    const sv = period >= now ? spreadView(s, projectId, ccId, now) : undefined, alone = contracts.filter((x) => x.lines.some((l) => l.costCodeId === ccId)).length === 1;
    const planned = sv && sv.saved && !sv.stale && alone ? sv.months.get(period) ?? 0 : 0;
    if (planned > 0 && billed + planned > earned) { earned = billed + planned; reasons.push(`the saved monthly forecast expects ${fmt(planned)} of cost on ${code.code} in ${period}`); }
    if (earned > scheduled) { notes.push(`${code.code} ${code.name}: the signals point to ${fmt(earned)}, more than the contract line of ${fmt(scheduled)}. Capped at the contract line; a change order may be needed.`); earned = scheduled; }
    if (earned <= billed || reasons.length === 0) continue;
    out.push({ contractId: c.id, costCodeId: ccId, earned, pctBps: Math.round((earned / scheduled) * 10000), accrual: earned - billed, reasons });
  }
  if (out.length === 0) notes.push('Nothing in the system points to unbilled work this month: no invoices in approval, no saved monthly forecast covering the month, and no earlier accrual.');
  return { lines: out, notes };
}
