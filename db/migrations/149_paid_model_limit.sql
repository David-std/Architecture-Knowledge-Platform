-- How many calls to paid models a space allows itself in a month, and how many
-- it has made. AKP does not know what a service charges, so it counts calls.
alter table spaces
  add column paid_model_calls_limit integer
    check (paid_model_calls_limit between 0 and 10000000);

create table paid_model_calls (
  space_id uuid not null references spaces(id) on delete cascade,
  -- The first day of the month, in UTC.
  month date not null,
  calls integer not null default 0 check (calls >= 0),
  primary key (space_id, month)
);
