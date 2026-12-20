-- A space may choose the model of its Evidence Reader: a loopback Ollama or a
-- hosted chat-completions endpoint the deployment allows (OPENAI_COMPATIBLE).
alter table space_model_roles drop constraint if exists space_model_roles_role_check;
alter table space_model_roles
  add constraint space_model_roles_role_check
  check (role in ('ANSWER_WRITER', 'SOURCE_SCREENING', 'DOCUMENT_CLASSIFIER', 'RELATION_EXTRACTOR', 'EVIDENCE_READER'));
alter table space_model_roles drop constraint if exists space_model_roles_provider_kind_check;
alter table space_model_roles
  add constraint space_model_roles_provider_kind_check
  check (provider_kind in ('OLLAMA_LOCAL', 'ANTHROPIC', 'OPENAI_COMPATIBLE'));
-- Only the Evidence Reader runs a hosted chat-completions endpoint.
alter table space_model_roles drop constraint if exists space_model_roles_openai_compatible_role_check;
alter table space_model_roles
  add constraint space_model_roles_openai_compatible_role_check
  check (provider_kind <> 'OPENAI_COMPATIBLE' or role = 'EVIDENCE_READER');
