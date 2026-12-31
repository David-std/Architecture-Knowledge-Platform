-- A page of the source, when what goes with a task is one page of a long
-- document and not a picture added on its own.
alter table model_tasks
  add column image_page integer check (image_page > 0);
