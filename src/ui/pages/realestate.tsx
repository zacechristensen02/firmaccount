import { LoanWorkbench } from './debt';
import { invoiceOpen } from '../../domain/ar';
import { daysBetween } from '../../domain/core';
import { incomeStatement, roleBalance } from '../../domain/ledger';
import { loanBalance, trailingQuarter } from '../../domain/metrics';
import { fmt } from '../../domain/money';
import { Badge, Card, Money, PageHead, Table } from '../components';
import { useCtx } from '../ctx';

const M = ({ v }: { v: number }) => <Money v={v} cents={false} />;

export function Portfolio() {
  const { s, scope, asOf, go } = useCtx();
  const q = trailingQuarter(asOf);
  const rows = s.properties.filter((p) => scope.includes(p.entityId)).map((p) => {
    const book = roleBalance(s, [p.entityId], ['land', 'building', 'accum_dep'], { to: asOf }), noi = incomeStatement(s, [p.entityId], q.from, q.to).noi * 4;
    const debt = roleBalance(s, [p.entityId], ['debt'], { to: asOf }), tenants = s.customers.filter((c) => c.propertyId === p.id);
    return { p, book, noi, debt, tenants: tenants.length, rent: tenants.reduce((a, c) => a + (c.monthlyRent ?? 0), 0) * 12 };
  });
  return (
    <div className="grid">
      <PageHead title="Property Portfolio" sub="Stabilized properties. Book value comes from the ledger; estimated market value is a management input and is shown separately." />
      <Card><Table rows={rows} onRow={(r) => go('statements', { entityId: r.p.entityId })} empty="No stabilized properties in this scope." cols={[
        { header: 'Property', cell: (r) => <><strong>{r.p.name}</strong><div className="muted small">{r.p.type} · {r.p.sf.toLocaleString()} SF · {s.entities.find((e) => e.id === r.p.entityId)?.name}</div></> },
        { header: 'Tenants', num: true, cell: (r) => r.tenants }, { header: 'Annual base rent', num: true, cell: (r) => <M v={r.rent} /> }, { header: 'NOI (run-rate)', num: true, cell: (r) => <M v={r.noi} /> },
        { header: 'Book value', num: true, cell: (r) => <M v={r.book} /> }, { header: <>Est. market value <Badge tone="warn">estimate</Badge></>, num: true, cell: (r) => <M v={r.p.estMarketValue} /> },
        { header: 'Debt', num: true, cell: (r) => <M v={r.debt} /> }, { header: 'LTV (est.)', num: true, cell: (r) => `${((r.debt / r.p.estMarketValue) * 100).toFixed(1)}%` }, { header: 'Implied cap rate', num: true, cell: (r) => `${((r.noi / r.p.estMarketValue) * 100).toFixed(2)}%` },
      ]} /></Card>
      {rows.map((r) => <p key={r.p.id} className="note"><strong>{r.p.name}:</strong> {r.p.valuationNote}</p>)}
    </div>
  );
}

export function RentRoll() {
  const { s, scope, asOf, go } = useCtx();
  const rows = s.customers.filter((c) => c.type === 'tenant' && scope.includes(c.entityId)).map((c) => ({ c, prop: s.properties.find((p) => p.id === c.propertyId),
    open: s.arInvoices.filter((i) => i.customerId === c.id).reduce((a, i) => a + invoiceOpen(i), 0), pastDue: s.arInvoices.filter((i) => i.customerId === c.id && i.dueDate < asOf).reduce((a, i) => a + invoiceOpen(i), 0) }));
  return (
    <div className="grid">
      <PageHead title="Rent Roll" sub="Tenants by property with contractual base rent, lease expiry and balances. Derived from tenant records and open invoices." />
      <Card><Table rows={rows} onRow={(r) => go('ar', { q: r.c.name })} empty="No tenants in this scope." cols={[
        { header: 'Tenant', cell: (r) => r.c.name }, { header: 'Property', cell: (r) => r.prop?.name ?? '' }, { header: 'Monthly base rent', num: true, cell: (r) => fmt(r.c.monthlyRent ?? 0), foot: fmt(rows.reduce((a, r) => a + (r.c.monthlyRent ?? 0), 0)) },
        { header: 'Annual base rent', num: true, cell: (r) => <M v={(r.c.monthlyRent ?? 0) * 12} />, foot: <M v={rows.reduce((a, r) => a + (r.c.monthlyRent ?? 0), 0) * 12} /> },
        { header: 'Lease expires', cell: (r) => { const m = r.c.leaseEnd ? Math.round(daysBetween(asOf, r.c.leaseEnd) / 30.4) : null; return <>{r.c.leaseEnd} {m !== null && m <= 12 && <Badge tone="warn">{m} mo</Badge>}</>; } },
        { header: 'Open balance', num: true, cell: (r) => fmt(r.open), foot: fmt(rows.reduce((a, r) => a + r.open, 0)) }, { header: 'Past due', num: true, cell: (r) => (r.pastDue ? <span className="neg">{fmt(r.pastDue)}</span> : '—') },
      ]} /></Card>
    </div>
  );
}

export function Debt() {
  const { s, scope, asOf, go } = useCtx();
  const q = trailingQuarter(asOf);
  const rows = s.loans.filter((l) => scope.includes(l.entityId)).map((l) => { const bal = loanBalance(s, l, asOf), noi = incomeStatement(s, [l.entityId], q.from, q.to).noi * 4, prop = s.properties.find((p) => p.entityId === l.entityId);
    return { l, bal, noi, dscr: l.monthlyDebtService ? noi / (l.monthlyDebtService * 12) : null, ltv: prop ? bal / prop.estMarketValue : null, months: Math.round(daysBetween(asOf, l.maturity) / 30.4) }; });
  return (
    <div className="grid">
      <PageHead title="Debt Management" sub="Loan balances are read from each borrower's ledger account. Coverage and leverage use run-rate NOI and estimated values; your loan agreements may define them differently." />
      <Card><Table rows={rows} onRow={(r) => go('gl', { entityId: r.l.entityId, number: r.l.accountNumber })} empty="No loans in this scope." cols={[
        { header: 'Collateral / borrower', cell: (r) => <><strong>{r.l.collateral}</strong><div className="muted small">{s.entities.find((e) => e.id === r.l.entityId)?.name} · {r.l.lender}</div></> },
        { header: 'Type', cell: (r) => r.l.kind }, { header: 'Rate', cell: (r) => <>{(r.l.rateBps / 100).toFixed(2)}% {r.l.floating ? <Badge tone="warn">floating</Badge> : <Badge>fixed</Badge>}</> },
        { header: 'Commitment', num: true, cell: (r) => <M v={r.l.commitment} /> }, { header: 'Outstanding', num: true, cell: (r) => <M v={r.bal} />, foot: <M v={rows.reduce((a, r) => a + r.bal, 0)} /> },
        { header: 'Undrawn', num: true, cell: (r) => (r.l.kind === 'construction' ? <M v={r.l.commitment - r.bal} /> : '—') }, { header: 'Monthly debt service', num: true, cell: (r) => (r.l.monthlyDebtService ? fmt(r.l.monthlyDebtService) : 'Interest reserve') },
        { header: 'DSCR (run-rate)', num: true, cell: (r) => (r.dscr === null ? '—' : <span className={r.dscr < 1.25 ? 'neg' : ''}>{r.dscr.toFixed(2)}×</span>) }, { header: 'LTV (est.)', num: true, cell: (r) => (r.ltv === null ? '—' : `${(r.ltv * 100).toFixed(1)}%`) },
        { header: 'Maturity', cell: (r) => <>{r.l.maturity} {r.months <= 12 ? <Badge tone="bad">{r.months} mo</Badge> : r.months <= 24 ? <Badge tone="warn">{r.months} mo</Badge> : <span className="muted small">{r.months} mo</span>}</> },
      ]} /></Card>
      <LoanWorkbench />
    </div>
  );
}
