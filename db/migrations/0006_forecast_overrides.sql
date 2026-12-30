-- Forecast overrides: a person's cost-to-complete estimate for one cost code, kept beside the calculated figure.
alter table budget_lines
  add column forecast_to_complete bigint check (forecast_to_complete >= 0),
  add column forecast_reason text,
  add column forecast_by text,
  add column forecast_at timestamptz,
  add constraint budget_lines_forecast_by_fk foreign key (org_id, forecast_by) references app_users (org_id, id),
  -- all four are set together or not at all; an override always carries a reason and a name
  add constraint budget_lines_forecast_complete check (
    (forecast_to_complete is null and forecast_reason is null and forecast_by is null and forecast_at is null)
    or (forecast_to_complete is not null and forecast_reason is not null and length(trim(forecast_reason)) > 0 and forecast_by is not null and forecast_at is not null));
