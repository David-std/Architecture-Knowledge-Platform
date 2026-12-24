-- A space may choose the model that says a question in the other languages of
-- its documents, and paste the key of a model service in the console.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER','SOURCE_SCREENING','DOCUMENT_CLASSIFIER',
                  'RELATION_EXTRACTOR','EVIDENCE_READER','COMMUNITY_SUMMARY',
                  'QUERY_TRANSLATOR'));
alter table provider_credentials
  drop constraint if exists provider_credentials_provider_check;
alter table provider_credentials
  add constraint provider_credentials_provider_check
  check (provider in ('jira','linear','github','anthropic'));
