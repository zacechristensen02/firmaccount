-- Gap closure (steps 1-3): forecast payment lag and lender holdback (projection inputs only), and receipts against
-- purchase orders. Job cost as of a date needs no schema change.

alter table projects add column payment_lag_months int check (payment_lag_months between 0 and 3);
alter table loans add column forecast_holdback bigint check (forecast_holdback >= 0);

-- What has been received against a purchase order line. Append-only: a mistake is corrected with a negative receipt.
create table po_receipts (
  org_id uuid not null, id text not null, ord bigint generated always as identity, contract_id text not null, entity_id text not null, cost_code_id text not null,
  date date not null, amount bigint not null check (amount <> 0), note text, received_by text not null, received_at timestamptz not null,
  primary key (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, received_by) references app_users (org_id, id),
  check (amount > 0 or (note is not null and length(trim(note)) > 0))          -- a correction says why
);
create function po_receipts_rules() returns trigger language plpgsql as $$
declare kind text; ent text; total bigint;
begin
  if tg_op <> 'INSERT' then raise exception 'Purchase order receipts cannot be changed or deleted; record a correcting receipt'; end if;
  select c.type, c.entity_id into kind, ent from contracts c where c.org_id = new.org_id and c.id = new.contract_id;
  if kind <> 'po' then raise exception 'Receipts are recorded against purchase orders, and % is a %', new.contract_id, kind; end if;
  if ent <> new.entity_id then raise exception 'Receipt % is for another entity than its purchase order', new.id; end if;
  select coalesce(sum(amount), 0) + new.amount into total from po_receipts r where r.org_id = new.org_id and r.contract_id = new.contract_id and r.cost_code_id = new.cost_code_id;
  if total < 0 then raise exception 'Receipts on % would fall below zero', new.contract_id; end if;
  return new;
end $$;
create trigger po_receipts_guard before insert or update or delete on po_receipts for each row execute function po_receipts_rules();

alter table po_receipts enable row level security;
create policy po_receipts_read on po_receipts for select to authenticated using (can_access_entity(org_id, entity_id));
revoke all on po_receipts from anon, authenticated;
grant select on po_receipts to authenticated;

-- The snapshot now includes this table.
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
    'po_receipts', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from po_receipts t where t.org_id = (select org_id from me))
  );
$$;
