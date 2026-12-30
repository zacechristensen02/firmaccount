-- Sub-ledgers and master data. Column names are the snake_case of the fields in src/domain/types.ts.
-- Entity-scoped rows carry entity_id with a composite foreign key so they cannot point at another entity's records.

create table vendors (
  org_id uuid not null references organizations(id), id text not null, ord bigint generated always as identity,
  name text not null, category text not null default '', w9_on_file boolean not null default false, coi_expires date,
  bank_verified boolean not null default false, is1099 boolean not null default false, default_account_number text,
  primary key (org_id, id), unique (org_id, name)
);
create table properties (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  name text not null, type text not null, sf int not null default 0,
  est_market_value bigint not null check (est_market_value >= 0),   -- management estimate; never posted to the ledger
  valuation_note text not null default '',
  primary key (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id)
);
create table customers (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  name text not null, type text not null check (type in ('tenant','customer')), property_id text,
  monthly_rent bigint check (monthly_rent >= 0), lease_end date,
  primary key (org_id, id), unique (org_id, id, entity_id), unique (org_id, entity_id, name),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, property_id) references properties (org_id, id)
);
create table loans (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  lender text not null, kind text not null check (kind in ('construction','permanent')), commitment bigint not null check (commitment >= 0),
  rate_bps int not null, floating boolean not null, maturity date not null, monthly_debt_service bigint not null default 0,
  account_number text not null, collateral text not null default '',
  primary key (org_id, id), foreign key (org_id, entity_id) references entities (org_id, id)
);
create table cost_codes (
  org_id uuid not null references organizations(id), id text not null, ord bigint generated always as identity,
  code text not null, name text not null, category text not null check (category in ('land','soft','hard','financing','contingency')),
  primary key (org_id, id), unique (org_id, code)
);
create table projects (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  name text not null, location text not null default '', property_type text not null default '', acres numeric not null default 0, sf int not null default 0,
  manager_user_id text not null, start_date date not null, target_completion date not null, lender text, loan_id text,
  status text not null check (status in ('planning','active','complete')),
  primary key (org_id, id), unique (org_id, id, entity_id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, manager_user_id) references app_users (org_id, id),
  foreign key (org_id, loan_id) references loans (org_id, id)
);
create table budget_lines (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, cost_code_id text not null,
  original bigint not null check (original >= 0),
  primary key (org_id, id), unique (org_id, project_id, cost_code_id),
  foreign key (org_id, project_id) references projects (org_id, id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id)
);
create table budget_revisions (          -- append-only: a revision is corrected by another revision
  org_id uuid not null, id text not null, budget_line_id text not null, position int not null,
  amount bigint not null check (amount <> 0), date date not null, memo text not null, approved_by text not null,
  primary key (org_id, id),
  foreign key (org_id, budget_line_id) references budget_lines (org_id, id),
  foreign key (org_id, approved_by) references app_users (org_id, id)
);
create table contracts (
  org_id uuid not null, id text not null, ord bigint generated always as identity, project_id text not null, entity_id text not null, vendor_id text not null,
  number text not null, title text not null default '', type text not null check (type in ('gc','subcontract','consultant','po')),
  retainage_bps int not null default 0 check (retainage_bps between 0 and 2000), status text not null check (status in ('draft','executed','closed')), date date not null,
  primary key (org_id, id), unique (org_id, project_id, number),
  foreign key (org_id, project_id, entity_id) references projects (org_id, id, entity_id),   -- contract entity = project entity
  foreign key (org_id, vendor_id) references vendors (org_id, id)
);
create table contract_lines (
  org_id uuid not null, contract_id text not null, position int not null, cost_code_id text not null, amount bigint not null check (amount > 0),
  primary key (org_id, contract_id, position),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id)
);
create table change_orders (
  org_id uuid not null, id text not null, ord bigint generated always as identity, contract_id text not null, number text not null, cost_code_id text not null,
  amount bigint not null check (amount <> 0), description text not null default '', status text not null check (status in ('pending','approved','rejected')),
  date date not null, decided_by text,
  primary key (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id),
  check ((status = 'pending') = (decided_by is null))
);

create table bills (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, vendor_id text not null,
  invoice_number text not null check (length(trim(invoice_number)) > 0), invoice_date date not null, due_date date not null, description text not null default '',
  total bigint not null check (total > 0), retainage_bps int not null default 0 check (retainage_bps between 0 and 2000),
  retainage_held bigint not null default 0 check (retainage_held >= 0), paid bigint not null default 0 check (paid >= 0),
  status text not null check (status in ('received','processing','needs_review','awaiting_approval','approved','scheduled','paid','disputed','rejected')),
  created_by text not null, created_at timestamptz not null, required_roles jsonb not null default '[]', je_id text,
  scheduled_for date, flags jsonb not null default '[]', note text, source_text text,
  primary key (org_id, id), unique (org_id, id, entity_id),
  foreign key (org_id, entity_id) references entities (org_id, id),
  foreign key (org_id, vendor_id) references vendors (org_id, id),
  foreign key (org_id, created_by) references app_users (org_id, id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  check (paid + retainage_held <= total),                                                      -- no overpayment
  check (paid = 0 or je_id is not null)                                                        -- nothing is paid before it is a posted liability
);
-- Duplicate invoice prevention at the database level (a rejected bill frees its number).
create unique index bills_no_duplicates on bills (org_id, vendor_id, (ltrim(regexp_replace(upper(invoice_number), '[^A-Z0-9]', '', 'g'), '0'))) where status <> 'rejected';
create table bill_lines (
  org_id uuid not null, id text not null, bill_id text not null, position int not null, account_number text not null,
  amount bigint not null check (amount > 0), description text not null default '', project_id text, cost_code_id text, contract_id text,
  primary key (org_id, id),
  foreign key (org_id, bill_id) references bills (org_id, id),
  foreign key (org_id, project_id) references projects (org_id, id),
  foreign key (org_id, cost_code_id) references cost_codes (org_id, id),
  foreign key (org_id, contract_id) references contracts (org_id, id),
  check (project_id is null or cost_code_id is not null)
);
create table bill_approvals (
  org_id uuid not null, bill_id text not null, position int not null, role text not null, user_id text not null, at timestamptz not null,
  primary key (org_id, bill_id, role),
  unique (org_id, bill_id, user_id),                                                           -- one person cannot satisfy two roles
  foreign key (org_id, bill_id) references bills (org_id, id),
  foreign key (org_id, user_id) references app_users (org_id, id)
);
create function forbid_self_approval() returns trigger language plpgsql as $$
begin
  if (select created_by from bills where org_id = new.org_id and id = new.bill_id) = new.user_id then
    raise exception 'Separation of duties: the person who entered a bill cannot approve it';
  end if;
  return new;
end $$;
create trigger bill_approvals_sod before insert on bill_approvals for each row execute function forbid_self_approval();

create table bank_accounts (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null,
  name text not null, institution text not null default '', last4 text not null default '' check (length(last4) <= 4),   -- never a full account number
  account_id text not null, restricted boolean not null default false,
  primary key (org_id, id), unique (org_id, id, entity_id), unique (org_id, account_id),
  foreign key (org_id, account_id, entity_id) references accounts (org_id, id, entity_id)
);
create table payments (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, bill_id text not null,
  date date not null, amount bigint not null check (amount > 0), method text not null check (method in ('ach','check','wire')), reference text not null default '',
  bank_account_id text not null, je_id text not null, created_by text not null, simulated boolean not null default true,
  primary key (org_id, id),
  foreign key (org_id, bill_id, entity_id) references bills (org_id, id, entity_id),            -- a bill is paid by its own entity…
  foreign key (org_id, bank_account_id, entity_id) references bank_accounts (org_id, id, entity_id),  -- …from its own bank account
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  foreign key (org_id, created_by) references app_users (org_id, id)
);

create table ar_invoices (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, customer_id text not null,
  number text not null, date date not null, due_date date not null, description text not null default '',
  total bigint not null check (total > 0), received bigint not null default 0 check (received >= 0), status text not null check (status in ('open','paid','disputed')),
  je_id text not null, created_by text not null,
  primary key (org_id, id), unique (org_id, number),
  foreign key (org_id, customer_id, entity_id) references customers (org_id, id, entity_id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  check (received <= total)
);
create table ar_invoice_lines (
  org_id uuid not null, invoice_id text not null, position int not null, account_number text not null, amount bigint not null check (amount > 0), description text not null default '',
  primary key (org_id, invoice_id, position), foreign key (org_id, invoice_id) references ar_invoices (org_id, id)
);
create table receipts (
  org_id uuid not null, id text not null, ord bigint generated always as identity, entity_id text not null, customer_id text not null,
  date date not null, amount bigint not null check (amount > 0), bank_account_id text not null, reference text not null default '',
  unapplied bigint not null default 0 check (unapplied >= 0), je_id text not null,
  primary key (org_id, id),
  foreign key (org_id, customer_id, entity_id) references customers (org_id, id, entity_id),
  foreign key (org_id, bank_account_id, entity_id) references bank_accounts (org_id, id, entity_id),
  foreign key (org_id, je_id, entity_id) references journal_entries (org_id, id, entity_id),
  check (unapplied <= amount)
);
create table receipt_applications (
  org_id uuid not null, receipt_id text not null, position int not null, invoice_id text not null, amount bigint not null check (amount > 0),
  primary key (org_id, receipt_id, position),
  foreign key (org_id, receipt_id) references receipts (org_id, id),
  foreign key (org_id, invoice_id) references ar_invoices (org_id, id)
);

create table bank_transactions (
  org_id uuid not null, id text not null, ord bigint generated always as identity, bank_account_id text not null,
  date date not null, amount bigint not null check (amount <> 0), description text not null,
  source text not null check (source in ('feed','csv','manual','simulated_feed')), simulated_from_line_id text,
  matched_line_id text, matched_by text, matched_at timestamptz,
  primary key (org_id, id),
  unique (org_id, matched_line_id),                                                            -- a ledger line reconciles to one bank item
  unique (org_id, bank_account_id, date, amount, description),                                 -- import-level duplicate prevention
  foreign key (org_id, bank_account_id) references bank_accounts (org_id, id),
  foreign key (org_id, matched_line_id) references journal_lines (org_id, id),
  foreign key (org_id, matched_by) references app_users (org_id, id)
);

create table approval_tiers (
  org_id uuid not null references organizations(id), position int not null,
  up_to bigint check (up_to > 0),                                                              -- null = no upper limit (last tier)
  roles jsonb not null, label text not null default '',
  primary key (org_id, position)
);
create table ai_recommendations (
  org_id uuid not null references organizations(id), id text not null, ord bigint generated always as identity,
  at timestamptz not null, agent text not null, subject text not null, recommendation text not null,
  confidence numeric not null check (confidence between 0 and 1), outcome text not null check (outcome in ('pending','accepted','modified','rejected','info')),
  primary key (org_id, id)
);
