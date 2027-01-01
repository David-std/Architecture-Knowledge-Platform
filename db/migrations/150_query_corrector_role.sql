-- The words of a search that neither the documents nor a dictionary explain
-- can be asked to a model, where a space chooses one.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER','SOURCE_SCREENING','DOCUMENT_CLASSIFIER',
                  'RELATION_EXTRACTOR','EVIDENCE_READER','COMMUNITY_SUMMARY',
                  'QUERY_TRANSLATOR','IMAGE_READER','QUERY_CORRECTOR'));
