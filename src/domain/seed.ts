// FICTIONAL demonstration company. Every balance below is produced by running real transactions through the
// accounting engine (bills → approvals → postings → payments → bank matches), so the demo data reconciles by construction.
// No real company's financial information is used.
import { approveBill, createBill, createVendor, payBill, pendingRoles, submitBill, verifyVendorBank, type BillInput } from './ap';
import { applyCredit, approveCredit, createCredit, setComplianceRule, voidPayment } from './apCorrections';
import { createCustomer, createInvoice, receivePayment } from './ar';
import { acceptMatch, addBankTxn, cashLines, feedDescription, intercompanyTransfer } from './banking';
import { approveBudgetTransfer, convertPotential, markBoughtOut, proposeBudgetTransfer, raisePotential } from './commitments';
import { saveSpread, setCommittedEquity, setFundingRule } from './cashForecast';
import { saveAccrual, submitAccrual } from './accruals';
import { receiveOnPo } from './purchaseOrders';
import { recordStored } from './allocations';
import { setCovenant, setLoanTerms } from './debt';
import { createLease, prepareCam } from './leases';
import { setWaterfallTerms } from './waterfall';
import { approveOperatingBudget, saveOperatingBudget } from './opBudget';
import { addCashPlanItem, setCashMinimum } from './portfolioCash';
import { requestTransfer } from './transfers';
import { savePackage, saveReport } from './reports';
import { createCapitalCall, createInvestor, issueCapitalCall, proposeDistribution, setCommitment } from './equity';
import { accountId, addDays, instantiateCoa, user } from './core';
import { closePeriod, postEntry, type LineInput } from './ledger';
import { pctOf, usd, type Cents } from './money';
import { addChangeOrder, createContract, createProject, decideChangeOrder, setBudget, budgetReport } from './projects';
import { createDraw, fundDraw, lenderApproveDraw, submitDraw } from './draws';
import { postDepreciation, depreciationPreview, registerAsset } from './fixedAssets';
import { interestPreview, postInterest } from './interest';
import { approveRelease, requestRelease } from './retainage';
import { recordWaiver } from './waivers';
import { createTemplate, postRecurring } from './recurring';
import { emptyState } from './store';
import type { Bill, CostCategory, EntityKind, ID, Role, State } from './types';

const COST_CODES: [string, string, CostCategory][] = [
  ['01-100', 'Land Acquisition', 'land'], ['01-200', 'Due Diligence', 'soft'], ['01-300', 'Entitlements', 'soft'],
  ['02-100', 'Architecture', 'soft'], ['02-200', 'Engineering', 'soft'], ['02-300', 'Permits & Impact Fees', 'soft'],
  ['03-100', 'Site Work', 'hard'], ['03-200', 'Utilities', 'hard'], ['03-300', 'Excavation', 'hard'],
  ['04-100', 'Concrete', 'hard'], ['04-200', 'Structural Steel', 'hard'], ['04-300', 'Tilt-Up Construction', 'hard'],
  ['05-100', 'Roofing', 'hard'], ['06-100', 'Mechanical Systems', 'hard'], ['06-200', 'Electrical Systems', 'hard'],
  ['06-300', 'Plumbing', 'hard'], ['06-400', 'Fire Protection', 'hard'], ['07-100', 'Tenant Improvements', 'hard'],
  ['07-200', 'Landscaping', 'hard'], ['08-100', 'Financing Costs', 'financing'], ['08-200', 'Legal Fees', 'soft'],
  ['08-300', 'Development Fees', 'soft'], ['09-100', 'Contingency', 'contingency'],
];
export const cc = (code: string): ID => `CC-${code}`;

export function seedState(): State {
  const s = emptyState();
  s.users = [
    { id: 'U-AVERY', name: 'Avery Lindqvist', title: 'AP Specialist', roles: ['accounting'], entityIds: 'all' },
    { id: 'U-MORGAN', name: 'Morgan Reyes', title: 'Project Manager', roles: ['pm'], entityIds: 'all' },
    { id: 'U-RILEY', name: 'Riley Okafor', title: 'Controller', roles: ['controller', 'accounting'], entityIds: 'all' },
    { id: 'U-JORDAN', name: 'Jordan Hale', title: 'Managing Principal', roles: ['executive'], entityIds: 'all' },
    { id: 'U-TAYLOR', name: 'Taylor Brooks', title: 'Property Accountant', roles: ['accounting'], entityIds: ['E-GENEVA', 'E-FREEDOM', 'E-MGMT'] },
    { id: 'U-SAM', name: 'Sam Ito', title: 'System Administrator', roles: ['admin'], entityIds: 'all' },
  ];
  s.currentUserId = 'U-RILEY';
  s.complianceRules = [{ id: 'w9', mode: 'warn' }, { id: 'coi', mode: 'warn' }];
  s.approvalTiers = [
    { upTo: usd(1000), roles: ['accounting'], label: 'Designated accounting approver' },
    { upTo: usd(10000), roles: ['pm'], label: 'Project manager' },
    { upTo: usd(50000), roles: ['pm', 'controller'], label: 'Project manager and controller' },
    { upTo: null, roles: ['executive'], label: 'Executive' },
  ];
  const ent = (id: ID, name: string, kind: EntityKind, description: string, spe = false) => {
    s.entities.push({ id, name, kind, description, fictional: true,
      owners: spe ? [{ ownerEntityId: 'E-HOLD', bps: 8000 }, { ownerEntityId: 'E-DEP', bps: 2000 }] : [{ ownerName: 'Fictional members', bps: 10000 }] });
    instantiateCoa(s, id);
  };
  ent('E-HOLD', 'Duke Holdings', 'parent', 'Parent holding company; owns 80% of each property SPE');
  ent('E-DEV', 'Duke Development', 'development', 'Development services company');
  ent('E-MGMT', 'Duke Management', 'management', 'Property management company');
  ent('E-DEP', 'Duke Equity Partners', 'investment', 'Investor vehicle; owns 20% of each property SPE');
  ent('E-GENEVA', 'Geneva Industrial SPE', 'spe', 'Stabilized multi-tenant industrial property', true);
  ent('E-PAYSON', 'Payson Flex SPE', 'spe', 'Flex industrial development — under construction', true);
  ent('E-FREEDOM', 'Freedom Office SPE', 'spe', 'Stabilized office property', true);
  ent('E-VG', 'Valley Grove SPE', 'spe', 'Class A office development — pre-construction', true);
  s.costCodes = COST_CODES.map(([code, name, category]) => ({ id: cc(code), code, name, category }));

  const U = (id: string) => user(s, id);
  const riley = U('U-RILEY'), avery = U('U-AVERY'), morgan = U('U-MORGAN');
  const bank = (id: ID, entityId: ID, name: string, institution: string, last4: string, restricted = false) =>
    s.bankAccounts.push({ id, entityId, name, institution, last4, restricted, accountId: accountId(entityId, restricted ? '1010' : '1000') });
  bank('BANK-HOLD', 'E-HOLD', 'Holdings Operating', 'First Summit Bank (fictional)', '4410');
  bank('BANK-DEV', 'E-DEV', 'Development Operating', 'First Summit Bank (fictional)', '4428');
  bank('BANK-MGMT', 'E-MGMT', 'Management Operating', 'First Summit Bank (fictional)', '4436');
  bank('BANK-DEP', 'E-DEP', 'Equity Partners Operating', 'First Summit Bank (fictional)', '4444');
  bank('BANK-GENEVA', 'E-GENEVA', 'Geneva Operating', 'First Summit Bank (fictional)', '5102');
  bank('BANK-GENEVA-R', 'E-GENEVA', 'Geneva Lender Reserve', 'Meridian Life (fictional)', '9001', true);
  bank('BANK-PAYSON', 'E-PAYSON', 'Payson Construction Operating', 'Wasatch Community Bank (fictional)', '7730');
  bank('BANK-FREEDOM', 'E-FREEDOM', 'Freedom Operating', 'First Summit Bank (fictional)', '5110');
  bank('BANK-FREEDOM-R', 'E-FREEDOM', 'Freedom Tax & Insurance Reserve', 'Timpanogos Credit Union (fictional)', '9002', true);
  bank('BANK-VG', 'E-VG', 'Valley Grove Operating', 'First Summit Bank (fictional)', '5128');

  // ---------- Opening balances as of 2026-06-30 ----------
  const OPEN = '2026-06-30';
  const split = (total: Cents): [Cents, Cents] => { const h = pctOf(total, 8000); return [h, total - h]; };
  const invest: Record<'E-HOLD' | 'E-DEP', LineInput[]> = { 'E-HOLD': [], 'E-DEP': [] };
  const openSpe = (entityId: ID, assets: LineInput[], liabs: LineInput[]) => {
    const capital = assets.reduce((a, l) => a + (l.debit ?? 0) - (l.credit ?? 0), 0) - liabs.reduce((a, l) => a + (l.credit ?? 0), 0);
    const [h, d] = split(capital);
    postEntry(s, riley, { entityId, date: OPEN, memo: 'Opening balances', kind: 'opening', source: { type: 'opening' }, idempotencyKey: `open:${entityId}`,
      lines: [...assets, ...liabs, { accountNumber: '3000', credit: h, memo: 'Duke Holdings 80%', counterpartyEntityId: 'E-HOLD' }, { accountNumber: '3000', credit: d, memo: 'Duke Equity Partners 20%', counterpartyEntityId: 'E-DEP' }] });
    invest['E-HOLD'].push({ accountNumber: '1800', debit: h, memo: `Investment in ${entityId}`, counterpartyEntityId: entityId });
    invest['E-DEP'].push({ accountNumber: '1800', debit: d, memo: `Investment in ${entityId}`, counterpartyEntityId: entityId });
  };
  openSpe('E-GENEVA',
    [{ accountNumber: '1000', debit: usd(850000) }, { accountNumber: '1010', debit: usd(300000) }, { accountNumber: '1500', debit: usd(6000000) }, { accountNumber: '1600', debit: usd(26000000) }, { accountNumber: '1690', credit: usd(1600000) }],
    [{ accountNumber: '2600', credit: usd(19000000) }, { accountNumber: '2200', credit: usd(200000) }]);
  openSpe('E-FREEDOM',
    [{ accountNumber: '1000', debit: usd(320000) }, { accountNumber: '1010', debit: usd(80000) }, { accountNumber: '1500', debit: usd(1500000) }, { accountNumber: '1600', debit: usd(8400000) }, { accountNumber: '1690', credit: usd(700000) }],
    [{ accountNumber: '2600', credit: usd(5900000) }, { accountNumber: '2200', credit: usd(75000) }]);
  openSpe('E-PAYSON', [{ accountNumber: '1000', debit: usd(4600000) }], []);
  openSpe('E-VG', [{ accountNumber: '1000', debit: usd(3600000) }], []);
  const openParent = (entityId: 'E-HOLD' | 'E-DEP', cash: Cents) => {
    const inv = invest[entityId].reduce((a, l) => a + (l.debit ?? 0), 0);
    postEntry(s, riley, { entityId, date: OPEN, memo: 'Opening balances', kind: 'opening', source: { type: 'opening' }, idempotencyKey: `open:${entityId}`,
      lines: [{ accountNumber: '1000', debit: cash }, ...invest[entityId], { accountNumber: '3000', credit: cash + inv, memo: 'Members (outside the group)' }] });
  };
  openParent('E-HOLD', usd(1200000)); openParent('E-DEP', usd(300000));
  for (const [e, cash] of [['E-DEV', 450000], ['E-MGMT', 180000]] as const)
    postEntry(s, riley, { entityId: e, date: OPEN, memo: 'Opening balances', kind: 'opening', source: { type: 'opening' }, idempotencyKey: `open:${e}`,
      lines: [{ accountNumber: '1000', debit: usd(cash) }, { accountNumber: '3000', credit: usd(cash), memo: 'Members (outside the group)' }] });

  // ---------- Loans & properties ----------
  s.loans = [
    { id: 'LOAN-GENEVA', entityId: 'E-GENEVA', lender: 'Meridian Life Insurance Co. (fictional)', kind: 'permanent', commitment: usd(19000000), rateBps: 585, floating: false, maturity: '2031-07-01', monthlyDebtService: usd(112025), accountNumber: '2600', collateral: 'Geneva Industrial' },
    { id: 'LOAN-FREEDOM', entityId: 'E-FREEDOM', lender: 'Timpanogos Credit Union (fictional)', kind: 'permanent', commitment: usd(5900000), rateBps: 640, floating: true, maturity: '2027-09-01', monthlyDebtService: usd(38567), accountNumber: '2600', collateral: 'Freedom Office' },
    { id: 'LOAN-PAYSON', entityId: 'E-PAYSON', lender: 'Wasatch Community Bank (fictional)', kind: 'construction', commitment: usd(9400000), rateBps: 825, floating: true, maturity: '2028-03-01', monthlyDebtService: 0, accountNumber: '2500', collateral: 'Payson Flex (under construction)' },
  ];
  s.properties = [
    { id: 'PROP-GENEVA', entityId: 'E-GENEVA', name: 'Geneva Industrial', type: 'Industrial', sf: 212000, estMarketValue: usd(36500000), valuationNote: 'Management estimate: annualized NOI at a 6.0% cap rate. Not an appraisal.' },
    { id: 'PROP-FREEDOM', entityId: 'E-FREEDOM', name: 'Freedom Office', type: 'Office', sf: 41500, estMarketValue: usd(9600000), valuationNote: 'Management estimate: annualized NOI at a 6.75% cap rate. Not an appraisal.' },
  ];

  // ---------- Vendors ----------
  const ven = (name: string, category: string, defaultAccountNumber?: string, opts: { w9?: boolean; coi?: string; verify?: boolean; is1099?: boolean } = {}) => {
    const v = createVendor(s, riley, { name, category, defaultAccountNumber, w9OnFile: opts.w9 ?? true, coiExpires: opts.coi, bankVerified: false, is1099: opts.is1099 ?? false });
    if (opts.verify ?? true) verifyVendorBank(s, riley, v.id);
    return v.id;
  };
  const V = {
    title: ven('Canyon Title & Escrow', 'Title / escrow', '1510'), enviro: ven('Bedrock Environmental', 'Consultant', '1510', { is1099: true }),
    city: ven('Municipal Permit Office (fictional)', 'Government', '1510'), arch: ven('Summit Line Architects', 'Architect', '1510', { coi: '2027-06-30' }),
    civil: ven('Basin Civil Engineering', 'Engineer', '1510', { coi: '2027-03-31' }), legal: ven('Hartwell & Crane LLP', 'Legal', '6500', { is1099: true }),
    lender: ven('Wasatch Community Bank', 'Lender', '1510'), gc: ven('Ridgeline Builders', 'General contractor', '1510', { coi: '2027-01-31' }),
    landscape: ven('Granite Peak Landscaping', 'Property services', '6100', { is1099: true }), utility: ven('Front Range Utilities Co.', 'Utilities', '6000'),
    insurance: ven('Sentinel Property Insurance', 'Insurance', '6300'), janitorial: ven('Clearview Janitorial', 'Property services', '6000', { is1099: true, w9: false }),   // never sent a W-9: see the compliance hold at the end
    payroll: ven('Keystone Payroll Services', 'Payroll', '6600'), fire: ven('Ironwood Fire Protection', 'Subcontractor', '1510', { w9: false, verify: false, coi: '2026-09-30' }),
  };

  // ---------- Bill helper: enter → submit → approve (by the roles the workflow requires) → optionally pay ----------
  const approver: Record<Role, string> = { accounting: 'U-RILEY', pm: 'U-MORGAN', controller: 'U-RILEY', executive: 'U-JORDAN', admin: 'U-SAM' };
  const BANK: Record<ID, ID> = { 'E-HOLD': 'BANK-HOLD', 'E-DEV': 'BANK-DEV', 'E-MGMT': 'BANK-MGMT', 'E-DEP': 'BANK-DEP', 'E-GENEVA': 'BANK-GENEVA', 'E-PAYSON': 'BANK-PAYSON', 'E-FREEDOM': 'BANK-FREEDOM', 'E-VG': 'BANK-VG' };
  type Stage = 'review' | 'awaiting' | 'approved' | 'paid';
  const bill = (input: Omit<BillInput, 'dueDate'> & { dueDate?: string }, stage: Stage, payDate?: string, method: 'ach' | 'check' | 'wire' = 'ach', waiver?: 'received' | 'requested'): Bill => {
    const b = createBill(s, avery, { ...input, dueDate: input.dueDate ?? addDays(input.invoiceDate, 30) });
    if (stage === 'review') return b;
    submitBill(s, avery, b.id);
    if (stage === 'awaiting') return b;
    while (pendingRoles(b).length) approveBill(s, U(approver[pendingRoles(b)[0]]), b.id);
    if (waiver) recordWaiver(s, avery, { billId: b.id, type: 'conditional', scope: 'progress', amount: b.total - b.retainageHeld, throughDate: input.invoiceDate, received: waiver === 'received' });
    if (stage === 'paid') payBill(s, riley, { billId: b.id, amount: b.total - b.retainageHeld, date: payDate ?? addDays(input.invoiceDate, 20), method, bankAccountId: BANK[b.entityId], reference: `${method.toUpperCase()}-${b.id.slice(-4)}`, acknowledgeCompliance: true });
    return b;
  };
  const dev = (projectId: ID, code: string, amount: number, description: string, contractId?: ID) =>
    ({ accountNumber: '1510', amount: usd(amount), description, projectId, costCodeId: cc(code), contractId });

  // ---------- Payson Flex (active construction) ----------
  const payson = createProject(s, morgan, { entityId: 'E-PAYSON', name: 'Payson Flex Industrial', location: 'Payson, UT (fictional site)', propertyType: 'Flex industrial', acres: 9.4, sf: 118000, managerUserId: 'U-MORGAN', startDate: '2026-07-01', targetCompletion: '2027-08-31', lender: 'Wasatch Community Bank (fictional)', loanId: 'LOAN-PAYSON', status: 'active' }).id;
  const paysonBudget: Record<string, number> = { '01-100': 2100000, '01-200': 60000, '01-300': 85000, '02-100': 310000, '02-200': 190000, '02-300': 240000, '03-100': 1150000, '03-200': 420000, '03-300': 380000, '04-100': 1450000, '04-200': 980000, '04-300': 1900000, '05-100': 720000, '06-100': 610000, '06-200': 690000, '06-300': 330000, '06-400': 260000, '07-100': 450000, '07-200': 180000, '08-100': 520000, '08-200': 95000, '08-300': 400000, '09-100': 500000 };
  for (const [code, amt] of Object.entries(paysonBudget)) setBudget(s, morgan, payson, cc(code), usd(amt));
  const gcLines: Record<string, number> = { '03-100': 1100000, '03-200': 400000, '03-300': 370000, '04-100': 1420000, '04-200': 960000, '04-300': 1880000, '05-100': 700000, '06-100': 600000, '06-200': 680000, '06-300': 320000, '06-400': 250000, '07-200': 170000 };
  const gc = createContract(s, morgan, { projectId: payson, vendorId: V.gc, number: 'PF-GC-001', title: 'General construction — GMP', type: 'gc', retainageBps: 500, status: 'executed', date: '2026-07-20', lines: Object.entries(gcLines).map(([code, a]) => ({ costCodeId: cc(code), amount: usd(a) })) }).id;
  const pArch = createContract(s, morgan, { projectId: payson, vendorId: V.arch, number: 'PF-AE-001', title: 'Architectural services', type: 'consultant', retainageBps: 0, status: 'executed', date: '2026-07-02', lines: [{ costCodeId: cc('02-100'), amount: usd(295000) }] }).id;
  const pCivil = createContract(s, morgan, { projectId: payson, vendorId: V.civil, number: 'PF-CE-001', title: 'Civil engineering', type: 'consultant', retainageBps: 0, status: 'executed', date: '2026-07-02', lines: [{ costCodeId: cc('02-200'), amount: usd(180000) }] }).id;
  const co1 = addChangeOrder(s, morgan, { contractId: gc, number: 'CO-01', costCodeId: cc('03-100'), amount: usd(95000), description: 'Unsuitable soils: over-excavation and import fill', date: '2026-09-18' });
  decideChangeOrder(s, riley, co1.id, 'approved');
  const co3 = addChangeOrder(s, morgan, { contractId: gc, number: 'CO-03', costCodeId: cc('03-200'), amount: usd(18000), description: 'Relocated fire hydrant per city review', date: '2026-10-22' });
  decideChangeOrder(s, riley, co3.id, 'approved');
  // CO-02 began as a potential change order and was converted once the contractor priced it; it is still awaiting approval.
  const slab = raisePotential(s, morgan, { projectId: payson, costCodeId: cc('04-100'), contractId: gc, description: 'Thickened slab at dock positions (pending pricing review)', amount: usd(38000), likelihood: 'high', date: '2026-11-20' });
  convertPotential(s, morgan, { potentialId: slab.id, number: 'CO-02', date: '2026-12-08' });
  // Two items are still only exposure: known about, not yet priced or agreed.
  raisePotential(s, morgan, { projectId: payson, costCodeId: cc('03-300'), contractId: gc, description: 'Rock encountered at footing line F — possible over-excavation and haul-off', amount: usd(28000), likelihood: 'medium', date: '2026-12-11' });
  raisePotential(s, morgan, { projectId: payson, costCodeId: cc('06-200'), description: 'Utility may require a larger transformer pad and secondary conduit', amount: usd(64000), likelihood: 'low', date: '2026-12-17' });
  // Budget transfers out of contingency: the hydrant change order is funded and approved; funding the soils change order waits for the controller.
  const hydrant = proposeBudgetTransfer(s, morgan, { projectId: payson, fromCostCodeId: cc('09-100'), toCostCodeId: cc('03-200'), amount: usd(18000), date: '2026-10-23', reason: 'Fund CO-03, relocated fire hydrant' });
  approveBudgetTransfer(s, riley, { transferId: hydrant.id });
  proposeBudgetTransfer(s, morgan, { projectId: payson, fromCostCodeId: cc('09-100'), toCostCodeId: cc('03-100'), amount: usd(45000), date: '2026-12-19', reason: 'Fund CO-01, unsuitable soils over-excavation' });

  const P = 'E-PAYSON';
  bill({ entityId: P, vendorId: V.title, invoiceNumber: 'CTE-88410', invoiceDate: '2026-07-08', description: 'Land closing — 9.4 acres', lines: [dev(payson, '01-100', 2100000, 'Land purchase at closing')] }, 'paid', '2026-07-08', 'wire');
  bill({ entityId: P, vendorId: V.enviro, invoiceNumber: 'BE-2207', invoiceDate: '2026-07-14', description: 'Phase I ESA and geotechnical report', lines: [dev(payson, '01-200', 42500, 'Phase I ESA + geotech')] }, 'paid');
  bill({ entityId: P, vendorId: V.city, invoiceNumber: 'PMT-PF-0031', invoiceDate: '2026-07-22', description: 'Site plan application and entitlement fees', lines: [dev(payson, '01-300', 61000, 'Entitlement fees')] }, 'paid');
  bill({ entityId: P, vendorId: V.city, invoiceNumber: 'PMT-PF-0058', invoiceDate: '2026-08-12', description: 'Building permit and impact fees', lines: [dev(payson, '02-300', 198000, 'Permit + impact fees')] }, 'paid');
  bill({ entityId: P, vendorId: V.lender, invoiceNumber: 'WCB-ORIG-7730', invoiceDate: '2026-08-28', description: 'Construction loan origination fee (1.0%)', lines: [dev(payson, '08-100', 94000, 'Loan origination fee')] }, 'paid', '2026-08-28');
  bill({ entityId: P, vendorId: V.legal, invoiceNumber: 'HC-11902', invoiceDate: '2026-08-30', description: 'Loan closing and GC contract counsel', lines: [dev(payson, '08-200', 31400, 'Legal — loan closing')] }, 'paid');
  bill({ entityId: P, vendorId: V.arch, invoiceNumber: 'SLA-1041', invoiceDate: '2026-07-31', description: 'Design development', lines: [dev(payson, '02-100', 88500, 'DD phase', pArch)] }, 'paid');
  bill({ entityId: P, vendorId: V.arch, invoiceNumber: 'SLA-1077', invoiceDate: '2026-09-15', description: 'Construction documents', lines: [dev(payson, '02-100', 73750, 'CD phase', pArch)] }, 'paid');
  bill({ entityId: P, vendorId: V.arch, invoiceNumber: 'SLA-1102', invoiceDate: '2026-10-28', description: 'Construction administration — progress', lines: [dev(payson, '02-100', 59000, 'CA phase', pArch)] }, 'approved');
  bill({ entityId: P, vendorId: V.civil, invoiceNumber: 'BCE-560', invoiceDate: '2026-08-05', description: 'Civil design', lines: [dev(payson, '02-200', 72000, 'Civil design', pCivil)] }, 'paid');
  bill({ entityId: P, vendorId: V.civil, invoiceNumber: 'BCE-588', invoiceDate: '2026-10-06', description: 'Construction staking and SWPPP', lines: [dev(payson, '02-200', 54000, 'Staking + SWPPP', pCivil)] }, 'paid');
  const app = (n: number, date: string, parts: [string, number][], stage: Stage) =>
    bill({ entityId: P, vendorId: V.gc, invoiceNumber: `RB-PAYAPP-${String(n).padStart(2, '0')}`, invoiceDate: date, description: `Pay application #${n}`, retainageBps: 500, lines: parts.map(([c, a]) => dev(payson, c, a, `${s.costCodes.find((x) => x.id === cc(c))!.name} — pay app #${n}`, gc)) }, stage, addDays(date, 18), 'ach', stage === 'paid' ? 'received' : stage === 'approved' ? 'requested' : undefined);
  app(1, '2026-08-31', [['03-100', 420000], ['03-300', 300000], ['03-200', 110000]], 'paid');
  app(2, '2026-09-30', [['03-100', 480000], ['03-300', 70000], ['03-200', 190000], ['04-100', 380000]], 'paid');
  app(3, '2026-10-31', [['03-100', 230000], ['04-100', 620000], ['03-200', 80000], ['04-200', 210000]], 'paid');
  app(4, '2026-11-30', [['04-100', 330000], ['04-200', 430000], ['04-300', 520000]], 'approved');
  app(5, '2026-12-20', [['04-300', 610000], ['04-200', 180000], ['03-100', 60000]], 'awaiting');
  // The contractor has billed the rock excavation before its change order exists. Excavation is already 100% billed, so this
  // overbills its schedule-of-values line and cannot be approved without a controller's override.
  bill({ entityId: P, vendorId: V.gc, invoiceNumber: 'RB-ROCK-01', invoiceDate: '2026-12-28', description: 'Rock excavation and haul-off — billed ahead of a change order', retainageBps: 500, lines: [dev(payson, '03-300', 15000, 'Rock excavation at footing line F', gc)] }, 'awaiting');
  // Buyout: every cost code under contract is marked fully bought out except landscaping, where a second award is still expected.
  for (const c of ['02-100', '02-200', '03-100', '03-200', '03-300', '04-100', '04-200', '04-300', '05-100', '06-100', '06-200', '06-300', '06-400']) markBoughtOut(s, morgan, { projectId: payson, costCodeId: cc(c), complete: true });
  // Construction draws: each gathers approved invoices; the lender funds part and equity covers the rest.
  // Funding posts Dr Cash / Cr Construction Loan Payable through the draw workflow (no manual journal entries).
  const inv = (n: string) => s.bills.find((b) => b.invoiceNumber === n)!.id;
  for (const [date, loanAmt, invoices] of [['2026-09-15', 600000, ['RB-PAYAPP-01', 'SLA-1041', 'BCE-560']], ['2026-10-15', 1000000, ['RB-PAYAPP-02', 'SLA-1077']], ['2026-11-16', 1000000, ['RB-PAYAPP-03', 'BCE-588']]] as const) {
    const d = createDraw(s, morgan, { projectId: payson, date, billIds: invoices.map(inv), loanAmount: usd(loanAmt), note: '' });
    submitDraw(s, riley, { drawId: d.id }); lenderApproveDraw(s, riley, { drawId: d.id, date }); fundDraw(s, riley, { drawId: d.id, date });
  }
  // Construction interest: September and October are reviewed and posted, paid from the interest reserve (added to the
  // loan) and capitalized to the project. November is left for a person to review on the Capitalized Interest page.
  for (const period of ['2026-09', '2026-10'])
    postInterest(s, riley, { loanId: 'LOAN-PAYSON', period, paidFrom: 'reserve', expectedAmount: interestPreview(s, 'LOAN-PAYSON', period).amount });
  // Partial retainage release: site work and excavation are complete, so part of what was withheld on them is let go.
  recordWaiver(s, avery, { contractId: gc, type: 'unconditional', scope: 'progress', amount: usd(2935500), throughDate: '2026-10-31', received: true, note: 'Through pay application #3' });
  const rel = requestRelease(s, morgan, { contractId: gc, amount: usd(40000), date: '2026-12-08', note: 'Site work and excavation complete' });
  approveRelease(s, riley, { releaseId: rel.id });
  requestRelease(s, morgan, { contractId: gc, amount: usd(20000), date: '2026-12-22', note: 'Utilities punch list complete' });   // left pending for approval
  // Draw #4 is left as a draft: pay application #4's lien waiver has only been requested, so submitting it raises the warning.
  // Part of pay application #4 is steel delivered to the fabricator's yard and not yet erected: stored materials on the December draw.
  { const b4 = s.bills.find((b) => b.id === inv('RB-PAYAPP-04'))!, steel = b4.lines.find((l) => l.costCodeId === cc('04-200'))!;
    recordStored(s, morgan, { billId: b4.id, lineId: steel.id, date: '2026-12-10', amount: usd(120000), location: 'Fabricator yard, Springville (fictional)', note: 'Second-bay columns and joists' }); }
  createDraw(s, morgan, { projectId: payson, date: '2026-12-15', billIds: [inv('RB-PAYAPP-04'), inv('SLA-1102'), s.bills.find((b) => b.releaseId === rel.id)!.id], note: 'December draw' });

  // ---------- Valley Grove (pre-construction) ----------
  const vg = createProject(s, morgan, { entityId: 'E-VG', name: 'Valley Grove Office', location: 'Pleasant Grove, UT (fictional site)', propertyType: 'Class A office', acres: 3.1, sf: 62000, managerUserId: 'U-MORGAN', startDate: '2026-09-01', targetCompletion: '2028-04-30', lender: 'Term sheet pending', status: 'planning' }).id;
  const vgBudget: Record<string, number> = { '01-100': 2400000, '01-200': 75000, '01-300': 140000, '02-100': 520000, '02-200': 260000, '02-300': 310000, '03-100': 900000, '03-200': 350000, '03-300': 420000, '04-100': 1700000, '04-200': 2100000, '05-100': 480000, '06-100': 1250000, '06-200': 1100000, '06-300': 520000, '06-400': 340000, '07-100': 1400000, '07-200': 160000, '08-100': 640000, '08-200': 120000, '08-300': 450000, '09-100': 650000 };
  for (const [code, amt] of Object.entries(vgBudget)) setBudget(s, morgan, vg, cc(code), usd(amt));
  const vArch = createContract(s, morgan, { projectId: vg, vendorId: V.arch, number: 'VG-AE-001', title: 'Architectural services', type: 'consultant', retainageBps: 0, status: 'executed', date: '2026-09-10', lines: [{ costCodeId: cc('02-100'), amount: usd(495000) }] }).id;
  bill({ entityId: 'E-VG', vendorId: V.title, invoiceNumber: 'CTE-88977', invoiceDate: '2026-09-04', description: 'Land closing — 3.1 acres', lines: [dev(vg, '01-100', 2400000, 'Land purchase at closing')] }, 'paid', '2026-09-04', 'wire');
  bill({ entityId: 'E-VG', vendorId: V.enviro, invoiceNumber: 'BE-2291', invoiceDate: '2026-09-12', description: 'Phase I ESA, ALTA survey coordination', lines: [dev(vg, '01-200', 48000, 'Due diligence reports')] }, 'paid');
  bill({ entityId: 'E-VG', vendorId: V.city, invoiceNumber: 'PMT-VG-0007', invoiceDate: '2026-10-09', description: 'Conditional use and site plan fees', lines: [dev(vg, '01-300', 52000, 'Entitlement fees')] }, 'paid');
  bill({ entityId: 'E-VG', vendorId: V.arch, invoiceNumber: 'SLA-1098', invoiceDate: '2026-10-20', description: 'Schematic design', lines: [dev(vg, '02-100', 99000, 'SD phase', vArch)] }, 'paid');
  bill({ entityId: 'E-VG', vendorId: V.arch, invoiceNumber: 'SLA-1131', invoiceDate: '2026-12-02', description: 'Design development — progress', lines: [dev(vg, '02-100', 74250, 'DD phase', vArch)] }, 'approved');
  bill({ entityId: 'E-VG', vendorId: V.legal, invoiceNumber: 'HC-12240', invoiceDate: '2026-12-11', description: 'Entitlement and REA counsel', lines: [dev(vg, '08-200', 18600, 'Legal — entitlements')] }, 'awaiting');
  bill({ entityId: 'E-VG', vendorId: V.civil, invoiceNumber: 'BCE-631', invoiceDate: '2026-12-18', description: 'Preliminary civil and traffic study', lines: [dev(vg, '02-200', 36000, 'Preliminary civil')] }, 'review');
  // A purchase order with a receipt for part of it, and an invoice for more than has been received (held until the rest is received).
  const vgPo = createContract(s, morgan, { projectId: vg, vendorId: V.civil, number: 'VG-PO-001', title: 'Geotechnical borings and report', type: 'po', retainageBps: 0, status: 'executed', date: '2026-12-01', lines: [{ costCodeId: cc('02-200'), amount: usd(64000) }] }).id;
  receiveOnPo(s, morgan, { contractId: vgPo, costCodeId: cc('02-200'), date: '2026-12-15', amount: usd(40000), note: 'Field borings complete; report outstanding' });
  bill({ entityId: 'E-VG', vendorId: V.civil, invoiceNumber: 'BCE-702', invoiceDate: '2026-12-22', description: 'Geotechnical investigation — progress billing', lines: [dev(vg, '02-200', 52000, 'Borings and draft report', vgPo)] }, 'awaiting');
  intercompanyTransfer(s, riley, { fromEntityId: 'E-HOLD', toEntityId: 'E-VG', amount: usd(250000), date: '2026-11-12', memo: 'Pre-development advance pending construction loan closing' });

  // ---------- Stabilized properties: rent, operating costs, debt service ----------
  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const tenant = (entityId: ID, propertyId: ID, name: string, rent: number, nnn: number, leaseEnd: string, behind: (m: string) => 'paid' | 'partial' | 'open') => {
    const c = createCustomer(s, riley, { name, type: 'tenant', entityId, propertyId, monthlyRent: usd(rent), leaseEnd });
    for (const m of months) {
      const inv = createInvoice(s, riley, { customerId: c.id, date: `${m}-01`, dueDate: `${m}-10`, description: `${m} base rent and NNN reimbursements`, lines: [{ accountNumber: '4000', amount: usd(rent), description: 'Base rent' }, { accountNumber: '4100', amount: usd(nnn), description: 'CAM / NNN estimate' }] });
      const st = behind(m);
      if (st !== 'open') {
        const amt = st === 'paid' ? inv.total : usd(Math.round(rent * 0.5));
        receivePayment(s, riley, { customerId: c.id, date: `${m}-05`, amount: amt, bankAccountId: BANK[entityId], reference: `ACH ${m}`, applications: [{ invoiceId: inv.id, amount: amt }] });
      }
    }
  };
  tenant('E-GENEVA', 'PROP-GENEVA', 'Northwind Logistics (fictional)', 92000, 18500, '2031-05-31', () => 'paid');
  tenant('E-GENEVA', 'PROP-GENEVA', 'Cobalt Robotics (fictional)', 61000, 12200, '2029-02-28', (m) => (m === '2026-12' ? 'open' : 'paid'));
  tenant('E-GENEVA', 'PROP-GENEVA', 'Alpine Outfitters Distribution (fictional)', 38500, 7700, '2027-08-31', (m) => (m <= '2026-09' ? 'paid' : m === '2026-10' ? 'partial' : 'open'));
  tenant('E-FREEDOM', 'PROP-FREEDOM', 'Lakeshore Title Group (fictional)', 34000, 6100, '2028-11-30', () => 'paid');
  tenant('E-FREEDOM', 'PROP-FREEDOM', 'Brightpath Dental Partners (fictional)', 27500, 4900, '2030-03-31', (m) => (m === '2026-12' ? 'open' : 'paid'));

  const opex = (entityId: ID, vendorId: ID, prefix: string, account: string, amount: number, what: string, decPaid = false) => {
    months.forEach((m, i) => bill({ entityId, vendorId, invoiceNumber: `${prefix}-${m.replace('-', '')}`, invoiceDate: `${m}-06`, description: `${what} — ${m}`, lines: [{ accountNumber: account, amount: usd(amount), description: what }] }, i < 5 || decPaid ? 'paid' : 'approved', i < 5 ? undefined : `${m}-22`, i < 5 ? 'ach' : 'check'));
  };
  opex('E-GENEVA', V.landscape, 'GPL-G', '6100', 4200, 'Grounds and snow removal');
  opex('E-GENEVA', V.utility, 'FRU-G', '6000', 9800, 'Common-area utilities', true);
  opex('E-GENEVA', V.insurance, 'SPI-G', '6300', 7400, 'Property insurance installment');
  opex('E-FREEDOM', V.janitorial, 'CJ-F', '6000', 3900, 'Janitorial service');
  opex('E-FREEDOM', V.utility, 'FRU-F', '6000', 6200, 'Building utilities', true);
  opex('E-FREEDOM', V.insurance, 'SPI-F', '6300', 2900, 'Property insurance installment');
  for (const m of months) {
    for (const [e, tax, interest, principal] of [['E-GENEVA', 17650, 92625, 19400], ['E-FREEDOM', 6830, 31467, 7100]] as const) {
      // The property tax accrual is a recurring entry: the template is created once, and each month's occurrence is reviewed and posted.
      const tpl = s.recurringTemplates.find((t) => t.entityId === e) ?? createTemplate(s, riley, { entityId: e, name: 'Property tax accrual', memo: 'Property tax accrual', frequency: 'monthly', dayOfMonth: 28, startPeriod: months[0], autoReverse: false,
        lines: [{ accountNumber: '6200', debit: usd(tax), credit: 0 }, { accountNumber: '2100', debit: 0, credit: usd(tax) }] });
      postRecurring(s, riley, { templateId: tpl.id, period: m });
      postEntry(s, riley, { entityId: e, date: `${m}-01`, memo: `Mortgage payment — ${m}`, idempotencyKey: `debt:${e}:${m}`, lines: [{ accountNumber: '7000', debit: usd(interest), memo: 'Interest' }, { accountNumber: '2600', debit: usd(principal), memo: 'Principal' }, { accountNumber: '1000', credit: usd(interest + principal), memo: 'LOAN PAYMENT' }] });
    }
  }
  // Owner distribution from Geneva (reduces the owners' investment accounts; eliminates on consolidation).
  postEntry(s, riley, { entityId: 'E-GENEVA', date: '2026-10-20', memo: 'Q3 owner distribution', idempotencyKey: 'dist:geneva:q3', lines: [{ accountNumber: '3100', debit: usd(120000), counterpartyEntityId: 'E-HOLD' }, { accountNumber: '3100', debit: usd(30000), counterpartyEntityId: 'E-DEP' }, { accountNumber: '1000', credit: usd(150000), memo: 'DISTRIBUTION' }] });
  postEntry(s, riley, { entityId: 'E-HOLD', date: '2026-10-20', memo: 'Q3 distribution received — Geneva Industrial SPE', idempotencyKey: 'dist:geneva:q3:hold', lines: [{ accountNumber: '1000', debit: usd(120000), memo: 'DISTRIBUTION' }, { accountNumber: '1800', credit: usd(120000), counterpartyEntityId: 'E-GENEVA' }] });
  postEntry(s, riley, { entityId: 'E-DEP', date: '2026-10-20', memo: 'Q3 distribution received — Geneva Industrial SPE', idempotencyKey: 'dist:geneva:q3:dep', lines: [{ accountNumber: '1000', debit: usd(30000), memo: 'DISTRIBUTION' }, { accountNumber: '1800', credit: usd(30000), counterpartyEntityId: 'E-GENEVA' }] });

  // ---------- Service companies ----------
  const stone = createCustomer(s, riley, { name: 'Stonebridge Partners (fictional client)', type: 'customer', entityId: 'E-DEV' });
  const i1 = createInvoice(s, riley, { customerId: stone.id, date: '2026-10-01', dueDate: '2026-10-31', description: 'Development management fee — Q3', lines: [{ accountNumber: '4200', amount: usd(85000), description: 'Development fee' }] });
  receivePayment(s, riley, { customerId: stone.id, date: '2026-10-22', amount: usd(85000), bankAccountId: 'BANK-DEV', reference: 'WIRE', applications: [{ invoiceId: i1.id, amount: usd(85000) }] });
  createInvoice(s, riley, { customerId: stone.id, date: '2026-12-15', dueDate: '2027-01-14', description: 'Development management fee — Q4', lines: [{ accountNumber: '4200', amount: usd(85000), description: 'Development fee' }] });
  const hoa = createCustomer(s, riley, { name: 'Canyon Ridge Owners Association (fictional client)', type: 'customer', entityId: 'E-MGMT' });
  for (const m of months) {
    const inv = createInvoice(s, riley, { customerId: hoa.id, date: `${m}-01`, dueDate: `${m}-15`, description: `Management fee — ${m}`, lines: [{ accountNumber: '4300', amount: usd(12500), description: 'Management fee' }] });
    if (m !== '2026-12') receivePayment(s, riley, { customerId: hoa.id, date: `${m}-12`, amount: usd(12500), bankAccountId: 'BANK-MGMT', reference: 'CHECK', applications: [{ invoiceId: inv.id, amount: usd(12500) }] });
  }
  for (const m of ['2026-10', '2026-11', '2026-12'])
    bill({ entityId: 'E-DEV', vendorId: V.payroll, invoiceNumber: `KPS-${m.replace('-', '')}`, invoiceDate: `${m}-25`, description: `Payroll funding — ${m}`, lines: [{ accountNumber: '6600', amount: usd(48000), description: 'Salaries and payroll taxes' }] }, m === '2026-12' ? 'awaiting' : 'paid', `${m}-27`);

  // ---------- Bank activity: cleared items are matched; December items after the 15th are left outstanding ----------
  const CUTOFF = '2026-12-15';
  for (const b of s.bankAccounts) {
    for (const c of cashLines(s, b.id)) {
      if (c.je.date > CUTOFF) continue;
      const opening = c.je.kind === 'opening';
      const t = addBankTxn(s, riley, { bankAccountId: b.id, date: opening ? c.je.date : addDays(c.je.date, 1), amount: c.signed, description: opening ? 'OPENING BALANCE' : feedDescription(c), source: 'simulated_feed', simulatedFromLineId: c.line.id });
      acceptMatch(s, riley, t.id, c.line.id);
    }
  }
  // One December check has reached the bank but is not matched yet, so the reconciliation screen opens with a suggestion to review.
  for (const c of cashLines(s, 'BANK-GENEVA').filter((x) => !x.reconciled))
    addBankTxn(s, riley, { bankAccountId: 'BANK-GENEVA', date: addDays(c.je.date, 2), amount: c.signed, description: `CHECK PAID FRONT RANGE UTILITIES [SIMULATED ${c.line.id}]`, source: 'simulated_feed', simulatedFromLineId: c.line.id });
  addBankTxn(s, riley, { bankAccountId: 'BANK-PAYSON', date: '2026-12-18', amount: usd(-45), description: 'MONTHLY ANALYSIS FEE [SIMULATED]', source: 'simulated_feed' });
  addBankTxn(s, riley, { bankAccountId: 'BANK-GENEVA', date: '2026-12-19', amount: usd(-30), description: 'WIRE FEE [SIMULATED]', source: 'simulated_feed' });

  // ---------- AP corrections ----------
  // A lost check: Freedom's December utilities check is voided and paid again. The bill, both payments and all three entries stay on record.
  const lost = s.payments.find((p) => p.billId === s.bills.find((b) => b.invoiceNumber === 'FRU-F-202612')!.id)!;
  voidPayment(s, riley, { paymentId: lost.id, date: '2026-12-28', reason: 'Check lost in the mail; stop payment placed' });
  payBill(s, riley, { billId: lost.billId, amount: lost.amount, date: '2026-12-29', method: 'check', bankAccountId: lost.bankAccountId, reference: 'CHECK-REISSUE' });
  // A vendor credit: the insurer reduced Geneva's December premium. Approved, then applied against the December bill.
  const memo = createCredit(s, avery, { entityId: 'E-GENEVA', vendorId: V.insurance, number: 'SPI-CM-1187', date: '2026-12-10', description: 'Premium adjustment after loss-run review', kind: 'credit_memo',
    lines: [{ accountNumber: '6300', amount: usd(600), description: 'Premium adjustment' }] });
  approveCredit(s, riley, { creditId: memo.id });
  applyCredit(s, riley, { creditId: memo.id, applications: [{ billId: s.bills.find((b) => b.invoiceNumber === 'SPI-G-202612')!.id, amount: usd(600) }] });
  // A back-charge to the general contractor, approved by the project manager and left for the controller to approve.
  const back = createCredit(s, avery, { entityId: P, vendorId: V.gc, number: 'BC-PF-001', date: '2026-12-18', description: 'Damaged curb and gutter repaired by others', kind: 'back_charge',
    lines: [{ accountNumber: '1510', amount: usd(12000), description: 'Curb and gutter repair back-charged', projectId: payson, costCodeId: cc('03-100'), contractId: gc }] });
  approveCredit(s, morgan, { creditId: back.id });
  // Compliance: the W-9 rule is tightened from "warn" to "block" in December, which puts Clearview Janitorial (no W-9) on hold.
  setComplianceRule(s, riley, { rule: 'w9', mode: 'block' });

  // ---------- Cash forecast for Payson (projections only; nothing here posts) ----------
  // Owners have committed $4.8M of equity, and the lender funds only after that equity is in.
  setCommittedEquity(s, riley, { projectId: payson, amount: usd(4800000) });
  setFundingRule(s, riley, { loanId: 'LOAN-PAYSON', rule: 'equity_first' });
  // The schedule: tilt-up panels are spread by hand (heavy in January), the trades that follow get their own windows,
  // and every other cost code is left on the default even spread to target completion.
  const NOW = '2026-12', toGo = (c: string) => budgetReport(s, payson).rows.find((r) => r.costCode.code === c)!.toComplete;
  saveSpread(s, morgan, { projectId: payson, costCodeId: cc('04-300'), mode: 'manual', startPeriod: '2027-01', endPeriod: '2027-03',
    months: [{ period: '2027-01', amount: usd(610000) }, { period: '2027-02', amount: usd(470000) }, { period: '2027-03', amount: toGo('04-300') - usd(1080000) }] }, NOW);
  for (const [c, from, to] of [['04-200', '2027-01', '2027-02'], ['05-100', '2027-02', '2027-04'], ['06-100', '2027-03', '2027-06'], ['06-200', '2027-03', '2027-06'], ['06-300', '2027-03', '2027-05'], ['06-400', '2027-04', '2027-06'], ['07-100', '2027-06', '2027-08'], ['07-200', '2027-07', '2027-08']])
    saveSpread(s, morgan, { projectId: payson, costCodeId: cc(c), mode: 'even', startPeriod: from, endPeriod: to }, NOW);

  // An auto-reversing accrual left for a person to review on the Recurring Entries page (nothing is posted for it here).
  createTemplate(s, riley, { entityId: 'E-MGMT', name: 'Unbilled software subscriptions', memo: 'Accrue software subscriptions not yet invoiced', frequency: 'monthly', dayOfMonth: 15, startPeriod: '2026-12', autoReverse: true,
    lines: [{ accountNumber: '6600', debit: usd(1850), credit: 0, memo: 'Estimate' }, { accountNumber: '2100', debit: 0, credit: usd(1850) }] });

  // ---------- Fixed asset register: the two stabilized properties, listed so the register equals their opening ledger balances ----------
  const asset = (entityId: ID, propertyId: ID, name: string, category: Parameters<typeof registerAsset>[2]['category'], cost: number, inService: string, life: number, opening: number) =>
    registerAsset(s, riley, { entityId, propertyId, name, category, cost: usd(cost), inServiceDate: inService, usefulLifeMonths: life, openingAccumulated: usd(opening), openingAsOf: opening ? '2026-06' : '' });
  asset('E-GENEVA', 'PROP-GENEVA', 'Geneva Industrial — Land', 'land', 6000000, '2024-07-15', 0, 0);
  asset('E-GENEVA', 'PROP-GENEVA', 'Geneva Industrial — Building shell', 'structure', 20800000, '2024-07-15', 468, 1000000);
  asset('E-GENEVA', 'PROP-GENEVA', 'Geneva Industrial — Roof', 'roof', 1800000, '2024-07-15', 240, 170000);
  asset('E-GENEVA', 'PROP-GENEVA', 'Geneva Industrial — Building systems', 'systems', 2200000, '2024-07-15', 180, 280000);
  asset('E-GENEVA', 'PROP-GENEVA', 'Geneva Industrial — Site improvements', 'site', 1200000, '2024-07-15', 180, 150000);
  asset('E-FREEDOM', 'PROP-FREEDOM', 'Freedom Office — Land', 'land', 1500000, '2023-10-01', 0, 0);
  asset('E-FREEDOM', 'PROP-FREEDOM', 'Freedom Office — Building shell', 'structure', 6300000, '2023-10-01', 468, 400000);
  asset('E-FREEDOM', 'PROP-FREEDOM', 'Freedom Office — Roof', 'roof', 600000, '2023-10-01', 240, 70000);
  asset('E-FREEDOM', 'PROP-FREEDOM', 'Freedom Office — Building systems', 'systems', 1000000, '2023-10-01', 180, 130000);
  asset('E-FREEDOM', 'PROP-FREEDOM', 'Freedom Office — Tenant improvements', 'tenant_improvements', 500000, '2023-10-01', 120, 100000);
  // Depreciation is run month by month for July–October. November is left for a person to review and post.
  for (const period of ['2026-07', '2026-08', '2026-09', '2026-10']) for (const e of ['E-GENEVA', 'E-FREEDOM'])
    postDepreciation(s, riley, { entityId: e, period, expectedTotal: depreciationPreview(s, e, period).total });

  // Phase 4: a lease for each tenant, matching the rent and estimates already invoiced July to December, and a draft
  // reconciliation for Geneva's first half-year. Leases and a draft post nothing.
  { const t = (name: string) => s.customers.find((c) => c.name.startsWith(name))!.id;
    const L = (name: string, suite: string, sf: number, end: string, rent: number, cam: number, esc: number, deposit: number, pr?: number) => createLease(s, avery, { customerId: t(name), suite, sf, startDate: '2026-07-01', endDate: end, baseRent: usd(rent), escalationBps: esc, freeRentMonths: 0, recovery: 'nnn', camEstimate: usd(cam), securityDeposit: usd(deposit), ...(pr ? { proRataBps: pr } : {}) });
    L('Northwind', 'A', 110000, '2031-05-31', 92000, 18500, 300, 92000); L('Cobalt', 'B', 68000, '2029-02-28', 61000, 12200, 300, 61000); L('Alpine', 'C', 34000, '2027-08-31', 38500, 7700, 250, 38500, 1603);
    L('Lakeshore', '200', 21000, '2028-11-30', 34000, 6100, 300, 34000); L('Brightpath', '110', 16500, '2030-03-31', 27500, 4900, 300, 27500);
    prepareCam(s, avery, { propertyId: 'PROP-GENEVA', fromDate: '2026-07-01', toDate: '2026-12-31' }); }
  // Operating budgets for Geneva (fictional plans; nothing posts). 2026 covers July to December, when these books begin, and is
  // approved; 2027 is a draft whose recoverable expenses run ahead of the estimates in the leases.
  { const half = (n: number) => [0, 0, 0, 0, 0, 0, ...Array<number>(6).fill(usd(n))], full = (n: number) => Array<number>(12).fill(usd(n));
    const b26 = saveOperatingBudget(s, avery, { entityId: 'E-GENEVA', year: 2026, note: 'July to December; the books begin 1 July', lines: [['4000', 191500], ['4100', 38400], ['6000', 9500], ['6100', 3000], ['6200', 17650], ['6300', 7400], ['7000', 92625], ['7100', 71200]].map(([a, n]) => ({ accountNumber: String(a), months: half(Number(n)) })) });
    approveOperatingBudget(s, U('U-JORDAN'), { budgetId: b26.id });
    saveOperatingBudget(s, avery, { entityId: 'E-GENEVA', year: 2027, note: 'First draft', lines: [{ accountNumber: '4000', months: [...Array<number>(6).fill(usd(191500)), ...Array<number>(6).fill(usd(196000))] },
      ...[['4100', 38400], ['6000', 10200], ['6100', 4500], ['6200', 18400], ['6300', 7700], ['7000', 92000], ['7100', 71200]].map(([a, n]) => ({ accountNumber: String(a), months: full(Number(n)) }))] }); }

  // Phase 4: repayment terms and covenants on the two permanent loans. The payments keep the amounts already on file, the
  // first payment tracked here is January's, and no covenant test has been saved, so nothing is posted.
  setLoanTerms(s, riley, { loanId: 'LOAN-GENEVA', amortMonths: 360, scheduleStart: '2027-01-01', payment: usd(112025) });
  setLoanTerms(s, riley, { loanId: 'LOAN-FREEDOM', amortMonths: 300, scheduleStart: '2027-01-01', payment: usd(38567) });
  setCovenant(s, riley, { loanId: 'LOAN-GENEVA', kind: 'dscr_min', threshold: 12500, frequency: 'quarterly', note: 'Tested on trailing results each quarter' });
  setCovenant(s, riley, { loanId: 'LOAN-GENEVA', kind: 'ltv_max', threshold: 6500, frequency: 'annual' });
  setCovenant(s, riley, { loanId: 'LOAN-FREEDOM', kind: 'dscr_min', threshold: 12000, frequency: 'quarterly' });
  setCovenant(s, riley, { loanId: 'LOAN-FREEDOM', kind: 'debt_yield_min', threshold: 900, frequency: 'annual' });
  setCovenant(s, riley, { loanId: 'LOAN-FREEDOM', kind: 'liquidity_min', threshold: usd(500000), frequency: 'quarterly', note: 'Borrower to hold unrestricted cash' });

  // Phase 4: outside investors in the equity vehicle (E-DEP). Its $5,135,000 of capital already in the ledger is assigned
  // to them; a capital call has been issued and a distribution proposed. Neither posts anything until money is recorded.
  { const jordan = U('U-JORDAN'), dep = 'E-DEP';
    const aspen = createInvestor(s, riley, { name: 'Aspen Ridge Capital LP (fictional)', kind: 'fund', contact: 'investor-relations@aspenridge.example' }).id;
    const harmon = createInvestor(s, riley, { name: 'Harmon Family Trust (fictional)', kind: 'trust' }).id, sponsor = createInvestor(s, riley, { name: 'Sponsor co-investment (fictional)', kind: 'sponsor' }).id;
    setCommitment(s, riley, { entityId: dep, investorId: aspen, committed: usd(4000000), ownershipBps: 5000, date: '2026-06-30', openingContributed: usd(2567500) });
    setCommitment(s, riley, { entityId: dep, investorId: harmon, committed: usd(2400000), ownershipBps: 3000, date: '2026-06-30', openingContributed: usd(1540500) });
    setCommitment(s, riley, { entityId: dep, investorId: sponsor, committed: usd(1600000), ownershipBps: 2000, date: '2026-06-30', openingContributed: usd(1027000) });
    const c1 = createCapitalCall(s, riley, { entityId: dep, date: '2026-12-20', dueDate: '2027-01-10', purpose: 'Equity for the Valley Grove construction start', total: usd(500000) });
    issueCapitalCall(s, jordan, { callId: c1.id });
    // Waterfall terms for the vehicle: 8% preferred return, capital back, then 20% to the sponsor. Entered by a person; fictional.
    // Cash forecast settings (fictional): minimum cash for three entities and one planned payment. Nothing posts.
    setCashMinimum(s, riley, { entityId: 'E-GENEVA', minimum: usd(250000) }); setCashMinimum(s, riley, { entityId: 'E-FREEDOM', minimum: usd(500000) }); setCashMinimum(s, riley, { entityId: 'E-VG', minimum: usd(250000) });
    addCashPlanItem(s, avery, { entityId: 'E-GENEVA', date: '2027-04-15', direction: 'out', amount: usd(185000), description: 'Roof section replacement, building A (fictional)' });
    // Saved report definitions and one package (they hold no figures; each is rerun when opened).
    { const ids = [saveReport(s, avery, { name: 'Geneva income statement, year to date', type: 'income_statement', entityIds: ['E-GENEVA'], period: 'ytd' }), saveReport(s, avery, { name: 'Geneva budget vs actual', type: 'budget_vs_actual', entityIds: ['E-GENEVA'], period: 'ytd' }),
        saveReport(s, avery, { name: 'Operating properties rent roll', type: 'rent_roll', entityIds: ['E-GENEVA', 'E-FREEDOM'], period: 'month' }), saveReport(s, riley, { name: 'Consolidated balance sheet', type: 'balance_sheet', entityIds: [], period: 'month' }),
        saveReport(s, riley, { name: 'Portfolio cash forecast', type: 'cash_forecast', entityIds: [], period: 'month' }), saveReport(s, riley, { name: 'Portfolio analytics', type: 'portfolio', entityIds: [], period: 'month' })].map((r) => r.id);
      savePackage(s, riley, { name: 'Month-end package', reportIds: ids }); }
    // Two transfers with the owner entities, requested and waiting for approval (fictional). A request posts nothing.
    requestTransfer(s, avery, { entityId: 'E-VG', kind: 'contribution', date: '2027-01-15', total: usd(1000000), memo: 'Equity for the January and February draws' });
    requestTransfer(s, avery, { entityId: 'E-GENEVA', kind: 'distribution', date: '2027-01-20', total: usd(300000), memo: 'Fourth-quarter distribution of operating cash' });
    setWaterfallTerms(s, riley, { entityId: dep, active: true, prefRateBps: 800, startDate: '2026-07-01', catchUpBps: 0, promoteBps: 2000, sponsorInvestorId: sponsor, note: 'Fictional terms for the demonstration' });
    proposeDistribution(s, riley, { entityId: dep, date: '2026-12-28', kind: 'waterfall', total: usd(120000), memo: 'Fourth-quarter distribution of operating cash' }); }

  // Month-end accrual: December's worksheet for Payson, prepared and submitted by the project manager, waiting for the
  // controller. Nothing is posted until it is approved, so the demo ledger is unchanged.
  const dec = saveAccrual(s, morgan, { projectId: payson, period: '2026-12', lines: [
    { contractId: gc, costCodeId: cc('04-300'), pctBps: 6200 }, { contractId: gc, costCodeId: cc('04-200'), pctBps: 8800 },
    { contractId: gc, costCodeId: cc('03-100'), earned: usd(1190000) }, { contractId: pArch, costCodeId: cc('02-100'), pctBps: 8000 },
    { costCodeId: cc('08-200'), amount: usd(4200), description: 'December counsel time, not yet invoiced' }] });
  submitAccrual(s, morgan, { worksheetId: dec.id });

  for (const e of s.entities) closePeriod(s, riley, e.id, '2026-10');
  return s;
}
