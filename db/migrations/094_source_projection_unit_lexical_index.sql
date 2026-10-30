-- Noncanonical SOURCE units can be searched under existing source:read scope.
-- GIN only accelerates candidate selection; it never promotes reviewed trust.
create index if not exists source_projection_unit_body_lexical_idx
  on source_projection_units using gin (to_tsvector('simple', body));
