// The complete list of state-changing operations the server accepts. Each command names one engine function;
// there is no generic "write a row" command. Inputs are shape-checked here and rule-checked by the engine.
import { createEntity, setApprovalTiers, updateUserAccess } from './domain/admin';
import { approveBill, createBill, createVendor, payBill, rejectBill, scheduleBill, submitBill, verifyVendorBank, overrideSovLine } from './domain/ap';
import { createCustomer, createInvoice, receivePayment } from './domain/ar';
import { acceptMatch, addBankTxn, categorizeTxn, createBankAccount, importCsv, intercompanyTransfer, simulateFeed, unmatch } from './domain/banking';
import { applyCredit, approveCredit, createCredit, rejectCredit, resolveBankReview, setComplianceRule, updateVendorCompliance, voidPayment } from './domain/apCorrections';
import { approveBudgetTransfer, markBoughtOut, convertPotential, dropPotential, proposeBudgetTransfer, raisePotential, rejectBudgetTransfer, setContingencyAlert, updatePotential } from './domain/commitments';
import { clearSpread, saveSpread, setCommittedEquity, setForecastHoldback, setFundingRule, setPaymentLag } from './domain/cashForecast';
import { receiveOnPo } from './domain/purchaseOrders';
import { approveCam, billMonth, createLease, discardCam, endLease, prepareCam } from './domain/leases';
import { recordLoanPayment, retireCovenant, saveCovenantTest, setCovenant, setLoanTerms, voidLoanPayment } from './domain/debt';
import { setWaterfallTerms } from './domain/waterfall';
import { recordPackage, removePackage, removeReport, savePackage, saveReport } from './domain/reports';
import { decideTransfer, requestTransfer, voidTransfer } from './domain/transfers';
import { addCashPlanItem, removeCashPlanItem, setCashMinimum } from './domain/portfolioCash';
import { approveOperatingBudget, discardOperatingBudget, saveOperatingBudget, setVarianceNote } from './domain/opBudget';
import { createCapitalCall, createInvestor, decideDistribution, issueCapitalCall, payDistribution, proposeDistribution, receiveCapital, setCommitment, voidCapitalCall, voidDistribution } from './domain/equity';
import { importAccounts, importBudget, importOpeningBalances } from './domain/imports';
import { allocateBillLine, recordStored, reverseAllocation } from './domain/allocations';
import { approveAccrual, returnAccrual, saveAccrual, submitAccrual, voidAccrual } from './domain/accruals';
import { nextId } from './domain/core';
import { closePeriod, createAccount, postManualEntry, reopenPeriod, reverseEntry, setAccountActive } from './domain/ledger';
import { addChangeOrder, clearForecastOverride, createContract, createProject, decideChangeOrder, overrideForecast, reviseBudget, setBudget } from './domain/projects';
import { createDraw, fundDraw, lenderApproveDraw, submitDraw, updateDraw, voidDraw } from './domain/draws';
import { approveRelease, rejectRelease, requestRelease } from './domain/retainage';
import { approveTransfer, disposeAsset, postDepreciation, proposeTransfer, registerAsset, rejectTransfer } from './domain/fixedAssets';
import { postInterest } from './domain/interest';
import { createTemplate, postRecurring, setTemplateActive, skipRecurring } from './domain/recurring';
import { DomainError, type State, type User } from './domain/types';
import { closeYear, decideReopen, requestReopen } from './domain/yearEnd';
import { markWaiverReceived, recordWaiver } from './domain/waivers';

/* eslint-disable @typescript-eslint/no-explicit-any */
type In = Record<string, any>;
/** s = string, i = whole number (cents, basis points), n = number, b = boolean, a = array, o = object. A trailing ? marks it optional. */
type Shape = Record<string, 's' | 'i' | 'n' | 'b' | 'a' | 'o' | 's?' | 'i?' | 'n?' | 'b?' | 'a?'>;
interface Command { shape: Shape; run(s: State, actor: User, input: In): unknown }

function check(name: string, input: unknown, shape: Shape): In {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new DomainError('bad_input', `${name}: input must be an object`);
  const inp = input as In;
  for (const k of Object.keys(inp)) if (!(k in shape)) throw new DomainError('bad_input', `${name}: unexpected field "${k}"`);
  for (const [k, spec] of Object.entries(shape)) {
    const v = inp[k], optional = spec.endsWith('?'), t = spec[0];
    if (v === undefined || v === null) { if (optional) { delete inp[k]; continue; } throw new DomainError('bad_input', `${name}: "${k}" is required`); }
    const ok = t === 's' ? typeof v === 'string' && v.length <= 20000 : t === 'i' ? Number.isSafeInteger(v) : t === 'n' ? typeof v === 'number' && Number.isFinite(v)
      : t === 'b' ? typeof v === 'boolean' : t === 'a' ? Array.isArray(v) && v.length <= 500 : typeof v === 'object' && !Array.isArray(v);
    if (!ok) throw new DomainError('bad_input', `${name}: "${k}" has the wrong type`);
  }
  return inp;
}

export const COMMANDS: Record<string, Command> = {
  'entity.create': { shape: { name: 's', kind: 's', description: 's' }, run: (s, a, i) => createEntity(s, a, i as any) },
  'user.updateAccess': { shape: { userId: 's', roles: 'a', entityIds: 'o' }, run: (s, a, i) => updateUserAccess(s, a, i.userId, i.roles, i.entityIds.all ? 'all' : i.entityIds.ids) },
  'workflow.setTiers': { shape: { tiers: 'a' }, run: (s, a, i) => setApprovalTiers(s, a, i.tiers) },
  'account.create': { shape: { entityId: 's', number: 's', name: 's', type: 's' }, run: (s, a, i) => createAccount(s, a, i as any) },
  'account.setActive': { shape: { id: 's', active: 'b' }, run: (s, a, i) => setAccountActive(s, a, i.id, i.active) },
  // The kind is limited to standard or adjusting here: a client can never post a closing entry or reach a closed period.
  'journal.postManual': { shape: { entityId: 's', date: 's', memo: 's', kind: 's?', lines: 'a', autoReverse: 'b?' }, run: (s, a, i) => postManualEntry(s, a, { entityId: i.entityId, date: i.date, memo: i.memo, kind: i.kind === 'adjusting' ? 'adjusting' : 'standard', lines: i.lines, autoReverse: i.autoReverse === true }) },
  'journal.reverse': { shape: { jeId: 's', date: 's', reason: 's' }, run: (s, a, i) => reverseEntry(s, a, i.jeId, i.date, i.reason) },
  'period.close': { shape: { entityId: 's', through: 's' }, run: (s, a, i) => closePeriod(s, a, i.entityId, i.through) },
  'period.reopen': { shape: { entityId: 's', through: 's?' }, run: (s, a, i) => reopenPeriod(s, a, i.entityId, i.through ?? null) },
  'intercompany.transfer': { shape: { fromEntityId: 's', toEntityId: 's', amount: 'i', date: 's', memo: 's' }, run: (s, a, i) => intercompanyTransfer(s, a, i as any) },
  // bankVerified is forced false here as well as in the engine: a client can never create a pre-verified vendor.
  'vendor.create': { shape: { name: 's', category: 's', w9OnFile: 'b', is1099: 'b', coiExpires: 's?', defaultAccountNumber: 's?' }, run: (s, a, i) => createVendor(s, a, { ...(i as any), bankVerified: false }) },
  'vendor.verifyBank': { shape: { vendorId: 's' }, run: (s, a, i) => verifyVendorBank(s, a, i.vendorId) },
  'bill.create': { shape: { entityId: 's', vendorId: 's', invoiceNumber: 's', invoiceDate: 's', dueDate: 's', description: 's', lines: 'a', retainageBps: 'i?', sourceText: 's?', submit: 'b?' },
    run: (s, a, i) => { const { submit, ...input } = i; const b = createBill(s, a, input as any); if (submit) submitBill(s, a, b.id); return b; } },
  'bill.submit': { shape: { billId: 's' }, run: (s, a, i) => submitBill(s, a, i.billId) },
  'bill.approve': { shape: { billId: 's' }, run: (s, a, i) => approveBill(s, a, i.billId) },
  'bill.overrideLine': { shape: { billId: 's', reason: 's' }, run: (s, a, i) => overrideSovLine(s, a, i as any) },
  'bill.reject': { shape: { billId: 's', reason: 's', as: 's?' }, run: (s, a, i) => rejectBill(s, a, i.billId, i.reason, i.as === 'disputed' ? 'disputed' : 'rejected') },
  'bill.schedule': { shape: { billId: 's', date: 's' }, run: (s, a, i) => scheduleBill(s, a, i.billId, i.date) },
  'bill.pay': { shape: { billId: 's', amount: 'i', date: 's', method: 's', bankAccountId: 's', reference: 's', acknowledgeMissingWaiver: 'b?', acknowledgeCompliance: 'b?', complianceOverrideReason: 's?' }, run: (s, a, i) => payBill(s, a, i as any) },
  'customer.create': { shape: { name: 's', type: 's', entityId: 's', propertyId: 's?', monthlyRent: 'i?', leaseEnd: 's?' }, run: (s, a, i) => createCustomer(s, a, i as any) },
  'invoice.create': { shape: { customerId: 's', date: 's', dueDate: 's', description: 's', lines: 'a' }, run: (s, a, i) => createInvoice(s, a, i as any) },
  'receipt.record': { shape: { customerId: 's', date: 's', amount: 'i', bankAccountId: 's', reference: 's', applications: 'a' }, run: (s, a, i) => receivePayment(s, a, i as any) },
  'bank.createAccount': { shape: { entityId: 's', name: 's', institution: 's', last4: 's', restricted: 'b' }, run: (s, a, i) => createBankAccount(s, a, i as any) },
  // A client may only add items as "manual"; feed and CSV sources are set by their own commands.
  'bank.addTxn': { shape: { bankAccountId: 's', date: 's', amount: 'i', description: 's' }, run: (s, a, i) => addBankTxn(s, a, { bankAccountId: i.bankAccountId, date: i.date, amount: i.amount, description: i.description, source: 'manual' }) },
  'bank.importCsv': { shape: { bankAccountId: 's', text: 's' }, run: (s, a, i) => importCsv(s, a, i.bankAccountId, i.text) },
  'bank.simulateFeed': { shape: { bankAccountId: 's' }, run: (s, a, i) => simulateFeed(s, a, i.bankAccountId) },
  'bank.acceptMatch': { shape: { txnId: 's', lineId: 's' }, run: (s, a, i) => acceptMatch(s, a, i.txnId, i.lineId) },
  'bank.unmatch': { shape: { txnId: 's' }, run: (s, a, i) => unmatch(s, a, i.txnId) },
  'bank.categorize': { shape: { txnId: 's', accountNumber: 's', memo: 's' }, run: (s, a, i) => categorizeTxn(s, a, i.txnId, i.accountNumber, i.memo) },
  'project.create': { shape: { entityId: 's', name: 's', location: 's', propertyType: 's', acres: 'n', sf: 'n', startDate: 's', targetCompletion: 's', lender: 's?', status: 's' }, run: (s, a, i) => createProject(s, a, { ...(i as any), managerUserId: a.id }) },
  'budget.set': { shape: { projectId: 's', costCodeId: 's', original: 'i' }, run: (s, a, i) => setBudget(s, a, i.projectId, i.costCodeId, i.original) },
  'budget.revise': { shape: { projectId: 's', costCodeId: 's', amount: 'i', date: 's', memo: 's' }, run: (s, a, i) => reviseBudget(s, a, i.projectId, i.costCodeId, i.amount, i.date, i.memo) },
  'contract.create': { shape: { projectId: 's', vendorId: 's', number: 's', title: 's', type: 's', lines: 'a', retainageBps: 'i', status: 's', date: 's' }, run: (s, a, i) => createContract(s, a, i as any) },
  'changeOrder.add': { shape: { contractId: 's', number: 's', costCodeId: 's', amount: 'i', description: 's', date: 's' }, run: (s, a, i) => addChangeOrder(s, a, i as any) },
  'changeOrder.decide': { shape: { coId: 's', decision: 's' }, run: (s, a, i) => decideChangeOrder(s, a, i.coId, i.decision === 'approved' ? 'approved' : 'rejected') },
  // ---- Phase 2: retainage release, lien waivers, construction draws
  'retainage.request': { shape: { contractId: 's', amount: 'i?', bps: 'i?', date: 's', note: 's' }, run: (s, a, i) => requestRelease(s, a, i as any) },
  'retainage.approve': { shape: { releaseId: 's', acknowledgeMissingWaiver: 'b?' }, run: (s, a, i) => approveRelease(s, a, i as any) },
  'retainage.reject': { shape: { releaseId: 's', reason: 's' }, run: (s, a, i) => rejectRelease(s, a, i.releaseId, i.reason) },
  'waiver.record': { shape: { billId: 's?', contractId: 's?', type: 's', scope: 's', amount: 'i', throughDate: 's', received: 'b', note: 's?' }, run: (s, a, i) => recordWaiver(s, a, i as any) },
  'waiver.markReceived': { shape: { waiverId: 's', date: 's' }, run: (s, a, i) => markWaiverReceived(s, a, i.waiverId, i.date) },
  'draw.create': { shape: { projectId: 's', date: 's', billIds: 'a', loanAmount: 'i?', note: 's' }, run: (s, a, i) => createDraw(s, a, i as any) },
  'draw.update': { shape: { drawId: 's', billIds: 'a', loanAmount: 'i', date: 's', note: 's' }, run: (s, a, i) => updateDraw(s, a, i as any) },
  // Submitting, recording lender approval and funding are separate, role-restricted human steps. No AI agent can reach them.
  'draw.submit': { shape: { drawId: 's', acknowledgeMissingWaivers: 'b?' }, run: (s, a, i) => submitDraw(s, a, i as any) },
  'draw.lenderApprove': { shape: { drawId: 's', date: 's' }, run: (s, a, i) => lenderApproveDraw(s, a, i as any) },
  'draw.fund': { shape: { drawId: 's', date: 's' }, run: (s, a, i) => fundDraw(s, a, i as any) },
  'draw.void': { shape: { drawId: 's', reason: 's' }, run: (s, a, i) => voidDraw(s, a, i as any) },
  'forecast.override': { shape: { projectId: 's', costCodeId: 's', toComplete: 'i', reason: 's' }, run: (s, a, i) => overrideForecast(s, a, i as any) },
  'forecast.clear': { shape: { projectId: 's', costCodeId: 's' }, run: (s, a, i) => clearForecastOverride(s, a, i as any) },
  // ---- Phase 3: capitalized interest, placing in service, fixed assets. Each posts only when a person runs it; the
  // amount that person reviewed travels with the command and a changed calculation is refused.
  'interest.post': { shape: { loanId: 's', period: 's', paidFrom: 's', expectedAmount: 'i', rateBps: 'i?' }, run: (s, a, i) => postInterest(s, a, i as any) },
  'transfer.propose': { shape: { projectId: 's', date: 's', disposition: 's', components: 'a', note: 's' }, run: (s, a, i) => proposeTransfer(s, a, i as any) },
  'transfer.approve': { shape: { transferId: 's' }, run: (s, a, i) => approveTransfer(s, a, i as any) },
  'transfer.reject': { shape: { transferId: 's', reason: 's' }, run: (s, a, i) => rejectTransfer(s, a, i as any) },
  'asset.register': { shape: { entityId: 's', name: 's', category: 's', cost: 'i', inServiceDate: 's', usefulLifeMonths: 'i', openingAccumulated: 'i', openingAsOf: 's', propertyId: 's?' }, run: (s, a, i) => registerAsset(s, a, i as any) },
  'depreciation.post': { shape: { entityId: 's', period: 's', expectedTotal: 'i' }, run: (s, a, i) => postDepreciation(s, a, i as any) },
  'asset.dispose': { shape: { assetId: 's', date: 's', proceeds: 'i', note: 's' }, run: (s, a, i) => disposeAsset(s, a, i as any) },
  'year.close': { shape: { entityId: 's', fiscalYear: 'i' }, run: (s, a, i) => closeYear(s, a, i as any) },
  'year.requestReopen': { shape: { closeId: 's', reason: 's' }, run: (s, a, i) => requestReopen(s, a, i as any) },
  'year.decideReopen': { shape: { closeId: 's', approve: 'b' }, run: (s, a, i) => decideReopen(s, a, i as any) },
  'recurring.create': { shape: { entityId: 's', name: 's', memo: 's', frequency: 's', dayOfMonth: 'i', startPeriod: 's', endPeriod: 's?', autoReverse: 'b', lines: 'a' }, run: (s, a, i) => createTemplate(s, a, i as any) },
  'recurring.setActive': { shape: { templateId: 's', active: 'b' }, run: (s, a, i) => setTemplateActive(s, a, i as any) },
  'recurring.post': { shape: { templateId: 's', period: 's', lines: 'a?' }, run: (s, a, i) => postRecurring(s, a, i as any) },
  'recurring.skip': { shape: { templateId: 's', period: 's', reason: 's' }, run: (s, a, i) => skipRecurring(s, a, i as any) },
  // ---- AP corrections and compliance. A correction never edits a posted entry; it posts another one.
  'payment.void': { shape: { paymentId: 's', date: 's', reason: 's', acknowledgeCleared: 'b?' }, run: (s, a, i) => voidPayment(s, a, i as any) },
  'bank.resolveReview': { shape: { txnId: 's', note: 's' }, run: (s, a, i) => resolveBankReview(s, a, i as any) },
  'credit.create': { shape: { entityId: 's', vendorId: 's', number: 's', date: 's', description: 's', kind: 's', lines: 'a' }, run: (s, a, i) => createCredit(s, a, i as any) },
  'credit.approve': { shape: { creditId: 's' }, run: (s, a, i) => approveCredit(s, a, i as any) },
  'credit.reject': { shape: { creditId: 's', reason: 's' }, run: (s, a, i) => rejectCredit(s, a, i as any) },
  'credit.apply': { shape: { creditId: 's', applications: 'a' }, run: (s, a, i) => applyCredit(s, a, i as any) },
  'vendor.updateCompliance': { shape: { vendorId: 's', w9OnFile: 'b', coiExpires: 's?' }, run: (s, a, i) => updateVendorCompliance(s, a, i as any) },
  'compliance.setRule': { shape: { rule: 's', mode: 's' }, run: (s, a, i) => setComplianceRule(s, a, i as any) },
  // ---- Commitment and budget control. Planning and budget records only: none of these posts to the general ledger.
  'pco.raise': { shape: { projectId: 's', costCodeId: 's', contractId: 's?', description: 's', amount: 'i', likelihood: 's', date: 's' }, run: (s, a, i) => raisePotential(s, a, i as any) },
  'pco.update': { shape: { potentialId: 's', amount: 'i', likelihood: 's', description: 's', contractId: 's?' }, run: (s, a, i) => updatePotential(s, a, i as any) },
  'pco.convert': { shape: { potentialId: 's', number: 's', date: 's', amount: 'i?', contractId: 's?' }, run: (s, a, i) => convertPotential(s, a, i as any) },
  'pco.drop': { shape: { potentialId: 's', reason: 's' }, run: (s, a, i) => dropPotential(s, a, i as any) },
  'project.setPaymentLag': { shape: { projectId: 's', months: 'i' }, run: (s, a, i) => setPaymentLag(s, a, i as any) },
  'loan.setForecastHoldback': { shape: { loanId: 's', amount: 'i' }, run: (s, a, i) => setForecastHoldback(s, a, i as any) },
  'bill.allocate': { shape: { billId: 's', lineId: 's', toEntityId: 's', amount: 'i', toAccountNumber: 's?', date: 's', memo: 's' }, run: (s, a, i) => allocateBillLine(s, a, i as any) },
  'bill.reverseAllocation': { shape: { allocationId: 's', date: 's', reason: 's' }, run: (s, a, i) => reverseAllocation(s, a, i as any) },
  'stored.record': { shape: { billId: 's', lineId: 's', date: 's', amount: 'i', location: 's?', note: 's?' }, run: (s, a, i) => recordStored(s, a, i as any) },
  'import.accounts': { shape: { entityId: 's', rows: 'a' }, run: (s, a, i) => importAccounts(s, a, i as any) },
  'import.openingBalances': { shape: { entityId: 's', date: 's', rows: 'a', memo: 's?' }, run: (s, a, i) => importOpeningBalances(s, a, i as any) },
  'import.budget': { shape: { projectId: 's', rows: 'a' }, run: (s, a, i) => importBudget(s, a, i as any) },
  'lease.create': { shape: { customerId: 's', suite: 's', sf: 'i', startDate: 's', endDate: 's', baseRent: 'i', escalationBps: 'i', freeRentMonths: 'i', recovery: 's', proRataBps: 'i?', camEstimate: 'i', securityDeposit: 'i', note: 's?' }, run: (s, a, i) => createLease(s, a, i as any) },
  'lease.end': { shape: { leaseId: 's', endDate: 's', reason: 's' }, run: (s, a, i) => endLease(s, a, i as any) },
  'lease.billMonth': { shape: { propertyId: 's', period: 's' }, run: (s, a, i) => billMonth(s, a, i as any) },
  'cam.prepare': { shape: { propertyId: 's', fromDate: 's', toDate: 's', accounts: 'a?' }, run: (s, a, i) => prepareCam(s, a, i as any) },
  'cam.approve': { shape: { reconciliationId: 's', date: 's' }, run: (s, a, i) => approveCam(s, a, i as any) },
  'cam.discard': { shape: { reconciliationId: 's' }, run: (s, a, i) => discardCam(s, a, i as any) },
  'loan.setTerms': { shape: { loanId: 's', amortMonths: 'i', scheduleStart: 's', payment: 'i?' }, run: (s, a, i) => setLoanTerms(s, a, i as any) },
  'loan.recordPayment': { shape: { loanId: 's', dueDate: 's', date: 's', bankAccountId: 's' }, run: (s, a, i) => recordLoanPayment(s, a, i as any) },
  'loan.voidPayment': { shape: { paymentId: 's', date: 's', reason: 's' }, run: (s, a, i) => voidLoanPayment(s, a, i as any) },
  'covenant.set': { shape: { loanId: 's', kind: 's', threshold: 'i', frequency: 's', note: 's?' }, run: (s, a, i) => setCovenant(s, a, i as any) },
  'covenant.retire': { shape: { covenantId: 's' }, run: (s, a, i) => retireCovenant(s, a, i as any) },
  'covenant.test': { shape: { covenantId: 's', asOf: 's', note: 's?' }, run: (s, a, i) => saveCovenantTest(s, a, i as any) },
  'investor.create': { shape: { name: 's', kind: 's', contact: 's?' }, run: (s, a, i) => createInvestor(s, a, i as any) },
  'equity.commit': { shape: { entityId: 's', investorId: 's', committed: 'i', ownershipBps: 'i', date: 's', openingContributed: 'i?' }, run: (s, a, i) => setCommitment(s, a, i as any) },
  'capitalCall.create': { shape: { entityId: 's', date: 's', dueDate: 's', purpose: 's', total: 'i', lines: 'a?' }, run: (s, a, i) => createCapitalCall(s, a, i as any) },
  'capitalCall.issue': { shape: { callId: 's' }, run: (s, a, i) => issueCapitalCall(s, a, i as any) },
  'capitalCall.void': { shape: { callId: 's', reason: 's' }, run: (s, a, i) => voidCapitalCall(s, a, i as any) },
  'capitalCall.receive': { shape: { callId: 's', investorId: 's', amount: 'i', date: 's', bankAccountId: 's', reference: 's?' }, run: (s, a, i) => receiveCapital(s, a, i as any) },
  'distribution.propose': { shape: { entityId: 's', date: 's', kind: 's', total: 'i', memo: 's' }, run: (s, a, i) => proposeDistribution(s, a, i as any) },
  'distribution.decide': { shape: { distributionId: 's', approve: 'b', note: 's?' }, run: (s, a, i) => decideDistribution(s, a, i as any) },
  'distribution.pay': { shape: { distributionId: 's', date: 's', bankAccountId: 's' }, run: (s, a, i) => payDistribution(s, a, i as any) },
  'waterfall.setTerms': { shape: { entityId: 's', active: 'b', prefRateBps: 'i', startDate: 's', catchUpBps: 'i', promoteBps: 'i', sponsorInvestorId: 's', note: 's?' }, run: (s, a, i) => setWaterfallTerms(s, a, i as any) },
  'opBudget.save': { shape: { entityId: 's', year: 'i', lines: 'a', note: 's?' }, run: (s, a, i) => saveOperatingBudget(s, a, i as any) },
  'opBudget.approve': { shape: { budgetId: 's' }, run: (s, a, i) => approveOperatingBudget(s, a, i as any) },
  'opBudget.discard': { shape: { budgetId: 's' }, run: (s, a, i) => discardOperatingBudget(s, a, i as any) },
  'opBudget.note': { shape: { entityId: 's', period: 's', accountNumber: 's', note: 's' }, run: (s, a, i) => setVarianceNote(s, a, i as any) },
  'cashPlan.addItem': { shape: { entityId: 's', date: 's', direction: 's', amount: 'i', description: 's' }, run: (s, a, i) => addCashPlanItem(s, a, i as any) },
  'cashPlan.removeItem': { shape: { itemId: 's' }, run: (s, a, i) => removeCashPlanItem(s, a, i as any) },
  'cashPlan.setMinimum': { shape: { entityId: 's', minimum: 'i' }, run: (s, a, i) => setCashMinimum(s, a, i as any) },
  'transfer.request': { shape: { entityId: 's', kind: 's', date: 's', total: 'i', memo: 's' }, run: (s, a, i) => requestTransfer(s, a, i as any) },
  'transfer.decide': { shape: { transferId: 's', approve: 'b', note: 's?', date: 's?' }, run: (s, a, i) => decideTransfer(s, a, i as any) },
  'transfer.void': { shape: { transferId: 's', date: 's', reason: 's' }, run: (s, a, i) => voidTransfer(s, a, i as any) },
  'report.save': { shape: { name: 's', type: 's', entityIds: 'a', period: 's' }, run: (s, a, i) => saveReport(s, a, i as any) },
  'report.remove': { shape: { reportId: 's' }, run: (s, a, i) => removeReport(s, a, i as any) },
  'package.save': { shape: { packageId: 's?', name: 's', reportIds: 'a' }, run: (s, a, i) => savePackage(s, a, i as any) },
  'package.remove': { shape: { packageId: 's' }, run: (s, a, i) => removePackage(s, a, i as any) },
  'package.record': { shape: { packageId: 's', asOf: 's', note: 's?' }, run: (s, a, i) => recordPackage(s, a, i as any) },
  'distribution.void': { shape: { distributionId: 's', date: 's', reason: 's' }, run: (s, a, i) => voidDistribution(s, a, i as any) },
  'po.receive': { shape: { contractId: 's', costCodeId: 's', date: 's', amount: 'i', note: 's?' }, run: (s, a, i) => receiveOnPo(s, a, i as any) },
  'accrual.save': { shape: { projectId: 's', period: 's', lines: 'a' }, run: (s, a, i) => saveAccrual(s, a, i as any) },
  'accrual.submit': { shape: { worksheetId: 's' }, run: (s, a, i) => submitAccrual(s, a, i as any) },
  'accrual.return': { shape: { worksheetId: 's', reason: 's' }, run: (s, a, i) => returnAccrual(s, a, i as any) },
  'accrual.approve': { shape: { worksheetId: 's' }, run: (s, a, i) => approveAccrual(s, a, i as any) },
  'accrual.void': { shape: { worksheetId: 's', reason: 's' }, run: (s, a, i) => voidAccrual(s, a, i as any) },
  'budget.transfer': { shape: { projectId: 's', fromCostCodeId: 's', toCostCodeId: 's', amount: 'i', date: 's', reason: 's' }, run: (s, a, i) => proposeBudgetTransfer(s, a, i as any) },
  'budget.approveTransfer': { shape: { transferId: 's' }, run: (s, a, i) => approveBudgetTransfer(s, a, i as any) },
  'budget.rejectTransfer': { shape: { transferId: 's', reason: 's' }, run: (s, a, i) => rejectBudgetTransfer(s, a, i as any) },
  'budget.markBoughtOut': { shape: { projectId: 's', costCodeId: 's', complete: 'b' }, run: (s, a, i) => markBoughtOut(s, a, i as any) },
  'project.setContingencyAlert': { shape: { projectId: 's', bps: 'i' }, run: (s, a, i) => setContingencyAlert(s, a, i as any) },
  // ---- Cash forecast. Projections only: nothing here posts to the ledger or changes the budget or commitments.
  'forecast.spread': { shape: { projectId: 's', costCodeId: 's', mode: 's', startPeriod: 's', endPeriod: 's', months: 'a?' }, run: (s, a, i) => saveSpread(s, a, i as any) },
  'forecast.clearSpread': { shape: { projectId: 's', costCodeId: 's' }, run: (s, a, i) => clearSpread(s, a, i as any) },
  'loan.setFundingRule': { shape: { loanId: 's', rule: 's', shareBps: 'i?' }, run: (s, a, i) => setFundingRule(s, a, i as any) },
  'project.setCommittedEquity': { shape: { projectId: 's', amount: 'i' }, run: (s, a, i) => setCommittedEquity(s, a, i as any) },
  // Records what an AI agent suggested and what the person did with it. Writes nothing else.
  'ai.log': { shape: { agent: 's', subject: 's', recommendation: 's', confidence: 'n', outcome: 's' },
    run: (s, _a, i) => { if (!['accepted', 'modified', 'rejected', 'info'].includes(i.outcome)) throw new DomainError('bad_input', 'ai.log: unknown outcome'); s.aiLog.push({ id: nextId(s, 'AI'), at: new Date().toISOString(), agent: i.agent.slice(0, 80), subject: i.subject.slice(0, 200), recommendation: i.recommendation.slice(0, 500), confidence: Math.max(0, Math.min(1, i.confidence)), outcome: i.outcome }); return null; } },
};

export function runCommand(s: State, actor: User, name: string, input: unknown): unknown {
  const cmd = Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!cmd) throw new DomainError('unknown_command', `Unknown command "${name}"`);
  return cmd.run(s, actor, check(name, input, cmd.shape));
}
