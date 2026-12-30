// AI CFO assistant. Every answer is computed from application data the asking user is authorized to see, and carries
// its calculation steps, source records, assumptions and as-of date. When a question is not understood the assistant
// says so — it never invents a figure. This build routes questions with pattern matching (engine "rules-v1");
// an LLM provider can be plugged in behind provider.ts to phrase answers, but must call these same tools for numbers.
import { openBalance } from '../domain/ap';
import { invoiceOpen } from '../domain/ar';
import { addDays, daysBetween, visibleEntityIds } from '../domain/core';
import { incomeStatement, roleBalance } from '../domain/ledger';
import { cashByEntity, loanBalance, projectRollups, trailingQuarter } from '../domain/metrics';
import { fmt, pctOf, type Cents } from '../domain/money';
import { budgetReport, contractSummary } from '../domain/projects';
import type { ID, ISODate, State, User } from '../domain/types';

export interface Source { type: string; id: string; label: string; page?: string }
export interface Answer {
  intent: string; headline: string; detail: string[]; calc: { label: string; value: string }[];
  sources: Source[]; assumptions: string[]; asOf: ISODate; scope: string; engine: 'rules-v1'; understood: boolean;
}

export const SAMPLE_QUESTIONS = [
  'How much cash do we have across all entities?', 'Which development projects are projected to exceed budget?', 'How much do we owe contractors this month?',
  'Which tenants are behind on rent?', 'How much construction loan availability remains?', 'What is our projected cash balance in 90 days?',
  'Which properties have upcoming debt maturities?', 'What is our consolidated NOI?', 'Which entity is generating the most cash flow?',
  'What happens to our cash flow if interest rates increase by 1%?', 'Tell me about the Payson Flex project', 'What is the status of invoice RB-PAYAPP-04?',
];

export function ask(s: State, actor: User, question: string, scope: ID[] | undefined, asOf: ISODate): Answer {
  const ids = visibleEntityIds(s, actor, scope), q = question.toLowerCase();
  const name = (id: ID) => s.entities.find((e) => e.id === id)?.name ?? id;
  const base = { asOf, engine: 'rules-v1' as const, understood: true, scope: ids.length === s.entities.length ? 'All entities (consolidated)' : ids.map(name).join(', '), assumptions: [] as string[], detail: [] as string[], calc: [] as Answer['calc'], sources: [] as Source[] };
  const A = (intent: string, headline: string, extra: Partial<Answer>): Answer => ({ ...base, intent, headline, ...extra });
  const has = (...words: string[]) => words.some((w) => q.includes(w));

  // --- A specific vendor invoice / bill
  const bill = s.bills.find((b) => ids.includes(b.entityId) && (q.includes(b.invoiceNumber.toLowerCase()) || q.includes(b.id.toLowerCase())));
  if (bill) {
    const v = s.vendors.find((x) => x.id === bill.vendorId)!, pays = s.payments.filter((p) => p.billId === bill.id);
    const matched = pays.map((p) => { const je = s.journal.find((j) => j.id === p.jeId)!; return s.bankTxns.find((t) => je.lines.some((l) => l.id === t.matchedLineId)); });
    return A('bill', `${v.name} invoice ${bill.invoiceNumber} is ${bill.status.replace('_', ' ')} — ${fmt(bill.total)} total, ${fmt(openBalance(bill))} open.`, {
      detail: [`Entity: ${name(bill.entityId)}. Dated ${bill.invoiceDate}, due ${bill.dueDate}.`,
        ...bill.lines.map((l) => `• ${fmt(l.amount)} to ${l.accountNumber}${l.costCodeId ? ` / ${s.costCodes.find((c) => c.id === l.costCodeId)?.code} ${s.costCodes.find((c) => c.id === l.costCodeId)?.name}` : ''}${l.projectId ? ` on ${s.projects.find((p) => p.id === l.projectId)?.name}` : ''}`),
        bill.approvals.length ? `Approved by ${bill.approvals.map((a) => `${s.users.find((u) => u.id === a.userId)?.name} (${a.role})`).join(', ')}.` : `Approvals required: ${bill.requiredRoles.join(' + ')}.`,
        ...pays.map((p, i) => `Payment ${p.id}: ${fmt(p.amount)} by ${p.method.toUpperCase()} on ${p.date} (simulated) — ${matched[i] ? `reconciled to bank transaction ${matched[i]!.id}` : 'not yet reconciled to the bank'}.`),
        ...bill.flags.map((f) => `Flag: ${f}`)],
      calc: [{ label: 'Invoice total', value: fmt(bill.total) }, { label: 'Less retainage held', value: fmt(-bill.retainageHeld) }, { label: 'Less payments', value: fmt(-bill.paid) }, { label: 'Open balance', value: fmt(openBalance(bill)) }],
      sources: [{ type: 'Bill', id: bill.id, label: `${v.name} ${bill.invoiceNumber}`, page: 'ap-inbox' }, ...(bill.jeId ? [{ type: 'Journal entry', id: bill.jeId, label: 'Bill posting', page: 'journal' }] : []), ...pays.map((p) => ({ type: 'Journal entry', id: p.jeId, label: `Payment ${p.id}`, page: 'journal' }))],
    });
  }

  // --- A specific project
  const project = s.projects.find((p) => ids.includes(p.entityId) && p.name.toLowerCase().split(' ').slice(0, 2).every((w) => q.includes(w)));
  if (project && !has('exceed', 'over budget', 'overrun')) {
    const r = budgetReport(s, project.id), t = r.totals, worst = [...r.rows].sort((a, b) => a.variance - b.variance)[0];
    return A('project', `${project.name}: ${fmt(t.actual, { cents: false })} incurred of a ${fmt(t.revisedBudget, { cents: false })} budget (${(t.pctComplete * 100).toFixed(1)}% complete); forecast at completion ${fmt(t.forecastAtCompletion, { cents: false })}.`, {
      detail: [`Projected variance: ${fmt(t.variance, { cents: false })} ${t.variance < 0 ? '(over budget)' : '(under or on budget)'}.`, worst && worst.variance < 0 ? `Largest overrun: ${worst.costCode.code} ${worst.costCode.name} at ${fmt(worst.variance, { cents: false })}.` : 'No cost code is currently forecast over budget.',
        `Remaining commitments ${fmt(t.remainingCommitments, { cents: false })}; pending change orders ${fmt(t.pendingCOs, { cents: false })} (not in the forecast until approved).`],
      calc: [{ label: 'Incurred to date (ledger)', value: fmt(t.actual) }, { label: '+ Remaining commitments', value: fmt(t.remainingCommitments) }, { label: '+ Uncommitted forecast', value: fmt(t.uncommittedForecast) }, { label: '= Forecast at completion', value: fmt(t.forecastAtCompletion) }, { label: 'Revised budget', value: fmt(t.revisedBudget) }, { label: 'Variance', value: fmt(t.variance) }],
      sources: [{ type: 'Project', id: project.id, label: project.name, page: 'budgets' }], assumptions: ['Uncommitted forecast assumes remaining budget on each cost code will be spent in full.'],
    });
  }

  if (has('exceed', 'over budget', 'overrun')) {
    const rolls = projectRollups(s, ids, asOf), over = rolls.filter((r) => r.variance < 0);
    const lines = rolls.flatMap((r) => budgetReport(s, r.projectId).rows.filter((x) => x.variance < 0).map((x) => `• ${r.name} — ${x.costCode.code} ${x.costCode.name}: forecast ${fmt(x.forecastAtCompletion, { cents: false })} vs budget ${fmt(x.revisedBudget, { cents: false })} (${fmt(x.variance, { cents: false })})`));
    return A('overruns', over.length ? `${over.length} of ${rolls.length} active projects are forecast over budget: ${over.map((r) => `${r.name} by ${fmt(-r.variance, { cents: false })}`).join('; ')}.` : `None of the ${rolls.length} active projects are forecast over budget.`, {
      detail: lines.length ? ['Cost codes forecast over budget:', ...lines] : [], calc: rolls.map((r) => ({ label: `${r.name}: budget − forecast`, value: `${fmt(r.budget, { cents: false })} − ${fmt(r.fac, { cents: false })} = ${fmt(r.variance, { cents: false })}` })),
      sources: rolls.map((r) => ({ type: 'Project', id: r.projectId, label: r.name, page: 'budgets' })), assumptions: ['Pending change orders are excluded until approved.', 'Contingency is treated as fully spent.'],
    });
  }

  if (has('loan availab', 'availability', 'left to draw', 'undrawn')) {
    const loans = s.loans.filter((l) => ids.includes(l.entityId) && l.kind === 'construction');
    const rows = loans.map((l) => ({ l, bal: loanBalance(s, l, asOf) })), total = rows.reduce((a, r) => a + r.l.commitment - r.bal, 0);
    return A('loan_availability', `${fmt(total, { cents: false })} of construction loan commitments remains undrawn across ${loans.length} loan(s).`, {
      calc: rows.map((r) => ({ label: `${r.l.lender} (${name(r.l.entityId)})`, value: `${fmt(r.l.commitment, { cents: false })} − ${fmt(r.bal, { cents: false })} drawn = ${fmt(r.l.commitment - r.bal, { cents: false })}` })),
      sources: loans.map((l) => ({ type: 'Loan', id: l.id, label: l.lender, page: 'debt' })), assumptions: ['Availability is commitment less principal drawn. Lender draw conditions, retainage and equity-first requirements are not modeled.'],
    });
  }

  if (has('maturit', 'maturing', 'refinanc')) {
    const loans = s.loans.filter((l) => ids.includes(l.entityId)).sort((a, b) => a.maturity.localeCompare(b.maturity));
    const soon = loans.filter((l) => daysBetween(asOf, l.maturity) <= 730);
    return A('maturities', soon.length ? `${soon.length} loan(s) mature within 24 months; the nearest is ${soon[0].collateral} on ${soon[0].maturity} (${fmt(loanBalance(s, soon[0], asOf), { cents: false })} outstanding).` : 'No loans mature within 24 months.', {
      detail: loans.map((l) => `• ${l.collateral} — ${l.lender}: ${fmt(loanBalance(s, l, asOf), { cents: false })} at ${(l.rateBps / 100).toFixed(2)}% ${l.floating ? 'floating' : 'fixed'}, matures ${l.maturity} (${Math.round(daysBetween(asOf, l.maturity) / 30.4)} months)`),
      sources: loans.map((l) => ({ type: 'Loan', id: l.id, label: l.lender, page: 'debt' })),
    });
  }

  if (has('interest rate', 'rates increase', 'rate increase', '1%', 'rates go up')) {
    const loans = s.loans.filter((l) => ids.includes(l.entityId));
    const rows = loans.map((l) => ({ l, bal: loanBalance(s, l, asOf), add: l.floating ? pctOf(loanBalance(s, l, asOf), 100) : 0 })), total = rows.reduce((a, r) => a + r.add, 0);
    const expensed = rows.filter((r) => r.l.kind === 'permanent').reduce((a, r) => a + r.add, 0);
    return A('rate_sensitivity', `A 1.00% increase adds about ${fmt(total, { cents: false })} of interest per year on floating-rate debt; ${fmt(expensed, { cents: false })} of that reduces operating cash flow and the rest is construction-period interest.`, {
      calc: rows.map((r) => ({ label: `${r.l.collateral} (${r.l.floating ? 'floating' : 'fixed'})`, value: r.l.floating ? `${fmt(r.bal, { cents: false })} × 1.00% = ${fmt(r.add, { cents: false })}` : 'Fixed rate — no change' })),
      sources: loans.map((l) => ({ type: 'Loan', id: l.id, label: l.lender, page: 'debt' })), assumptions: ['Applies the full 1.00% to today\'s outstanding balance for 12 months.', 'Ignores rate caps, hedges, floors and future draws.'],
    });
  }

  if (has('90 day', 'projected cash', 'cash forecast', 'cash balance in')) {
    const horizon = addDays(asOf, 90), cash = roleBalance(s, ids, ['cash'], { to: asOf });
    const ar = s.arInvoices.filter((i) => ids.includes(i.entityId) && invoiceOpen(i) > 0), ap = s.bills.filter((b) => ids.includes(b.entityId) && openBalance(b) > 0);
    const arT = ar.reduce((a, i) => a + invoiceOpen(i), 0), apT = ap.reduce((a, b) => a + openBalance(b), 0);
    const pend = s.bills.filter((b) => ids.includes(b.entityId) && b.status === 'awaiting_approval').reduce((a, b) => a + b.total - b.retainageHeld, 0);
    const q3 = trailingQuarter(asOf), rent = s.customers.filter((c) => ids.includes(c.entityId) && c.monthlyRent).reduce((a, c) => a + (c.monthlyRent ?? 0), 0) * 3;
    const opex = incomeStatement(s, ids, q3.from, q3.to).expenses.filter((r) => r.role === 'opex' || r.role === 'ga').reduce((a, r) => a + r.net, 0);
    const ds = s.loans.filter((l) => ids.includes(l.entityId)).reduce((a, l) => a + l.monthlyDebtService * 3, 0);
    const proj = cash + arT + rent - apT - pend - opex - ds;
    return A('cash_90', `Projected unrestricted cash on ${horizon} is about ${fmt(proj, { cents: false })}, from ${fmt(cash, { cents: false })} today.`, {
      calc: [{ label: 'Unrestricted cash today', value: fmt(cash) }, { label: '+ Open receivables collected', value: fmt(arT) }, { label: '+ 3 months of contractual base rent', value: fmt(rent) }, { label: '− Approved unpaid bills', value: fmt(-apT) },
        { label: '− Bills awaiting approval', value: fmt(-pend) }, { label: `− Operating costs (same as ${q3.from}…${q3.to})`, value: fmt(-opex) }, { label: '− 3 months scheduled debt service', value: fmt(-ds) }, { label: '= Projected cash', value: fmt(proj) }],
      assumptions: ['All open receivables are collected and all open payables are paid within 90 days.', 'No new construction costs, loan draws, capital calls or distributions are included — development spending funded by draws is excluded on both sides.', 'This is a simple roll-forward, not a scheduled forecast.'],
      sources: [{ type: 'Report', id: 'ar', label: `${ar.length} open invoices`, page: 'ar' }, { type: 'Report', id: 'ap', label: `${ap.length} open bills`, page: 'ap-inbox' }],
    });
  }

  if (has('owe', 'contractor', 'payable')) {
    const open = s.bills.filter((b) => ids.includes(b.entityId) && openBalance(b) > 0), total = open.reduce((a, b) => a + openBalance(b), 0);
    const monthEnd = asOf.slice(0, 7) + '-31', due = open.filter((b) => b.dueDate <= monthEnd), dueT = due.reduce((a, b) => a + openBalance(b), 0);
    const ret = s.bills.filter((b) => ids.includes(b.entityId) && b.jeId).reduce((a, b) => a + b.retainageHeld, 0);
    const dev = open.filter((b) => b.lines.some((l) => l.projectId)).reduce((a, b) => a + openBalance(b), 0);
    return A('ap', `${fmt(dueT, { cents: false })} is due to vendors by the end of ${asOf.slice(0, 7)}, out of ${fmt(total, { cents: false })} approved and unpaid. ${fmt(dev, { cents: false })} of the total is for development projects.`, {
      detail: [...due.sort((a, b) => openBalance(b) - openBalance(a)).slice(0, 8).map((b) => `• ${s.vendors.find((v) => v.id === b.vendorId)?.name} ${b.invoiceNumber}: ${fmt(openBalance(b))} due ${b.dueDate}${b.dueDate < asOf ? ' (overdue)' : ''}`), `Separately, ${fmt(ret, { cents: false })} of retainage is held and not yet payable.`],
      calc: [{ label: 'Approved unpaid bills', value: fmt(total) }, { label: `Of which due on or before ${monthEnd}`, value: fmt(dueT) }, { label: 'Retainage held (not included)', value: fmt(ret) }],
      sources: due.map((b) => ({ type: 'Bill', id: b.id, label: b.invoiceNumber, page: 'ap-inbox' })), assumptions: ['Bills still awaiting approval are not counted as owed.'],
    });
  }

  if (has('behind', 'overdue', 'late', 'delinquen', 'past due')) {
    const late = s.arInvoices.filter((i) => ids.includes(i.entityId) && invoiceOpen(i) > 0 && i.dueDate < asOf);
    const by = new Map<ID, { amt: Cents; oldest: string; n: number }>();
    for (const i of late) { const r = by.get(i.customerId) ?? { amt: 0, oldest: i.dueDate, n: 0 }; r.amt += invoiceOpen(i); r.n++; if (i.dueDate < r.oldest) r.oldest = i.dueDate; by.set(i.customerId, r); }
    const rows = [...by.entries()].sort((a, b) => b[1].amt - a[1].amt);
    return A('ar_late', rows.length ? `${rows.length} customer(s) are past due for a total of ${fmt(late.reduce((a, i) => a + invoiceOpen(i), 0))}.` : 'No customers or tenants are past due.', {
      detail: rows.map(([cid, r]) => `• ${s.customers.find((c) => c.id === cid)?.name}: ${fmt(r.amt)} across ${r.n} invoice(s), oldest ${daysBetween(r.oldest, asOf)} days past due`),
      sources: late.map((i) => ({ type: 'Invoice', id: i.id, label: i.number, page: 'ar' })), assumptions: ['Past due means the due date is before the as-of date and a balance remains.'],
    });
  }

  if (has('noi', 'net operating income')) {
    const p = trailingQuarter(asOf), is = incomeStatement(s, ids, p.from, p.to);
    const rent = is.revenue.filter((r) => r.role === 'rental_revenue').reduce((a, r) => a + r.net, 0), opex = is.expenses.filter((r) => r.role === 'opex').reduce((a, r) => a + r.net, 0);
    const per = s.properties.filter((x) => ids.includes(x.entityId)).map((x) => `• ${x.name}: ${fmt(incomeStatement(s, [x.entityId], p.from, p.to).noi * 4, { cents: false })} annualized`);
    return A('noi', `Consolidated NOI is ${fmt(is.noi, { cents: false })} for ${p.from} to ${p.to}, or ${fmt(is.noi * 4, { cents: false })} annualized.`, {
      detail: per, calc: [{ label: 'Rental revenue + reimbursements', value: fmt(rent) }, { label: '− Property operating expenses', value: fmt(-opex) }, { label: '= NOI for the quarter', value: fmt(is.noi) }, { label: '× 4 = annualized', value: fmt(is.noi * 4) }],
      sources: [{ type: 'Report', id: 'is', label: 'Income statement', page: 'statements' }], assumptions: ['NOI excludes interest, depreciation, and corporate G&A.', 'Annualized by multiplying the last three complete months by four.'],
    });
  }

  if (has('most cash flow', 'generating the most', 'which entity')) {
    const p = trailingQuarter(asOf);
    const rows = ids.map((id) => { const is = incomeStatement(s, [id], p.from, p.to); const dep = is.expenses.filter((r) => r.role === 'depreciation').reduce((a, r) => a + r.net, 0);
      const principal = s.loans.filter((l) => l.entityId === id).reduce((a, l) => a + l.monthlyDebtService * 3, 0) - is.expenses.filter((r) => r.role === 'interest').reduce((a, r) => a + r.net, 0);
      return { id, cf: is.netIncome + dep - Math.max(0, principal) }; }).sort((a, b) => b.cf - a.cf);
    return A('entity_cf', `${name(rows[0].id)} generated the most operating cash flow: ${fmt(rows[0].cf, { cents: false })} for ${p.from} to ${p.to}.`, {
      calc: rows.map((r) => ({ label: name(r.id), value: fmt(r.cf, { cents: false }) })), sources: [{ type: 'Report', id: 'is', label: 'Income statement by entity', page: 'statements' }],
      assumptions: ['Cash flow here = net income + depreciation − scheduled principal payments. Working-capital timing and capitalized development spending are excluded.'],
    });
  }

  if (has('cash')) {
    const rows = cashByEntity(s, ids, asOf), cash = rows.reduce((a, r) => a + r.cash, 0), res = rows.reduce((a, r) => a + r.restricted, 0);
    return A('cash', `${fmt(cash)} of unrestricted cash across ${ids.length} entities, plus ${fmt(res)} restricted.`, {
      calc: rows.map((r) => ({ label: r.name, value: `${fmt(r.cash)}${r.restricted ? ` (+ ${fmt(r.restricted)} restricted)` : ''}` })),
      sources: rows.map((r) => ({ type: 'GL account', id: `${r.entityId}:1000`, label: `${r.name} — 1000 Operating Cash`, page: 'gl' })), assumptions: ['Book balances per the general ledger, which include payments and deposits that have not yet cleared the bank.'],
    });
  }

  const contract = s.contracts.find((c) => ids.includes(c.entityId) && q.includes(c.number.toLowerCase()));
  if (contract) {
    const c = contractSummary(s, contract.id);
    return A('contract', `Contract ${contract.number}: ${fmt(c.billed, { cents: false })} billed of ${fmt(c.revised, { cents: false })} revised value; ${fmt(c.remaining, { cents: false })} remaining.`, {
      calc: [{ label: 'Original value', value: fmt(c.original) }, { label: '+ Approved change orders', value: fmt(c.approvedCOs) }, { label: '= Revised value', value: fmt(c.revised) }, { label: 'Billed to date', value: fmt(c.billed) }, { label: 'Paid to date', value: fmt(c.paid) }, { label: 'Retainage held', value: fmt(c.retainageHeld) }, { label: 'Pending change orders (excluded)', value: fmt(c.pendingCOs) }],
      sources: [{ type: 'Contract', id: contract.id, label: contract.number, page: 'contracts' }],
    });
  }

  return A('unknown', 'I can\'t answer that from the application data with the question types I support, so I won\'t guess.', {
    understood: false, detail: ['Try one of these:', ...SAMPLE_QUESTIONS.map((x) => `• ${x}`)],
  });
}
