-- Whoever looks at the pictures: text recognition reads the labels of a
-- diagram, not what its arrows join.
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER','SOURCE_SCREENING','DOCUMENT_CLASSIFIER',
                  'RELATION_EXTRACTOR','EVIDENCE_READER','COMMUNITY_SUMMARY',
                  'QUERY_TRANSLATOR','IMAGE_READER'));
-- The source whose picture goes with the task.
alter table model_tasks
  add column image_source_id uuid references sources(id) on delete cascade;
