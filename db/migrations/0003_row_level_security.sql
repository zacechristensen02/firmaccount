-- Row-level security for Supabase.
-- Reads: a signed-in user sees a row only if it belongs to their organization AND (for entity-scoped data) to an
--        entity on their access list.
-- Writes: none from the browser. No insert/update/delete policy exists and those privileges are revoked, so every
--         change must go through the server-side command function, which re-runs the engine's permission checks.
-- Requires auth.uid() (Supabase). Locally the tests install a stand-in with the same contract.

create or replace function is_org_member(o uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_users u where u.auth_user_id = auth.uid() and u.org_id = o);
$$;
create or replace function can_access_entity(o uuid, e text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_users u where u.auth_user_id = auth.uid() and u.org_id = o and (u.entity_ids = '"all"'::jsonb or u.entity_ids ? e));
$$;

do $$
declare t text;
begin
  -- Entity-scoped tables: filter on their own entity_id.
  foreach t in array array['accounts','journal_entries','journal_lines','properties','customers','loans','projects','contracts','bills','bank_accounts','payments','ar_invoices','receipts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (can_access_entity(org_id, entity_id))', t || '_read', t);
  end loop;
  -- Organization-wide reference data: any member of the organization.
  foreach t in array array['vendors','cost_codes','approval_tiers','ai_recommendations','app_users','id_sequences'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (is_org_member(org_id))', t || '_read', t);
  end loop;
end $$;

alter table organizations enable row level security;
create policy organizations_read on organizations for select to authenticated using (is_org_member(id));
alter table entities enable row level security;
create policy entities_read on entities for select to authenticated using (can_access_entity(org_id, id));
alter table audit_log enable row level security;
create policy audit_log_read on audit_log for select to authenticated using (case when entity_id is null then is_org_member(org_id) else can_access_entity(org_id, entity_id) end);

-- Child tables: visible exactly when their parent row is visible (the parent's own policy applies inside the subquery).
alter table entity_ownership enable row level security;
create policy entity_ownership_read on entity_ownership for select to authenticated using (exists (select 1 from entities p where p.org_id = entity_ownership.org_id and p.id = entity_id));
alter table budget_lines enable row level security;
create policy budget_lines_read on budget_lines for select to authenticated using (exists (select 1 from projects p where p.org_id = budget_lines.org_id and p.id = project_id));
alter table budget_revisions enable row level security;
create policy budget_revisions_read on budget_revisions for select to authenticated using (exists (select 1 from budget_lines p where p.org_id = budget_revisions.org_id and p.id = budget_line_id));
alter table contract_lines enable row level security;
create policy contract_lines_read on contract_lines for select to authenticated using (exists (select 1 from contracts p where p.org_id = contract_lines.org_id and p.id = contract_id));
alter table change_orders enable row level security;
create policy change_orders_read on change_orders for select to authenticated using (exists (select 1 from contracts p where p.org_id = change_orders.org_id and p.id = contract_id));
alter table bill_lines enable row level security;
create policy bill_lines_read on bill_lines for select to authenticated using (exists (select 1 from bills p where p.org_id = bill_lines.org_id and p.id = bill_id));
alter table bill_approvals enable row level security;
create policy bill_approvals_read on bill_approvals for select to authenticated using (exists (select 1 from bills p where p.org_id = bill_approvals.org_id and p.id = bill_id));
alter table ar_invoice_lines enable row level security;
create policy ar_invoice_lines_read on ar_invoice_lines for select to authenticated using (exists (select 1 from ar_invoices p where p.org_id = ar_invoice_lines.org_id and p.id = invoice_id));
alter table receipt_applications enable row level security;
create policy receipt_applications_read on receipt_applications for select to authenticated using (exists (select 1 from receipts p where p.org_id = receipt_applications.org_id and p.id = receipt_id));
alter table bank_transactions enable row level security;
create policy bank_transactions_read on bank_transactions for select to authenticated using (exists (select 1 from bank_accounts p where p.org_id = bank_transactions.org_id and p.id = bank_account_id));

-- The browser gets read access only. Supabase grants broad table privileges to these roles by default; take the writes away.
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke insert, update, delete, truncate on tables from authenticated;
