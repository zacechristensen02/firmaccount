// Recurring journal entries. A template only describes an entry; each occurrence is listed for review and posts when a
// person posts it. Nothing here runs on a timer.
import { account, assertAccess, assertRole, audit, fail, must, nextId, today } from './core';
import { isPeriod, nextPeriod, periodEnd } from './interest';
import { periodOf, postAutoReversal, postEntry } from './ledger';
import { fmt, type Cents } from './money';
import type { ID, ISODate, JournalEntry, RecurringTemplate, State, TemplateLine, User } from './types';

const STEP = { monthly: 1, quarterly: 3, annual: 12 } as const;
const key = (t: RecurringTemplate, period: string) => `recurring:${t.id}:${period}`;
export const occurrenceDate = (t: RecurringTemplate, period: string): ISODate => { const last = periodEnd(period); return t.dayOfMonth >= Number(last.slice(8)) ? last : `${period}-${String(t.dayOfMonth).padStart(2, '0')}`; };
const isOccurrence = (t: RecurringTemplate, period: string) => { if (period < t.startPeriod || (t.endPeriod && period > t.endPeriod)) return false;
  const [ay, am] = t.startPeriod.split('-').map(Number), [by, bm] = period.split('-').map(Number); return ((by - ay) * 12 + (bm - am)) % STEP[t.frequency] === 0; };

function checkLines(s: State, entityId: ID, lines: TemplateLine[]): Cents {
  if (!Array.isArray(lines) || lines.length < 2) fail('too_few_lines', 'A recurring entry needs at least two lines');
  let dr = 0, cr = 0;
  for (const l of lines) {
    const a = account(s, entityId, l.accountNumber); if (!a.active) fail('inactive_account', `Account ${a.number} is inactive`);
    if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit) || l.debit < 0 || l.credit < 0 || (l.debit === 0) === (l.credit === 0)) fail('one_sided', 'Each line needs exactly one of debit or credit, in whole cents');
    dr += l.debit; cr += l.credit;
  }
  if (dr !== cr) fail('unbalanced', `Template does not balance: debits ${fmt(dr)} vs credits ${fmt(cr)}`);
  return dr;
}
export interface TemplateInput { entityId: ID; name: string; memo: string; frequency: RecurringTemplate['frequency']; dayOfMonth: number; startPeriod: string; endPeriod?: string; autoReverse: boolean; lines: TemplateLine[] }
export function createTemplate(s: State, actor: User, input: TemplateInput): RecurringTemplate {
  assertAccess(actor, input.entityId); assertRole(actor, 'set up recurring entries', 'accounting', 'controller');
  if (!input.name.trim() || !input.memo.trim()) fail('bad_input', 'A recurring entry needs a name and a memo');
  if (!(input.frequency in STEP)) fail('bad_input', 'Frequency is monthly, quarterly or annual');
  if (!Number.isSafeInteger(input.dayOfMonth) || input.dayOfMonth < 1 || input.dayOfMonth > 31) fail('bad_input', 'Day of month must be 1 to 31');
  if (!isPeriod(input.startPeriod) || (input.endPeriod && (!isPeriod(input.endPeriod) || input.endPeriod < input.startPeriod))) fail('bad_period', 'Start and end must be months (YYYY-MM), with the end on or after the start');
  const lines = input.lines.map((l) => ({ accountNumber: String(l.accountNumber), debit: l.debit ?? 0, credit: l.credit ?? 0, memo: l.memo || undefined, projectId: l.projectId, costCodeId: l.costCodeId, propertyId: l.propertyId }));
  const amount = checkLines(s, input.entityId, lines);
  const t: RecurringTemplate = { id: nextId(s, 'REC'), entityId: input.entityId, name: input.name.trim(), memo: input.memo.trim(), frequency: input.frequency, dayOfMonth: input.dayOfMonth, startPeriod: input.startPeriod, endPeriod: input.endPeriod || undefined,
    autoReverse: !!input.autoReverse, active: true, lines, skipped: [], createdBy: actor.id, createdAt: new Date().toISOString() };
  s.recurringTemplates.push(t);
  audit(s, actor.id, 'recurring.create', `${t.name}: ${fmt(amount)} ${t.frequency} from ${t.startPeriod}${t.autoReverse ? ', auto-reversing' : ''}`, { entityId: t.entityId, ref: t.id });
  return t;
}
export function setTemplateActive(s: State, actor: User, input: { templateId: ID; active: boolean }): RecurringTemplate {
  const t = must(s.recurringTemplates.find((x) => x.id === input.templateId), 'Recurring entry');
  assertAccess(actor, t.entityId); assertRole(actor, 'change recurring entries', 'accounting', 'controller');
  t.active = input.active; audit(s, actor.id, 'recurring.setActive', `${t.name} ${t.active ? 'resumed' : 'paused'}`, { entityId: t.entityId, ref: t.id });
  return t;
}
export interface Occurrence { template: RecurringTemplate; period: string; date: ISODate; amount: Cents; /** false while the date is still in the future */ ready: boolean }
/** Occurrences of active templates, up to the current month, that have been neither posted nor skipped. Oldest first. */
export function dueOccurrences(s: State, entityIds: ID[]): Occurrence[] {
  const out: Occurrence[] = [], now = periodOf(today());
  for (const t of s.recurringTemplates) {
    if (!t.active || !entityIds.includes(t.entityId)) continue;
    let n = 0;
    for (let p = t.startPeriod; p <= now && (!t.endPeriod || p <= t.endPeriod) && n < 36; p = nextPeriod(p, STEP[t.frequency])) {
      if (s.idempotency[key(t, p)] || t.skipped.includes(p)) continue;
      const date = occurrenceDate(t, p); out.push({ template: t, period: p, date, amount: t.lines.reduce((a, l) => a + l.debit, 0), ready: date <= today() }); n++;
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
export const postedOccurrences = (s: State, t: RecurringTemplate): JournalEntry[] => s.journal.filter((j) => j.source.type === 'recurring' && j.source.id === t.id);
function occurrence(s: State, actor: User, templateId: ID, period: string): RecurringTemplate {
  const t = must(s.recurringTemplates.find((x) => x.id === templateId), 'Recurring entry');
  assertAccess(actor, t.entityId); assertRole(actor, 'post recurring entries', 'accounting', 'controller');
  if (!isPeriod(period) || !isOccurrence(t, period)) fail('not_an_occurrence', `${t.name} does not fall in ${period}`);
  if (s.idempotency[key(t, period)]) fail('already_posted', `${t.name} for ${period} is already posted (${s.idempotency[key(t, period)]})`);
  if (t.skipped.includes(period)) fail('skipped', `${t.name} for ${period} was skipped`);
  return t;
}
/** Posts one occurrence. `lines` lets the reviewer change the amounts for this occurrence only; the template is unchanged. */
export function postRecurring(s: State, actor: User, input: { templateId: ID; period: string; lines?: TemplateLine[] }): JournalEntry {
  const t = occurrence(s, actor, input.templateId, input.period);
  if (!t.active) fail('paused', `${t.name} is paused`);
  const date = occurrenceDate(t, input.period);
  if (date > today()) fail('not_due', `${t.name} for ${input.period} is dated ${date}; it can be posted from that day`);
  const lines = input.lines ?? t.lines; checkLines(s, t.entityId, lines);
  const je = postEntry(s, actor, { entityId: t.entityId, date, memo: `${t.memo} — ${input.period}`, kind: 'adjusting', source: { type: 'recurring', id: t.id }, idempotencyKey: key(t, input.period),
    lines: lines.map((l) => ({ accountNumber: l.accountNumber, debit: l.debit || undefined, credit: l.credit || undefined, memo: l.memo, projectId: l.projectId, costCodeId: l.costCodeId, propertyId: l.propertyId })) });
  if (t.autoReverse) postAutoReversal(s, actor, je);
  return je;
}
export function skipRecurring(s: State, actor: User, input: { templateId: ID; period: string; reason: string }): RecurringTemplate {
  const t = occurrence(s, actor, input.templateId, input.period);
  if (!input.reason.trim()) fail('reason_required', 'Say why this occurrence is not being posted');
  t.skipped = [...t.skipped, input.period];
  audit(s, actor.id, 'recurring.skip', `${t.name} ${input.period} not posted: ${input.reason.trim()}`, { entityId: t.entityId, ref: t.id });
  return t;
}
