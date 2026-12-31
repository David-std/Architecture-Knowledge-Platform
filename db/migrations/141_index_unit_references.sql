-- Every publication removes the passages of the revision before it, and for
-- each one PostgreSQL looks for what still points at it. Without these
-- indexes it read the whole table each time: with ten thousand entities, a
-- base of a hundred thousand passages spent about two minutes on it.
create index knowledge_entities_definition_unit_idx
  on knowledge_entities(definition_unit_id)
  where definition_unit_id is not null;
create index reviewed_source_propositions_unit_idx
  on reviewed_source_propositions(unit_id)
  where unit_id is not null;
