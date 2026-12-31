-- Phase 4, part D: distribution waterfalls. Terms for an entity, and the tier detail of a distribution divided under them.
-- Nothing here posts: a waterfall distribution posts through the same entry as any other when it is recorded as paid.
create table waterfall_terms (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, active boolean not null,
  pref_rate_bps int not null check (pref_rate_bps between 0 and 3000), start_date date not null,
  catch_up_bps int not null check (catch_up_bps between 0 and 10000), promote_bps int not null check (promote_bps between 0 and 9000),
  sponsor_investor_id text not null, note text, updated_by text not null, updated_at timestamptz not null,
  primary key (org_id, id), unique (org_id, entity_id),
  foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, updated_by) references app_users (org_id, id),
  foreign key (org_id, entity_id, sponsor_investor_id) references equity_commitments (org_id, entity_id, investor_id),  -- the sponsor is on record in the entity
  check (catch_up_bps = 0 or catch_up_bps > promote_bps)
);
-- Terms are fixed once a distribution has been divided under them.
create function waterfall_terms_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Waterfall terms cannot be deleted; switch them off'; end if;
  if new.entity_id is distinct from old.entity_id then raise exception 'Waterfall terms cannot be moved to another entity'; end if;
  if (new.active, new.pref_rate_bps, new.start_date, new.catch_up_bps, new.promote_bps, new.sponsor_investor_id) is distinct from (old.active, old.pref_rate_bps, old.start_date, old.catch_up_bps, old.promote_bps, old.sponsor_investor_id)
     and exists (select 1 from distributions d where d.org_id = old.org_id and d.entity_id = old.entity_id and d.kind = 'waterfall' and d.status in ('proposed','approved','paid'))
  then raise exception 'A distribution was divided under the waterfall terms of entity %, so they cannot be changed', old.entity_id; end if;
  return new;
end $$;
create trigger waterfall_terms_guard before update or delete on waterfall_terms for each row execute function waterfall_terms_rules();

alter table distributions drop constraint distributions_kind_check;
alter table distributions add constraint distributions_kind_check check (kind in ('return_of_capital','profit','waterfall'));
alter table distributions add column tier_pref bigint check (tier_pref >= 0), add column tier_capital bigint check (tier_capital >= 0), add column tier_catch_up bigint check (tier_catch_up >= 0), add column tier_residual bigint check (tier_residual >= 0);
alter table distributions add constraint distributions_tiers check (
  (kind <> 'waterfall' and tier_pref is null and tier_capital is null and tier_catch_up is null and tier_residual is null)
  or (kind = 'waterfall' and tier_pref is not null and tier_capital is not null and tier_catch_up is not null and tier_residual is not null and tier_pref + tier_capital + tier_catch_up + tier_residual = total));
alter table distribution_lines add column pref bigint check (pref >= 0), add column capital bigint check (capital >= 0), add column catch_up bigint check (catch_up >= 0), add column promote bigint check (promote >= 0), add column by_ownership bigint check (by_ownership >= 0);
alter table distribution_lines add constraint distribution_lines_parts check (
  (pref is null and capital is null and catch_up is null and promote is null and by_ownership is null)
  or (pref is not null and capital is not null and catch_up is not null and promote is not null and by_ownership is not null and pref + capital + catch_up + promote + by_ownership = amount));

-- The tier amounts of a distribution are part of its terms and cannot be changed afterwards.
create or replace function distributions_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Distributions cannot be deleted; void them'; end if;
  if old.status in ('void','rejected') then raise exception 'Distribution % is % and cannot be changed', old.id, old.status; end if;
  if (new.entity_id, new.number, new.total, new.kind, new.proposed_by, new.tier_pref, new.tier_capital, new.tier_catch_up, new.tier_residual) is distinct from (old.entity_id, old.number, old.total, old.kind, old.proposed_by, old.tier_pref, old.tier_capital, old.tier_catch_up, old.tier_residual) then raise exception 'The amount and terms of distribution % cannot be changed; void it and propose another', old.id; end if;
  if old.je_id is not null and (new.je_id, new.pay_date, new.bank_account_id) is distinct from (old.je_id, old.pay_date, old.bank_account_id) then raise exception 'The payment of distribution % cannot be changed; void it', old.id; end if;
  return new;
end $$;
-- A waterfall distribution is divided from the ones before it: the entity needs terms in use, and only one may be open.
create function distributions_waterfall_insert() returns trigger language plpgsql as $$
begin
  if new.kind <> 'waterfall' then return new; end if;
  if not exists (select 1 from waterfall_terms t where t.org_id = new.org_id and t.entity_id = new.entity_id and t.active) then raise exception 'Entity % has no waterfall terms in use', new.entity_id; end if;
  if exists (select 1 from distributions d where d.org_id = new.org_id and d.entity_id = new.entity_id and d.status in ('proposed','approved')) then raise exception 'Entity % already has a distribution that is not yet paid', new.entity_id; end if;
  return new;
end $$;
create trigger distributions_waterfall_guard before insert on distributions for each row execute function distributions_waterfall_insert();
-- Checked when the save commits: the lines of a waterfall distribution add up to each of its tiers.
create function check_distribution_tiers() returns trigger language plpgsql as $$
declare p bigint; c bigint; r bigint; n int;
begin
  select coalesce(sum(pref), 0), coalesce(sum(capital), 0), coalesce(sum(catch_up + promote + by_ownership), 0), count(*) filter (where pref is null) into p, c, r, n
    from distribution_lines l where l.org_id = new.org_id and l.distribution_id = new.id;
  if new.kind = 'waterfall' then
    if n > 0 then raise exception 'Every line of waterfall distribution % needs its tier amounts', new.id; end if;
    if p <> new.tier_pref or c <> new.tier_capital or r <> new.tier_catch_up + new.tier_residual then raise exception 'Lines of distribution % do not add up to its tiers', new.id; end if;
  elsif (select count(*) from distribution_lines l where l.org_id = new.org_id and l.distribution_id = new.id and l.pref is not null) > 0 then raise exception 'Distribution % is not a waterfall distribution and cannot carry tier amounts', new.id;
  end if;
  return null;
end $$;
create constraint trigger distributions_tiers_tie after insert on distributions deferrable initially deferred for each row execute function check_distribution_tiers();

alter table waterfall_terms enable row level security;
create policy waterfall_terms_read on waterfall_terms for select to authenticated using (can_access_entity(org_id, entity_id));
revoke all on waterfall_terms from anon, authenticated;
grant select on waterfall_terms to authenticated;

-- The snapshot now includes the waterfall terms.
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
    'waterfall_terms', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from waterfall_terms t where t.org_id = (select org_id from me))
  );
$$;
