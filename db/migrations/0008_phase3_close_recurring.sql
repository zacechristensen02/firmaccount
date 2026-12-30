-- Phase 3 (steps 4-6): year-end close and recurring journal entries. (The statement of cash flows is derived from
-- the ledger and stores nothing.) Same rules as the rest of the schema.

-- A closing entry is its own kind, so income statements can leave it out.
alter table journal_entries drop constraint journal_entries_kind_check;
alter table journal_entries add constraint journal_entries_kind_check check (kind in ('standard','adjusting','reversing','opening','closing'));
alter table journal_entries add constraint journal_entries_closing_source check ((kind = 'closing') = (source_type = 'year_end_close'));
alter table journal_entries add constraint journal_entries_closing_date check (kind <> 'closing' or to_char(date, 'MM-DD') = '12-31');

-- Posting gate, as before, with one exception: a year-end closing entry (or its reversal) is dated 31 December of a
-- year whose months are already locked, so the period check does not apply to it. Nothing else can use the exception:
-- the two constraints above tie the kind to the year-end source and date, and browser roles cannot write here at all.
create or replace function enforce_posting() returns trigger language plpgsql as $$
declare d bigint; c bigint; n int; closed text;
begin
  if old.status = 'posted' then
    raise exception 'Posted journal entries are immutable; post a reversing entry instead (entry %)', old.id;
  end if;
  if new.status = 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into d, c, n from journal_lines where org_id = new.org_id and entry_id = new.id;
    if n < 2 then raise exception 'Entry % needs at least two lines', new.id; end if;
    if d <> c then raise exception 'Entry % does not balance: debits % vs credits %', new.id, d, c; end if;
    if new.kind <> 'closing' then
      select closed_through into closed from entities where org_id = new.org_id and id = new.entity_id;
      if closed is not null and to_char(new.date, 'YYYY-MM') <= closed then raise exception 'Period is closed through % for this entity', closed; end if;
    end if;
  end if;
  return new;
end $$;

create table year_closes (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  fiscal_year int not null check (fiscal_year between 1990 and 2200),
  status text not null check (status in ('closed','reopen_requested','reopened')), net_income bigint not null,
  je_id text not null, closed_by text not null, closed_at timestamptz not null,
  reopen_reason text, reopen_requested_by text, reopened_by text, reopened_at timestamptz, reversal_je_id text,
  primary key (org_id, id),
  unique (org_id, je_id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, reversal_je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, closed_by) references app_users (org_id, id),
  foreign key (org_id, reopen_requested_by) references app_users (org_id, id),
  foreign key (org_id, reopened_by) references app_users (org_id, id),
  check ((status = 'closed') = (reopen_requested_by is null)),               -- a request names who asked
  check ((reopen_requested_by is null) = (reopen_reason is null)),            -- and why
  check ((status = 'reopened') = (reopened_by is not null)),
  check ((status = 'reopened') = (reversal_je_id is not null)),               -- a reopened year always has its reversing entry
  check (reopened_by is null or reopened_by <> reopen_requested_by)           -- separation of duties
);
-- A fiscal year can be closed once per entity; closing it again is possible only after that close was reopened.
create unique index year_closes_one_active on year_closes (org_id, entity_id, fiscal_year) where status <> 'reopened';
create function freeze_reopened_year() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Year-end closes cannot be deleted'; end if;
  if old.status = 'reopened' then raise exception 'Year-end close % was reopened and cannot be changed', old.id; end if;
  if (new.entity_id, new.fiscal_year, new.net_income, new.je_id, new.closed_by) is distinct from (old.entity_id, old.fiscal_year, old.net_income, old.je_id, old.closed_by) then
    raise exception 'The record of year-end close % cannot be changed', old.id;
  end if;
  return new;
end $$;
create trigger year_closes_freeze before update or delete on year_closes for each row execute function freeze_reopened_year();

create table recurring_templates (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  name text not null check (length(trim(name)) > 0), memo text not null check (length(trim(memo)) > 0),
  frequency text not null check (frequency in ('monthly','quarterly','annual')), day_of_month int not null check (day_of_month between 1 and 31),
  start_period text not null check (start_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), end_period text check (end_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  auto_reverse boolean not null, active boolean not null, skipped jsonb not null default '[]', created_by text not null, created_at timestamptz not null,
  primary key (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, created_by) references app_users (org_id, id),
  check (end_period is null or end_period >= start_period)
);
create table recurring_template_lines (
  org_id uuid not null, template_id text not null, position int not null, account_number text not null,
  debit bigint not null check (debit >= 0), credit bigint not null check (credit >= 0), memo text, project_id text, cost_code_id text, property_id text,
  primary key (org_id, template_id, position),
  foreign key (org_id, template_id) references recurring_templates (org_id, id),
  check ((debit = 0) <> (credit = 0))                                         -- each line is one-sided
);
create trigger recurring_template_lines_frozen before update or delete on recurring_template_lines for each row execute function forbid_change();

alter table year_closes enable row level security;
create policy year_closes_read on year_closes for select to authenticated using (can_access_entity(org_id, entity_id));
alter table recurring_templates enable row level security;
create policy recurring_templates_read on recurring_templates for select to authenticated using (can_access_entity(org_id, entity_id));
alter table recurring_template_lines enable row level security;
create policy recurring_template_lines_read on recurring_template_lines for select to authenticated using (exists (select 1 from recurring_templates p where p.org_id = recurring_template_lines.org_id and p.id = template_id));
revoke all on year_closes, recurring_templates, recurring_template_lines from anon, authenticated;
grant select on year_closes, recurring_templates, recurring_template_lines to authenticated;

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
  );
$$;
