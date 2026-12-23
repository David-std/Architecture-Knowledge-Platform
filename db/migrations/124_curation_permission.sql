-- Curation becomes a permission of its own. Curators held exactly what a
-- contributor holds; those grants gain it. A grant someone narrowed or
-- widened by hand is left as it is. Reviewers, architects and administrators
-- need no change: deciding reviews implies it.
update vault_memberships
   set permissions = permissions || '["knowledge:curate"]'::jsonb
 where role = 'CURATOR'
   and permissions @> '["knowledge:read","source:read","source:write","knowledge:propose"]'::jsonb
   and permissions <@ '["knowledge:read","source:read","source:write","knowledge:propose"]'::jsonb;
