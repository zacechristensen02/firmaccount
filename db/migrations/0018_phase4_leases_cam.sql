-- Phase 4, part C: leases, the months billed on them, and CAM/NNN reconciliations.
-- Invoices are created through the ordinary receivables tables; these tables hold the lease terms and the working.

create table leases (
  org_id uuid not null, id text not null, ord bigint generated always as identity, customer_id text not null, entity_id text not null, property_id text not null,
  suite text not null check (length(trim(suite)) > 0), sf int not null check (sf > 0), start_date date not null, end_date date not null,
  base_rent bigint not null check (base_rent > 0), escalation_bps int not null check (escalation_bps between 0 and 2000), free_rent_months int not null check (free_rent_months between 0 and 24),
  recovery text not null check (recovery in ('nnn','gross')), pro_rata_bps int not null check (pro_rata_bps between 0 and 10000), cam_estimate bigint not null check (cam_estimate >= 0),
  security_deposit bigint not null check (security_deposit >= 0), note text, status text not null check (status in ('active','ended')), created_by text not null, created_at timestamptz not null, ended_by text, end_reason text,
  primary key (org_id, id),
  foreign key (org_id, customer_id, entity_id) references customers (org_id, id, entity_id), foreign key (org_id, property_id) references properties (org_id, id),
  foreign key (org_id, created_by) references app_users (org_id, id), foreign key (org_id, ended_by) references app_users (org_id, id),
  check (end_date >= start_date),
  check (recovery = 'nnn' or (cam_estimate = 0 and pro_rata_bps = 0)),
  check ((status = 'ended') = (ended_by is not null and end_reason is not null and length(trim(end_reason)) > 0))
);
-- The terms of a lease are not edited: it can only be ended (its end date brought forward). A change of terms is a new lease.
create function leases_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Leases cannot be deleted; end them'; end if;
  if old.status = 'ended' then raise exception 'Lease % has ended and cannot be changed', old.id; end if;
  if (new.customer_id, new.entity_id, new.property_id, new.suite, new.sf, new.start_date, new.base_rent, new.escalation_bps, new.free_rent_months, new.recovery, new.pro_rata_bps, new.cam_estimate, new.security_deposit) is distinct from
     (old.customer_id, old.entity_id, old.property_id, old.suite, old.sf, old.start_date, old.base_rent, old.escalation_bps, old.free_rent_months, old.recovery, old.pro_rata_bps, old.cam_estimate, old.security_deposit) then
    raise exception 'The terms of lease % cannot be edited; end it and record a new lease', old.id;
  end if;
  if new.end_date > old.end_date then raise exception 'Lease % cannot be extended by editing; record a new lease', old.id; end if;
  return new;
end $$;
create trigger leases_guard before update or delete on leases for each row execute function leases_rules();

create table lease_billings (
  org_id uuid not null, id text not null, ord bigint generated always as identity, lease_id text not null, entity_id text not null, period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  invoice_id text not null, base_rent bigint not null check (base_rent >= 0), cam bigint not null check (cam >= 0), credit_applied bigint not null check (credit_applied >= 0), billed_by text not null,
  primary key (org_id, id), unique (org_id, lease_id, period), unique (org_id, invoice_id),                       -- a lease is billed once for a month
  foreign key (org_id, lease_id) references leases (org_id, id), foreign key (org_id, invoice_id) references ar_invoices (org_id, id), foreign key (org_id, billed_by) references app_users (org_id, id)
);
create function lease_billings_rules() returns trigger language plpgsql as $$
declare inv bigint;
begin
  if tg_op <> 'INSERT' then raise exception 'Lease billings cannot be changed or deleted'; end if;
  select total into inv from ar_invoices i where i.org_id = new.org_id and i.id = new.invoice_id;
  if inv <> new.base_rent + new.cam then raise exception 'Invoice % is for %, not the rent and estimate billed (%)', new.invoice_id, inv, new.base_rent + new.cam; end if;
  return new;
end $$;
create trigger lease_billings_guard before insert or update or delete on lease_billings for each row execute function lease_billings_rules();

create table cam_reconciliations (
  org_id uuid not null, id text not null, ord bigint generated always as identity, property_id text not null, entity_id text not null, from_date date not null, to_date date not null,
  accounts jsonb not null, pool bigint not null, status text not null check (status in ('draft','approved','discarded')), prepared_by text not null, prepared_at timestamptz not null, approved_by text, approved_at timestamptz,
  primary key (org_id, id),
  foreign key (org_id, property_id) references properties (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, prepared_by) references app_users (org_id, id), foreign key (org_id, approved_by) references app_users (org_id, id),
  check (to_date > from_date),
  check ((status = 'approved') = (approved_by is not null)),
  check (approved_by is null or approved_by <> prepared_by)                    -- the preparer cannot approve
);
create table cam_lines (
  org_id uuid not null, reconciliation_id text not null, position int not null, lease_id text not null, customer_id text not null, pro_rata_bps int not null check (pro_rata_bps between 0 and 10000),
  occupied_days int not null check (occupied_days > 0), share bigint not null, billed bigint not null, balance bigint not null, invoice_id text, credit_remaining bigint not null default 0 check (credit_remaining >= 0),
  primary key (org_id, reconciliation_id, position), unique (org_id, reconciliation_id, lease_id),
  foreign key (org_id, reconciliation_id) references cam_reconciliations (org_id, id) on delete cascade, foreign key (org_id, lease_id) references leases (org_id, id),
  foreign key (org_id, invoice_id) references ar_invoices (org_id, id),
  check (balance = share - billed),
  check (invoice_id is null or balance > 0),                                   -- only a tenant that owes is invoiced
  check (credit_remaining <= greatest(0, -balance))                            -- a credit is never more than was over-billed
);
create function cam_reconciliations_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Reconciliations cannot be deleted; discard a draft'; end if;
  if old.status = 'discarded' then raise exception 'Reconciliation % is discarded and cannot be changed', old.id; end if;
  if old.status = 'approved' and (new.status, new.pool, new.from_date, new.to_date, new.accounts, new.approved_by) is distinct from (old.status, old.pool, old.from_date, old.to_date, old.accounts, old.approved_by) then raise exception 'Reconciliation % is approved and cannot be changed', old.id; end if;
  return new;
end $$;
create trigger cam_reconciliations_guard before update or delete on cam_reconciliations for each row execute function cam_reconciliations_rules();
-- One approved reconciliation per property for any day: enforced by the application's overlap check and by this index on the start date.
create unique index cam_one_approved on cam_reconciliations (org_id, property_id, from_date) where status = 'approved';

alter table leases enable row level security;
create policy leases_read on leases for select to authenticated using (can_access_entity(org_id, entity_id));
alter table lease_billings enable row level security;
create policy lease_billings_read on lease_billings for select to authenticated using (can_access_entity(org_id, entity_id));
alter table cam_reconciliations enable row level security;
create policy cam_reconciliations_read on cam_reconciliations for select to authenticated using (can_access_entity(org_id, entity_id));
alter table cam_lines enable row level security;
create policy cam_lines_read on cam_lines for select to authenticated using (exists (select 1 from cam_reconciliations p where p.org_id = cam_lines.org_id and p.id = reconciliation_id));
revoke all on leases, lease_billings, cam_reconciliations, cam_lines from anon, authenticated;
grant select on leases, lease_billings, cam_reconciliations, cam_lines to authenticated;

-- The snapshot now includes these tables.
create or replace function app_snapshot() returns jsonb
language sql stable security invoker set search_path = public as $$
  with me as (select u.org_id, u.id from app_users u where u.auth_user_id = auth.uid())
  select jsonb_build_object(
    'me', (select jsonb_build_object('id', me.id, 'org_id', me.org_id) from me),
    'app_users', (select coalesce(jsonb_agg(to_jsonb(t) - 'auth_user_id' order by t.ord), '[]'::jsonb) from app_users t where t.org_id = (select org_id from me)),
    'entities', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from entities t where t.org_id = (select org_id from me)),
    'accounts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from accounts t where t.org_id = (select org_id from me)),
    'vendors', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from vendors t where t.org_id = (select org_id from me)),
    'properties', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from properties t where t.org_id = (select org_id from me)),
    'customers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from customers t where t.org_id = (select org_id from me)),
    'loans', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from loans t where t.org_id = (select org_id from me)),
    'cost_codes', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from cost_codes t where t.org_id = (select org_id from me)),
    'projects', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from projects t where t.org_id = (select org_id from me)),
    'budget_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from budget_lines t where t.org_id = (select org_id from me)),
    'contracts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from contracts t where t.org_id = (select org_id from me)),
    'change_orders', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from change_orders t where t.org_id = (select org_id from me)),
    'journal_entries', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from journal_entries t where t.org_id = (select org_id from me)),
    'bills', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from bills t where t.org_id = (select org_id from me)),
    'bank_accounts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from bank_accounts t where t.org_id = (select org_id from me)),
    'payments', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from payments t where t.org_id = (select org_id from me)),
    'lien_waivers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from lien_waivers t where t.org_id = (select org_id from me))
  ) || jsonb_build_object(
    'retainage_releases', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from retainage_releases t where t.org_id = (select org_id from me)),
    'draws', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from draws t where t.org_id = (select org_id from me)),
    'ar_invoices', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from ar_invoices t where t.org_id = (select org_id from me)),
    'receipts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from receipts t where t.org_id = (select org_id from me)),
    'bank_transactions', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from bank_transactions t where t.org_id = (select org_id from me)),
    'ai_recommendations', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from ai_recommendations t where t.org_id = (select org_id from me)),
    'entity_ownership', (select coalesce(jsonb_agg(to_jsonb(t) order by t.entity_id, t.position), '[]'::jsonb) from entity_ownership t where t.org_id = (select org_id from me)),
    'budget_revisions', (select coalesce(jsonb_agg(to_jsonb(t) order by t.budget_line_id, t.position), '[]'::jsonb) from budget_revisions t where t.org_id = (select org_id from me)),
    'contract_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.contract_id, t.position), '[]'::jsonb) from contract_lines t where t.org_id = (select org_id from me)),
    'journal_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.entry_id, t.position), '[]'::jsonb) from journal_lines t where t.org_id = (select org_id from me)),
    'bill_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.bill_id, t.position), '[]'::jsonb) from bill_lines t where t.org_id = (select org_id from me)),
    'bill_approvals', (select coalesce(jsonb_agg(to_jsonb(t) order by t.bill_id, t.position), '[]'::jsonb) from bill_approvals t where t.org_id = (select org_id from me)),
    'draw_items', (select coalesce(jsonb_agg(to_jsonb(t) order by t.draw_id, t.position), '[]'::jsonb) from draw_items t where t.org_id = (select org_id from me)),
    'ar_invoice_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.invoice_id, t.position), '[]'::jsonb) from ar_invoice_lines t where t.org_id = (select org_id from me)),
    'receipt_applications', (select coalesce(jsonb_agg(to_jsonb(t) order by t.receipt_id, t.position), '[]'::jsonb) from receipt_applications t where t.org_id = (select org_id from me)),
    'audit_log', (select coalesce(jsonb_agg(to_jsonb(t) order by t.seq), '[]'::jsonb) from audit_log t where t.org_id = (select org_id from me)),
    'approval_tiers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.position), '[]'::jsonb) from approval_tiers t where t.org_id = (select org_id from me)),
    'id_sequences', (select coalesce(jsonb_agg(to_jsonb(t) order by t.prefix), '[]'::jsonb) from id_sequences t where t.org_id = (select org_id from me))
  ) || jsonb_build_object(
    'interest_accruals', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from interest_accruals t where t.org_id = (select org_id from me)),
    'service_transfers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from service_transfers t where t.org_id = (select org_id from me)),
    'fixed_assets', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from fixed_assets t where t.org_id = (select org_id from me)),
    'depreciation_runs', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from depreciation_runs t where t.org_id = (select org_id from me)),
    'interest_accrual_segments', (select coalesce(jsonb_agg(to_jsonb(t) order by t.accrual_id, t.position), '[]'::jsonb) from interest_accrual_segments t where t.org_id = (select org_id from me)),
    'service_transfer_components', (select coalesce(jsonb_agg(to_jsonb(t) order by t.transfer_id, t.position), '[]'::jsonb) from service_transfer_components t where t.org_id = (select org_id from me)),
    'depreciation_run_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.run_id, t.position), '[]'::jsonb) from depreciation_run_lines t where t.org_id = (select org_id from me)),
    'year_closes', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from year_closes t where t.org_id = (select org_id from me)),
    'recurring_templates', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from recurring_templates t where t.org_id = (select org_id from me)),
    'recurring_template_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.template_id, t.position), '[]'::jsonb) from recurring_template_lines t where t.org_id = (select org_id from me))
  ) || jsonb_build_object(
    'vendor_credits', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from vendor_credits t where t.org_id = (select org_id from me)),
    'compliance_rules', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from compliance_rules t where t.org_id = (select org_id from me)),
    'vendor_credit_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.credit_id, t.position), '[]'::jsonb) from vendor_credit_lines t where t.org_id = (select org_id from me)),
    'vendor_credit_approvals', (select coalesce(jsonb_agg(to_jsonb(t) order by t.credit_id, t.position), '[]'::jsonb) from vendor_credit_approvals t where t.org_id = (select org_id from me)),
    'vendor_credit_applications', (select coalesce(jsonb_agg(to_jsonb(t) order by t.credit_id, t.position), '[]'::jsonb) from vendor_credit_applications t where t.org_id = (select org_id from me)),
    'potential_changes', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from potential_changes t where t.org_id = (select org_id from me)),
    'budget_transfers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from budget_transfers t where t.org_id = (select org_id from me)),
    'cost_spreads', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from cost_spreads t where t.org_id = (select org_id from me)),
    'cost_spread_months', (select coalesce(jsonb_agg(to_jsonb(t) order by t.spread_id, t.position), '[]'::jsonb) from cost_spread_months t where t.org_id = (select org_id from me)),
    'accrual_worksheets', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from accrual_worksheets t where t.org_id = (select org_id from me)),
    'accrual_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.worksheet_id, t.position), '[]'::jsonb) from accrual_lines t where t.org_id = (select org_id from me)),
    'po_receipts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from po_receipts t where t.org_id = (select org_id from me)),
    'bill_allocations', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from bill_allocations t where t.org_id = (select org_id from me)),
    'stored_entries', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from stored_entries t where t.org_id = (select org_id from me)),
    'investors', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from investors t where t.org_id = (select org_id from me)),
    'equity_commitments', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from equity_commitments t where t.org_id = (select org_id from me)),
    'capital_calls', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from capital_calls t where t.org_id = (select org_id from me)),
    'capital_call_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.call_id, t.position), '[]'::jsonb) from capital_call_lines t where t.org_id = (select org_id from me)),
    'capital_receipts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from capital_receipts t where t.org_id = (select org_id from me)),
    'distributions', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from distributions t where t.org_id = (select org_id from me)),
    'distribution_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.distribution_id, t.position), '[]'::jsonb) from distribution_lines t where t.org_id = (select org_id from me)),
    'loan_payments', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from loan_payments t where t.org_id = (select org_id from me)),
    'covenants', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from covenants t where t.org_id = (select org_id from me)),
    'covenant_tests', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from covenant_tests t where t.org_id = (select org_id from me)),
    'leases', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from leases t where t.org_id = (select org_id from me)),
    'lease_billings', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from lease_billings t where t.org_id = (select org_id from me)),
    'cam_reconciliations', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from cam_reconciliations t where t.org_id = (select org_id from me)),
    'cam_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.reconciliation_id, t.position), '[]'::jsonb) from cam_lines t where t.org_id = (select org_id from me))
  );
$$;
