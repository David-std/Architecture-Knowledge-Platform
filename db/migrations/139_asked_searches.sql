-- Searches go in the same history as questions: assistants search far more
-- than they ask, and what one found serves the person and the others.
alter table asked_questions
  add column kind text not null default 'ANSWER'
    check (kind in ('ANSWER','SEARCH'));
create index asked_questions_same_search_idx
  on asked_questions(principal_id,vault_id,md5(question))
  where kind='SEARCH';
