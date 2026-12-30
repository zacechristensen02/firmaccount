-- Row-level security for Supabase. Requires the `auth` schema, so this file is NOT covered by the PGlite test
-- and has not been run anywhere yet. Review before applying.
-- Principle: a user sees a row only if it belongs to an entity listed for them in user_entity_access.

create or replace function can_access_entity(e uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_entity_access where user_id = auth.uid() and entity_id = e);
$$;

alter table entities          enable row level security;
alter table accounts          enable row level security;
alter table journal_entries   enable row level security;
alter table journal_lines     enable row level security;
alter table bills             enable row level security;
alter table bank_accounts     enable row level security;
alter table bank_transactions enable row level security;
alter table audit_log         enable row level security;

create policy entities_read  on entities        for select using (can_access_entity(id));
create policy accounts_read  on accounts        for select using (can_access_entity(entity_id));
create policy je_read        on journal_entries for select using (can_access_entity(entity_id));
create policy jl_read        on journal_lines   for select using (can_access_entity(entity_id));
create policy bills_read     on bills           for select using (can_access_entity(entity_id));
create policy bank_read      on bank_accounts   for select using (can_access_entity(entity_id));
create policy banktxn_read   on bank_transactions for select
  using (exists (select 1 from bank_accounts b where b.id = bank_account_id and can_access_entity(b.entity_id)));
create policy audit_read     on audit_log       for select using (entity_id is null or can_access_entity(entity_id));

-- No insert/update/delete policies are defined on purpose: all writes go through server-side functions
-- (Supabase Edge Functions or SECURITY DEFINER RPCs) that re-run the domain engine's permission checks.
