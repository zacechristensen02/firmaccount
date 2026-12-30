// AI Construction Draw Agent — rules engine, same contract as the other agents: it reads state and returns
// recommendations with reasons. It has no access to commands, so it cannot create, submit, approve or fund a draw;
// a person applies its suggestion to the draw form and every later step is a role-restricted human action.
import { openBalance } from '../domain/ap';
import { daysBetween } from '../domain/core';
import { drawPackage, eligibility, loanPosition } from '../domain/draws';
import { fmt, type Cents } from '../domain/money';
import { contractSummary } from '../domain/projects';
import type { ID, ISODate, State } from '../domain/types';
import { billWaiverCheck } from '../domain/waivers';

export interface DrawSuggestion {
  projectId: ID; engine: 'rules-v1'; asOf: ISODate;
  include: { billId: ID; invoiceNumber: string; vendor: string; amount: Cents; why: string }[];
  exclude: { billId: ID; invoiceNumber: string; vendor: string; amount: Cents; why: string }[];
  total: Cents; suggestedLoanAmount: Cents; notes: string[]; confidence: number;
}
/** Which invoices belong in the next draw, and why the others do not. */
export function suggestDraw(s: State, projectId: ID, asOf: ISODate, forDrawId?: ID): DrawSuggestion {
  const vendor = (id: ID) => s.vendors.find((v) => v.id === id)?.name ?? '';
  const include: DrawSuggestion['include'] = [], exclude: DrawSuggestion['exclude'] = [], notes: string[] = [];
  for (const e of eligibility(s, projectId, forDrawId)) {
    const row = { billId: e.bill.id, invoiceNumber: e.bill.invoiceNumber, vendor: vendor(e.bill.vendorId), amount: e.amount };
    if (!e.eligible) { if (!/Already in draw #\d+ \(funded\)/.test(e.reason)) exclude.push({ ...row, why: e.reason }); continue; }
    if (e.bill.invoiceDate > asOf) { exclude.push({ ...row, why: `Dated ${e.bill.invoiceDate}, after the draw date` }); continue; }
    const w = billWaiverCheck(s, e.bill), paid = openBalance(e.bill) === 0;
    include.push({ ...row, why: [e.bill.kind === 'retainage_release' ? 'Approved retainage release on this project' : 'Approved and coded to this project', 'not in any other draw',
      paid ? 'already paid, so this reimburses equity' : 'unpaid — funding lets it be paid', w.required ? (w.satisfied ? 'lien waiver received' : 'LIEN WAIVER MISSING') : ''].filter(Boolean).join('; ') });
  }
  const project = s.projects.find((p) => p.id === projectId), total = include.reduce((a, i) => a + i.amount, 0);
  let suggestedLoanAmount = 0;
  if (project?.loanId && s.loans.some((l) => l.id === project.loanId)) {
    const pos = loanPosition(s, project.loanId, forDrawId);
    suggestedLoanAmount = Math.max(0, Math.min(total, pos.available));
    if (total > pos.available) notes.push(`The eligible invoices total ${fmt(total)} but only ${fmt(pos.available)} of the loan is available; ${fmt(total - suggestedLoanAmount)} would need equity.`);
  } else notes.push('This project has no construction loan on record, so a draw cannot be created.');
  const missing = include.filter((i) => i.why.includes('LIEN WAIVER MISSING'));
  if (missing.length) notes.push(`${missing.length} suggested invoice${missing.length > 1 ? 's lack' : ' lacks'} a lien waiver. They are still suggested — the submitter must acknowledge the gap or obtain the waiver first.`);
  if (!include.length) notes.push('Nothing is eligible right now.');
  // Confidence is lower when the suggestion depends on things a person should look at.
  const confidence = !include.length ? 0 : Math.max(0.4, 0.95 - 0.1 * missing.length - (total > suggestedLoanAmount ? 0.1 : 0));
  return { projectId, engine: 'rules-v1', asOf, include, exclude, total, suggestedLoanAmount, notes, confidence };
}

export interface DrawFinding { severity: 'high' | 'medium' | 'info'; kind: string; text: string; ref?: { page: string; params: Record<string, unknown> } }
export interface DrawReview { drawId: ID; engine: 'rules-v1'; findings: DrawFinding[]; missingWaivers: string[]; checked: string[] }
/** Compares a draw with the project's own records and lists what does not line up. Reports only; changes nothing. */
export function reviewDraw(s: State, drawId: ID, asOf: ISODate): DrawReview {
  const p = drawPackage(s, drawId), d = p.draw, out: DrawFinding[] = [];
  const add = (severity: DrawFinding['severity'], kind: string, text: string, ref?: DrawFinding['ref']) => out.push({ severity, kind, text, ref });
  if (d.status === 'void') return { drawId, engine: 'rules-v1', findings: [], missingWaivers: [], checked: [] };
  const open = d.status !== 'funded';
  for (const g of p.waiverGaps) add('high', 'Lien waiver', g, { page: 'retainage', params: { tab: 'waivers' } });
  if (open && d.loanAmount > p.loan.available) add('high', 'Loan availability', `Requests ${fmt(d.loanAmount)} from a loan with ${fmt(p.loan.available)} available.`);
  for (const i of p.invoices) {
    const b = i.bill, now = b.total - b.retainageHeld;
    if (open && now !== i.net) add('high', 'Amount changed', `${b.invoiceNumber} is in the draw at ${fmt(i.net)} but its net payable is now ${fmt(now)}.`, { page: 'ap-inbox', params: { bill: b.id } });
    if (b.invoiceDate > d.date) add('medium', 'Dating', `${b.invoiceNumber} is dated ${b.invoiceDate}, after the draw date ${d.date}.`, { page: 'ap-inbox', params: { bill: b.id } });
    const v = s.vendors.find((x) => x.id === b.vendorId);
    if (v?.coiExpires && v.coiExpires < d.date) add('medium', 'Insurance', `${v.name}'s insurance certificate expired ${v.coiExpires}.`);
    if (v && !v.w9OnFile) add('medium', 'W-9', `${v.name} has no W-9 on file.`);
    for (const f of b.flags.filter((x) => /duplicate|Overbilling/i.test(x))) add('medium', 'Invoice flag', `${b.invoiceNumber}: ${f}`, { page: 'ap-inbox', params: { bill: b.id } });
  }
  for (const r of p.rows) if (r.current > 0 && r.toDate > r.budget) add('high', 'Over budget', `${r.costCode.code} ${r.costCode.name}: drawn to date ${fmt(r.toDate)} exceeds the revised budget of ${fmt(r.budget)} by ${fmt(r.toDate - r.budget)}.`, { page: 'budgets', params: { project: d.projectId, code: r.costCode.id } });
  for (const r of p.sov) if (r.current > 0 && r.toDate > r.scheduled) add('high', 'Overbilled', `${r.contractNumber} ${r.costCode.code} ${r.costCode.name}: ${fmt(r.toDate)} drawn against a scheduled value of ${fmt(r.scheduled)}.`, { page: 'contracts', params: {} });
  const touched = new Set(p.invoices.flatMap((i) => i.bill.lines.map((l) => l.contractId)).filter(Boolean) as ID[]);
  for (const cid of touched) {
    const cs = contractSummary(s, cid);
    if (cs.pendingCOs !== 0) add('medium', 'Change orders', `${cs.contract.number} has ${fmt(cs.pendingCOs)} of pending change orders that are not in the contract value yet.`, { page: 'contracts', params: { contract: cid } });
    if (cs.overbilled) add('high', 'Overbilled', `${cs.contract.number} is billed ${fmt(cs.billed)} against a revised value of ${fmt(cs.revised)}.`, { page: 'contracts', params: { contract: cid } });
  }
  if (open && p.equityRemaining > 0 && p.equityAmount === 0) add('info', 'Equity', `The budget needs ${fmt(p.equityRemaining)} more equity and this draw asks the loan for 100%. Many lenders require equity in first.`);
  // Money drawn earlier that has not reached the vendor.
  for (const prev of s.draws.filter((x) => x.projectId === d.projectId && x.status === 'funded' && x.number < d.number)) for (const it of prev.items) {
    const b = s.bills.find((x) => x.id === it.billId);
    if (b && openBalance(b) > 0 && daysBetween(prev.fundedDate ?? prev.date, asOf) > 10) add('medium', 'Prior draw unpaid', `${b.invoiceNumber} was funded in draw #${prev.number} on ${prev.fundedDate} and still has ${fmt(openBalance(b))} unpaid.`, { page: 'ap-inbox', params: { bill: b.id } });
  }
  const rank = { high: 0, medium: 1, info: 2 };
  return { drawId, engine: 'rules-v1', findings: out.sort((a, b) => rank[a.severity] - rank[b.severity]), missingWaivers: p.waiverGaps,
    checked: ['Lien waivers for every contractor pay application', 'Loan availability', 'Invoice amounts against the draw', 'Invoice dates', 'Vendor insurance and W-9', 'Drawn to date against budget by cost code', 'Drawn to date against each schedule of values', 'Pending change orders and overbilling on the contracts involved', 'Equity position', 'Earlier draws paid through to vendors'] };
}
