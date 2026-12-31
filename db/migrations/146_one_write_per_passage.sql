-- Every publication copies the passages of its base to the new revision, and
-- each copy computed and indexed these two columns, which no search reads
-- since the lexical ones (023). Only a load script asked for one of them.
drop index if exists knowledge_units_search_idx;
alter table knowledge_units drop column if exists search_vector;
drop index if exists knowledge_documents_search_idx;
alter table knowledge_documents drop column if exists search_vector;
