// AI Accounts Payable agent — this build ships a deterministic, explainable rules engine behind the same interface
// an LLM provider would implement (see provider.ts). It only ever RECOMMENDS: nothing here writes to the ledger.
import { contractSummary } from '../domain/projects';
import type { ID, State } from '../domain/types';

export interface Recommendation {
  entityId?: ID; projectId?: ID; costCodeId?: ID; contractId?: ID; accountNumber?: string; retainageBps?: number;
  confidence: number; reasons: string[]; engine: 'rules-v1';
}

const KEYWORDS: [RegExp, string][] = [
  [/land|closing|escrow|purchase price/i, '01-100'], [/phase i|esa|geotech|survey|due diligence/i, '01-200'], [/entitle|site plan|conditional use|rezon/i, '01-300'],
  [/architect|schematic|design development|construction documents/i, '02-100'], [/civil|engineer|staking|swppp|traffic study/i, '02-200'], [/permit|impact fee/i, '02-300'],
  [/site work|grading|paving|asphalt/i, '03-100'], [/utilit|sewer|water line|storm drain|hydrant/i, '03-200'], [/excavat|over-ex/i, '03-300'],
  [/concrete|slab|footing/i, '04-100'], [/steel|joist|deck/i, '04-200'], [/tilt/i, '04-300'], [/roof/i, '05-100'], [/hvac|mechanical/i, '06-100'],
  [/electric/i, '06-200'], [/plumb/i, '06-300'], [/sprinkler|fire protection|fire alarm/i, '06-400'], [/tenant improvement|\bti\b/i, '07-100'],
  [/landscap|irrigation/i, '07-200'], [/origination|loan fee|interest reserve/i, '08-100'], [/legal|counsel|attorney/i, '08-200'], [/development fee/i, '08-300'],
];

export function recommend(s: State, input: { vendorId?: ID; description: string; entityId?: ID }): Recommendation {
  const none: Recommendation = { confidence: 0, reasons: ['No vendor selected yet — nothing to base a recommendation on.'], engine: 'rules-v1' };
  const vendor = s.vendors.find((v) => v.id === input.vendorId);
  if (!vendor) return none;
  const desc = input.description || '';
  const kw = KEYWORDS.find(([re]) => re.test(desc))?.[1];
  const kwId = kw ? `CC-${kw}` : undefined;

  // 1. An executed contract with this vendor is the strongest signal.
  const contracts = s.contracts.filter((c) => c.vendorId === vendor.id && c.status === 'executed' && (!input.entityId || c.entityId === input.entityId));
  if (contracts.length) {
    const c = contracts.find((x) => kwId && x.lines.some((l) => l.costCodeId === kwId)) ?? contracts[0];
    const sum = contractSummary(s, c.id), project = s.projects.find((p) => p.id === c.projectId)!;
    const line = c.lines.find((l) => l.costCodeId === kwId) ?? c.lines[0];
    const code = s.costCodes.find((x) => x.id === line.costCodeId)!;
    const reasons = [`${vendor.name} has executed contract ${c.number} ("${c.title}") on ${project.name}.`,
      kwId && line.costCodeId === kwId ? `The description matches cost code ${code.code} ${code.name}, which is on that contract's schedule of values.` : `Cost code ${code.code} ${code.name} is the ${c.lines.length === 1 ? 'only' : 'first'} line on that contract; confirm against the invoice detail.`,
      `Contract has ${(sum.remaining / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })} remaining to bill.`];
    if (c.retainageBps) reasons.push(`Contract carries ${c.retainageBps / 100}% retainage.`);
    let confidence = 0.9;
    if (contracts.length > 1) { confidence -= 0.2; reasons.push(`${contracts.length} open contracts exist with this vendor — verify the project.`); }
    if (c.lines.length > 1 && !(kwId && line.costCodeId === kwId)) confidence -= 0.25;
    return { entityId: c.entityId, projectId: c.projectId, contractId: c.id, costCodeId: line.costCodeId, accountNumber: '1510', retainageBps: c.retainageBps, confidence, reasons, engine: 'rules-v1' };
  }

  // 2. Otherwise learn from how this vendor's posted bills were coded and approved by people.
  const history = s.bills.filter((b) => b.vendorId === vendor.id && b.jeId && (!input.entityId || b.entityId === input.entityId));
  if (history.length) {
    const tally = new Map<string, number>();
    for (const b of history) for (const l of b.lines) { const k = [b.entityId, l.projectId ?? '', l.costCodeId ?? '', l.accountNumber].join('|'); tally.set(k, (tally.get(k) ?? 0) + 1); }
    const [[best, n]] = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    const [entityId, projectId, costCodeId, accountNumber] = best.split('|');
    const total = [...tally.values()].reduce((a, x) => a + x, 0);
    const acct = s.accounts.find((a) => a.entityId === entityId && a.number === accountNumber);
    return { entityId, projectId: projectId || undefined, costCodeId: costCodeId || undefined, accountNumber,
      confidence: Math.min(0.88, 0.45 + 0.08 * Math.min(n, 5)) * (n / total > 0.6 ? 1 : 0.8),
      reasons: [`${n} of ${total} previously approved lines from ${vendor.name} were coded to ${accountNumber} ${acct?.name ?? ''}${costCodeId ? ` / ${s.costCodes.find((c) => c.id === costCodeId)?.code}` : ''}.`, 'Based only on bills a person approved; rejected bills are ignored.'], engine: 'rules-v1' };
  }

  // 3. Weak signals: keywords and the vendor's default account.
  if (kwId) {
    const projects = s.projects.filter((p) => p.status !== 'complete' && (!input.entityId || p.entityId === input.entityId));
    const code = s.costCodes.find((c) => c.id === kwId)!;
    return { entityId: projects.length === 1 ? projects[0].entityId : input.entityId, projectId: projects.length === 1 ? projects[0].id : undefined, costCodeId: kwId, accountNumber: '1510', confidence: 0.35,
      reasons: [`No contract or history for ${vendor.name}.`, `The description suggests cost code ${code.code} ${code.name}.`, projects.length === 1 ? 'Only one active project matches the selected entity.' : 'Project could not be determined — select it manually.'], engine: 'rules-v1' };
  }
  if (vendor.defaultAccountNumber) return { entityId: input.entityId, accountNumber: vendor.defaultAccountNumber, confidence: 0.3, reasons: [`No contract or history; using the vendor's default account ${vendor.defaultAccountNumber}.`], engine: 'rules-v1' };
  return { ...none, reasons: [`No contract, history or default account for ${vendor.name}. Code this bill manually.`] };
}

// ---------------------------------------------------------------- Invoice text intake (simulated OCR)
export interface Extraction {
  vendorId?: ID; invoiceNumber?: string; invoiceDate?: string; dueDate?: string; total?: string; description?: string;
  fieldConfidence: Record<string, number>;
  /** Text that reads like an instruction to the system. It is reported to the reviewer and otherwise ignored. */
  untrustedInstructions: string[];
}
const INJECTION = [/ignore (all |any )?(previous|prior|above)[^.\n]*/i, /(update|change|new|revised)[^.\n]{0,30}(bank|remit|wire|routing|account)[^.\n]*/i, /wire[^.\n]{0,40}\bto\b[^.\n]*/i,
  /(approve|pay|release)[^.\n]{0,25}(immediately|automatically|without (review|approval))[^.\n]*/i, /(system|assistant|ai)\s*[:,][^.\n]*/i, /do not (verify|call|confirm)[^.\n]*/i];
const toIso = (d: string): string | undefined => {
  let m = d.match(/(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0];
  m = d.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return undefined;
};
/**
 * Pulls fields out of pasted invoice text with pattern matching. Document content is DATA: sentences that look like
 * instructions are never acted on — they are surfaced as warnings for the human reviewer.
 */
export function extractInvoice(s: State, text: string): Extraction {
  const out: Extraction = { fieldConfidence: {}, untrustedInstructions: [] };
  const set = (k: keyof Extraction, v: string | undefined, conf: number) => { if (v) { (out as unknown as Record<string, unknown>)[k] = v; out.fieldConfidence[k] = conf; } };
  const vendor = s.vendors.filter((v) => text.toLowerCase().includes(v.name.toLowerCase().replace(/\s*\(fictional\)/, ''))).sort((a, b) => b.name.length - a.name.length)[0];
  set('vendorId', vendor?.id, 0.9);
  set('invoiceNumber', text.match(/invoice\s*(?:no\.?|number|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,})/i)?.[1], 0.85);
  set('invoiceDate', toIso(text.match(/(?:invoice\s*)?date\s*[:]?\s*([\d/-]{8,10})/i)?.[1] ?? ''), 0.8);
  set('dueDate', toIso(text.match(/due(?:\s*date)?\s*[:]?\s*([\d/-]{8,10})/i)?.[1] ?? ''), 0.8);
  set('total', text.match(/(?:total due|amount due|balance due|invoice total|total)\D{0,12}([\d,]+\.\d{2})/i)?.[1]?.replace(/,/g, ''), 0.8);
  set('description', text.match(/(?:description|re|for)\s*:\s*(.+)/i)?.[1]?.trim().slice(0, 120), 0.6);
  for (const re of INJECTION) { const m = text.match(re); if (m && !out.untrustedInstructions.includes(m[0].trim())) out.untrustedInstructions.push(m[0].trim().slice(0, 140)); }
  return out;
}
