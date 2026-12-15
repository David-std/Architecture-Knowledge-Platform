-- A space may assign a model that proposes entity relations into the review
-- draft of each ingested source. Without an assignment the stage is off.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER', 'SOURCE_SCREENING', 'DOCUMENT_CLASSIFIER', 'RELATION_EXTRACTOR'));
