-- Phase 4, part A: investor equity. Investors, their commitments to an entity, capital calls and receipts, distributions.
-- Receipts and paid distributions post through the ordinary journal tables; these tables hold the investor detail.

create table investors (
  org_id uuid not null, id text not null, ord bigint generated always as identity, name text not null check (length(trim(name)) > 0),
  kind text not null check (kind in ('individual','trust','fund','sponsor')), contact text, fictional boolean not null default true, created_by text not null, created_at timestamptz not null,
  primary key (org_id, id), foreign key (org_id, created_by) references app_users (org_id, id)
);
create unique index investors_name on investors (org_id, lower(name));
create table equity_commitments (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, investor_id text not null,
  committed bigint not null check (committed >= 0), ownership_bps int not null check (ownership_bps between 0 and 10000), date date not null,
  opening_contributed bigint not null default 0 check (opening_contributed >= 0 and opening_contributed <= committed), updated_by text not null, updated_at timestamptz not null,
  primary key (org_id, id), unique (org_id, entity_id, investor_id),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, investor_id) references investors (org_id, id), foreign key (org_id, updated_by) references app_users (org_id, id)
);
-- Checked when the save commits: ownership in an entity never adds up to more than 100%.
create function check_ownership_total() returns trigger language plpgsql as $$
declare total int;
begin
  select coalesce(sum(ownership_bps), 0) into total from equity_commitments c where c.org_id = new.org_id and c.entity_id = new.entity_id;
  if total > 10000 then raise exception 'Ownership in entity % adds up to % basis points, more than 100%%', new.entity_id, total; end if;
  return null;
end $$;
create constraint trigger equity_commitments_tie after insert or update on equity_commitments deferrable initially deferred for each row execute function check_ownership_total();

create table capital_calls (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, number int not null check (number > 0),
  date date not null, due_date date not null, purpose text not null check (length(trim(purpose)) > 0), total bigint not null check (total > 0),
  status text not null check (status in ('draft','issued','closed','void')), created_by text not null, created_at timestamptz not null, issued_by text, issued_at timestamptz, voided_by text, void_reason text,
  primary key (org_id, id), unique (org_id, entity_id, number),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, created_by) references app_users (org_id, id),
  foreign key (org_id, issued_by) references app_users (org_id, id), foreign key (org_id, voided_by) references app_users (org_id, id),
  check (due_date >= date),
  check (status not in ('issued','closed') or issued_by is not null),
  check (issued_by is null or issued_by <> created_by),                         -- the preparer cannot issue
  check ((status = 'void') = (voided_by is not null and void_reason is not null and length(trim(void_reason)) > 0))
);
create table capital_call_lines (
  org_id uuid not null, call_id text not null, position int not null, investor_id text not null, amount bigint not null check (amount > 0), received bigint not null default 0 check (received >= 0 and received <= amount),
  primary key (org_id, call_id, position), unique (org_id, call_id, investor_id),
  foreign key (org_id, call_id) references capital_calls (org_id, id) on delete cascade, foreign key (org_id, investor_id) references investors (org_id, id)
);
create table capital_receipts (
  org_id uuid not null, id text not null, ord bigint generated always as identity, call_id text not null, investor_id text not null, entity_id text not null,
  date date not null, amount bigint not null check (amount > 0), bank_account_id text not null, reference text not null default '', je_id text not null, recorded_by text not null, simulated boolean not null default true,
  primary key (org_id, id), unique (org_id, je_id),
  foreign key (org_id, call_id) references capital_calls (org_id, id), foreign key (org_id, investor_id) references investors (org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts (org_id, id), foreign key (org_id, je_id) references journal_entries (org_id, id), foreign key (org_id, recorded_by) references app_users (org_id, id)
);
create function capital_receipts_rules() returns trigger language plpgsql as $$
declare ent text; st text;
begin
  if tg_op <> 'INSERT' then raise exception 'Capital receipts cannot be changed or deleted'; end if;
  select c.entity_id, c.status into ent, st from capital_calls c where c.org_id = new.org_id and c.id = new.call_id;
  if ent <> new.entity_id then raise exception 'Receipt % is for another entity than its capital call', new.id; end if;
  if (select b.entity_id from bank_accounts b where b.org_id = new.org_id and b.id = new.bank_account_id) <> new.entity_id then raise exception 'Capital must be deposited to a bank account of the entity that called it'; end if;
  return new;
end $$;
create trigger capital_receipts_guard before insert or update or delete on capital_receipts for each row execute function capital_receipts_rules();
-- Checked when the save commits: a call's lines add up to its total, each line's "received" equals its receipts, and a call is closed exactly when it is fully received.
create function check_capital_call() returns trigger language plpgsql as $$
declare c capital_calls; lines bigint; recv bigint; rcpt bigint; cid text := coalesce(new.call_id, old.call_id); org uuid := coalesce(new.org_id, old.org_id);
begin
  select * into c from capital_calls x where x.org_id = org and x.id = cid;
  if c.id is null then return null; end if;
  select coalesce(sum(amount), 0), coalesce(sum(received), 0) into lines, recv from capital_call_lines l where l.org_id = org and l.call_id = cid;
  select coalesce(sum(amount), 0) into rcpt from capital_receipts r where r.org_id = org and r.call_id = cid;
  if lines <> c.total then raise exception 'Lines of capital call % add up to %, not its total of %', cid, lines, c.total; end if;
  if recv <> rcpt then raise exception 'Capital call % shows % received but its receipts add up to %', cid, recv, rcpt; end if;
  if (c.status = 'closed') <> (recv = c.total) and c.status in ('issued','closed') then raise exception 'Capital call % is % but % of % has been received', cid, c.status, recv, c.total; end if;
  if c.status in ('draft','void') and recv <> 0 then raise exception 'Capital call % is % but has receipts', cid, c.status; end if;
  return null;
end $$;
create constraint trigger capital_call_lines_tie after insert or update or delete on capital_call_lines deferrable initially deferred for each row execute function check_capital_call();
create constraint trigger capital_receipts_tie after insert on capital_receipts deferrable initially deferred for each row execute function check_capital_call();
create function check_capital_call_parent() returns trigger language plpgsql as $$
declare lines bigint; recv bigint;
begin
  select coalesce(sum(amount), 0), coalesce(sum(received), 0) into lines, recv from capital_call_lines l where l.org_id = new.org_id and l.call_id = new.id;
  if lines <> new.total then raise exception 'Lines of capital call % add up to %, not its total of %', new.id, lines, new.total; end if;
  if new.status in ('issued','closed') and (new.status = 'closed') <> (recv = new.total) then raise exception 'Capital call % is % but % of % has been received', new.id, new.status, recv, new.total; end if;
  return null;
end $$;
create constraint trigger capital_calls_tie after insert or update on capital_calls deferrable initially deferred for each row execute function check_capital_call_parent();

create table distributions (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, number int not null check (number > 0), date date not null,
  kind text not null check (kind in ('return_of_capital','profit')), memo text not null check (length(trim(memo)) > 0), total bigint not null check (total > 0),
  status text not null check (status in ('proposed','approved','paid','rejected','void')), proposed_by text not null, proposed_at timestamptz not null,
  approved_by text, approved_at timestamptz, decision_note text, paid_by text, paid_at timestamptz, pay_date date, bank_account_id text, je_id text,
  voided_by text, void_reason text, void_je_id text, simulated boolean not null default true,
  primary key (org_id, id), unique (org_id, entity_id, number),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, proposed_by) references app_users (org_id, id), foreign key (org_id, approved_by) references app_users (org_id, id),
  foreign key (org_id, paid_by) references app_users (org_id, id), foreign key (org_id, voided_by) references app_users (org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts (org_id, id), foreign key (org_id, je_id) references journal_entries (org_id, id), foreign key (org_id, void_je_id) references journal_entries (org_id, id),
  check (approved_by is null or approved_by <> proposed_by),                    -- the proposer cannot decide
  check (status not in ('approved','paid','rejected') or approved_by is not null),
  check ((je_id is not null) = (paid_by is not null and pay_date is not null and bank_account_id is not null)),
  check (status <> 'paid' or je_id is not null),
  check (status <> 'void' or (voided_by is not null and void_reason is not null and length(trim(void_reason)) > 0)),
  check (void_je_id is null or je_id is not null)                               -- only a paid distribution has a reversing entry
);
create table distribution_lines (
  org_id uuid not null, distribution_id text not null, position int not null, investor_id text not null, amount bigint not null check (amount >= 0),
  primary key (org_id, distribution_id, position), unique (org_id, distribution_id, investor_id),
  foreign key (org_id, distribution_id) references distributions (org_id, id) on delete cascade, foreign key (org_id, investor_id) references investors (org_id, id)
);
create function distributions_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Distributions cannot be deleted; void them'; end if;
  if old.status in ('void','rejected') then raise exception 'Distribution % is % and cannot be changed', old.id, old.status; end if;
  if (new.entity_id, new.number, new.total, new.kind, new.proposed_by) is distinct from (old.entity_id, old.number, old.total, old.kind, old.proposed_by) then raise exception 'The amount and terms of distribution % cannot be changed; void it and propose another', old.id; end if;
  if old.je_id is not null and (new.je_id, new.pay_date, new.bank_account_id) is distinct from (old.je_id, old.pay_date, old.bank_account_id) then raise exception 'The payment of distribution % cannot be changed; void it', old.id; end if;
  return new;
end $$;
create trigger distributions_guard before update or delete on distributions for each row execute function distributions_rules();
create function distribution_lines_rules() returns trigger language plpgsql as $$
begin
  if (select count(*) from distributions d where d.org_id = old.org_id and d.id = old.distribution_id) > 0 then raise exception 'The split of a distribution cannot be changed; void it and propose another'; end if;
  return old;
end $$;
create trigger distribution_lines_guard before update or delete on distribution_lines for each row execute function distribution_lines_rules();
create function check_distribution_total() returns trigger language plpgsql as $$
declare lines bigint; posted bigint;
begin
  select coalesce(sum(amount), 0) into lines from distribution_lines l where l.org_id = new.org_id and l.distribution_id = new.id;
  if lines <> new.total then raise exception 'Lines of distribution % add up to %, not its total of %', new.id, lines, new.total; end if;
  if new.je_id is not null then
    select coalesce(sum(jl.credit), 0) into posted from journal_lines jl where jl.org_id = new.org_id and jl.entry_id = new.je_id;
    if posted <> new.total then raise exception 'Entry % is for %, not the distribution total of %', new.je_id, posted, new.total; end if;
  end if;
  return null;
end $$;
create constraint trigger distributions_tie after insert or update on distributions deferrable initially deferred for each row execute function check_distribution_total();

alter table investors enable row level security;
create policy investors_read on investors for select to authenticated using (is_org_member(org_id));
alter table equity_commitments enable row level security;
create policy equity_commitments_read on equity_commitments for select to authenticated using (can_access_entity(org_id, entity_id));
alter table capital_calls enable row level security;
create policy capital_calls_read on capital_calls for select to authenticated using (can_access_entity(org_id, entity_id));
alter table capital_call_lines enable row level security;
create policy capital_call_lines_read on capital_call_lines for select to authenticated using (exists (select 1 from capital_calls p where p.org_id = capital_call_lines.org_id and p.id = call_id));
alter table capital_receipts enable row level security;
create policy capital_receipts_read on capital_receipts for select to authenticated using (can_access_entity(org_id, entity_id));
alter table distributions enable row level security;
create policy distributions_read on distributions for select to authenticated using (can_access_entity(org_id, entity_id));
alter table distribution_lines enable row level security;
create policy distribution_lines_read on distribution_lines for select to authenticated using (exists (select 1 from distributions p where p.org_id = distribution_lines.org_id and p.id = distribution_id));
revoke all on investors, equity_commitments, capital_calls, capital_call_lines, capital_receipts, distributions, distribution_lines from anon, authenticated;
grant select on investors, equity_commitments, capital_calls, capital_call_lines, capital_receipts, distributions, distribution_lines to authenticated;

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
    'distribution_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.distribution_id, t.position), '[]'::jsonb) from distribution_lines t where t.org_id = (select org_id from me))
  );
$$;
