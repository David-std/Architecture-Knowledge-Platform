import type { Postgres } from "@akp/postgres";
import {
  LocalSemanticEmbeddingAdapter,
  SOURCE_E5_PROFILE_SHA256,
} from "@akp/retrieval";

/** Reuse the retrieval package's pinned E5 adapter without adding another
 * direct dependency to the Worker or another model implementation. */
export function createSourceProjectionE5Adapter(
  localFilesOnly: boolean,
): LocalSemanticEmbeddingAdapter {
  return new LocalSemanticEmbeddingAdapter({
    localFilesOnly,
    maxBatchSize: 16,
  });
}

interface SourceUnitRow {
  unit_key: string;
  body: string;
  body_sha256: string;
  markdown_sha256: string;
}

/** Operational SOURCE E5 index, using the existing local E5 embedding port.
 *
 * The state is NOT ready until every immutable SOURCE unit is covered by
 * a model-compatible, L2-normalized embedding. Partial runs never surface
 * vector candidates. This is a projection, not a second knowledge engine.
 */
export async function indexSourceProjectionE5(
  db: Postgres,
  sourceArtifactId: string,
  adapter: LocalSemanticEmbeddingAdapter,
): Promise<{ units: number; reused: boolean }> {
  const selected = await db.pool.query<SourceUnitRow>(
    `select u.unit_key,u.body,u.body_sha256,u.markdown_sha256
       from source_projection_units u
       join source_artifacts a on a.id=u.source_artifact_id
       join sources s on s.id=a.source_id and s.id=u.source_id
      where a.id=$1 and a.kind='document-artifact'
        and a.source_hash=s.sha256 and u.source_sha256=s.sha256
        and a.source_markdown_hash=u.markdown_sha256
        and s.status='ACTIVE'
        and a.id=(select current.id from source_artifacts current
                   where current.source_id=s.id and current.kind='document-artifact'
                   order by current.created_at desc,current.id desc limit 1)
      order by u.structural_order,u.unit_key`,
    [sourceArtifactId],
  );
  const units = selected.rows;
  if (!units.length || units.length > 20000)
    throw new Error("SOURCE_E5_CURRENT_UNITS_REQUIRED");
  const markdownSha256 = units[0]!.markdown_sha256;
  if (units.some((unit) => unit.markdown_sha256 !== markdownSha256))
    throw new Error("SOURCE_E5_MIXED_MARKDOWN_REVISIONS");
  const previous = await db.pool.query<{
    ready: boolean;
    expected_units: number;
    stored_units: string;
  }>(
    `select st.ready,st.expected_units,
            (select count(*)::text from source_projection_embeddings e
              join source_projection_units u on u.source_artifact_id=e.source_artifact_id
                and u.unit_key=e.unit_key and u.body_sha256=e.body_sha256
              where e.source_artifact_id=st.source_artifact_id
                and e.profile_sha256=st.profile_sha256) stored_units
       from source_projection_embedding_state st
      where st.source_artifact_id=$1 and st.markdown_sha256=$2
        and st.profile_sha256=$3`,
    [sourceArtifactId, markdownSha256, SOURCE_E5_PROFILE_SHA256],
  );
  const cached = previous.rows[0];
  if (
    cached?.ready &&
    cached.expected_units === units.length &&
    Number(cached.stored_units) === units.length
  )
    return { units: units.length, reused: true };

  await db.pool.query(
    `insert into source_projection_embedding_state(
       source_artifact_id,markdown_sha256,profile_sha256,expected_units,ready)
       values($1,$2,$3,$4,false)
       on conflict(source_artifact_id) do update set
         markdown_sha256=excluded.markdown_sha256,
         profile_sha256=excluded.profile_sha256,
         expected_units=excluded.expected_units,
         ready=false,updated_at=now()`,
    [sourceArtifactId, markdownSha256, SOURCE_E5_PROFILE_SHA256, units.length],
  );
  await db.pool.query(
    "delete from source_projection_embeddings where source_artifact_id=$1",
    [sourceArtifactId],
  );
  // A batch takes as long as its longest text, so those of a size go together.
  const bySize = [...units].sort(
    (left, right) => left.body.length - right.body.length,
  );
  for (let offset = 0; offset < bySize.length; offset += 16) {
    const batch = bySize.slice(offset, offset + 16);
    const vectors = await adapter.embedPassages(batch.map((unit) => unit.body));
    if (vectors.length !== batch.length)
      throw new Error("SOURCE_E5_EMBEDDING_COUNT_MISMATCH");
    await db.pool.query(
      `insert into source_projection_embeddings(
         source_artifact_id,unit_key,body_sha256,profile_sha256,embedding)
         select $1, e.unit_key,e.body_sha256,$2,e.embedding::vector(384)
           from jsonb_to_recordset($3::jsonb)
             as e(unit_key text,body_sha256 text,embedding text)
         on conflict(source_artifact_id,unit_key) do update set
           body_sha256=excluded.body_sha256,
           profile_sha256=excluded.profile_sha256,
           embedding=excluded.embedding`,
      [
        sourceArtifactId,
        SOURCE_E5_PROFILE_SHA256,
        JSON.stringify(
          batch.map((unit, i) => ({
            unit_key: unit.unit_key,
            body_sha256: unit.body_sha256,
            embedding: JSON.stringify(vectors[i]),
          })),
        ),
      ],
    );
  }
  const activation = await db.pool.query(
    `update source_projection_embedding_state st set ready=true,updated_at=now()
      where st.source_artifact_id=$1 and st.markdown_sha256=$2
        and st.profile_sha256=$3
        and st.expected_units=$4
        and (select count(*) from source_projection_units u
               join source_artifacts a on a.id=u.source_artifact_id
               join sources s on s.id=u.source_id
              where u.source_artifact_id=st.source_artifact_id
                and u.markdown_sha256=st.markdown_sha256
                and a.source_markdown_hash=st.markdown_sha256
                and a.source_hash=s.sha256 and s.status='ACTIVE'
                and u.source_sha256=s.sha256)=$4
        and (select count(*) from source_projection_embeddings e
               join source_projection_units u on u.source_artifact_id=e.source_artifact_id
                  and u.unit_key=e.unit_key and u.body_sha256=e.body_sha256
              where e.source_artifact_id=st.source_artifact_id
                and e.profile_sha256=st.profile_sha256)=$4
       returning st.source_artifact_id`,
    [sourceArtifactId, markdownSha256, SOURCE_E5_PROFILE_SHA256, units.length],
  );
  if (activation.rowCount !== 1)
    throw new Error("SOURCE_E5_ACTIVATION_INCOMPLETE_OR_STALE");
  return { units: units.length, reused: false };
}
