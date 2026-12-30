-- Phase 2: retainage release, lien waivers, construction draws.
-- Same rules as the rest of the schema: (org_id, id) keys, entity-scoped foreign keys, BIGINT cents, read-only RLS.

alter table bills add column kind text check (kind in ('retainage_release')), add column release_id text;
alter table payments add column waiver_acknowledged boolean;

create table lien_waivers (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, vendor_id text not null,
  bill_id text, contract_id text,
  type text not null check (type in ('conditional','unconditional')), scope text not null check (scope in ('progress','final')),
  amount bigint not null check (amount >= 0), through_date date not null,
  status text not null check (status in ('requested','received')), received_date date, note text, recorded_by text not null,
  primary key (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, vendor_id) references vendors (org_id, id),
  foreign key (org_id, bill_id, entity_id) references bills (org_id, id, entity_id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, recorded_by) references app_users (org_id, id),
  check (bill_id is not null or contract_id is not null),
  check ((status = 'received') = (received_date is not null))
);

create table retainage_releases (
  org_id uuid not null, id text not null, ord bigint generated always as identity, contract_id text not null, entity_id text not null,
  date date not null, amount bigint not null check (amount > 0), note text not null default '',
  status text not null check (status in ('pending','approved','rejected')),
  requested_by text not null, decided_by text, decided_at timestamptz, bill_id text, waiver_acknowledged boolean,
  primary key (org_id, id),
  unique (org_id, bill_id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, bill_id, entity_id) references bills (org_id, id, entity_id),
  foreign key (org_id, requested_by) references app_users (org_id, id),
  foreign key (org_id, decided_by) references app_users (org_id, id),
  check (decided_by is null or decided_by <> requested_by),                 -- separation of duties
  check ((status = 'pending') = (decided_by is null)),
  check ((status = 'approved') = (bill_id is not null))                      -- an approved release always has its payable
);
-- A contract can never have more released (or awaiting approval) than was withheld on its posted pay applications.
create function check_release_limit() returns trigger language plpgsql as $$
declare withheld numeric; committed bigint;
begin
  if new.status = 'rejected' then return new; end if;
  select coalesce(sum(b.retainage_held::numeric * l.amount / b.total), 0) into withheld
    from bill_lines l join bills b on b.org_id = l.org_id and b.id = l.bill_id
    where l.org_id = new.org_id and l.contract_id = new.contract_id and b.je_id is not null;
  select coalesce(sum(amount), 0) into committed from retainage_releases
    where org_id = new.org_id and contract_id = new.contract_id and status <> 'rejected' and id <> new.id;
  if committed + new.amount > ceil(withheld) then
    raise exception 'Retainage release exceeds the amount withheld on contract % (withheld %, already released or requested %)', new.contract_id, ceil(withheld), committed;
  end if;
  return new;
end $$;
create trigger retainage_release_limit before insert or update on retainage_releases for each row execute function check_release_limit();

create table draws (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null, loan_id text not null,
  number int not null check (number > 0), date date not null,
  status text not null check (status in ('draft','submitted','lender_approved','funded','void')),
  loan_amount bigint not null check (loan_amount >= 0), note text not null default '', created_by text not null,
  submitted_by text, submitted_at timestamptz, waivers_acknowledged boolean,
  lender_approved_date date, lender_approved_by text, funded_date date, funded_by text, je_id text,
  primary key (org_id, id),
  unique (org_id, project_id, number),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, loan_id) references loans (org_id, id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, created_by) references app_users (org_id, id),
  foreign key (org_id, submitted_by) references app_users (org_id, id),
  check (status in ('draft','void') or submitted_by is not null),             -- nothing reaches the lender without a named submitter
  check (status <> 'funded' or funded_date is not null),
  check (status <> 'funded' or loan_amount = 0 or je_id is not null)          -- a funded advance is always in the ledger
);
create table draw_items (
  org_id uuid not null, draw_id text not null, position int not null, bill_id text not null, amount bigint not null check (amount > 0),
  primary key (org_id, draw_id, position),
  unique (org_id, bill_id),                                                   -- an invoice can be in only one draw (voiding a draw removes its items)
  foreign key (org_id, draw_id) references draws (org_id, id),
  foreign key (org_id, bill_id) references bills (org_id, id)
);
-- Funded draws are history: they cannot be edited, un-funded or deleted.
create function freeze_funded_draw() returns trigger language plpgsql as $$
begin
  if old.status = 'funded' then raise exception 'Draw % is funded and cannot be changed', old.id; end if;
  return coalesce(new, old);
end $$;
create trigger draws_freeze before update or delete on draws for each row execute function freeze_funded_draw();
create function freeze_funded_draw_items() returns trigger language plpgsql as $$
begin
  if (select status from draws where org_id = coalesce(new.org_id, old.org_id) and id = coalesce(new.draw_id, old.draw_id)) = 'funded' then
    raise exception 'Items of a funded draw cannot be changed';
  end if;
  return coalesce(new, old);
end $$;
-- Inserts are left open so a draw recorded after the fact can be loaded with its items; the unique (org_id, bill_id)
-- constraint still stops an invoice from being claimed twice, and browser roles cannot write here at all.
create trigger draw_items_freeze before update or delete on draw_items for each row execute function freeze_funded_draw_items();

-- Row-level security: read-only, entity-scoped, like every other table.
alter table lien_waivers enable row level security;
create policy lien_waivers_read on lien_waivers for select to authenticated using (can_access_entity(org_id, entity_id));
alter table retainage_releases enable row level security;
create policy retainage_releases_read on retainage_releases for select to authenticated using (can_access_entity(org_id, entity_id));
alter table draws enable row level security;
create policy draws_read on draws for select to authenticated using (can_access_entity(org_id, entity_id));
alter table draw_items enable row level security;
create policy draw_items_read on draw_items for select to authenticated using (exists (select 1 from draws p where p.org_id = draw_items.org_id and p.id = draw_id));
revoke all on lien_waivers, retainage_releases, draws, draw_items from anon, authenticated;
grant select on lien_waivers, retainage_releases, draws, draw_items to authenticated;

-- The snapshot now includes the Phase 2 tables. (Built from two objects because one jsonb_build_object call is limited to 100 arguments.)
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
  );
$$;
