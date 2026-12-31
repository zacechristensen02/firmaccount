-- Phase 4, part E: operating budgets. A yearly budget for an entity by account and month, and notes on variances.
-- A budget is a plan. Nothing in these tables posts to the ledger or is read by any posting.
create table operating_budgets (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, year int not null check (year between 2000 and 2100), version int not null check (version > 0),
  status text not null check (status in ('draft','approved','superseded','discarded')), note text, prepared_by text not null, prepared_at timestamptz not null, approved_by text, approved_at timestamptz,
  primary key (org_id, id), unique (org_id, entity_id, year, version),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, prepared_by) references app_users (org_id, id), foreign key (org_id, approved_by) references app_users (org_id, id),
  check ((status in ('approved','superseded')) = (approved_by is not null and approved_at is not null)),
  check (approved_by is null or approved_by <> prepared_by)                     -- the preparer cannot approve
);
create unique index operating_budgets_one_draft on operating_budgets (org_id, entity_id, year) where status = 'draft';
create unique index operating_budgets_one_approved on operating_budgets (org_id, entity_id, year) where status = 'approved';
create table operating_budget_lines (
  org_id uuid not null, budget_id text not null, position int not null, account_number text not null,
  months jsonb not null check (jsonb_typeof(months) = 'array' and jsonb_array_length(months) = 12),
  primary key (org_id, budget_id, position), unique (org_id, budget_id, account_number),
  foreign key (org_id, budget_id) references operating_budgets (org_id, id) on delete cascade
);
-- Only a draft changes. An approved budget can only become superseded; nothing is deleted.
create function operating_budgets_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Operating budgets cannot be deleted; discard the draft'; end if;
  if (new.entity_id, new.year, new.version) is distinct from (old.entity_id, old.year, old.version) then raise exception 'Operating budget % cannot be moved to another entity, year or version', old.id; end if;
  if old.status = 'draft' then return new; end if;
  if old.status = 'approved' and new.status = 'superseded' and (new.note, new.prepared_by, new.prepared_at, new.approved_by, new.approved_at) is not distinct from (old.note, old.prepared_by, old.prepared_at, old.approved_by, old.approved_at) then return new; end if;
  raise exception 'Operating budget % is % and cannot be changed', old.id, old.status;
end $$;
create trigger operating_budgets_guard before update or delete on operating_budgets for each row execute function operating_budgets_rules();
create function operating_budget_lines_rules() returns trigger language plpgsql as $$
declare st text; ent text; bid text; acct text;
begin
  bid := case when tg_op = 'DELETE' then old.budget_id else new.budget_id end;
  select status, entity_id into st, ent from operating_budgets b where b.org_id = coalesce(new.org_id, old.org_id) and b.id = bid;
  if tg_op <> 'INSERT' and st is not null and st <> 'draft' then raise exception 'The lines of operating budget % cannot be changed; it is %', bid, st; end if;
  if tg_op = 'DELETE' then return old; end if;
  select type into acct from accounts a where a.org_id = new.org_id and a.entity_id = ent and a.number = new.account_number;
  if acct is null or acct not in ('revenue','expense') then raise exception 'Account % is not a revenue or expense account of entity %', new.account_number, ent; end if;
  if exists (select 1 from jsonb_array_elements(new.months) m where jsonb_typeof(m) <> 'number' or (m #>> '{}')::numeric < 0 or (m #>> '{}')::numeric <> trunc((m #>> '{}')::numeric)) then raise exception 'Monthly amounts are whole cents of zero or more'; end if;
  return new;
end $$;
create trigger operating_budget_lines_guard before insert or update or delete on operating_budget_lines for each row execute function operating_budget_lines_rules();

create table variance_notes (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'), account_number text not null,
  note text not null check (length(note) <= 500), noted_by text not null, noted_at timestamptz not null,
  primary key (org_id, id), unique (org_id, entity_id, period, account_number),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, noted_by) references app_users (org_id, id)
);
create function variance_notes_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Variance notes cannot be deleted; clear the text'; end if;
  if (new.entity_id, new.period, new.account_number) is distinct from (old.entity_id, old.period, old.account_number) then raise exception 'A variance note cannot be moved to another account or month'; end if;
  return new;
end $$;
create trigger variance_notes_guard before update or delete on variance_notes for each row execute function variance_notes_rules();

alter table operating_budgets enable row level security;
create policy operating_budgets_read on operating_budgets for select to authenticated using (can_access_entity(org_id, entity_id));
alter table operating_budget_lines enable row level security;
create policy operating_budget_lines_read on operating_budget_lines for select to authenticated using (exists (select 1 from operating_budgets p where p.org_id = operating_budget_lines.org_id and p.id = budget_id));
alter table variance_notes enable row level security;
create policy variance_notes_read on variance_notes for select to authenticated using (can_access_entity(org_id, entity_id));
revoke all on operating_budgets, operating_budget_lines, variance_notes from anon, authenticated;
grant select on operating_budgets, operating_budget_lines, variance_notes to authenticated;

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
    'variance_notes', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from variance_notes t where t.org_id = (select org_id from me))
  );
$$;
