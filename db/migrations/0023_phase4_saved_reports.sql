-- Phase 4, part H: saved reports and report packages. These tables hold definitions and a log of production.
-- They hold no figures: a report is computed from the books each time it is opened, within the reader's entity access.
create table saved_reports (
  org_id uuid not null, id text not null, ord bigint generated always as identity, name text not null check (length(trim(name)) between 1 and 80),
  type text not null check (type in ('income_statement','balance_sheet','trial_balance','budget_vs_actual','rent_roll','ap_aging','ar_aging','cash_forecast','portfolio')),
  entity_ids jsonb not null check (jsonb_typeof(entity_ids) = 'array'), period text not null check (period in ('month','quarter','ytd')),
  status text not null check (status in ('active','removed')), created_by text not null, created_at timestamptz not null, removed_by text, removed_at timestamptz,
  primary key (org_id, id), foreign key (org_id, created_by) references app_users (org_id, id), foreign key (org_id, removed_by) references app_users (org_id, id),
  check ((status = 'removed') = (removed_by is not null and removed_at is not null))
);
create unique index saved_reports_name on saved_reports (org_id, lower(name)) where status = 'active';
-- A saved report means the same thing for as long as it exists: it is removed and saved again, not edited.
create function saved_reports_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Saved reports cannot be deleted; remove them'; end if;
  if old.status = 'removed' then raise exception 'Saved report % was removed and cannot be changed', old.id; end if;
  if (new.name, new.type, new.entity_ids, new.period, new.created_by) is distinct from (old.name, old.type, old.entity_ids, old.period, old.created_by) then raise exception 'Saved report % cannot be edited; remove it and save another', old.id; end if;
  return new;
end $$;
create trigger saved_reports_guard before update or delete on saved_reports for each row execute function saved_reports_rules();
create function saved_reports_entities() returns trigger language plpgsql as $$
begin
  if exists (select 1 from jsonb_array_elements_text(new.entity_ids) e where not exists (select 1 from entities x where x.org_id = new.org_id and x.id = e)) then raise exception 'Saved report % names an entity that does not exist', new.id; end if;
  return new;
end $$;
create trigger saved_reports_entities_check before insert on saved_reports for each row execute function saved_reports_entities();

create table report_packages (
  org_id uuid not null, id text not null, ord bigint generated always as identity, name text not null check (length(trim(name)) between 1 and 80),
  report_ids jsonb not null check (jsonb_typeof(report_ids) = 'array' and jsonb_array_length(report_ids) between 1 and 20),
  status text not null check (status in ('active','removed')), created_by text not null, created_at timestamptz not null, removed_by text, removed_at timestamptz,
  primary key (org_id, id), foreign key (org_id, created_by) references app_users (org_id, id), foreign key (org_id, removed_by) references app_users (org_id, id),
  check ((status = 'removed') = (removed_by is not null and removed_at is not null))
);
create unique index report_packages_name on report_packages (org_id, lower(name)) where status = 'active';
create function report_packages_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Report packages cannot be deleted; remove them'; end if;
  if tg_op = 'UPDATE' and old.status = 'removed' then raise exception 'Package % was removed and cannot be changed', old.id; end if;
  if exists (select 1 from jsonb_array_elements_text(new.report_ids) r where not exists (select 1 from saved_reports x where x.org_id = new.org_id and x.id = r)) then raise exception 'Package % names a report that is not saved', new.id; end if;
  return new;
end $$;
create trigger report_packages_guard before insert or update or delete on report_packages for each row execute function report_packages_rules();

-- The log of packages produced. Append-only.
create table package_runs (
  org_id uuid not null, id text not null, ord bigint generated always as identity, package_id text not null, as_of date not null, report_count int not null check (report_count > 0),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{16}$'), note text, produced_by text not null, produced_at timestamptz not null,
  primary key (org_id, id), foreign key (org_id, package_id) references report_packages (org_id, id), foreign key (org_id, produced_by) references app_users (org_id, id)
);
create function package_runs_rules() returns trigger language plpgsql as $$
begin raise exception 'The record of a produced package cannot be changed or deleted'; end $$;
create trigger package_runs_guard before update or delete on package_runs for each row execute function package_runs_rules();

alter table saved_reports enable row level security;
create policy saved_reports_read on saved_reports for select to authenticated using (is_org_member(org_id));
alter table report_packages enable row level security;
create policy report_packages_read on report_packages for select to authenticated using (is_org_member(org_id));
alter table package_runs enable row level security;
create policy package_runs_read on package_runs for select to authenticated using (is_org_member(org_id));
revoke all on saved_reports, report_packages, package_runs from anon, authenticated;
grant select on saved_reports, report_packages, package_runs to authenticated;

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
    'cam_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.reconciliation_id, t.position), '[]'::jsonb) from cam_lines t where t.org_id = (select org_id from me)),
    'waterfall_terms', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from waterfall_terms t where t.org_id = (select org_id from me)),
    'operating_budgets', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from operating_budgets t where t.org_id = (select org_id from me)),
    'operating_budget_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.budget_id, t.position), '[]'::jsonb) from operating_budget_lines t where t.org_id = (select org_id from me)),
    'variance_notes', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from variance_notes t where t.org_id = (select org_id from me)),
    'cash_plan_items', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from cash_plan_items t where t.org_id = (select org_id from me)),
    'cash_minimums', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from cash_minimums t where t.org_id = (select org_id from me)),
    'entity_transfers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from entity_transfers t where t.org_id = (select org_id from me)),
    'entity_transfer_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.transfer_id, t.position), '[]'::jsonb) from entity_transfer_lines t where t.org_id = (select org_id from me)),
    'saved_reports', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from saved_reports t where t.org_id = (select org_id from me)),
    'report_packages', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from report_packages t where t.org_id = (select org_id from me)),
    'package_runs', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from package_runs t where t.org_id = (select org_id from me))
  );
$$;
