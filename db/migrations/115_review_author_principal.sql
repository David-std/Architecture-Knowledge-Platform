-- A proposal records the principal that wrote it next to the person who owns
-- that principal: an agent's proposal names the agent and its owning member.
-- Earlier reviews were written by people, so their author is the author's
-- person principal.
alter table reviews
  add column author_principal_id uuid references principals(id) on delete set null;

update reviews review
   set author_principal_id=principal.id
  from principals principal
 where principal.kind='HUMAN'
   and principal.user_id=review.author_id
   and review.author_principal_id is null;

create index reviews_author_principal_idx
  on reviews(author_principal_id,created_at desc)
  where author_principal_id is not null;
