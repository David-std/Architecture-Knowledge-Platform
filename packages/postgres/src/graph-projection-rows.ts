import type { PostgresQueryable } from "./transactions.js";

/** Rows written per statement: a repository has tens of thousands. */
export const GRAPH_ROWS_AT_ONCE = 500;

export interface GraphNodeRow {
  graph_domain: string;
  scope_id: string;
  kind: string;
  canonical_key: string;
  revision: string;
  vault_id: string | null;
  authorization_path: string | null;
  payload: unknown;
  payload_hash: string;
}

/**
 * Adds nodes to a projection and gives the id of each, in order. An id is
 * missing when a different node was already kept under the same identity.
 */
export async function persistGraphNodes(
  client: PostgresQueryable,
  spaceId: string,
  projectionId: string,
  rows: readonly GraphNodeRow[],
): Promise<Array<string | undefined>> {
  const input = `jsonb_to_recordset($2::jsonb) as r(
    position int,graph_domain text,scope_id text,kind text,canonical_key text,
    revision text,vault_id uuid,authorization_path text,payload jsonb,
    payload_hash text)`;
  const json = JSON.stringify(
    rows.map((row, position) => ({ ...row, position })),
  );
  await client.query(
    `insert into federated_graph_nodes(
       space_id,vault_id,graph_domain,scope_id,kind,canonical_key,
       revision,authorization_path,payload,payload_hash)
     select $1,vault_id,graph_domain,scope_id,kind,canonical_key,revision,
            authorization_path,payload,payload_hash
       from ${input} order by position
     on conflict(space_id,graph_domain,scope_id,kind,canonical_key,revision)
       do nothing`,
    [spaceId, json],
  );
  const kept = await client.query<{ position: number; id: string }>(
    `select r.position,n.id
       from ${input}
       join federated_graph_nodes n
         on n.space_id=$1 and n.graph_domain=r.graph_domain
        and n.scope_id=r.scope_id and n.kind=r.kind
        and n.canonical_key=r.canonical_key and n.revision=r.revision
      where n.payload_hash=r.payload_hash
        and n.vault_id is not distinct from r.vault_id
        and n.authorization_path is not distinct from r.authorization_path`,
    [spaceId, json],
  );
  await client.query(
    `insert into federated_graph_projection_nodes(projection_revision_id,node_id)
     select $1,unnest($2::uuid[]) on conflict do nothing`,
    [projectionId, kept.rows.map(({ id }) => id)],
  );
  const ids = new Map(kept.rows.map(({ position, id }) => [position, id]));
  return rows.map((_, position) => ids.get(position));
}

export interface GraphEdgeRow {
  from_node_id: string;
  to_node_id: string;
  relation_type: string;
  authorization_path: string | null;
  lifecycle: string;
  derivation: string;
  source_ids: readonly string[];
  evidence_ids: readonly string[];
  locator_refs: readonly string[];
  provenance_revision: string;
  support_set_id: string | null;
  confidence: number | null;
  valid_from: string | null;
  valid_to: string | null;
  recorded_at: string;
  provenance_hash: string;
}

/**
 * Adds edges and the assertions they rest on to a projection. Gives the
 * positions whose assertion or edge was already kept with something else.
 */
export async function persistGraphEdges(
  client: PostgresQueryable,
  spaceId: string,
  domain: string,
  projectionId: string,
  rows: readonly GraphEdgeRow[],
): Promise<{ assertions: number[]; edges: number[] }> {
  const input = `jsonb_to_recordset($3::jsonb) as r(
    position int,from_node_id uuid,to_node_id uuid,relation_type text,
    authorization_path text,lifecycle text,derivation text,source_ids jsonb,
    evidence_ids jsonb,locator_refs jsonb,provenance_revision text,
    support_set_id text,confidence float8,valid_from timestamptz,
    valid_to timestamptz,recorded_at timestamptz,provenance_hash text,
    assertion_id uuid)`;
  const provenance = `derivation,source_ids,evidence_ids,locator_refs,
       provenance_revision,support_set_id,confidence,valid_from,valid_to,
       recorded_at`;
  const pack = (extra: ReadonlyMap<number, string> = new Map()) =>
    JSON.stringify(
      rows.map((row, position) => ({
        ...row,
        position,
        assertion_id: extra.get(position) ?? null,
      })),
    );
  const missing = (found: ReadonlyMap<number, string>) =>
    rows.flatMap((_, position) => (found.has(position) ? [] : [position]));

  await client.query(
    `insert into federated_graph_relationship_assertions(
       space_id,owner_graph_domain,from_node_id,to_node_id,relation_type,
       authorization_path,lifecycle,${provenance},assertion_hash)
     select $1,$2,from_node_id,to_node_id,relation_type,authorization_path,
            lifecycle,${provenance},provenance_hash
       from ${input} order by position
     on conflict(
       space_id,owner_graph_domain,from_node_id,to_node_id,
       relation_type,assertion_hash) do nothing`,
    [spaceId, domain, pack()],
  );
  const asserted = await client.query<{ position: number; id: string }>(
    `select r.position,a.id
       from ${input}
       join federated_graph_relationship_assertions a
         on a.space_id=$1 and a.owner_graph_domain=$2
        and a.from_node_id=r.from_node_id and a.to_node_id=r.to_node_id
        and a.relation_type=r.relation_type
        and a.assertion_hash=r.provenance_hash
      where a.authorization_path is not distinct from r.authorization_path
        and a.lifecycle=r.lifecycle`,
    [spaceId, domain, pack()],
  );
  const assertions = new Map(
    asserted.rows.map(({ position, id }) => [position, id]),
  );
  if (assertions.size < rows.length)
    return { assertions: missing(assertions), edges: [] };

  const json = pack(assertions);
  await client.query(
    `insert into federated_graph_edges(
       space_id,owner_graph_domain,from_node_id,to_node_id,relation_type,
       authorization_path,assertion_id,${provenance},provenance_hash)
     select $1,$2,from_node_id,to_node_id,relation_type,authorization_path,
            assertion_id,${provenance},provenance_hash
       from ${input} order by position
     on conflict(
       space_id,owner_graph_domain,from_node_id,to_node_id,
       relation_type,provenance_revision,derivation,provenance_hash)
       do nothing`,
    [spaceId, domain, json],
  );
  const kept = await client.query<{ position: number; id: string }>(
    `select r.position,e.id
       from ${input}
       join federated_graph_edges e
         on e.space_id=$1 and e.owner_graph_domain=$2
        and e.from_node_id=r.from_node_id and e.to_node_id=r.to_node_id
        and e.relation_type=r.relation_type
        and e.provenance_revision=r.provenance_revision
        and e.derivation=r.derivation and e.provenance_hash=r.provenance_hash
      where e.authorization_path is not distinct from r.authorization_path
        and e.assertion_id=r.assertion_id`,
    [spaceId, domain, json],
  );
  await client.query(
    `insert into federated_graph_projection_edges(projection_revision_id,edge_id)
     select $1,unnest($2::uuid[]) on conflict do nothing`,
    [projectionId, kept.rows.map(({ id }) => id)],
  );
  return {
    assertions: [],
    edges: missing(
      new Map(kept.rows.map(({ position, id }) => [position, id])),
    ),
  };
}
