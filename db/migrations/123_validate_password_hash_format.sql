-- 113 added users_password_hash_format as NOT VALID so that existing rows
-- were not checked. Only local sign-in writes users.password_hash, always in
-- the scrypt format, and an unvalidated constraint leaves the runtime check
-- for validated constraints failing. Validate it now; a value in another
-- format could never be verified by sign-in, so the migration stops and names
-- the affected accounts rather than changing them.
do $$
declare
  nonconforming text;
begin
  select string_agg(email, ', ' order by email)
    into nonconforming
    from users
   where password_hash is not null
     and password_hash !~ '^scrypt\$ln=[0-9]+,r=[0-9]+,p=[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$';
  if nonconforming is not null then
    raise exception
      'users.password_hash holds a value in an unsupported format for: %. Clear it (the account then signs in after "akp-operator user set-password") and migrate again.',
      nonconforming;
  end if;
end
$$;

alter table users validate constraint users_password_hash_format;
