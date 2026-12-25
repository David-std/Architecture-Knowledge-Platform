-- Every base publishes into the same managed Git repository. Until now two
-- bases that wrote the same path wrote the same file. Each base now has its
-- own folder in the repository; '' is the repository root, kept by bases that
-- already hold knowledge there, whose files do not move.
alter table vaults add column managed_root text not null default '';

alter table vaults add constraint vaults_managed_root_own_folder
  check (managed_root = '' or managed_root = 'bases/' || id::text);

-- A base that never drafted, published or ingested anything can move now.
update vaults v
   set managed_root = 'bases/' || v.id::text
 where not exists (select 1 from reviews r where r.vault_id = v.id)
   and not exists (select 1 from ingest_jobs j where j.vault_id = v.id)
   and not exists (
     select 1 from knowledge_documents d
      where d.vault_id = v.id and d.path like 'managed/%'
   );

comment on column vaults.managed_root is
  'Folder of this base in the managed repository; the empty string is the repository root (bases from before migration 125).';
