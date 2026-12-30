-- AP corrections and compliance (steps 1-3): payment voids, vendor credits and back-charges, compliance rules.
-- Same rules as the rest of the schema: (org_id, id) keys, entity-scoped foreign keys, BIGINT cents, read-only RLS.

-- A void keeps the payment row and its entry; it records who, when and why, and points at the reversing entry.
alter table payments
  add column compliance_acknowledged boolean, add column compliance_override text,
  add column voided_by text, add column voided_at timestamptz, add column void_date date, add column void_reason text, add column void_je_id text, add column voided_after_clearing boolean,
  add constraint payments_voided_by_fk foreign key (org_id, voided_by) references app_users (org_id, id),
  add constraint payments_void_je_fk foreign key (org_id, void_je_id, entity_id) references journal_entries (org_id, id, entity_id),
  add constraint payments_void_complete check (
    (voided_by is null and voided_at is null and void_date is null and void_reason is null and void_je_id is null and voided_after_clearing is null)
    or (voided_by is not null and voided_at is not null and void_date is not null and void_reason is not null and length(trim(void_reason)) > 0 and void_je_id is not null)),
  add constraint payments_void_date check (void_date is null or void_date >= date),
  add constraint payments_override_reason check (compliance_override is null or length(trim(compliance_override)) > 0);
-- A payment's amount, bill and entry never change, and a void cannot be undone or repeated.
create function freeze_payment() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Payments cannot be deleted; void the payment instead'; end if;
  if (new.entity_id, new.bill_id, new.date, new.amount, new.method, new.bank_account_id, new.je_id) is distinct from (old.entity_id, old.bill_id, old.date, old.amount, old.method, old.bank_account_id, old.je_id) then
    raise exception 'Payment % cannot be changed; void it and record a new one', old.id;
  end if;
  if old.voided_at is not null then raise exception 'Payment % is already voided', old.id; end if;
  return new;
end $$;
create trigger payments_freeze before update or delete on payments for each row execute function freeze_payment();

alter table bank_transactions add column needs_review text;
alter table bills add column credited bigint check (credited >= 0),
  add constraint bills_not_over_settled check (coalesce(credited, 0) + paid <= total - retainage_held);

create table vendor_credits (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, vendor_id text not null,
  number text not null check (length(trim(number)) > 0), date date not null, description text not null default '',
  kind text not null check (kind in ('credit_memo','back_charge')), contract_id text,
  total bigint not null check (total > 0), retainage_reduced bigint not null default 0 check (retainage_reduced >= 0),
  status text not null check (status in ('awaiting_approval','approved','rejected')), required_roles jsonb not null default '[]',
  created_by text not null, created_at timestamptz not null, je_id text, note text, applied bigint not null default 0 check (applied >= 0),
  primary key (org_id, id),
  unique (org_id, id, entity_id),
  unique (org_id, je_id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, vendor_id) references vendors (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, created_by) references app_users (org_id, id),
  check ((kind = 'back_charge') = (contract_id is not null)),                -- a back-charge is always against one contract
  check (kind = 'back_charge' or retainage_reduced = 0),
  check (retainage_reduced <= total),
  check ((status = 'approved') = (je_id is not null)),                        -- an approved credit is always in the ledger
  check (applied <= total - retainage_reduced),                               -- never more applied than the credit is worth
  check (status = 'approved' or applied = 0)
);
create table vendor_credit_lines (
  org_id uuid not null, credit_id text not null, position int not null, account_number text not null, amount bigint not null check (amount > 0),
  description text not null default '', project_id text, cost_code_id text, contract_id text,
  primary key (org_id, credit_id, position),
  foreign key (org_id, credit_id) references vendor_credits (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id)
);
create trigger vendor_credit_lines_frozen before update or delete on vendor_credit_lines for each row execute function forbid_change();
create table vendor_credit_approvals (
  org_id uuid not null, credit_id text not null, position int not null, role text not null, user_id text not null, at timestamptz not null,
  primary key (org_id, credit_id, role),
  foreign key (org_id, credit_id) references vendor_credits (org_id, id),
  foreign key (org_id, user_id) references app_users (org_id, id)
);
-- The person who entered a credit cannot approve it.
create function check_credit_approver() returns trigger language plpgsql as $$
begin
  if new.user_id = (select created_by from vendor_credits where org_id = new.org_id and id = new.credit_id) then
    raise exception 'The person who entered a vendor credit cannot approve it';
  end if;
  return new;
end $$;
create trigger vendor_credit_approver before insert or update on vendor_credit_approvals for each row execute function check_credit_approver();
create table vendor_credit_applications (
  org_id uuid not null, credit_id text not null, position int not null, bill_id text not null, amount bigint not null check (amount > 0),
  date date not null, applied_by text not null,
  primary key (org_id, credit_id, position),
  foreign key (org_id, credit_id) references vendor_credits (org_id, id),
  foreign key (org_id, bill_id) references bills (org_id, id),
  foreign key (org_id, applied_by) references app_users (org_id, id)
);
-- A credit can only be used against a bill of the same vendor and entity, only once approved, and never beyond its value.
create function check_credit_application() returns trigger language plpgsql as $$
declare c vendor_credits; b bills; used bigint;
begin
  select * into c from vendor_credits where org_id = new.org_id and id = new.credit_id;
  select * into b from bills where org_id = new.org_id and id = new.bill_id;
  if c.status <> 'approved' then raise exception 'Vendor credit % is not approved', c.id; end if;
  if b.vendor_id <> c.vendor_id or b.entity_id <> c.entity_id then raise exception 'Vendor credit % and bill % belong to different vendors or entities', c.id, b.id; end if;
  select coalesce(sum(amount), 0) into used from vendor_credit_applications where org_id = new.org_id and credit_id = new.credit_id;
  if used + new.amount > c.total - c.retainage_reduced then raise exception 'Applications would exceed the value of vendor credit %', c.id; end if;
  return new;
end $$;
create trigger vendor_credit_application_check before insert on vendor_credit_applications for each row execute function check_credit_application();
create trigger vendor_credit_applications_frozen before update or delete on vendor_credit_applications for each row execute function forbid_change();
-- Once decided, a credit's amount and coding are history; only the applied total can grow.
create function freeze_vendor_credit() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Vendor credits cannot be deleted'; end if;
  if old.status = 'rejected' then raise exception 'Vendor credit % was rejected and cannot be changed', old.id; end if;
  if (new.entity_id, new.vendor_id, new.total, new.kind, new.contract_id, new.date) is distinct from (old.entity_id, old.vendor_id, old.total, old.kind, old.contract_id, old.date) then
    raise exception 'The amount and coding of vendor credit % cannot be changed', old.id;
  end if;
  if old.status = 'approved' and (new.status <> 'approved' or new.retainage_reduced <> old.retainage_reduced or new.je_id <> old.je_id or new.applied < old.applied) then
    raise exception 'Vendor credit % is posted and cannot be changed', old.id;
  end if;
  return new;
end $$;
create trigger vendor_credits_freeze before update or delete on vendor_credits for each row execute function freeze_vendor_credit();

-- Organization-wide compliance rules: what happens at payment when a vendor's W-9 or insurance certificate is not in order.
create table compliance_rules (
  org_id uuid not null references organizations(id), id text not null check (id in ('w9','coi')), ord bigint generated always as identity,
  mode text not null check (mode in ('off','warn','block')),
  primary key (org_id, id)
);

alter table vendor_credits enable row level security;
create policy vendor_credits_read on vendor_credits for select to authenticated using (can_access_entity(org_id, entity_id));
alter table vendor_credit_lines enable row level security;
create policy vendor_credit_lines_read on vendor_credit_lines for select to authenticated using (exists (select 1 from vendor_credits p where p.org_id = vendor_credit_lines.org_id and p.id = credit_id));
alter table vendor_credit_approvals enable row level security;
create policy vendor_credit_approvals_read on vendor_credit_approvals for select to authenticated using (exists (select 1 from vendor_credits p where p.org_id = vendor_credit_approvals.org_id and p.id = credit_id));
alter table vendor_credit_applications enable row level security;
create policy vendor_credit_applications_read on vendor_credit_applications for select to authenticated using (exists (select 1 from vendor_credits p where p.org_id = vendor_credit_applications.org_id and p.id = credit_id));
alter table compliance_rules enable row level security;
create policy compliance_rules_read on compliance_rules for select to authenticated using (is_org_member(org_id));
revoke all on vendor_credits, vendor_credit_lines, vendor_credit_approvals, vendor_credit_applications, compliance_rules from anon, authenticated;
grant select on vendor_credits, vendor_credit_lines, vendor_credit_approvals, vendor_credit_applications, compliance_rules to authenticated;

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
    'vendor_credit_applications', (select coalesce(jsonb_agg(to_jsonb(t) order by t.credit_id, t.position), '[]'::jsonb) from vendor_credit_applications t where t.org_id = (select org_id from me))
  );
$$;
