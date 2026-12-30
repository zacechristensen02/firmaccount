-- Commitment and budget control (steps 4-5): buyout marks on budget lines and schedule-of-values overrides on bills.
-- No new tables. The line-by-line limit itself is enforced by the command engine, which is the only writer.

-- A cost code is "fully bought out" when a person says so; who and when are kept with the mark.
alter table budget_lines add column buyout_complete boolean, add column buyout_by text, add column buyout_at timestamptz,
  add constraint budget_lines_buyout_by_fk foreign key (org_id, buyout_by) references app_users (org_id, id),
  add constraint budget_lines_buyout_complete check (
    (buyout_complete is null and buyout_by is null and buyout_at is null) or (buyout_complete is true and buyout_by is not null and buyout_at is not null));

-- A controller's override of the schedule-of-values limit stays on the bill: reason, who and when, together or not at all.
alter table bills add column sov_override_reason text, add column sov_override_by text, add column sov_override_at timestamptz,
  add constraint bills_sov_override_by_fk foreign key (org_id, sov_override_by) references app_users (org_id, id),
  add constraint bills_sov_override_complete check (
    (sov_override_reason is null and sov_override_by is null and sov_override_at is null)
    or (sov_override_reason is not null and length(trim(sov_override_reason)) > 0 and sov_override_by is not null and sov_override_at is not null));
-- Once recorded, an override is part of the bill's history.
create function freeze_sov_override() returns trigger language plpgsql as $$
begin
  if old.sov_override_reason is not null and (new.sov_override_reason, new.sov_override_by, new.sov_override_at) is distinct from (old.sov_override_reason, old.sov_override_by, old.sov_override_at) then
    raise exception 'The schedule-of-values override on bill % cannot be changed or removed', old.id;
  end if;
  return new;
end $$;
create trigger bills_sov_override_freeze before update on bills for each row execute function freeze_sov_override();
