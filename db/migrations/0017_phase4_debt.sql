-- Phase 4, part B: debt. Repayment terms on permanent loans, recorded loan payments, covenants and saved covenant tests.

alter table loans add column amort_months int check (amort_months between 0 and 480);
alter table loans add column schedule_start date;
alter table loans add column scheduled_payment bigint check (scheduled_payment > 0);
alter table loans add constraint loans_terms_together check ((amort_months is null) = (schedule_start is null) and (amort_months is null) = (scheduled_payment is null));

create table loan_payments (
  org_id uuid not null, id text not null, ord bigint generated always as identity, loan_id text not null, entity_id text not null, due_date date not null, date date not null,
  interest bigint not null check (interest >= 0), principal bigint not null check (principal >= 0), amount bigint not null check (amount > 0), bank_account_id text not null, je_id text not null,
  recorded_by text not null, simulated boolean not null default true, voided_by text, void_reason text, void_je_id text,
  primary key (org_id, id), unique (org_id, je_id),
  foreign key (org_id, loan_id) references loans (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id), foreign key (org_id, bank_account_id) references bank_accounts (org_id, id),
  foreign key (org_id, je_id) references journal_entries (org_id, id), foreign key (org_id, void_je_id) references journal_entries (org_id, id),
  foreign key (org_id, recorded_by) references app_users (org_id, id), foreign key (org_id, voided_by) references app_users (org_id, id),
  check (amount = interest + principal),
  check ((void_je_id is null) = (voided_by is null) and (void_je_id is null) = (void_reason is null))
);
-- One live payment per loan and due date; a voided one stays on file beside its replacement.
create unique index loan_payments_one_live on loan_payments (org_id, loan_id, due_date) where void_je_id is null;
create function loan_payments_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Loan payments cannot be deleted; void them'; end if;
  if tg_op = 'UPDATE' then
    if old.void_je_id is not null then raise exception 'Loan payment % is voided and cannot be changed', old.id; end if;
    if (new.loan_id, new.entity_id, new.due_date, new.date, new.interest, new.principal, new.amount, new.bank_account_id, new.je_id, new.recorded_by) is distinct from (old.loan_id, old.entity_id, old.due_date, old.date, old.interest, old.principal, old.amount, old.bank_account_id, old.je_id, old.recorded_by) then
      raise exception 'Loan payment % cannot be edited; void it and record it again', old.id;
    end if;
    return new;
  end if;
  if (select l.entity_id from loans l where l.org_id = new.org_id and l.id = new.loan_id) <> new.entity_id then raise exception 'Loan payment % is for another entity than its loan', new.id; end if;
  if (select b.entity_id from bank_accounts b where b.org_id = new.org_id and b.id = new.bank_account_id) <> new.entity_id then raise exception 'A loan payment is made from a bank account of the borrower'; end if;
  return new;
end $$;
create trigger loan_payments_guard before insert or update or delete on loan_payments for each row execute function loan_payments_rules();
-- Checked when the save commits: the payment's entry credits cash for exactly the payment amount.
create function check_loan_payment_entry() returns trigger language plpgsql as $$
declare posted bigint;
begin
  select coalesce(sum(jl.credit), 0) into posted from journal_lines jl where jl.org_id = new.org_id and jl.entry_id = new.je_id;
  if posted <> new.amount then raise exception 'Entry % is for %, not the loan payment of %', new.je_id, posted, new.amount; end if;
  return null;
end $$;
create constraint trigger loan_payments_tie after insert on loan_payments deferrable initially deferred for each row execute function check_loan_payment_entry();

create table covenants (
  org_id uuid not null, id text not null, ord bigint generated always as identity, loan_id text not null, entity_id text not null,
  kind text not null check (kind in ('dscr_min','ltv_max','debt_yield_min','liquidity_min')), threshold bigint not null check (threshold > 0),
  frequency text not null check (frequency in ('quarterly','annual')), note text, active boolean not null default true, created_by text not null, created_at timestamptz not null, retired_by text,
  primary key (org_id, id),
  foreign key (org_id, loan_id) references loans (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, created_by) references app_users (org_id, id), foreign key (org_id, retired_by) references app_users (org_id, id),
  check (kind not in ('ltv_max','debt_yield_min') or threshold <= 10000),
  check (active = (retired_by is null))
);
create unique index covenants_one_active on covenants (org_id, loan_id, kind) where active;
create function covenants_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Covenants cannot be deleted; retire them'; end if;
  if (new.loan_id, new.entity_id, new.kind, new.threshold, new.frequency) is distinct from (old.loan_id, old.entity_id, old.kind, old.threshold, old.frequency) then raise exception 'Covenant % cannot be edited; retire it and set a new one', old.id; end if;
  if not old.active and new.active then raise exception 'A retired covenant cannot be brought back; set a new one'; end if;
  return new;
end $$;
create trigger covenants_guard before update or delete on covenants for each row execute function covenants_rules();
-- A saved test is the figures as they stood on the day. Append-only.
create table covenant_tests (
  org_id uuid not null, id text not null, ord bigint generated always as identity, covenant_id text not null, loan_id text not null, entity_id text not null, as_of date not null,
  value bigint not null, threshold bigint not null check (threshold > 0), numerator bigint not null, denominator bigint not null, pass boolean not null, note text, tested_by text not null, tested_at timestamptz not null,
  primary key (org_id, id),
  foreign key (org_id, covenant_id) references covenants (org_id, id), foreign key (org_id, loan_id) references loans (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, tested_by) references app_users (org_id, id),
  check (pass or (note is not null and length(trim(note)) > 0))                 -- a test that does not pass says what is being done
);
create function covenant_tests_rules() returns trigger language plpgsql as $$
begin raise exception 'Saved covenant tests cannot be changed or deleted'; end $$;
create trigger covenant_tests_guard before update or delete on covenant_tests for each row execute function covenant_tests_rules();

alter table loan_payments enable row level security;
create policy loan_payments_read on loan_payments for select to authenticated using (can_access_entity(org_id, entity_id));
alter table covenants enable row level security;
create policy covenants_read on covenants for select to authenticated using (can_access_entity(org_id, entity_id));
alter table covenant_tests enable row level security;
create policy covenant_tests_read on covenant_tests for select to authenticated using (can_access_entity(org_id, entity_id));
revoke all on loan_payments, covenants, covenant_tests from anon, authenticated;
grant select on loan_payments, covenants, covenant_tests to authenticated;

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
    'covenant_tests', (select coalesce(jsonb_agg(to_jsonb(t) order by t.ord), '[]'::jsonb) from covenant_tests t where t.org_id = (select org_id from me))
  );
$$;
