import type { GitKnowledgeStore } from "@akp/git-store";
import {
  incrementalIndex,
  normalizeManagedPath,
  type ManagedChange,
} from "@akp/indexing";
import { withSpan } from "@akp/observability";
import {
  readVaultManagedRoot,
  submitAssuranceRun,
  type Postgres,
} from "@akp/postgres";
import type { EventHandlers } from "./event-worker.js";

type IndexEvent = Parameters<
  NonNullable<EventHandlers["CorpusRevisionPublished"]>
>[0];
type RevisionRequest =
  "lexical_revision" | "vector_revision" | "graph_revision";

async function currentVaultCorpusRevision(
  db: Postgres,
  event: IndexEvent,
): Promise<{ spaceId: string; vaultId: string; corpusRevision: string }> {
  const spaceId = String(event.spaceId ?? event.payload.spaceId ?? "");
  const vaultId = String(event.vaultId ?? event.payload.vaultId ?? "");
  if (!spaceId || !vaultId) throw new Error("INDEX_REQUEST_SCOPE_REQUIRED");
  const result = await db.pool.query<{ corpus_revision: string }>(
    `select corpus_revision from vault_index_revisions
      where space_id=$1 and vault_id=$2`,
    [spaceId, vaultId],
  );
  const corpusRevision = result.rows[0]?.corpus_revision;
  if (!corpusRevision) throw new Error("INDEX_REQUEST_REVISION_NOT_READY");
  return { spaceId, vaultId, corpusRevision };
}

const INDEX_CHANGE_DETECTORS = [
  "GRAPH_HEALTH",
  "CODE_GRAPH_FRESHNESS",
  "ACCESS_BOUNDARY",
  "GRAPH_DISAGREEMENT",
] as const;

export async function scheduleIndexChangeAssuranceIfReady(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  corpusRevision: string,
): Promise<void> {
  const result = await db.pool.query<{
    lexical_revision: string | null;
    vector_revision: string | null;
    graph_revision: string | null;
    context_pack_revision: string | null;
  }>(
    `select lexical_revision,vector_revision,graph_revision,
            context_pack_revision
       from vault_index_revisions
      where space_id=$1 and vault_id=$2 and corpus_revision=$3`,
    [spaceId, vaultId, corpusRevision],
  );
  const row = result.rows[0];
  if (!row) return;
  const vectorReady =
    process.env.AKP_VECTOR_ENABLED !== "true" ||
    row.vector_revision === corpusRevision;
  if (
    row.lexical_revision !== corpusRevision ||
    row.graph_revision !== corpusRevision ||
    row.context_pack_revision !== corpusRevision ||
    !vectorReady
  ) {
    return;
  }
  await submitAssuranceRun(db, {
    spaceId,
    vaultId,
    trigger: "INDEX_CHANGE",
    detectors: [...INDEX_CHANGE_DETECTORS],
    idempotencyKey: `index-change:${vaultId}:${corpusRevision}`,
  });
}

async function markIndexRequestComplete(
  db: Postgres,
  event: IndexEvent,
  field: RevisionRequest,
): Promise<void> {
  const scope = await currentVaultCorpusRevision(db, event);
  // Only advance a projection to the current corpus revision. This prevents a
  // delayed request from regressing a newer revision after a worker restart.
  // The vector marker additionally requires an ACTIVE embedding generation for
  // that exact revision: a failed build must never be advertised as fresh.
  await db.pool.query(
    `update vault_index_revisions
        set ${field} = corpus_revision,
            status = case when lexical_revision is not null
                                and graph_revision is not null
                                and context_pack_revision is not null
                           then status else 'DEGRADED' end,
            updated_at=now()
      where space_id=$1 and vault_id=$2${
        field === "vector_revision"
          ? `
        and exists (
          select 1 from embedding_generations g
           where g.space_id=vault_index_revisions.space_id
             and g.vault_id=vault_index_revisions.vault_id
             and g.corpus_revision=vault_index_revisions.corpus_revision
             and g.status='ACTIVE')`
          : ""
      }`,
    [scope.spaceId, scope.vaultId],
  );
  await scheduleIndexChangeAssuranceIfReady(
    db,
    scope.spaceId,
    scope.vaultId,
    scope.corpusRevision,
  );
}

async function invalidateContextPackets(
  db: Postgres,
  event: IndexEvent,
): Promise<void> {
  const scope = await currentVaultCorpusRevision(db, event);
  await db.pool.query(
    `delete from context_packets
      where space_id=$1 and vault_id=$2 and corpus_revision<>$3`,
    [scope.spaceId, scope.vaultId, scope.corpusRevision],
  );
  await db.pool.query(
    `update vault_index_revisions
        set context_pack_revision=corpus_revision,updated_at=now()
      where space_id=$1 and vault_id=$2`,
    [scope.spaceId, scope.vaultId],
  );
  await scheduleIndexChangeAssuranceIfReady(
    db,
    scope.spaceId,
    scope.vaultId,
    scope.corpusRevision,
  );
}

async function enqueueImpactedEvaluation(
  db: Postgres,
  event: IndexEvent,
): Promise<void> {
  const scope = await currentVaultCorpusRevision(db, event);
  await db.pool.query(
    `insert into eval_runs(
       space_id,vault_id,eval_pack,corpus_revision,retrieval_config,metrics,
       status,trigger_event_id
     ) values($1,$2,$3,$4,$5::jsonb,'{}'::jsonb,'REQUESTED',$6)
     on conflict(trigger_event_id) where trigger_event_id is not null do nothing`,
    [
      scope.spaceId,
      scope.vaultId,
      typeof event.payload.evalPack === "string"
        ? event.payload.evalPack
        : "generic",
      scope.corpusRevision,
      JSON.stringify({
        trigger: "OUTBOX_IMPACTED",
        eventType: event.eventType,
      }),
      event.eventId,
    ],
  );
}

type CatchUpStore = Pick<
  GitKnowledgeStore,
  "changedPathsBetween" | "isAncestor"
>;

/**
 * Adds to `changes` every managed path that differs between the last
 * projected managed revision and `revision` and belongs to this vault. A
 * vault never projected before catches up from the repository's initial
 * commit. When the projected revision is not an ancestor (history was
 * replaced), only the event's own changes are used, as before.
 *
 * Every vault publishes into the same managed repository, so the Git diff
 * also holds other vaults' files. A path belongs to the vault whose most
 * recent published review wrote it; a path no review wrote belongs to the
 * vault only while no other vault has published into the repository.
 */
export async function withPublishedCatchUp(
  db: Postgres,
  git: Partial<CatchUpStore>,
  scope: { spaceId: string; vaultId: string; revision: string },
  changes: ManagedChange[],
  /** The folder the store works in; empty for the repository root. */
  managedRoot = "",
): Promise<ManagedChange[]> {
  if (
    typeof git.changedPathsBetween !== "function" ||
    typeof git.isAncestor !== "function"
  )
    return changes;
  const marker = await db.pool.query<{ lexical_revision: string | null }>(
    `select lexical_revision from vault_index_revisions
      where space_id=$1 and vault_id=$2`,
    [scope.spaceId, scope.vaultId],
  );
  const projected =
    /(?:^|\+)managed:([0-9a-f]{40})\b/.exec(
      marker.rows[0]?.lexical_revision ?? "",
    )?.[1] ?? null;
  if (projected === scope.revision) return changes;
  if (projected && !(await git.isAncestor(projected, scope.revision)))
    return changes;
  const published = await git.changedPathsBetween(projected, scope.revision);
  // A base with a folder of its own sees only its own files.
  const owners = managedRoot
    ? new Map<string, string>()
    : await managedPathOwners(db);
  const publishedByOtherVault = [...owners.values()].some(
    (vaultId) => vaultId !== scope.vaultId,
  );
  // Event changes name paths relative to the managed directory, Git names
  // them relative to the repository, and a repository may hold files in
  // either layout. Compare and return both in the event's form: one file must
  // reach the indexer once, or its two spellings derive two identities.
  const merged = new Map(
    changes.map((change) => [relativeManagedChangePath(change.path), change]),
  );
  for (const change of published) {
    const relative = relativeManagedChangePath(change.path);
    const owner = owners.get(relative);
    if (owner ? owner !== scope.vaultId : publishedByOtherVault) continue;
    if (!merged.has(relative))
      merged.set(relative, { ...change, path: relative });
  }
  return [...merged.values()];
}

/** The vault of the latest published review that wrote each managed path. */
async function managedPathOwners(db: Postgres): Promise<Map<string, string>> {
  const result = await db.pool.query<{ path: string; vault_id: string }>(
    `select distinct on (change->>'path') change->>'path' path,
            r.vault_id::text vault_id
       from reviews r
       cross join lateral jsonb_array_elements(
         coalesce(r.impact_manifest->'proposedChanges','[]'::jsonb)
       ) change
       join vaults v on v.id=r.vault_id and v.managed_root=''
      where r.merged_commit is not null
        and change->>'path' is not null
      order by change->>'path', r.decision_at desc nulls last,
               r.updated_at desc`,
  );
  const owners = new Map<string, string>();
  for (const row of result.rows)
    if (row.path && row.vault_id)
      owners.set(relativeManagedChangePath(row.path), row.vault_id);
  return owners;
}

/** A path relative to the managed directory; other paths stay as given. */
function relativeManagedChangePath(value: string): string {
  try {
    return normalizeManagedPath(value).slice("managed/".length);
  } catch {
    return value;
  }
}

export function changesFromEvent(event: IndexEvent): ManagedChange[] {
  const changes: ManagedChange[] = [];
  const seen = new Map<string, number>();
  const relativeManagedPath = (value: string): string =>
    normalizeManagedPath(value).slice("managed/".length);
  const addChange = (
    value: unknown,
    fallbackOperation?: ManagedChange["operation"],
  ): void => {
    if (typeof value === "string") {
      const normalized = relativeManagedPath(value);
      const existing = seen.get(normalized);
      if (existing !== undefined) {
        // Publication payloads carry changedPaths and tombstones separately.
        // A deleted path may therefore appear twice; DELETE is authoritative
        // and must never be weakened back into an upsert. UPDATE remains
        // stronger than an operation-less changed path.
        const currentOperation = changes[existing]?.operation;
        if (
          fallbackOperation === "DELETE" ||
          (fallbackOperation === "UPDATE" && currentOperation !== "DELETE")
        ) {
          changes[existing] = {
            path: normalized,
            operation: fallbackOperation,
          };
        }
        return;
      }
      seen.set(normalized, changes.length);
      changes.push({
        path: normalized,
        ...(fallbackOperation ? { operation: fallbackOperation } : {}),
      });
      return;
    }
    if (!value || typeof value !== "object") return;
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.path !== "string") return;
    const normalized = relativeManagedPath(candidate.path);
    const operation =
      candidate.operation === "CREATE" ||
      candidate.operation === "UPDATE" ||
      candidate.operation === "DELETE"
        ? candidate.operation
        : fallbackOperation;
    const existing = seen.get(normalized);
    if (existing !== undefined) {
      const currentOperation = changes[existing]?.operation;
      if (
        operation === "DELETE" ||
        (operation === "UPDATE" && currentOperation !== "DELETE")
      ) {
        changes[existing] = { path: normalized, operation };
      }
      return;
    }
    seen.set(normalized, changes.length);
    changes.push({ path: normalized, ...(operation ? { operation } : {}) });
  };
  if (Array.isArray(event.payload.changedPaths)) {
    for (const change of event.payload.changedPaths) addChange(change);
  }
  if (Array.isArray(event.payload.tombstones)) {
    for (const tombstone of event.payload.tombstones) {
      addChange(tombstone, "DELETE");
    }
  }
  return changes;
}

export function createIndexEventHandlers(
  db: Postgres,
  git: GitKnowledgeStore,
  options: { vectorSliceMs?: number } = {},
): Pick<
  EventHandlers,
  | "CorpusRevisionPublished"
  | "LexicalIndexUpdateRequested"
  | "VectorIndexUpdateRequested"
  | "GraphIndexUpdateRequested"
  | "ContextPackInvalidationRequested"
  | "ImpactedEvalRunRequested"
> {
  return {
    CorpusRevisionPublished: async (event) => {
      const spaceId = String(event.spaceId ?? event.payload.spaceId ?? "");
      const vaultId = String(event.vaultId ?? event.payload.vaultId ?? "");
      const revision = String(event.payload.revision ?? "");
      if (!spaceId || !vaultId || !revision) {
        throw new Error("INCREMENTAL_INDEX_SCOPE_REQUIRED");
      }
      // A publication event carries the managed-Git commit that was merged
      // for that review. If another publication has already advanced main,
      // replaying this event's old bytes would regress the projection. The
      // newer commit may belong to another vault, though, whose event never
      // projects this one; so a stale event projects this vault at main, from
      // the paths this vault published since its last projected revision.
      const managedRoot = await readVaultManagedRoot(db, vaultId);
      const store =
        typeof git.scoped === "function" ? git.scoped(managedRoot) : git;
      let indexRevision = revision;
      let ownChanges = changesFromEvent(event);
      if (typeof git.revision === "function") {
        const currentRevision = await git.revision();
        if (currentRevision !== revision) {
          indexRevision = currentRevision;
          ownChanges = [];
        }
      }
      // Several reviews can be published before the worker runs. Their
      // events are then stale except the newest, so the newest projects every
      // path published since the last projected revision, not only its own.
      const changes = await withPublishedCatchUp(
        db,
        store,
        { spaceId, vaultId, revision: indexRevision },
        ownChanges,
        managedRoot,
      );
      await withSpan(
        "index.incremental",
        { "akp.event.type": event.eventType },
        () =>
          incrementalIndex(db, store, {
            spaceId,
            vaultId,
            revision: indexRevision,
            changes,
            eventId: event.eventId,
            ...options,
            ...(typeof event.payload.sourceId === "string"
              ? { sourceId: event.payload.sourceId }
              : {}),
          }),
      );
    },
    LexicalIndexUpdateRequested: (event) =>
      markIndexRequestComplete(db, event, "lexical_revision"),
    VectorIndexUpdateRequested: (event) =>
      withSpan(
        "index.embedding.reconcile",
        {
          "akp.event.type": event.eventType,
          "akp.vector.enabled": process.env.AKP_VECTOR_ENABLED === "true",
        },
        async () => {
          if (process.env.AKP_VECTOR_ENABLED === "true") {
            await markIndexRequestComplete(db, event, "vector_revision");
          } else {
            await currentVaultCorpusRevision(db, event);
          }
        },
      ),
    GraphIndexUpdateRequested: (event) =>
      markIndexRequestComplete(db, event, "graph_revision"),
    ContextPackInvalidationRequested: (event) =>
      invalidateContextPackets(db, event),
    ImpactedEvalRunRequested: (event) => enqueueImpactedEvaluation(db, event),
  };
}
