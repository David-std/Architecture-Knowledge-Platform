-- An opt-in semantic projection of the SAME immutable SOURCE units.
-- Distinct from reviewed knowledge embeddings; incapable of granting trust.
CREATE TABLE source_projection_embedding_state (
  source_artifact_id uuid PRIMARY KEY REFERENCES source_artifacts(id) ON DELETE CASCADE,
  markdown_sha256 text NOT NULL CHECK (markdown_sha256 ~ '^[a-f0-9]{64}$'),
  profile_sha256 text NOT NULL CHECK (profile_sha256 ~ '^[a-f0-9]{64}$'),
  expected_units integer NOT NULL CHECK (expected_units > 0 AND expected_units <= 20000),
  ready boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE source_projection_embeddings (
  source_artifact_id uuid NOT NULL,
  unit_key text NOT NULL,
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  profile_sha256 text NOT NULL CHECK (profile_sha256 ~ '^[a-f0-9]{64}$'),
  embedding vector(384) NOT NULL,
  PRIMARY KEY (source_artifact_id, unit_key),
  FOREIGN KEY (source_artifact_id, unit_key)
    REFERENCES source_projection_units(source_artifact_id, unit_key)
    ON DELETE CASCADE,
  CONSTRAINT source_embedding_unit_l2 CHECK (abs(vector_norm(embedding) - 1.0) < 0.0001)
);
CREATE INDEX source_projection_embedding_profile_idx
  ON source_projection_embeddings (profile_sha256, source_artifact_id);
COMMENT ON TABLE source_projection_embedding_state IS
  'An explicitly enabled E5 projection of original machine-extracted SOURCE units; ready only after complete model-consistent indexing.';
