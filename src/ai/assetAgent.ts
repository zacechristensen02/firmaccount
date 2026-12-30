// Suggests how a project's cost could be split into land and building components when it is placed in service.
// A pure read: it returns a suggestion with its reasoning and has no way to save, propose or post anything.
// The useful lives are common book conventions, not advice; a CPA should confirm them.
import { allocate, type Cents } from '../domain/money';
import { projectCipBalance } from '../domain/projects';
import type { AssetCategory, CostCode, ID, State, TransferComponent } from '../domain/types';

export const DEFAULT_LIFE_MONTHS: Record<AssetCategory, number> = { land: 0, structure: 468, roof: 240, systems: 180, site: 180, tenant_improvements: 120, other: 468 };
const NAMES: Record<AssetCategory, string> = { land: 'Land', structure: 'Building structure', roof: 'Roof', systems: 'Building systems', site: 'Site improvements', tenant_improvements: 'Tenant improvements', other: 'Other' };
function categoryOf(c: CostCode): AssetCategory | 'indirect' {
  if (c.category === 'land') return 'land';
  if (c.category !== 'hard') return 'indirect';
  const n = c.name.toLowerCase();
  return /roof/.test(n) ? 'roof' : /mechanical|electrical|plumbing|fire|hvac/.test(n) ? 'systems' : /site|utilit|excavat|landscap|paving/.test(n) ? 'site' : /tenant/.test(n) ? 'tenant_improvements' : 'structure';
}
export interface SplitSuggestion { components: (TransferComponent & { reason: string })[]; total: Cents; notes: string[] }
export function suggestSplit(s: State, projectId: ID): SplitSuggestion {
  const cip = new Set(s.accounts.filter((a) => a.role === 'cip').map((a) => a.id)), byCode = new Map<ID, Cents>();
  for (const je of s.journal) for (const l of je.lines) if (l.projectId === projectId && l.costCodeId && cip.has(l.accountId)) byCode.set(l.costCodeId, (byCode.get(l.costCodeId) ?? 0) + l.debit - l.credit);
  const total = projectCipBalance(s, projectId), direct = new Map<AssetCategory, { amount: Cents; codes: string[] }>();
  let indirect = 0; const indirectCodes: string[] = [];
  for (const [id, amt] of byCode) {
    if (amt <= 0) continue;
    const code = s.costCodes.find((c) => c.id === id)!, cat = categoryOf(code);
    if (cat === 'indirect') { indirect += amt; indirectCodes.push(code.name); continue; }
    const d = direct.get(cat) ?? { amount: 0, codes: [] }; d.amount += amt; d.codes.push(code.name); direct.set(cat, d);
  }
  const notes: string[] = [];
  if (total <= 0) return { components: [], total, notes: ['Nothing is in Construction in Progress for this project.'] };
  const building = [...direct.entries()].filter(([c]) => c !== 'land');
  if (indirect > 0 && !building.length) { direct.set('other', { amount: 0, codes: [] }); building.push(['other', direct.get('other')!]); }
  // Soft, financing and contingency costs are spread over the building components in proportion to their direct cost. Land takes none.
  const weights = building.map(([, d]) => d.amount), even = weights.every((w) => w === 0);
  const shares = allocate(indirect, even ? weights.map(() => 1) : weights);
  building.forEach(([, d], i) => { d.amount += shares[i]; });
  if (indirect > 0) notes.push(`Indirect cost (${indirectCodes.join(', ')}) is spread over the building components in proportion to their direct cost; none is added to land.`);
  let rows = [...direct.entries()].filter(([, d]) => d.amount > 0);
  const sum = rows.reduce((a, [, d]) => a + d.amount, 0);
  if (sum !== total) {   // some cost has already been transferred, or sits in the account without a cost code: scale to what is actually there
    const scaled = allocate(total, rows.map(([, d]) => d.amount)); rows.forEach(([, d], i) => { d.amount = scaled[i]; }); rows = rows.filter(([, d]) => d.amount > 0);
    notes.push('Cost by cost code does not equal the balance still in Construction in Progress, so the split was scaled to that balance.');
  }
  notes.push('Useful lives are common book conventions (structure 39 years, roof 20, systems and site work 15, tenant improvements 10). Confirm them with your CPA.');
  const order: AssetCategory[] = ['land', 'structure', 'roof', 'systems', 'site', 'tenant_improvements', 'other'];
  return { total, notes, components: rows.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([cat, d]) => ({ name: NAMES[cat], category: cat, amount: d.amount, usefulLifeMonths: DEFAULT_LIFE_MONTHS[cat],
    reason: cat === 'land' ? `From ${d.codes.join(', ')}. Land is not depreciated.` : `From ${d.codes.length ? d.codes.join(', ') : 'indirect cost'}${indirect > 0 ? ' plus a share of indirect cost' : ''}. ${DEFAULT_LIFE_MONTHS[cat] / 12}-year life.` })) };
}
