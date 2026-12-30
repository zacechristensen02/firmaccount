-- Firmaccount core schema (PostgreSQL 15+ / Supabase).
-- Status: written and exercised against PGlite (Postgres compiled to WASM) in tests/schema.test.ts.
--         NOT yet applied to any hosted database. Row-level-security policies below assume Supabase Auth (auth.uid()).
-- Money is stored as BIGINT cents. No floating-point column holds a financial amount.

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table entities (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  name text not null,
  kind text not null check (kind in ('parent','development','management','investment','spe')),
  closed_through date,                       -- last day of the most recent closed period; null = nothing closed
  is_demo boolean not null default false,
  unique (org_id, name)
);

create table entity_ownership (
  entity_id uuid not null references entities(id),
  owner_entity_id uuid references entities(id),
  owner_name text,
  ownership_bps int not null check (ownership_bps between 1 and 10000),
  check ((owner_entity_id is null) <> (owner_name is null))
);

create table app_users (
  id uuid primary key,                        -- = auth.users.id in Supabase
  org_id uuid not null references organizations(id),
  full_name text not null,
  roles text[] not null default '{}'          -- accounting | pm | controller | executive | admin
);
create table user_entity_access (
  user_id uuid not null references app_users(id),
  entity_id uuid not null references entities(id),
  primary key (user_id, entity_id)
);

create table accounts (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id),
  number text not null,
  name text not null,
  type text not null check (type in ('asset','liability','equity','revenue','expense')),
  role text,
  active boolean not null default true,
  unique (entity_id, number),
  unique (id, entity_id)                      -- lets journal_lines prove the account belongs to the entry's entity
);

create table journal_entries (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id),
  entry_date date not null,
  memo text not null check (length(trim(memo)) > 0),
  kind text not null default 'standard' check (kind in ('standard','adjusting','reversing','opening')),
  source_type text not null default 'manual',
  source_id text,
  idempotency_key text,
  reverses_id uuid references journal_entries(id),
  status text not null default 'draft' check (status in ('draft','posted')),
  posted_at timestamptz,
  posted_by uuid references app_users(id),
  unique (entity_id, idempotency_key),        -- duplicate posting prevention
  unique (reverses_id),                       -- an entry can be reversed at most once
  unique (id, entity_id)
);
create index journal_entries_entity_date on journal_entries (entity_id, entry_date);

create table journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  entity_id uuid not null,
  account_id uuid not null,
  debit_cents bigint not null default 0 check (debit_cents >= 0),
  credit_cents bigint not null default 0 check (credit_cents >= 0),
  memo text,
  project_id uuid,
  cost_code_id uuid,
  counterparty_entity_id uuid references entities(id),
  check ((debit_cents = 0) <> (credit_cents = 0)),                           -- exactly one side
  foreign key (entry_id, entity_id) references journal_entries (id, entity_id),
  foreign key (account_id, entity_id) references accounts (id, entity_id)    -- no cross-entity account use
);
create index journal_lines_account on journal_lines (account_id);
create index journal_lines_project on journal_lines (project_id, cost_code_id) where project_id is not null;
create index journal_lines_entry on journal_lines (entry_id);

-- Posting gate: an entry may move draft -> posted only if it balances, has 2+ lines, and its period is open.
create function enforce_posting() returns trigger language plpgsql as $$
declare d bigint; c bigint; n int; closed date;
begin
  if old.status = 'posted' then
    raise exception 'Posted journal entries are immutable; post a reversing entry instead (entry %)', old.id;
  end if;
  if new.status = 'posted' then
    select coalesce(sum(debit_cents),0), coalesce(sum(credit_cents),0), count(*) into d, c, n from journal_lines where entry_id = new.id;
    if n < 2 then raise exception 'Entry % needs at least two lines', new.id; end if;
    if d <> c then raise exception 'Entry % does not balance: debits % vs credits %', new.id, d, c; end if;
    select closed_through into closed from entities where id = new.entity_id;
    if closed is not null and new.entry_date <= closed then raise exception 'Period is closed through % for this entity', closed; end if;
    new.posted_at := now();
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

-- Lines are frozen once their entry is posted.
create function freeze_posted_lines() returns trigger language plpgsql as $$
declare st text;
begin
  select status into st from journal_entries where id = coalesce(new.entry_id, old.entry_id);
  if st = 'posted' then raise exception 'Lines of a posted journal entry cannot be inserted, changed or deleted'; end if;
  return coalesce(new, old);
end $$;
create trigger journal_lines_freeze before insert or update or delete on journal_lines for each row execute function freeze_posted_lines();

-- Sub-ledgers (abbreviated to the columns the engine uses today).
create table vendors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  name text not null,
  w9_on_file boolean not null default false,
  coi_expires date,
  bank_verified boolean not null default false,
  bank_verified_by uuid references app_users(id),
  unique (org_id, name)
);
create table bills (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id),
  vendor_id uuid not null references vendors(id),
  invoice_number text not null,
  invoice_number_norm text generated always as (ltrim(regexp_replace(upper(invoice_number), '[^A-Z0-9]', '', 'g'), '0')) stored,
  invoice_date date not null,
  due_date date not null,
  total_cents bigint not null check (total_cents > 0),
  retainage_cents bigint not null default 0 check (retainage_cents >= 0),
  paid_cents bigint not null default 0 check (paid_cents >= 0),
  status text not null check (status in ('received','processing','needs_review','awaiting_approval','approved','scheduled','paid','disputed','rejected')),
  created_by uuid not null references app_users(id),
  journal_entry_id uuid references journal_entries(id),
  check (paid_cents + retainage_cents <= total_cents)                         -- no overpayment
);
-- Duplicate invoice prevention at the database level (rejected bills free the number).
create unique index bills_no_duplicates on bills (vendor_id, invoice_number_norm) where status <> 'rejected';

create table bill_approvals (
  bill_id uuid not null references bills(id),
  role text not null,
  user_id uuid not null references app_users(id),
  approved_at timestamptz not null default now(),
  primary key (bill_id, role),
  unique (bill_id, user_id)                                                   -- one person cannot satisfy two roles
);
create function forbid_self_approval() returns trigger language plpgsql as $$
begin
  if (select created_by from bills where id = new.bill_id) = new.user_id then
    raise exception 'Separation of duties: the person who entered a bill cannot approve it';
  end if;
  return new;
end $$;
create trigger bill_approvals_sod before insert on bill_approvals for each row execute function forbid_self_approval();

create table bank_accounts (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references entities(id),
  gl_account_id uuid not null,
  name text not null,
  restricted boolean not null default false,
  foreign key (gl_account_id, entity_id) references accounts (id, entity_id)
);
create table bank_transactions (
  id uuid primary key default gen_random_uuid(),
  bank_account_id uuid not null references bank_accounts(id),
  txn_date date not null,
  amount_cents bigint not null check (amount_cents <> 0),
  description text not null,
  source text not null check (source in ('feed','csv','manual','simulated_feed')),
  external_id text,
  matched_line_id uuid unique references journal_lines(id),                   -- a ledger line reconciles to one bank item
  unique (bank_account_id, external_id)
);

-- Append-only, hash-chained audit log.
create table audit_log (
  seq bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid,
  action text not null,
  entity_id uuid,
  ref text,
  detail text not null,
  prev_hash text not null,
  hash text not null
);
create function audit_append_only() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_no_change before update or delete on audit_log for each row execute function audit_append_only();

-- Reporting views: statements are always derived from posted lines.
create view trial_balance as
  select je.entity_id, a.number, a.name, a.type,
         sum(l.debit_cents) as debit_cents, sum(l.credit_cents) as credit_cents
  from journal_lines l
  join journal_entries je on je.id = l.entry_id and je.status = 'posted'
  join accounts a on a.id = l.account_id
  group by je.entity_id, a.number, a.name, a.type;
