-- Firmaccount core schema (PostgreSQL 15+ / Supabase).
-- Status: exercised against PGlite (Postgres compiled to WASM) in tests/database.test.ts. Not yet applied to a hosted database.
--
-- Conventions
--   * Every row belongs to an organization (tenant). Primary keys are (org_id, id), and every foreign key carries
--     org_id, so a row can never reference another tenant's data.
--   * `id` values are the text ids issued by the domain engine (JE-00042, BILL-00007 …) so the same engine runs
--     unchanged in the browser demo and on the server.
--   * Money columns are BIGINT integer cents. No floating-point column holds a financial amount.
--   * `ord` preserves insertion order for deterministic loading.

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table id_sequences (
  org_id uuid not null references organizations(id),
  prefix text not null,
  value bigint not null check (value >= 0),
  primary key (org_id, prefix)
);

create table app_users (
  org_id uuid not null references organizations(id),
  id text not null,
  ord bigint generated always as identity,
  auth_user_id uuid unique,                 -- = auth.users.id once the person has signed in; null until linked
  name text not null,
  title text not null default '',
  roles jsonb not null default '[]',        -- ["accounting","pm","controller","executive","admin"]
  entity_ids jsonb not null default '[]',   -- "all" or ["E-…", …]
  primary key (org_id, id)
);

create table entities (
  org_id uuid not null references organizations(id),
  id text not null,
  ord bigint generated always as identity,
  name text not null,
  kind text not null check (kind in ('parent','development','management','investment','spe')),
  description text not null default '',
  fictional boolean not null default false,
  closed_through text check (closed_through ~ '^\d{4}-\d{2}$'),   -- last closed period, inclusive; null = none
  primary key (org_id, id),
  unique (org_id, name)
);
create table entity_ownership (
  org_id uuid not null,
  entity_id text not null,
  position int not null,
  owner_entity_id text,
  owner_name text,
  bps int not null check (bps between 1 and 10000),
  primary key (org_id, entity_id, position),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, owner_entity_id) references entities (org_id, id),
  check ((owner_entity_id is null) <> (owner_name is null))
);

create table accounts (
  org_id uuid not null,
  id text not null,
  ord bigint generated always as identity,
  entity_id text not null,
  number text not null check (number ~ '^\d{4}$'),
  name text not null,
  type text not null check (type in ('asset','liability','equity','revenue','expense')),
  role text,
  active boolean not null default true,
  primary key (org_id, id),
  unique (org_id, entity_id, number),
  unique (org_id, id, entity_id),            -- lets journal_lines prove the account belongs to the entry's entity
  foreign key (org_id, entity_id) references entities (org_id, id)
);

create table journal_entries (
  org_id uuid not null,
  id text not null,
  ord bigint generated always as identity,
  entity_id text not null,
  date date not null,
  memo text not null check (length(trim(memo)) > 0),
  kind text not null default 'standard' check (kind in ('standard','adjusting','reversing','opening')),
  source_type text not null default 'manual',
  source_id text,
  idempotency_key text,
  reverses_id text,
  status text not null default 'draft' check (status in ('draft','posted')),
  posted_at timestamptz not null,
  posted_by text not null,
  primary key (org_id, id),
  unique (org_id, id, entity_id),
  unique (org_id, idempotency_key),          -- duplicate-posting prevention
  unique (org_id, reverses_id),              -- an entry can be reversed at most once
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, posted_by) references app_users (org_id, id),
  foreign key (org_id, reverses_id) references journal_entries (org_id, id)
);
create index journal_entries_entity_date on journal_entries (org_id, entity_id, date);

create table journal_lines (
  org_id uuid not null,
  id text not null,
  entry_id text not null,
  entity_id text not null,
  position int not null,
  account_id text not null,
  debit bigint not null default 0 check (debit >= 0),
  credit bigint not null default 0 check (credit >= 0),
  memo text,
  project_id text,
  cost_code_id text,
  property_id text,
  counterparty_entity_id text,
  primary key (org_id, id),
  check ((debit = 0) <> (credit = 0)),                                              -- exactly one side
  foreign key (org_id, entry_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, account_id, entity_id) references accounts (org_id, id, entity_id),  -- no cross-entity account use
  foreign key (org_id, counterparty_entity_id) references entities (org_id, id)
);
create index journal_lines_entry on journal_lines (org_id, entry_id, position);
create index journal_lines_account on journal_lines (org_id, account_id);
create index journal_lines_project on journal_lines (org_id, project_id, cost_code_id) where project_id is not null;

-- Posting gate: draft -> posted only if the entry balances, has 2+ lines, and its period is open. Posted = frozen.
create function enforce_posting() returns trigger language plpgsql as $$
declare d bigint; c bigint; n int; closed text;
begin
  if old.status = 'posted' then
    raise exception 'Posted journal entries are immutable; post a reversing entry instead (entry %)', old.id;
  end if;
  if new.status = 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into d, c, n from journal_lines where org_id = new.org_id and entry_id = new.id;
    if n < 2 then raise exception 'Entry % needs at least two lines', new.id; end if;
    if d <> c then raise exception 'Entry % does not balance: debits % vs credits %', new.id, d, c; end if;
    select closed_through into closed from entities where org_id = new.org_id and id = new.entity_id;
    if closed is not null and to_char(new.date, 'YYYY-MM') <= closed then raise exception 'Period is closed through % for this entity', closed; end if;
  end if;
  return new;
end $$;
create trigger journal_entries_posting before update on journal_entries for each row execute function enforce_posting();

create function forbid_posted_delete() returns trigger language plpgsql as $$
begin
  if old.status = 'posted' then raise exception 'Posted journal entries cannot be deleted'; end if;
  return old;
end $$;
create trigger journal_entries_no_delete before delete on journal_entries for each row execute function forbid_posted_delete();

create function freeze_posted_lines() returns trigger language plpgsql as $$
declare st text;
begin
  select status into st from journal_entries where org_id = coalesce(new.org_id, old.org_id) and id = coalesce(new.entry_id, old.entry_id);
  if st = 'posted' then raise exception 'Lines of a posted journal entry cannot be inserted, changed or deleted'; end if;
  return coalesce(new, old);
end $$;
create trigger journal_lines_freeze before insert or update or delete on journal_lines for each row execute function freeze_posted_lines();

-- Append-only, hash-chained audit log. `at` is text because it is part of the hashed content and must round-trip exactly.
create table audit_log (
  org_id uuid not null references organizations(id),
  seq bigint not null,
  at text not null,
  user_id text not null,
  action text not null,
  entity_id text,
  ref text,
  detail text not null,
  prev_hash text not null,
  hash text not null,
  primary key (org_id, seq)
);
create function audit_append_only() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_no_change before update or delete on audit_log for each row execute function audit_append_only();

-- Statements are always derived from posted lines.
create view trial_balance with (security_invoker = true) as
  select je.org_id, je.entity_id, a.number, a.name, a.type, sum(l.debit) as debit, sum(l.credit) as credit
  from journal_lines l
  join journal_entries je on je.org_id = l.org_id and je.id = l.entry_id and je.status = 'posted'
  join accounts a on a.org_id = l.org_id and a.id = l.account_id
  group by je.org_id, je.entity_id, a.number, a.name, a.type;
