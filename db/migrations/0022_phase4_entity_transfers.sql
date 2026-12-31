-- Phase 4, part G: capital between an entity and the entities that own it. A request posts nothing; approval posts
-- through the ordinary journal tables (source type 'entity_transfer'), one entry in the entity and one in each owner.
create table entity_transfers (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, number int not null check (number > 0),
  kind text not null check (kind in ('contribution','distribution')), date date not null, total bigint not null check (total > 0), memo text not null check (length(trim(memo)) > 0),
  status text not null check (status in ('requested','posted','rejected','void')), requested_by text not null, requested_at timestamptz not null,
  decided_by text, decided_at timestamptz, decision_note text, post_date date, je_ids jsonb, voided_by text, void_reason text, void_je_ids jsonb, simulated boolean not null default true,
  primary key (org_id, id), unique (org_id, entity_id, number),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, requested_by) references app_users (org_id, id),
  foreign key (org_id, decided_by) references app_users (org_id, id), foreign key (org_id, voided_by) references app_users (org_id, id),
  check (decided_by is null or decided_by <> requested_by),                     -- the requester cannot decide
  check (status not in ('posted','rejected') or decided_by is not null),
  check (status <> 'rejected' or (decision_note is not null and length(trim(decision_note)) > 0)),
  check ((je_ids is not null) = (post_date is not null)),
  check (status <> 'posted' or je_ids is not null),
  check (status <> 'void' or (voided_by is not null and void_reason is not null and length(trim(void_reason)) > 0)),
  check (void_je_ids is null or je_ids is not null)                             -- only a posted transfer has reversing entries
);
create table entity_transfer_lines (
  org_id uuid not null, transfer_id text not null, position int not null, owner_entity_id text not null, bps int not null check (bps between 1 and 10000), amount bigint not null check (amount > 0),
  primary key (org_id, transfer_id, position), unique (org_id, transfer_id, owner_entity_id),
  foreign key (org_id, transfer_id) references entity_transfers (org_id, id) on delete cascade, foreign key (org_id, owner_entity_id) references entities (org_id, id)
);
create function entity_transfers_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Transfers cannot be deleted; void them'; end if;
  if old.status in ('void','rejected') then raise exception 'Transfer % is % and cannot be changed', old.id, old.status; end if;
  if (new.entity_id, new.number, new.kind, new.date, new.total, new.requested_by) is distinct from (old.entity_id, old.number, old.kind, old.date, old.total, old.requested_by) then raise exception 'The terms of transfer % cannot be changed; void it and request another', old.id; end if;
  if old.je_ids is not null and (new.je_ids, new.post_date, new.decided_by) is distinct from (old.je_ids, old.post_date, old.decided_by) then raise exception 'The posting of transfer % cannot be changed; void it', old.id; end if;
  return new;
end $$;
create trigger entity_transfers_guard before update or delete on entity_transfers for each row execute function entity_transfers_rules();
create function entity_transfer_lines_rules() returns trigger language plpgsql as $$
begin
  if (select count(*) from entity_transfers t where t.org_id = old.org_id and t.id = old.transfer_id) > 0 then raise exception 'The split of a transfer cannot be changed; void it and request another'; end if;
  return old;
end $$;
create trigger entity_transfer_lines_guard before update or delete on entity_transfer_lines for each row execute function entity_transfer_lines_rules();
-- Checked when the save commits: the owners' shares add up to the whole and to the total, no owner is the entity itself,
-- and a posted transfer has one entry in the entity and one in each owner, all carrying its id.
create function check_entity_transfer() returns trigger language plpgsql as $$
declare amt bigint; share int; n int; same int; entries int;
begin
  select coalesce(sum(amount), 0), coalesce(sum(bps), 0), count(*), count(*) filter (where owner_entity_id = new.entity_id) into amt, share, n, same from entity_transfer_lines l where l.org_id = new.org_id and l.transfer_id = new.id;
  if amt <> new.total then raise exception 'Lines of transfer % add up to %, not its total of %', new.id, amt, new.total; end if;
  if share <> 10000 then raise exception 'Ownership shares on transfer % add up to % basis points, not 10000', new.id, share; end if;
  if same > 0 then raise exception 'An entity cannot transfer capital to itself (transfer %)', new.id; end if;
  if new.je_ids is not null then
    select count(*) into entries from journal_entries j where j.org_id = new.org_id and j.source_type = 'entity_transfer' and j.source_id = new.id and new.je_ids ? j.id;
    if entries <> n + 1 or jsonb_array_length(new.je_ids) <> n + 1 then raise exception 'Transfer % needs one entry in the entity and one in each owner', new.id; end if;
  end if;
  return null;
end $$;
create constraint trigger entity_transfers_tie after insert or update on entity_transfers deferrable initially deferred for each row execute function check_entity_transfer();

alter table entity_transfers enable row level security;
create policy entity_transfers_read on entity_transfers for select to authenticated using (can_access_entity(org_id, entity_id));
alter table entity_transfer_lines enable row level security;
create policy entity_transfer_lines_read on entity_transfer_lines for select to authenticated using (exists (select 1 from entity_transfers p where p.org_id = entity_transfer_lines.org_id and p.id = transfer_id));
revoke all on entity_transfers, entity_transfer_lines from anon, authenticated;
grant select on entity_transfers, entity_transfer_lines to authenticated;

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
    'entity_transfer_lines', (select coalesce(jsonb_agg(to_jsonb(t) order by t.transfer_id, t.position), '[]'::jsonb) from entity_transfer_lines t where t.org_id = (select org_id from me))
  );
$$;
