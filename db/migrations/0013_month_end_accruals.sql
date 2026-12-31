-- Month-end accruals (steps 1-3): a worksheet per project and month for work in place that has not been billed.
-- Approval posts an accrual entry at month-end and its reversal on the first day of the next month, through the same
-- journal tables and rules as every other entry. These tables hold the working and the approval trail.

create table accrual_worksheets (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null,
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), status text not null check (status in ('draft','submitted','posted','voided')),
  total bigint not null check (total >= 0),
  prepared_by text not null, prepared_at timestamptz not null, submitted_by text, submitted_at timestamptz, return_note text,
  approved_by text, approved_at timestamptz, je_id text, reversal_je_id text,
  voided_by text, voided_at timestamptz, void_reason text, void_je_id text, void_reversal_je_id text,
  primary key (org_id, id),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, prepared_by) references app_users (org_id, id),
  foreign key (org_id, submitted_by) references app_users (org_id, id),
  foreign key (org_id, approved_by) references app_users (org_id, id),
  foreign key (org_id, voided_by) references app_users (org_id, id),
  foreign key (org_id, je_id) references journal_entries (org_id, id),
  foreign key (org_id, reversal_je_id) references journal_entries (org_id, id),
  foreign key (org_id, void_je_id) references journal_entries (org_id, id),
  foreign key (org_id, void_reversal_je_id) references journal_entries (org_id, id),
  check ((status in ('posted','voided')) = (je_id is not null and reversal_je_id is not null and approved_by is not null)),   -- posted always has both entries
  check ((status = 'voided') = (void_je_id is not null and void_reversal_je_id is not null and voided_by is not null and void_reason is not null and length(trim(void_reason)) > 0)),
  check (status <> 'submitted' or submitted_by is not null),
  check (approved_by is null or (approved_by <> prepared_by and approved_by is distinct from submitted_by)),                 -- the preparer cannot approve
  check (status not in ('submitted','posted','voided') or total > 0)
);
-- One live worksheet per project and month; voided ones stay on file beside it.
create unique index accrual_worksheets_one_live on accrual_worksheets (org_id, project_id, period) where status <> 'voided';
create table accrual_lines (
  org_id uuid not null, worksheet_id text not null, position int not null, cost_code_id text not null, contract_id text, description text,
  scheduled bigint not null check (scheduled >= 0), pct_bps int check (pct_bps between 0 and 10000), earned bigint not null check (earned >= 0),
  billed bigint not null, amount bigint not null check (amount >= 0),
  primary key (org_id, worksheet_id, position),
  foreign key (org_id, worksheet_id) references accrual_worksheets (org_id, id) on delete cascade,
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  check (amount = greatest(0, earned - billed)),                               -- the accrual is always earned less billed
  check (contract_id is null or earned <= scheduled),
  check (contract_id is not null or (description is not null and length(trim(description)) > 0 and billed = 0 and scheduled = 0))
);

-- Once posted, a worksheet's figures and entries are fixed; the only change allowed is voiding it. A voided one never changes.
create function freeze_posted_accrual() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Accrual worksheets cannot be deleted'; end if;
  if old.status = 'voided' then raise exception 'Accrual worksheet % is voided and cannot be changed', old.id; end if;
  if old.status = 'posted' then
    if new.status <> 'voided' then raise exception 'Accrual worksheet % is posted; it can only be voided', old.id; end if;
    if (new.project_id, new.entity_id, new.period, new.total, new.je_id, new.reversal_je_id, new.prepared_by, new.approved_by) is distinct from (old.project_id, old.entity_id, old.period, old.total, old.je_id, old.reversal_je_id, old.prepared_by, old.approved_by) then
      raise exception 'The figures and entries of posted accrual worksheet % cannot be changed', old.id;
    end if;
  end if;
  if (new.project_id, new.entity_id, new.period) is distinct from (old.project_id, old.entity_id, old.period) then raise exception 'The project and month of accrual worksheet % cannot be changed', old.id; end if;
  return new;
end $$;
create trigger accrual_worksheets_freeze before update or delete on accrual_worksheets for each row execute function freeze_posted_accrual();
create function freeze_posted_accrual_lines() returns trigger language plpgsql as $$
declare st text;
begin
  select status into st from accrual_worksheets w where w.org_id = old.org_id and w.id = old.worksheet_id;
  if st in ('posted','voided') then raise exception 'The lines of a % accrual worksheet cannot be changed', st; end if;
  return coalesce(new, old);
end $$;
create trigger accrual_lines_freeze before update or delete on accrual_lines for each row execute function freeze_posted_accrual_lines();
-- Checked when the save commits: the worksheet total is the sum of its lines, and its accrual entry credits exactly that total.
create function check_accrual_total() returns trigger language plpgsql as $$
declare total bigint; posted bigint;
begin
  select coalesce(sum(amount), 0) into total from accrual_lines l where l.org_id = new.org_id and l.worksheet_id = new.id;
  if total <> new.total then raise exception 'Lines of accrual worksheet % add up to %, not its total of %', new.id, total, new.total; end if;
  if new.je_id is not null then
    select coalesce(sum(jl.credit), 0) into posted from journal_lines jl where jl.org_id = new.org_id and jl.entry_id = new.je_id;
    if posted <> new.total then raise exception 'Accrual entry % is for %, not the worksheet total of %', new.je_id, posted, new.total; end if;
  end if;
  return null;
end $$;
create constraint trigger accrual_worksheets_total after insert or update on accrual_worksheets deferrable initially deferred for each row execute function check_accrual_total();
-- The same check from the lines' side, so a line added later to a posted worksheet is refused when the save commits.
create function check_accrual_total_from_line() returns trigger language plpgsql as $$
declare w accrual_worksheets; total bigint;
begin
  select * into w from accrual_worksheets x where x.org_id = new.org_id and x.id = new.worksheet_id;
  select coalesce(sum(amount), 0) into total from accrual_lines l where l.org_id = new.org_id and l.worksheet_id = new.worksheet_id;
  if total <> w.total then raise exception 'Lines of accrual worksheet % add up to %, not its total of %', w.id, total, w.total; end if;
  return null;
end $$;
create constraint trigger accrual_lines_total after insert or update on accrual_lines deferrable initially deferred for each row execute function check_accrual_total_from_line();

alter table accrual_worksheets enable row level security;
create policy accrual_worksheets_read on accrual_worksheets for select to authenticated using (can_access_entity(org_id, entity_id));
alter table accrual_lines enable row level security;
create policy accrual_lines_read on accrual_lines for select to authenticated using (exists (select 1 from accrual_worksheets p where p.org_id = accrual_lines.org_id and p.id = worksheet_id));
revoke all on accrual_worksheets, accrual_lines from anon, authenticated;
grant select on accrual_worksheets, accrual_lines to authenticated;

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
    'accrual_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.worksheet_id, t.position), '[]'::jsonb) from accrual_lines t where t.org_id = (select org_id from me))
  );
$$;
