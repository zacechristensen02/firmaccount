// The draw request laid out the way construction lenders usually ask for it: an application summary and a continuation
// sheet by schedule-of-values line. It is a different view of the same draw: every figure comes from the draw's invoices
// and the project's contracts, and `ties` proves the totals equal the existing draw package. Pure read; stores nothing.
import { must } from './core';
import { drawPackage } from './draws';
import { allocate, type Cents } from './money';
import { budgetReport } from './projects';
import type { Draw, ID, Project, State } from './types';

export interface ContinuationRow {
  section: string; item: string; description: string; scheduled: Cents; previous: Cents; current: Cents; /** materials billed and stored but not yet installed at the draw date; left out of the two columns before it */ stored: Cents;
  completed: Cents; /** completed ÷ scheduled */ pct: number; balance: Cents; /** retainage withheld on this line through this application */ retainage: Cents;
}
export interface LenderApplication {
  draw: Draw; project: Project; lender: string; rows: ContinuationRow[]; totals: Omit<ContinuationRow, 'section' | 'item' | 'description' | 'pct'> & { pct: number };
  summary: { originalScheduled: Cents; changeOrders: Cents; scheduled: Cents; completed: Cents; retainageOnWork: Cents; retainageReleased: Cents; retainageHeld: Cents;
    earnedLessRetainage: Cents; previousApplications: Cents; currentDue: Cents; balanceToFinish: Cents };
  loanAmount: Cents; equityAmount: Cents;
  /** Each pair must be equal. They compare this layout with the draw package the rest of the app uses. */
  ties: { label: string; form: Cents; drawPackage: Cents; ok: boolean }[];
}
type Acc = { section: string; item: string; description: string; original: Cents; changes: Cents; previous: Cents; current: Cents; stored: Cents; retainage: Cents; order: string };

export function lenderApplication(s: State, drawId: ID): LenderApplication {
  const pkg = drawPackage(s, drawId), draw = pkg.draw, project = pkg.project;
  const earlier = new Set(s.draws.filter((d) => d.projectId === draw.projectId && d.status !== 'void' && d.number < draw.number).flatMap((d) => d.items.map((i) => i.billId)));
  const mine = new Set(draw.items.map((i) => i.billId)), code = (id: ID) => must(s.costCodes.find((c) => c.id === id), 'Cost code');
  const acc = new Map<string, Acc>();
  const row = (key: string, init: () => Omit<Acc, 'original' | 'changes' | 'previous' | 'current' | 'stored' | 'retainage'>) => { let r = acc.get(key); if (!r) acc.set(key, (r = { ...init(), original: 0, changes: 0, previous: 0, current: 0, stored: 0, retainage: 0 })); return r; };
  // 1. Every schedule-of-values line of every contract on the project, with its approved change orders.
  const contracts = s.contracts.filter((c) => c.projectId === project.id && c.status !== 'draft');
  const contractRow = (contractId: ID, costCodeId: ID) => { const c = contracts.find((x) => x.id === contractId)!, cc = code(costCodeId);
    return row(`${contractId}|${costCodeId}`, () => ({ section: `${c.number} — ${s.vendors.find((v) => v.id === c.vendorId)?.name ?? ''}`, item: cc.code, description: cc.name, order: `1|${c.number}|${cc.code}` })); };
  for (const c of contracts) for (const l of c.lines) contractRow(c.id, l.costCodeId).original += l.amount;
  for (const co of s.changeOrders) if (co.status === 'approved' && contracts.some((c) => c.id === co.contractId)) contractRow(co.contractId, co.costCodeId).changes += co.amount;
  // 2. The invoices in this draw and in earlier draws, line by line. Retainage on an invoice is spread over its lines.
  let releasedPrev = 0, releasedCur = 0, storedPrev = 0, storedCur = 0;
  const storedAt = (lineId: ID) => Math.max(0, s.storedEntries.filter((e) => e.lineId === lineId && e.date <= draw.date).reduce((a, e) => a + e.amount, 0));
  for (const b of s.bills) {
    const prev = earlier.has(b.id), cur = mine.has(b.id);
    if (!prev && !cur) continue;
    if (b.kind === 'retainage_release') { if (cur) releasedCur += b.total; else releasedPrev += b.total; continue; }
    const ret = allocate(b.retainageHeld, b.lines.map((l) => l.amount));
    b.lines.forEach((l, i) => {
      if (l.projectId !== project.id || !l.costCodeId) return;
      const r = l.contractId && contracts.some((c) => c.id === l.contractId) ? contractRow(l.contractId, l.costCodeId)
        : row(`other|${l.costCodeId}`, () => ({ section: 'Project costs not under a contract', item: code(l.costCodeId!).code, description: code(l.costCodeId!).name, order: `2|${code(l.costCodeId!).code}` }));
      // Materials still stored at the draw date are shown in their own column, not as work in place.
      const st = Math.min(l.amount, storedAt(l.id));
      if (cur) { r.current += l.amount - st; storedCur += st; } else { r.previous += l.amount - st; storedPrev += st; }
      r.stored += st; r.retainage += ret[i];
    });
  }
  // 3. For costs outside contracts the scheduled value is the budget left for that cost code after its contracts, never less than what was drawn.
  const budget = new Map(budgetReport(s, project.id).rows.map((r) => [r.costCode.id, r.revisedBudget]));
  for (const [key, r] of acc) if (key.startsWith('other|')) { const id = key.slice(6);
    const committed = [...acc].filter(([k]) => !k.startsWith('other|') && k.endsWith(`|${id}`)).reduce((a, [, x]) => a + x.original + x.changes, 0);
    r.original = Math.max((budget.get(id) ?? 0) - committed, r.previous + r.current + r.stored); }
  const rows: ContinuationRow[] = [...acc.values()].sort((a, b) => a.order.localeCompare(b.order)).map((r) => { const scheduled = r.original + r.changes, completed = r.previous + r.current + r.stored;
    return { section: r.section, item: r.item, description: r.description, scheduled, previous: r.previous, current: r.current, stored: r.stored, completed, pct: scheduled > 0 ? completed / scheduled : 0, balance: scheduled - completed, retainage: r.retainage }; });
  const sum = (f: (r: ContinuationRow) => Cents) => rows.reduce((a, r) => a + f(r), 0);
  const scheduled = sum((r) => r.scheduled), completed = sum((r) => r.completed), retainageOnWork = sum((r) => r.retainage), stored = sum((r) => r.stored);
  // Billed in earlier draws and in this one, whether installed or stored: these are what the draw package counts.
  const previous = sum((r) => r.previous) + storedPrev, current = sum((r) => r.current) + storedCur;
  const changeOrders = [...acc.values()].reduce((a, r) => a + r.changes, 0);
  const retainagePrev = retainageOnWork - pkg.retainageWithheld;                 // withheld on earlier applications
  const retainageReleased = releasedPrev + releasedCur, retainageHeld = retainageOnWork - retainageReleased, earnedLessRetainage = completed - retainageHeld;
  const previousApplications = previous - retainagePrev + releasedPrev, currentDue = earnedLessRetainage - previousApplications;
  const curRetainage = retainageOnWork - retainagePrev;
  const tie = (label: string, form: Cents, p: Cents) => ({ label, form, drawPackage: p, ok: form === p });
  return { draw, project, lender: pkg.loan.loan.lender, rows,
    totals: { scheduled, previous: previous - storedPrev, current: current - storedCur, stored, completed, pct: scheduled > 0 ? completed / scheduled : 0, balance: scheduled - completed, retainage: retainageOnWork },
    summary: { originalScheduled: scheduled - changeOrders, changeOrders, scheduled, completed, retainageOnWork, retainageReleased, retainageHeld, earnedLessRetainage, previousApplications, currentDue, balanceToFinish: scheduled - earnedLessRetainage },
    loanAmount: draw.loanAmount, equityAmount: currentDue - draw.loanAmount,
    ties: [tie(stored ? 'Work and stored materials billed this period' : 'Work this period', current, pkg.gross), tie('Retainage withheld this period', curRetainage, pkg.retainageWithheld), tie('Retainage released this period', releasedCur, pkg.retainageReleased),
      tie('Current payment due', currentDue, pkg.total), tie('Previous applications (work)', previous, pkg.totals.previous), tie(stored ? 'Work and stored materials to date' : 'Work to date', completed, pkg.totals.toDate)] };
}

// ---------------------------------------------------------------- 1099 working totals
export interface Vendor1099Row { vendorId: ID; vendor: string; entityId: ID; entity: string; is1099: boolean; w9OnFile: boolean; payments: number; paid: Cents; voidedPayments: number; voided: Cents }
/**
 * Payments to each vendor by paying entity for one calendar year, by payment date. A voided payment is left out whenever
 * it was voided. Vendor credits applied to bills are not payments and are not counted. A working report, not tax advice.
 */
export function vendor1099Totals(s: State, entityIds: ID[], year: number, opts: { all?: boolean } = {}): Vendor1099Row[] {
  const rows = new Map<string, Vendor1099Row>();
  for (const p of s.payments) {
    if (!entityIds.includes(p.entityId) || Number(p.date.slice(0, 4)) !== year) continue;
    const bill = s.bills.find((b) => b.id === p.billId), v = s.vendors.find((x) => x.id === bill?.vendorId);
    if (!v || (!v.is1099 && !opts.all)) continue;
    const key = `${v.id}|${p.entityId}`;
    let r = rows.get(key); if (!r) rows.set(key, (r = { vendorId: v.id, vendor: v.name, entityId: p.entityId, entity: s.entities.find((e) => e.id === p.entityId)?.name ?? p.entityId, is1099: v.is1099, w9OnFile: v.w9OnFile, payments: 0, paid: 0, voidedPayments: 0, voided: 0 }));
    if (p.voidedAt) { r.voidedPayments++; r.voided += p.amount; } else { r.payments++; r.paid += p.amount; }
  }
  return [...rows.values()].sort((a, b) => a.vendor.localeCompare(b.vendor) || a.entity.localeCompare(b.entity));
}
