-- Phase 3 (steps 1-3): capitalized construction interest, placing a project in service, fixed asset register,
-- monthly depreciation and disposals. Same rules as the rest of the schema: (org_id, id) keys, entity-scoped
-- foreign keys, BIGINT cents, read-only RLS.

alter table projects add column placed_in_service_date date, add column disposition text check (disposition in ('operating','held_for_sale')),
  add constraint projects_disposition_with_date check ((placed_in_service_date is null) = (disposition is null));

-- One row per loan per month: a month's interest can be posted once.
create table interest_accruals (
  org_id uuid not null, id text not null, ord bigint generated always as identity, loan_id text not null, entity_id text not null, project_id text,
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), rate_bps int not null check (rate_bps > 0), days int not null check (days between 28 and 31),
  amount bigint not null check (amount > 0), capitalized bigint not null check (capitalized >= 0), expensed bigint not null check (expensed >= 0),
  paid_from text not null check (paid_from in ('reserve','cash')), je_id text not null, posted_by text not null, posted_at timestamptz not null,
  primary key (org_id, id),
  unique (org_id, loan_id, period),
  unique (org_id, je_id),
  foreign key (org_id, loan_id) references loans (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, posted_by) references app_users (org_id, id),
  check (capitalized + expensed = amount),
  check (capitalized = 0 or project_id is not null)                          -- interest is only capitalized to a project
);
create table interest_accrual_segments (
  org_id uuid not null, accrual_id text not null, position int not null, from_date date not null, to_date date not null,
  days int not null check (days > 0), balance bigint not null, interest bigint not null check (interest >= 0), capitalized boolean not null,
  primary key (org_id, accrual_id, position),
  foreign key (org_id, accrual_id) references interest_accruals (org_id, id),
  check (to_date >= from_date)
);

create table service_transfers (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null,
  date date not null, disposition text not null check (disposition in ('operating','held_for_sale')),
  status text not null check (status in ('pending','approved','rejected')), total bigint not null check (total > 0), note text not null default '',
  proposed_by text not null, decided_by text, decided_at timestamptz, je_id text,
  primary key (org_id, id),
  unique (org_id, je_id),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, proposed_by) references app_users (org_id, id),
  foreign key (org_id, decided_by) references app_users (org_id, id),
  check (decided_by is null or decided_by <> proposed_by),                   -- separation of duties
  check ((status = 'pending') = (decided_by is null)),
  check ((status = 'approved') = (je_id is not null))                        -- an approved transfer is always in the ledger
);
create unique index service_transfers_one_pending on service_transfers (org_id, project_id) where status = 'pending';
create table service_transfer_components (
  org_id uuid not null, transfer_id text not null, position int not null, name text not null check (length(trim(name)) > 0),
  category text not null check (category in ('land','structure','roof','systems','site','tenant_improvements','other')),
  amount bigint not null check (amount > 0), useful_life_months int not null check (useful_life_months between 0 and 1200),
  primary key (org_id, transfer_id, position),
  foreign key (org_id, transfer_id) references service_transfers (org_id, id),
  check ((category = 'land') = (useful_life_months = 0))                     -- land is never depreciated; everything else is
);
-- A decided transfer is history. An approved operating transfer's components must add up to exactly what left CIP.
create function freeze_decided_transfer() returns trigger language plpgsql as $$
begin
  if old.status <> 'pending' then raise exception 'Transfer % is % and cannot be changed', old.id, old.status; end if;
  if tg_op = 'UPDATE' and new.status = 'approved' and new.disposition = 'operating' and
     (select coalesce(sum(amount), 0) from service_transfer_components c where c.org_id = new.org_id and c.transfer_id = new.id) <> new.total then
    raise exception 'Components of transfer % do not add up to the amount transferred', new.id;
  end if;
  return coalesce(new, old);
end $$;
create trigger service_transfers_freeze before update or delete on service_transfers for each row execute function freeze_decided_transfer();
create function freeze_decided_transfer_components() returns trigger language plpgsql as $$
begin
  if (select status from service_transfers where org_id = coalesce(new.org_id, old.org_id) and id = coalesce(new.transfer_id, old.transfer_id)) <> 'pending' then
    raise exception 'Components of a decided transfer cannot be changed';
  end if;
  return coalesce(new, old);
end $$;
create trigger service_transfer_components_freeze before update or delete on service_transfer_components for each row execute function freeze_decided_transfer_components();

create table fixed_assets (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, project_id text, property_id text, transfer_id text,
  name text not null check (length(trim(name)) > 0),
  category text not null check (category in ('land','structure','roof','systems','site','tenant_improvements','other')),
  account_number text not null check (account_number in ('1500','1600')),
  cost bigint not null check (cost > 0), in_service_date date not null, useful_life_months int not null check (useful_life_months between 0 and 1200),
  opening_accumulated bigint not null default 0 check (opening_accumulated >= 0), opening_as_of text not null default '',
  status text not null check (status in ('active','disposed')), disposed_date date, proceeds bigint check (proceeds >= 0), gain_loss bigint, disposal_je_id text,
  primary key (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, property_id) references properties (org_id, id),
  foreign key (org_id, transfer_id) references service_transfers (org_id, id),
  foreign key (org_id, disposal_je_id, entity_id) references journal_entries (org_id, id, entity_id),
  check ((category = 'land') = (useful_life_months = 0)),
  check ((category = 'land') = (account_number = '1500')),
  check (opening_accumulated <= cost),
  check ((opening_accumulated > 0) = (opening_as_of <> '')),
  check (opening_as_of = '' or opening_as_of ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  check ((status = 'disposed') = (disposed_date is not null)),
  check ((status = 'disposed') = (disposal_je_id is not null)),
  check (disposed_date is null or disposed_date >= in_service_date)
);
-- Cost, life and dates are fixed once an asset is listed; the only change allowed is disposing of it, once.
create function freeze_fixed_asset() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Fixed assets cannot be deleted; dispose of the asset instead'; end if;
  if old.status = 'disposed' then raise exception 'Asset % is disposed and cannot be changed', old.id; end if;
  if (new.entity_id, new.cost, new.in_service_date, new.useful_life_months, new.opening_accumulated, new.opening_as_of, new.account_number, new.category)
     is distinct from (old.entity_id, old.cost, old.in_service_date, old.useful_life_months, old.opening_accumulated, old.opening_as_of, old.account_number, old.category) then
    raise exception 'Cost, life and dates of asset % cannot be changed', old.id;
  end if;
  return new;
end $$;
create trigger fixed_assets_freeze before update or delete on fixed_assets for each row execute function freeze_fixed_asset();

-- One run per entity per month: the same month can never be depreciated twice.
create table depreciation_runs (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), total bigint not null check (total > 0),
  je_id text not null, posted_by text not null, posted_at timestamptz not null,
  primary key (org_id, id),
  unique (org_id, entity_id, period),
  unique (org_id, je_id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, posted_by) references app_users (org_id, id)
);
create table depreciation_run_lines (
  org_id uuid not null, run_id text not null, position int not null, asset_id text not null, amount bigint not null check (amount > 0),
  primary key (org_id, run_id, position),
  unique (org_id, run_id, asset_id),
  foreign key (org_id, run_id) references depreciation_runs (org_id, id),
  foreign key (org_id, asset_id) references fixed_assets (org_id, id)
);
-- An asset can never be depreciated past its cost.
create function check_depreciation_limit() returns trigger language plpgsql as $$
declare a fixed_assets; taken bigint;
begin
  select * into a from fixed_assets where org_id = new.org_id and id = new.asset_id;
  if a.useful_life_months = 0 then raise exception 'Asset % is not depreciated', a.id; end if;
  if a.entity_id <> (select entity_id from depreciation_runs where org_id = new.org_id and id = new.run_id) then raise exception 'Asset % belongs to a different entity than the run', a.id; end if;
  select coalesce(sum(amount), 0) into taken from depreciation_run_lines where org_id = new.org_id and asset_id = new.asset_id;
  if a.opening_accumulated + taken + new.amount > a.cost then raise exception 'Depreciation would exceed the cost of asset %', a.id; end if;
  return new;
end $$;
create trigger depreciation_limit before insert on depreciation_run_lines for each row execute function check_depreciation_limit();
-- Posted interest and depreciation are history.
create function forbid_change() returns trigger language plpgsql as $$
begin raise exception '% rows cannot be changed or deleted', tg_table_name; end $$;
create trigger interest_accruals_frozen before update or delete on interest_accruals for each row execute function forbid_change();
create trigger interest_accrual_segments_frozen before update or delete on interest_accrual_segments for each row execute function forbid_change();
create trigger depreciation_runs_frozen before update or delete on depreciation_runs for each row execute function forbid_change();
create trigger depreciation_run_lines_frozen before update or delete on depreciation_run_lines for each row execute function forbid_change();

-- Row-level security: read-only, entity-scoped, like every other table.
alter table interest_accruals enable row level security;
create policy interest_accruals_read on interest_accruals for select to authenticated using (can_access_entity(org_id, entity_id));
alter table interest_accrual_segments enable row level security;
create policy interest_accrual_segments_read on interest_accrual_segments for select to authenticated using (exists (select 1 from interest_accruals p where p.org_id = interest_accrual_segments.org_id and p.id = accrual_id));
alter table service_transfers enable row level security;
create policy service_transfers_read on service_transfers for select to authenticated using (can_access_entity(org_id, entity_id));
alter table service_transfer_components enable row level security;
create policy service_transfer_components_read on service_transfer_components for select to authenticated using (exists (select 1 from service_transfers p where p.org_id = service_transfer_components.org_id and p.id = transfer_id));
alter table fixed_assets enable row level security;
create policy fixed_assets_read on fixed_assets for select to authenticated using (can_access_entity(org_id, entity_id));
alter table depreciation_runs enable row level security;
create policy depreciation_runs_read on depreciation_runs for select to authenticated using (can_access_entity(org_id, entity_id));
alter table depreciation_run_lines enable row level security;
create policy depreciation_run_lines_read on depreciation_run_lines for select to authenticated using (exists (select 1 from depreciation_runs p where p.org_id = depreciation_run_lines.org_id and p.id = run_id));
revoke all on interest_accruals, interest_accrual_segments, service_transfers, service_transfer_components, fixed_assets, depreciation_runs, depreciation_run_lines from anon, authenticated;
grant select on interest_accruals, interest_accrual_segments, service_transfers, service_transfer_components, fixed_assets, depreciation_runs, depreciation_run_lines to authenticated;

-- The snapshot now includes the Phase 3 tables.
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
    'depreciation_run_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.run_id, t.position), '[]'::jsonb) from depreciation_run_lines t where t.org_id = (select org_id from me))
  );
$$;
