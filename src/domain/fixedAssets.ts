// Placing a project in service, the fixed asset register, monthly straight-line depreciation and disposals.
// Book depreciation only: tax depreciation and cost segregation are out of scope. General accounting practice,
// not reviewed by a CPA.
import { assertAccess, assertRole, audit, fail, must, nextId } from './core';
import { isPeriod, monthsBetween, nextPeriod, periodEnd, periodEnded } from './interest';
import { balances, isPeriodClosed, periodOf, postEntry, type LineInput } from './ledger';
import { fmt, type Cents } from './money';
import { projectCipBalance } from './projects';
import type { AssetCategory, DepreciationRun, FixedAsset, ID, ISODate, ServiceTransfer, State, TransferComponent, User } from './types';

export const ASSET_CATEGORIES: Record<AssetCategory, string> = { land: 'Land', structure: 'Building structure', roof: 'Roof', systems: 'Building systems', site: 'Site improvements', tenant_improvements: 'Tenant improvements', other: 'Other' };
const MAX_LIFE = 1200;
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

// ---------------------------------------------------------------- Placing a project in service
function checkComponents(components: TransferComponent[]): void {
  if (!components.length) fail('no_components', 'List at least one component');
  for (const c of components) {
    if (!c.name?.trim()) fail('bad_component', 'Every component needs a name');
    if (!(c.category in ASSET_CATEGORIES)) fail('bad_component', `Unknown component type "${c.category}"`);
    if (!Number.isSafeInteger(c.amount) || c.amount <= 0) fail('bad_component', `${c.name}: amount must be more than zero`);
    if (c.category === 'land') { if (c.usefulLifeMonths !== 0) fail('land_not_depreciated', 'Land is never depreciated; its useful life must be left empty'); }
    else if (!Number.isSafeInteger(c.usefulLifeMonths) || c.usefulLifeMonths < 1 || c.usefulLifeMonths > MAX_LIFE) fail('bad_life', `${c.name}: useful life must be between 1 month and 100 years`);
  }
}
const lastCipDate = (s: State, projectId: ID): ISODate => {
  const cip = new Set(s.accounts.filter((a) => a.role === 'cip').map((a) => a.id)); let d = '';
  for (const je of s.journal) if (je.date > d && je.lines.some((l) => l.projectId === projectId && cip.has(l.accountId))) d = je.date;
  return d;
};
export interface TransferInput { projectId: ID; date: ISODate; disposition: 'operating' | 'held_for_sale'; components: TransferComponent[]; note: string }
/** Proposes moving everything in a project's Construction in Progress into Land and building components (or into inventory). */
export function proposeTransfer(s: State, actor: User, input: TransferInput): ServiceTransfer {
  const project = must(s.projects.find((p) => p.id === input.projectId), 'Project');
  assertAccess(actor, project.entityId); assertRole(actor, 'propose placing a project in service', 'pm', 'accounting', 'controller');
  if (!isDate(input.date)) fail('bad_date', `Invalid date "${input.date}"`);
  if (input.disposition !== 'operating' && input.disposition !== 'held_for_sale') fail('bad_input', 'Choose operating property or held for sale');
  if (s.serviceTransfers.some((t) => t.projectId === project.id && t.status === 'pending')) fail('already_pending', `${project.name} already has a transfer waiting for approval`);
  const cip = projectCipBalance(s, project.id);
  if (cip <= 0) fail('nothing_to_transfer', `${project.name} has nothing in Construction in Progress`);
  const last = lastCipDate(s, project.id);
  if (input.date < last) fail('date_before_costs', `The date cannot be earlier than the project's latest cost (${last})`);
  const components = input.disposition === 'held_for_sale' ? [] : input.components.map((c) => ({ name: String(c.name ?? '').trim(), category: c.category, amount: c.amount, usefulLifeMonths: c.usefulLifeMonths }));
  if (input.disposition === 'operating') {
    checkComponents(components);
    const sum = components.reduce((a, c) => a + c.amount, 0);
    if (sum !== cip) fail('not_equal_cip', `Components total ${fmt(sum)} but Construction in Progress is ${fmt(cip)}. They must be equal (difference ${fmt(sum - cip)}).`);
  }
  const t: ServiceTransfer = { id: nextId(s, 'PIS'), projectId: project.id, entityId: project.entityId, date: input.date, disposition: input.disposition, status: 'pending', components, total: cip, note: input.note.trim(), proposedBy: actor.id };
  s.serviceTransfers.push(t);
  audit(s, actor.id, 'transfer.propose', `${project.name}: ${fmt(cip)} out of Construction in Progress on ${input.date} (${input.disposition === 'operating' ? `${components.length} components` : 'to inventory held for sale'})`, { entityId: t.entityId, ref: t.id });
  return t;
}
/** Controller approval posts the transfer and, for an operating property, creates one register asset per component. */
export function approveTransfer(s: State, actor: User, input: { transferId: ID }): ServiceTransfer {
  const t = must(s.serviceTransfers.find((x) => x.id === input.transferId), 'Transfer'), project = must(s.projects.find((p) => p.id === t.projectId), 'Project');
  assertAccess(actor, t.entityId); assertRole(actor, 'approve placing a project in service', 'controller');
  if (t.status !== 'pending') fail('bad_status', `This transfer is already ${t.status}`);
  if (t.proposedBy === actor.id) fail('self_approval', 'The person who proposed a transfer cannot approve it');
  const cip = projectCipBalance(s, project.id);
  if (cip !== t.total) fail('cip_changed', `Construction in Progress is now ${fmt(cip)}, not the ${fmt(t.total)} this transfer was built on. Reject it and propose again.`);
  const tag = { projectId: project.id }, lines: LineInput[] = [];
  if (t.disposition === 'held_for_sale') lines.push({ accountNumber: '1450', debit: t.total, memo: `${project.name} — held for sale`, ...tag });
  else {
    const land = t.components.filter((c) => c.category === 'land').reduce((a, c) => a + c.amount, 0);
    if (land) lines.push({ accountNumber: '1500', debit: land, memo: 'Land', ...tag });
    if (t.total - land) lines.push({ accountNumber: '1600', debit: t.total - land, memo: `Building and improvements (${t.components.filter((c) => c.category !== 'land').length} components)`, ...tag });
  }
  lines.push({ accountNumber: '1510', credit: t.total, memo: 'Transferred out of Construction in Progress', ...tag }); // no cost code: the project's cost history by code is left intact
  const je = postEntry(s, actor, { entityId: t.entityId, date: t.date, memo: `${project.name} ${t.disposition === 'operating' ? 'placed in service' : 'transferred to inventory'}`, source: { type: 'placed_in_service', id: t.id }, idempotencyKey: `pis:${t.id}`, lines });
  if (t.disposition === 'operating') for (const c of t.components)
    s.fixedAssets.push({ id: nextId(s, 'FA'), entityId: t.entityId, projectId: project.id, transferId: t.id, name: `${project.name} — ${c.name}`, category: c.category, accountNumber: c.category === 'land' ? '1500' : '1600',
      cost: c.amount, inServiceDate: t.date, usefulLifeMonths: c.usefulLifeMonths, openingAccumulated: 0, openingAsOf: '', status: 'active' });
  t.status = 'approved'; t.decidedBy = actor.id; t.decidedAt = new Date().toISOString(); t.jeId = je.id;
  if (!project.placedInServiceDate) { project.placedInServiceDate = t.date; project.disposition = t.disposition; }
  audit(s, actor.id, 'transfer.approve', `${project.name}: ${fmt(t.total)} transferred (${je.id})`, { entityId: t.entityId, ref: t.id });
  return t;
}
export function rejectTransfer(s: State, actor: User, input: { transferId: ID; reason: string }): ServiceTransfer {
  const t = must(s.serviceTransfers.find((x) => x.id === input.transferId), 'Transfer');
  assertAccess(actor, t.entityId); assertRole(actor, 'reject a transfer', 'controller', 'executive');
  if (t.status !== 'pending') fail('bad_status', `This transfer is already ${t.status}`);
  if (!input.reason.trim()) fail('reason_required', 'A reason is required');
  if (t.proposedBy === actor.id) fail('self_approval', 'The person who proposed a transfer cannot decide it');
  t.status = 'rejected'; t.decidedBy = actor.id; t.decidedAt = new Date().toISOString(); t.note = `${t.note ? t.note + ' — ' : ''}Rejected: ${input.reason.trim()}`;
  audit(s, actor.id, 'transfer.reject', input.reason, { entityId: t.entityId, ref: t.id });
  return t;
}
/** Total moved out of Construction in Progress for a project by approved transfers. */
export const transferredOut = (s: State, projectId: ID): Cents => s.serviceTransfers.filter((t) => t.projectId === projectId && t.status === 'approved').reduce((a, t) => a + t.total, 0);

// ---------------------------------------------------------------- Register
/** Depreciation the straight-line schedule calls for through the end of `period` (YYYY-MM). The first month is the month placed in service. */
export function scheduledAccumulated(a: FixedAsset, period: string): Cents {
  if (!a.usefulLifeMonths) return 0;
  const first = a.inServiceDate.slice(0, 7);
  if (a.openingAsOf) {   // carried in with depreciation already taken: the rest is spread evenly over the life that remains
    const remaining = a.usefulLifeMonths - (monthsBetween(first, a.openingAsOf) + 1), k = monthsBetween(a.openingAsOf, period);
    if (k <= 0) return a.openingAccumulated;
    if (remaining <= 0 || k >= remaining) return a.cost;
    return a.openingAccumulated + Math.floor(((a.cost - a.openingAccumulated) * k) / remaining);
  }
  const n = monthsBetween(first, period) + 1;
  return n <= 0 ? 0 : n >= a.usefulLifeMonths ? a.cost : Math.floor((a.cost * n) / a.usefulLifeMonths);
}
/** Depreciation actually in the ledger for an asset: what it came in with plus every posted run. */
export const postedAccumulated = (s: State, assetId: ID): Cents =>
  must(s.fixedAssets.find((a) => a.id === assetId), 'Asset').openingAccumulated + s.depreciationRuns.reduce((x, r) => x + r.lines.filter((l) => l.assetId === assetId).reduce((y, l) => y + l.amount, 0), 0);
export interface RegisterRow { asset: FixedAsset; accumulated: Cents; netBookValue: Cents; monthly: Cents; fullyDepreciated: boolean }
export function assetRegister(s: State, entityIds: ID[]): RegisterRow[] {
  return s.fixedAssets.filter((a) => entityIds.includes(a.entityId)).map((asset) => {
    const accumulated = postedAccumulated(s, asset.id), done = !asset.usefulLifeMonths || accumulated >= asset.cost;
    const last = s.depreciationRuns.filter((r) => r.entityId === asset.entityId).map((r) => r.period).sort().pop() ?? (asset.openingAsOf || '');
    const next = last && last >= asset.inServiceDate.slice(0, 7) ? nextPeriod(last) : asset.inServiceDate.slice(0, 7);
    return { asset, accumulated, netBookValue: asset.status === 'disposed' ? 0 : asset.cost - accumulated, monthly: done || asset.status === 'disposed' ? 0 : scheduledAccumulated(asset, next) - scheduledAccumulated(asset, nextPeriod(next, -1)), fullyDepreciated: done && !!asset.usefulLifeMonths };
  });
}
export interface RegisterInput { entityId: ID; name: string; category: AssetCategory; cost: Cents; inServiceDate: ISODate; usefulLifeMonths: number; openingAccumulated: Cents; openingAsOf: string; propertyId?: ID }
const ledgerBal = (s: State, entityId: ID, number: string): Cents => balances(s, [entityId]).find((r) => r.number === number)?.gross ?? 0;
/**
 * Lists an asset that is already in the ledger (for example a building owned before this system was used).
 * Posts nothing. Refused if it would make the register larger than the ledger balance it describes.
 */
export function registerAsset(s: State, actor: User, input: RegisterInput): FixedAsset {
  assertAccess(actor, input.entityId); assertRole(actor, 'add assets to the register', 'controller');
  checkComponents([{ name: input.name, category: input.category, amount: input.cost, usefulLifeMonths: input.usefulLifeMonths }]);
  if (!isDate(input.inServiceDate)) fail('bad_date', `Invalid date "${input.inServiceDate}"`);
  const land = input.category === 'land';
  if (!Number.isSafeInteger(input.openingAccumulated) || input.openingAccumulated < 0 || input.openingAccumulated > input.cost) fail('bad_opening', 'Depreciation already taken must be between zero and cost');
  if (land && input.openingAccumulated) fail('land_not_depreciated', 'Land is never depreciated');
  if (input.openingAccumulated && (!isPeriod(input.openingAsOf) || input.openingAsOf < input.inServiceDate.slice(0, 7))) fail('bad_opening', 'Say which month the depreciation already taken runs through (on or after the in-service month)');
  if (input.propertyId && must(s.properties.find((p) => p.id === input.propertyId), 'Property').entityId !== input.entityId) fail('entity_mismatch', 'The property belongs to a different entity');
  const number = land ? '1500' : '1600', mine = s.fixedAssets.filter((a) => a.entityId === input.entityId && a.status === 'active');
  const cost = mine.filter((a) => a.accountNumber === number).reduce((x, a) => x + a.cost, 0) + input.cost, ledgerCost = ledgerBal(s, input.entityId, number);
  if (cost > ledgerCost) fail('exceeds_ledger', `The register would hold ${fmt(cost)} in account ${number}, more than its ledger balance of ${fmt(ledgerCost)}`);
  const acc = mine.reduce((x, a) => x + postedAccumulated(s, a.id), 0) + input.openingAccumulated, ledgerAcc = -ledgerBal(s, input.entityId, '1690');
  if (acc > ledgerAcc) fail('exceeds_ledger', `The register would hold ${fmt(acc)} of accumulated depreciation, more than the ledger balance of ${fmt(ledgerAcc)}`);
  const a: FixedAsset = { id: nextId(s, 'FA'), entityId: input.entityId, propertyId: input.propertyId, name: input.name.trim(), category: input.category, accountNumber: number, cost: input.cost, inServiceDate: input.inServiceDate,
    usefulLifeMonths: input.usefulLifeMonths, openingAccumulated: input.openingAccumulated, openingAsOf: input.openingAccumulated ? input.openingAsOf : '', status: 'active' };
  s.fixedAssets.push(a);
  audit(s, actor.id, 'asset.register', `${a.name}: cost ${fmt(a.cost)}, ${a.usefulLifeMonths ? `${a.usefulLifeMonths} months` : 'not depreciated'}${a.openingAccumulated ? `, ${fmt(a.openingAccumulated)} already depreciated through ${a.openingAsOf}` : ''}`, { entityId: a.entityId, ref: a.id });
  return a;
}

// ---------------------------------------------------------------- Monthly depreciation run
export interface DepreciationPreview {
  entityId: ID; period: string; rows: { asset: FixedAsset; before: Cents; amount: Cents; after: Cents; /** months this amount covers; more than 1 means earlier months were skipped and are caught up here */ months: number }[];
  total: Cents; posted?: DepreciationRun; blocker?: string;
}
export function depreciationPreview(s: State, entityId: ID, period: string): DepreciationPreview {
  if (!isPeriod(period)) fail('bad_period', `"${period}" is not a month (YYYY-MM)`);
  const posted = s.depreciationRuns.find((r) => r.entityId === entityId && r.period === period);
  const runs = s.depreciationRuns.filter((r) => r.entityId === entityId).map((r) => r.period).sort(), lastRun = runs[runs.length - 1];
  const rows = posted ? posted.lines.map((l) => { const asset = must(s.fixedAssets.find((a) => a.id === l.assetId), 'Asset'); return { asset, before: 0, amount: l.amount, after: 0, months: 1 }; })
    : s.fixedAssets.filter((a) => a.entityId === entityId && a.status === 'active' && a.usefulLifeMonths > 0 && a.inServiceDate.slice(0, 7) <= period).map((asset) => {
      const before = postedAccumulated(s, asset.id), amount = Math.max(0, scheduledAccumulated(asset, period) - before);
      const from = [lastRun, asset.openingAsOf, nextPeriod(asset.inServiceDate.slice(0, 7), -1)].filter(Boolean).sort().pop()!;
      return { asset, before, amount, after: before + amount, months: Math.max(1, monthsBetween(from, period)) };
    }).filter((r) => r.amount > 0);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  const blocker = posted ? `Already posted (${posted.jeId})` : !periodEnded(period) ? `${period} has not ended; it can be posted from ${nextPeriod(period)}-01`
    : lastRun && lastRun > period ? `${lastRun} is already posted; an earlier month cannot be added after it`
    : isPeriodClosed(s, entityId, periodEnd(period)) ? `${period} is closed for this entity` : total <= 0 ? 'Nothing to depreciate this month' : undefined;
  return { entityId, period, rows, total, posted, blocker };
}
/** Posts one entry for the entity: Dr Depreciation Expense per asset, Cr Accumulated Depreciation. A month can be posted once. */
export function postDepreciation(s: State, actor: User, input: { entityId: ID; period: string; expectedTotal: Cents }): DepreciationRun {
  assertAccess(actor, input.entityId); assertRole(actor, 'post depreciation', 'accounting', 'controller');
  const p = depreciationPreview(s, input.entityId, input.period);
  if (p.blocker) fail(p.posted ? 'already_posted' : 'cannot_post', `Depreciation ${input.period}: ${p.blocker}`);
  if (p.total !== input.expectedTotal) fail('stale_preview', `The run now totals ${fmt(p.total)}, not the ${fmt(input.expectedTotal)} that was reviewed. Review it again before posting.`);
  const id = nextId(s, 'DEP');
  const je = postEntry(s, actor, { entityId: input.entityId, date: periodEnd(input.period), memo: `Depreciation ${input.period}`, kind: 'adjusting', source: { type: 'depreciation', id }, idempotencyKey: `dep:${input.entityId}:${input.period}`,
    lines: [...p.rows.map((r): LineInput => ({ accountNumber: '7100', debit: r.amount, memo: r.asset.name, propertyId: r.asset.propertyId, projectId: r.asset.projectId })), { accountNumber: '1690', credit: p.total, memo: `${p.rows.length} assets` }] });
  const run: DepreciationRun = { id, entityId: input.entityId, period: input.period, total: p.total, lines: p.rows.map((r) => ({ assetId: r.asset.id, amount: r.amount })), jeId: je.id, postedBy: actor.id, postedAt: new Date().toISOString() };
  s.depreciationRuns.push(run);
  audit(s, actor.id, 'depreciation.post', `${input.period}: ${fmt(p.total)} across ${p.rows.length} assets`, { entityId: input.entityId, ref: id });
  return run;
}
/** Months from the first asset's in-service month (or opening month) through last month that have no run yet. */
export function depreciationDue(s: State, entityId: ID, through: string): string[] {
  const assets = s.fixedAssets.filter((a) => a.entityId === entityId && a.status === 'active' && a.usefulLifeMonths > 0);
  if (!assets.length) return [];
  const lastRun = s.depreciationRuns.filter((r) => r.entityId === entityId).map((r) => r.period).sort().pop();
  const start = lastRun ? nextPeriod(lastRun) : assets.map((a) => (a.openingAsOf ? nextPeriod(a.openingAsOf) : a.inServiceDate.slice(0, 7))).sort()[0];
  const out: string[] = [];
  for (let p = start; p <= through && out.length < 36; p = nextPeriod(p)) out.push(p);
  return out;
}

// ---------------------------------------------------------------- Disposal
/** Removes an asset's cost and accumulated depreciation and records the gain or loss against any proceeds. No depreciation is taken in the month of disposal. */
export function disposeAsset(s: State, actor: User, input: { assetId: ID; date: ISODate; proceeds: Cents; note: string }): FixedAsset {
  const a = must(s.fixedAssets.find((x) => x.id === input.assetId), 'Asset');
  assertAccess(actor, a.entityId); assertRole(actor, 'dispose of assets', 'controller');
  if (a.status !== 'active') fail('bad_status', `${a.name} is already disposed`);
  if (!isDate(input.date) || input.date < a.inServiceDate) fail('bad_date', 'The disposal date must be on or after the in-service date');
  if (!Number.isSafeInteger(input.proceeds) || input.proceeds < 0) fail('bad_amount', 'Proceeds must be zero or more');
  const accumulated = postedAccumulated(s, a.id), prior = nextPeriod(periodOf(input.date), -1);
  if (scheduledAccumulated(a, prior) > accumulated) fail('depreciation_behind', `Post depreciation through ${prior} before disposing of ${a.name}`);
  const nbv = a.cost - accumulated, gain = input.proceeds - nbv, lines: LineInput[] = [];
  const tag = { propertyId: a.propertyId, projectId: a.projectId };
  if (accumulated) lines.push({ accountNumber: '1690', debit: accumulated, memo: `Accumulated depreciation — ${a.name}`, ...tag });
  if (input.proceeds) lines.push({ accountNumber: '1000', debit: input.proceeds, memo: `ASSET SALE PROCEEDS ${a.id}`, ...tag });
  if (gain < 0) lines.push({ accountNumber: '7900', debit: -gain, memo: 'Loss on disposal', ...tag });
  if (gain > 0) lines.push({ accountNumber: '7900', credit: gain, memo: 'Gain on disposal', ...tag });
  lines.push({ accountNumber: a.accountNumber, credit: a.cost, memo: `Cost removed — ${a.name}`, ...tag });
  const je = postEntry(s, actor, { entityId: a.entityId, date: input.date, memo: `Disposal of ${a.name}${input.note.trim() ? ` — ${input.note.trim()}` : ''}`, source: { type: 'asset_disposal', id: a.id }, idempotencyKey: `dispose:${a.id}`, lines });
  a.status = 'disposed'; a.disposedDate = input.date; a.proceeds = input.proceeds; a.gainLoss = gain; a.disposalJeId = je.id;
  audit(s, actor.id, 'asset.dispose', `${a.name}: net book value ${fmt(nbv)}, proceeds ${fmt(input.proceeds)}, ${gain >= 0 ? 'gain' : 'loss'} ${fmt(Math.abs(gain))}`, { entityId: a.entityId, ref: a.id });
  return a;
}

/** Register versus ledger. Each difference must be zero. A disposed asset's depreciation left the ledger with it, so only active assets count. */
export function registerTieOut(s: State, entityIds: ID[]): { label: string; subledger: Cents; ledger: Cents; difference: Cents }[] {
  const active = s.fixedAssets.filter((a) => entityIds.includes(a.entityId) && a.status === 'active');
  const led = (n: string) => balances(s, entityIds).find((r) => r.number === n)?.gross ?? 0;
  const cost = active.reduce((x, a) => x + a.cost, 0), ledgerCost = led('1500') + led('1600');
  const acc = active.reduce((x, a) => x + postedAccumulated(s, a.id), 0), ledgerAcc = -led('1690');
  return [{ label: 'Fixed asset register cost vs Land + Buildings (1500, 1600)', subledger: cost, ledger: ledgerCost, difference: cost - ledgerCost },
    { label: 'Register accumulated depreciation vs Accumulated Depreciation (1690)', subledger: acc, ledger: ledgerAcc, difference: acc - ledgerAcc }];
}
