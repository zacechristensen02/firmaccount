-- Commitment and budget control (steps 1-3): potential change orders, budget transfers, contingency alert level.
-- Planning and budget records only: nothing here is part of the general ledger.

alter table projects add column contingency_alert_bps int check (contingency_alert_bps between 0 and 5000);

create table potential_changes (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null,
  cost_code_id text not null, contract_id text, description text not null check (length(trim(description)) > 0),
  amount bigint not null check (amount <> 0), likelihood text not null check (likelihood in ('low','medium','high')),
  status text not null check (status in ('open','converted','dropped')), date date not null, raised_by text not null, raised_at timestamptz not null,
  change_order_id text, closed_by text, closed_at timestamptz, note text,
  primary key (org_id, id),
  unique (org_id, change_order_id),                                           -- one change order per item
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, change_order_id) references change_orders (org_id, id),
  foreign key (org_id, raised_by) references app_users (org_id, id),
  foreign key (org_id, closed_by) references app_users (org_id, id),
  check ((status = 'open') = (closed_by is null)),
  check ((status = 'converted') = (change_order_id is not null)),             -- converted always points at its change order
  check (status <> 'converted' or contract_id is not null),
  check (status <> 'dropped' or (note is not null and length(trim(note)) > 0)) -- dropped always says why
);
create function freeze_closed_potential() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Potential change orders cannot be deleted; drop the item with a reason'; end if;
  if old.status <> 'open' then raise exception 'Potential change order % is % and cannot be changed', old.id, old.status; end if;
  if (new.project_id, new.entity_id, new.cost_code_id, new.raised_by) is distinct from (old.project_id, old.entity_id, old.cost_code_id, old.raised_by) then
    raise exception 'The project, cost code and author of potential change order % cannot be changed', old.id;
  end if;
  return new;
end $$;
create trigger potential_changes_freeze before update or delete on potential_changes for each row execute function freeze_closed_potential();

create table budget_transfers (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null,
  from_cost_code_id text not null, to_cost_code_id text not null, amount bigint not null check (amount > 0), date date not null,
  reason text not null check (length(trim(reason)) > 0), status text not null check (status in ('pending','approved','rejected')),
  proposed_by text not null, decided_by text, decided_at timestamptz, note text,
  primary key (org_id, id),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),
  foreign key (org_id, from_cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, to_cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, proposed_by) references app_users (org_id, id),
  foreign key (org_id, decided_by) references app_users (org_id, id),
  check (from_cost_code_id <> to_cost_code_id),
  check (decided_by is null or decided_by <> proposed_by),                    -- separation of duties
  check ((status = 'pending') = (decided_by is null))
);
create function freeze_decided_budget_transfer() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Budget transfers cannot be deleted'; end if;
  if old.status <> 'pending' then raise exception 'Budget transfer % is % and cannot be changed', old.id, old.status; end if;
  if (new.project_id, new.from_cost_code_id, new.to_cost_code_id, new.amount, new.proposed_by) is distinct from (old.project_id, old.from_cost_code_id, old.to_cost_code_id, old.amount, old.proposed_by) then
    raise exception 'The amount and cost codes of budget transfer % cannot be changed', old.id;
  end if;
  return new;
end $$;
create trigger budget_transfers_freeze before update or delete on budget_transfers for each row execute function freeze_decided_budget_transfer();

-- A transfer is stored as two budget revisions. Checked when the transaction commits: an approved transfer must have
-- exactly two revisions, on the two cost codes of one project, that add up to zero, so the project total cannot move.
-- (No foreign key from the revision to the transfer: revisions are written before transfers in a save.)
alter table budget_revisions add column transfer_id text;
create function check_transfer_revisions() returns trigger language plpgsql as $$
declare t budget_transfers; n int; total bigint; projects int; minus text; plus text;
begin
  if new.transfer_id is null then return null; end if;
  select * into t from budget_transfers where org_id = new.org_id and id = new.transfer_id;
  if t.id is null or t.status <> 'approved' then raise exception 'Budget revision % refers to transfer %, which is not an approved transfer', new.id, new.transfer_id; end if;
  select count(*), coalesce(sum(r.amount), 0), count(distinct l.project_id),
         max(case when r.amount < 0 then l.cost_code_id end), max(case when r.amount > 0 then l.cost_code_id end)
    into n, total, projects, minus, plus
    from budget_revisions r join budget_lines l on l.org_id = r.org_id and l.id = r.budget_line_id
    where r.org_id = new.org_id and r.transfer_id = new.transfer_id;
  if n <> 2 or total <> 0 or projects <> 1 or minus is distinct from t.from_cost_code_id or plus is distinct from t.to_cost_code_id or
     (select abs(amount) from budget_revisions where org_id = new.org_id and id = new.id) <> t.amount then
    raise exception 'Budget transfer % must be exactly two equal and opposite revisions on its two cost codes', new.transfer_id;
  end if;
  return null;
end $$;
create constraint trigger budget_revisions_transfer_balanced after insert on budget_revisions deferrable initially deferred for each row execute function check_transfer_revisions();

alter table potential_changes enable row level security;
create policy potential_changes_read on potential_changes for select to authenticated using (can_access_entity(org_id, entity_id));
alter table budget_transfers enable row level security;
create policy budget_transfers_read on budget_transfers for select to authenticated using (can_access_entity(org_id, entity_id));
revoke all on potential_changes, budget_transfers from anon, authenticated;
grant select on potential_changes, budget_transfers to authenticated;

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
    'budget_transfers', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from budget_transfers t where t.org_id = (select org_id from me))
  );
$$;
