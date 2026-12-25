-- Any role may use a hosted service that speaks chat completions, not only
-- the Evidence Reader, with a key kept here like the other ones.
alter table space_model_roles
  drop constraint if exists space_model_roles_openai_compatible_role_check;
alter table source_screenings
  drop constraint if exists source_screenings_provider_kind_check;
alter table source_screenings
  add constraint source_screenings_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL','ANTHROPIC','OPENAI_COMPATIBLE','ASSISTANT'));
alter table source_classifications
  drop constraint if exists source_classifications_provider_kind_check;
alter table source_classifications
  add constraint source_classifications_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL','ANTHROPIC','OPENAI_COMPATIBLE','ASSISTANT'));
alter table provider_credentials
  drop constraint if exists provider_credentials_provider_check;
alter table provider_credentials
  add constraint provider_credentials_provider_check
  check (provider in ('jira','linear','github','anthropic','model-service'));
