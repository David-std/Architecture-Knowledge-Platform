import type { Postgres } from "./index.js";

export type SourceConnectorPermissionFidelity =
  | "SOURCE_ACL_EXACT"
  | "SOURCE_ACL_MAPPED"
  | "WORKSPACE_WIDE"
  | "NONE"
  | "UNKNOWN";

export interface SourceConnectorRegistrationInput {
  spaceId: string;
  vaultId: string;
  connectorKey: string;
  sourceSystem: string;
  publicKeyPem?: string | null;
  connectorMode?: "SIGNED_WEBHOOK" | "PROVIDER_PULL";
  credentialRef?: string | null;
  providerConfig?: Record<string, unknown>;
  descriptor: Record<string, unknown>;
  createdByUserId?: string | null;
  createdByPrincipalId?: string | null;
}

export interface SourceConnectorEventInput {
  connectorId: string;
  eventId: string;
  sequence: number;
  occurredAt: string;
  operation: "UPSERT" | "DELETE";
  objectId: string;
  objectType: string;
  sourceVersion: string;
  title?: string | null;
  content?: string | null;
  contentType?: string | null;
  permissionFidelity: SourceConnectorPermissionFidelity;
  permissionUncertain: boolean;
  aclFingerprint?: string | null;
  metadata: Record<string, unknown>;
  payloadHash: string;
}

export interface SourceConnectorEventReceipt {
  id: string;
  status: "PENDING" | "APPLIED" | "REJECTED";
  duplicate: boolean;
  sequence: number;
}

export type ProviderSourceConnectorEventInput = Omit<
  SourceConnectorEventInput,
  "sequence"
> & {
  /**
   * Set only by the authenticated provider-pull sync when a point read proves
   * a WITHHELD or DELETED_TOMBSTONE projection visible again: the projection
   * sequence this restore supersedes. Never derived from provider payloads.
   */
  restoresSourceSequence?: number | null;
};

export interface AppliedSourceConnectorEvent {
  eventId: string;
  connectorId: string;
  spaceId: string;
  vaultId: string;
  sequence: number;
  operation: "UPSERT" | "DELETE";
  objectId: string;
}

export interface SourceConnectorInboxSummary {
  pending: number;
  immediatelyClaimable: number;
  blockedByGap: number;
  scheduledRetry: number;
  rejected: number;
  nextWakeAt: string | null;
}

function safeConnectorApplyErrorCode(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  return /^[A-Z][A-Z0-9_]{2,120}$/.test(value)
    ? value
    : "SOURCE_CONNECTOR_APPLY_FAILED";
}

function sourceConnectorError(code: string, statusCode: number): Error {
  const error = new Error(code) as Error & {
    code?: string;
    statusCode?: number;
  };
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function providerSourceVersionMillis(value: unknown): number {
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) {
    throw sourceConnectorError("PROVIDER_SOURCE_VERSION_INVALID", 409);
  }
  return parsed;
}

/** Lifecycle of a provider projection in `source_connector_objects`. */
export type SourceConnectorObjectLifecycle =
  "ACTIVE" | "WITHHELD" | "DELETED_TOMBSTONE";

/**
 * SQL predicate over an `external_object_refs r` row: a reference linked to an
 * authenticated provider projection is served only while that projection is
 * ACTIVE. A WITHHELD projection (lost visibility) is excluded exactly like a
 * DELETED_TOMBSTONE; the reference row is kept so claims and decisions that
 * already name it stay consistent, and it returns when the projection does.
 */
export const SERVABLE_EXTERNAL_REF_PREDICATE = `not exists(
            select 1
              from external_object_provider_links l
              join source_connector_objects o
                on o.connector_id=l.connector_id and o.object_id=l.object_id
             where l.external_ref_id=r.id
               and o.lifecycle<>'ACTIVE'
          )`;

/**
 * Whether a provider-pull event may replace the current projection.
 *
 * Provider versions only move forward, so an older version loses and a newer
 * one wins. At an equal version an explicit provider deletion still
 * tombstones the projection observed at that version.
 *
 * A point-read restore is modelled separately, because a provider may make an
 * object visible again without a newer version (Linear keeps `updatedAt` when
 * an issue leaves the trash, so it is older than the archive timestamp the
 * tombstone carries). A restore applies, whatever its version, only to the
 * exact WITHHELD or DELETED_TOMBSTONE projection whose sequence it names; any
 * later event in between fences it. An ordinary observation older than a
 * tombstone never resurrects it.
 */
export function providerProjectionShouldAdvance(
  connectorMode: unknown,
  incoming: {
    operation: unknown;
    sourceVersion: unknown;
    restoresSourceSequence?: number | null;
  },
  current: {
    sourceVersion: string;
    sourceSequence: number;
    lifecycle: SourceConnectorObjectLifecycle;
  } | null,
): boolean {
  if (incoming.restoresSourceSequence != null) {
    return (
      String(connectorMode) === "PROVIDER_PULL" &&
      String(incoming.operation) === "UPSERT" &&
      current !== null &&
      current.lifecycle !== "ACTIVE" &&
      current.sourceSequence === Number(incoming.restoresSourceSequence)
    );
  }
  if (String(connectorMode) !== "PROVIDER_PULL" || !current) {
    return true;
  }
  const incomingMillis = providerSourceVersionMillis(incoming.sourceVersion);
  const currentMillis = providerSourceVersionMillis(current.sourceVersion);
  if (incomingMillis > currentMillis) return true;
  if (incomingMillis < currentMillis) return false;
  return (
    String(incoming.operation) === "DELETE" &&
    current.lifecycle !== "DELETED_TOMBSTONE"
  );
}

export async function registerSourceConnector(
  db: Postgres,
  input: SourceConnectorRegistrationInput,
): Promise<Record<string, unknown>> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const inserted = await client.query<Record<string, unknown>>(
      `insert into source_connector_registrations(
         space_id,vault_id,connector_key,source_system,public_key_pem,descriptor,
         created_by_user_id,created_by_principal_id,connector_mode,
         credential_ref,provider_config
       ) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb)
       on conflict(vault_id,connector_key) do update
         set source_system=excluded.source_system,
             public_key_pem=excluded.public_key_pem,
             descriptor=excluded.descriptor,
             connector_mode=excluded.connector_mode,
             credential_ref=excluded.credential_ref,
             provider_config=excluded.provider_config,
             state='ACTIVE',
             updated_at=now()
       returning *`,
      [
        input.spaceId,
        input.vaultId,
        input.connectorKey,
        input.sourceSystem,
        input.publicKeyPem ?? null,
        JSON.stringify(input.descriptor),
        input.createdByUserId ?? null,
        input.createdByPrincipalId ?? null,
        input.connectorMode ?? "SIGNED_WEBHOOK",
        input.credentialRef ?? null,
        JSON.stringify(input.providerConfig ?? {}),
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("SOURCE_CONNECTOR_REGISTER_FAILED");
    await client.query(
      `insert into source_connector_checkpoints(connector_id)
       values($1)
       on conflict(connector_id) do nothing`,
      [row.id],
    );
    await client.query("commit");
    return row;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function appendSourceConnectorEvent(
  db: Postgres,
  input: SourceConnectorEventInput,
): Promise<SourceConnectorEventReceipt> {
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) {
    throw sourceConnectorError("SOURCE_CONNECTOR_SEQUENCE_INVALID", 400);
  }
  if (!/^[a-f0-9]{64}$/.test(input.payloadHash)) {
    throw sourceConnectorError("SOURCE_CONNECTOR_PAYLOAD_HASH_INVALID", 400);
  }
  if (input.operation === "DELETE" && input.content != null) {
    throw sourceConnectorError(
      "SOURCE_CONNECTOR_DELETE_CONTENT_FORBIDDEN",
      400,
    );
  }

  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const registration = await client.query<{
      state: string;
      applied_sequence: string | number;
    }>(
      `select r.state,c.applied_sequence
         from source_connector_registrations r
         join source_connector_checkpoints c on c.connector_id=r.id
        where r.id=$1
        for update of r,c`,
      [input.connectorId],
    );
    const connector = registration.rows[0];
    if (!connector)
      throw sourceConnectorError("SOURCE_CONNECTOR_NOT_FOUND", 404);
    if (connector.state !== "ACTIVE") {
      throw sourceConnectorError("SOURCE_CONNECTOR_DISABLED", 409);
    }

    const existingByEvent = await client.query<{
      id: string;
      sequence: string | number;
      payload_hash: string;
      status: SourceConnectorEventReceipt["status"];
    }>(
      `select id,sequence,payload_hash,status
         from source_connector_events
        where connector_id=$1 and event_id=$2`,
      [input.connectorId, input.eventId],
    );
    const sameEvent = existingByEvent.rows[0];
    if (sameEvent) {
      if (
        Number(sameEvent.sequence) !== input.sequence ||
        sameEvent.payload_hash !== input.payloadHash
      ) {
        throw sourceConnectorError("SOURCE_CONNECTOR_EVENT_ID_CONFLICT", 409);
      }
      await client.query("commit");
      return {
        id: sameEvent.id,
        status: sameEvent.status,
        duplicate: true,
        sequence: Number(sameEvent.sequence),
      };
    }

    if (input.sequence <= Number(connector.applied_sequence)) {
      throw sourceConnectorError(
        "SOURCE_CONNECTOR_SEQUENCE_ALREADY_APPLIED",
        409,
      );
    }

    const existingSequence = await client.query<{ event_id: string }>(
      `select event_id
         from source_connector_events
        where connector_id=$1 and sequence=$2`,
      [input.connectorId, input.sequence],
    );
    if (existingSequence.rowCount) {
      throw sourceConnectorError("SOURCE_CONNECTOR_SEQUENCE_CONFLICT", 409);
    }

    const inserted = await client.query<{
      id: string;
      status: SourceConnectorEventReceipt["status"];
      sequence: string | number;
    }>(
      `insert into source_connector_events(
         connector_id,event_id,sequence,occurred_at,operation,object_id,
         object_type,source_version,title,content,content_type,
         permission_fidelity,permission_uncertain,acl_fingerprint,
         metadata,payload_hash
       ) values(
         $1,$2,$3,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
         $15::jsonb,$16
       )
       returning id,status,sequence`,
      [
        input.connectorId,
        input.eventId,
        input.sequence,
        input.occurredAt,
        input.operation,
        input.objectId,
        input.objectType,
        input.sourceVersion,
        input.title ?? null,
        input.content ?? null,
        input.contentType ?? null,
        input.permissionFidelity,
        input.permissionUncertain,
        input.aclFingerprint ?? null,
        JSON.stringify(input.metadata),
        input.payloadHash,
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("SOURCE_CONNECTOR_EVENT_APPEND_FAILED");
    await client.query(
      `update source_connector_registrations
          set last_event_at=greatest(coalesce(last_event_at,$2::timestamptz),$2::timestamptz),
              updated_at=now()
        where id=$1`,
      [input.connectorId, input.occurredAt],
    );
    await client.query("commit");
    return {
      id: row.id,
      status: row.status,
      duplicate: false,
      sequence: Number(row.sequence),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Append one provider-authenticated webhook event using an AKP-owned
 * monotonically increasing inbox sequence. Provider delivery IDs remain the
 * idempotency key; callers never invent a source sequence that could race.
 */
export async function appendProviderSourceConnectorEvent(
  db: Postgres,
  input: ProviderSourceConnectorEventInput,
): Promise<SourceConnectorEventReceipt> {
  if (
    input.restoresSourceSequence != null &&
    (!Number.isSafeInteger(input.restoresSourceSequence) ||
      input.restoresSourceSequence < 1 ||
      input.operation !== "UPSERT")
  ) {
    throw sourceConnectorError("SOURCE_CONNECTOR_RESTORE_INVALID", 400);
  }
  if (!/^[a-f0-9]{64}$/u.test(input.payloadHash)) {
    throw sourceConnectorError("SOURCE_CONNECTOR_PAYLOAD_HASH_INVALID", 400);
  }
  if (input.operation === "DELETE" && input.content != null) {
    throw sourceConnectorError(
      "SOURCE_CONNECTOR_DELETE_CONTENT_FORBIDDEN",
      400,
    );
  }

  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const registration = await client.query<{
      state: string;
      connector_mode: string;
      applied_sequence: string | number;
    }>(
      `select r.state,r.connector_mode,c.applied_sequence
         from source_connector_registrations r
         join source_connector_checkpoints c on c.connector_id=r.id
        where r.id=$1
        for update of r,c`,
      [input.connectorId],
    );
    const connector = registration.rows[0];
    if (!connector)
      throw sourceConnectorError("SOURCE_CONNECTOR_NOT_FOUND", 404);
    if (connector.state !== "ACTIVE") {
      throw sourceConnectorError("SOURCE_CONNECTOR_DISABLED", 409);
    }
    if (connector.connector_mode !== "PROVIDER_PULL") {
      throw sourceConnectorError(
        "SOURCE_CONNECTOR_PROVIDER_MODE_REQUIRED",
        409,
      );
    }

    const existing = await client.query<{
      id: string;
      sequence: string | number;
      payload_hash: string;
      status: SourceConnectorEventReceipt["status"];
    }>(
      `select id,sequence,payload_hash,status
         from source_connector_events
        where connector_id=$1 and event_id=$2`,
      [input.connectorId, input.eventId],
    );
    const sameEvent = existing.rows[0];
    if (sameEvent) {
      if (sameEvent.payload_hash !== input.payloadHash) {
        throw sourceConnectorError("SOURCE_CONNECTOR_EVENT_ID_CONFLICT", 409);
      }
      await client.query("commit");
      return {
        id: sameEvent.id,
        status: sameEvent.status,
        duplicate: true,
        sequence: Number(sameEvent.sequence),
      };
    }

    const nextSequence = await client.query<{ sequence: string | number }>(
      `select greatest(
           $2::bigint,
           coalesce(max(sequence),0)
         ) + 1 sequence
         from source_connector_events
        where connector_id=$1`,
      [input.connectorId, connector.applied_sequence],
    );
    const sequence = Number(nextSequence.rows[0]?.sequence ?? 0);
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      throw sourceConnectorError("SOURCE_CONNECTOR_SEQUENCE_INVALID", 500);
    }

    const inserted = await client.query<{
      id: string;
      status: SourceConnectorEventReceipt["status"];
      sequence: string | number;
    }>(
      `insert into source_connector_events(
         connector_id,event_id,sequence,occurred_at,operation,object_id,
         object_type,source_version,title,content,content_type,
         permission_fidelity,permission_uncertain,acl_fingerprint,
         metadata,payload_hash,restores_source_sequence
       ) values(
         $1,$2,$3,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
         $15::jsonb,$16,$17
       )
       returning id,status,sequence`,
      [
        input.connectorId,
        input.eventId,
        sequence,
        input.occurredAt,
        input.operation,
        input.objectId,
        input.objectType,
        input.sourceVersion,
        input.title ?? null,
        input.content ?? null,
        input.contentType ?? null,
        input.permissionFidelity,
        input.permissionUncertain,
        input.aclFingerprint ?? null,
        JSON.stringify(input.metadata),
        input.payloadHash,
        input.restoresSourceSequence ?? null,
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error("SOURCE_CONNECTOR_EVENT_APPEND_FAILED");
    await client.query(
      `update source_connector_registrations
          set last_event_at=greatest(
                coalesce(last_event_at,$2::timestamptz),
                $2::timestamptz
              ),
              updated_at=now()
        where id=$1`,
      [input.connectorId, input.occurredAt],
    );
    await client.query("commit");
    return {
      id: row.id,
      status: row.status,
      duplicate: false,
      sequence: Number(row.sequence),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function applyNextSourceConnectorEvent(
  db: Postgres,
  options: { connectorId?: string } = {},
): Promise<AppliedSourceConnectorEvent | null> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const selected = await client.query<Record<string, unknown>>(
      `select e.*,r.space_id,r.vault_id,r.connector_mode
         from source_connector_events e
         join source_connector_registrations r on r.id=e.connector_id
         join source_connector_checkpoints c on c.connector_id=e.connector_id
        where e.status='PENDING' and r.state='ACTIVE'
          and ($1::uuid is null or e.connector_id=$1::uuid)
          and e.sequence=c.applied_sequence+1
          and e.next_attempt_at<=now()
          and e.apply_attempts<e.max_apply_attempts
        order by e.next_attempt_at,e.received_at,e.id
        for update of e skip locked
        limit 1`,
      [options.connectorId ?? null],
    );
    const event = selected.rows[0];
    if (!event) {
      await client.query("commit");
      return null;
    }

    const checkpoint = await client.query<{
      applied_sequence: string | number;
    }>(
      `select applied_sequence
         from source_connector_checkpoints
        where connector_id=$1
        for update`,
      [event.connector_id],
    );
    const applied = Number(checkpoint.rows[0]?.applied_sequence ?? -1);
    const sequence = Number(event.sequence);
    if (sequence !== applied + 1) {
      await client.query("rollback");
      return null;
    }

    const attempt = Number(event.apply_attempts ?? 0) + 1;
    const maxAttempts = Number(event.max_apply_attempts ?? 8);
    await client.query(
      `update source_connector_events
          set apply_attempts=$2
        where id=$1 and status='PENDING'`,
      [event.id, attempt],
    );
    await client.query("savepoint source_connector_apply");

    try {
      const lifecycle =
        String(event.operation) === "DELETE" ? "DELETED_TOMBSTONE" : "ACTIVE";
      const currentProjection =
        String(event.connector_mode) === "PROVIDER_PULL"
          ? await client.query<{
              source_version: string;
              source_sequence: string | number;
              lifecycle: SourceConnectorObjectLifecycle;
            }>(
              `select source_version,source_sequence,lifecycle
                 from source_connector_objects
                where connector_id=$1 and object_id=$2
                for update`,
              [event.connector_id, event.object_id],
            )
          : null;
      const current = currentProjection?.rows[0];
      const projectionShouldAdvance = providerProjectionShouldAdvance(
        event.connector_mode,
        {
          operation: event.operation,
          sourceVersion: event.source_version,
          restoresSourceSequence:
            event.restores_source_sequence == null
              ? null
              : Number(event.restores_source_sequence),
        },
        current
          ? {
              sourceVersion: current.source_version,
              sourceSequence: Number(current.source_sequence),
              lifecycle: current.lifecycle,
            }
          : null,
      );

      if (projectionShouldAdvance) {
        await client.query(
          `insert into source_connector_objects(
             connector_id,object_id,object_type,source_version,lifecycle,title,
             content,content_type,permission_fidelity,permission_uncertain,
             acl_fingerprint,metadata,source_sequence,observed_at
           ) values(
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::timestamptz
           )
           on conflict(connector_id,object_id) do update
             set object_type=excluded.object_type,
                 source_version=excluded.source_version,
                 lifecycle=excluded.lifecycle,
                 title=excluded.title,
                 content=excluded.content,
                 content_type=excluded.content_type,
                 permission_fidelity=excluded.permission_fidelity,
                 permission_uncertain=excluded.permission_uncertain,
                 acl_fingerprint=excluded.acl_fingerprint,
                 metadata=excluded.metadata,
                 source_sequence=excluded.source_sequence,
                 observed_at=excluded.observed_at,
                 provider_withheld_at=null,
                 updated_at=now()
           where source_connector_objects.source_sequence<excluded.source_sequence`,
          [
            event.connector_id,
            event.object_id,
            event.object_type,
            event.source_version,
            lifecycle,
            event.title ?? null,
            lifecycle === "DELETED_TOMBSTONE" ? null : (event.content ?? null),
            event.content_type ?? null,
            event.permission_fidelity,
            event.permission_uncertain,
            event.acl_fingerprint ?? null,
            JSON.stringify(event.metadata ?? {}),
            sequence,
            event.occurred_at,
          ],
        );
        await client.query(
          `update external_object_refs r
              set source_revision=$3,
                  title=coalesce($4,r.title),
                  canonical_url=coalesce($5::jsonb->>'canonicalUrl',r.canonical_url),
                  authority='MIRRORED_PROJECTION',
                  metadata=$5::jsonb || jsonb_build_object(
                    '_akpProvenance',
                    coalesce(r.metadata->'_akpProvenance','{}'::jsonb) ||
                    jsonb_build_object(
                      'observationSource','AUTHENTICATED_PROVIDER_ADAPTER',
                      'providerVerified',true,
                      'connectorId',$1::text,
                      'providerObjectId',$2::text,
                      'providerHealth','AVAILABLE',
                      'providerLastErrorCode',null,
                      'lifecycle',$6::text
                    )
                  ),
                  observed_at=$7::timestamptz,
                  updated_at=now()
             from external_object_provider_links l
            where l.external_ref_id=r.id
              and l.connector_id=$1
              and l.object_id=$2`,
          [
            event.connector_id,
            event.object_id,
            event.source_version,
            event.title ?? null,
            JSON.stringify(event.metadata ?? {}),
            lifecycle,
            event.occurred_at,
          ],
        );
      }

      const eventUpdated = await client.query(
        `update source_connector_events
            set status='APPLIED',applied_at=now(),error_code=null,
                last_error_at=null,next_attempt_at=now()
          where id=$1 and status='PENDING'`,
        [event.id],
      );
      if (eventUpdated.rowCount !== 1) {
        throw new Error("SOURCE_CONNECTOR_EVENT_FENCED");
      }
      const checkpointUpdated = await client.query(
        `update source_connector_checkpoints
            set applied_sequence=$2,updated_at=now()
          where connector_id=$1 and applied_sequence=$3`,
        [event.connector_id, sequence, applied],
      );
      if (checkpointUpdated.rowCount !== 1) {
        throw new Error("SOURCE_CONNECTOR_CHECKPOINT_FENCED");
      }

      if (projectionShouldAdvance) {
        await client.query(
          `insert into assurance_runs(
             space_id,vault_id,trigger,detectors,idempotency_key
           ) values(
             $1,$2,'CONNECTOR_EVENT',
             array[
               'CONNECTOR_DELETION',
               'CONNECTOR_FRESHNESS',
               'CONNECTOR_ACL_DRIFT'
             ]::text[],
             $3
           )
           on conflict(space_id,vault_id,idempotency_key) do nothing`,
          [
            event.space_id,
            event.vault_id,
            `connector-event:${String(event.connector_id)}:${sequence}`,
          ],
        );
      }
      await client.query("release savepoint source_connector_apply");
      await client.query("commit");
      return {
        eventId: String(event.event_id),
        connectorId: String(event.connector_id),
        spaceId: String(event.space_id),
        vaultId: String(event.vault_id),
        sequence,
        operation: String(event.operation) as "UPSERT" | "DELETE",
        objectId: String(event.object_id),
      };
    } catch (error) {
      await client.query("rollback to savepoint source_connector_apply");
      const terminal = attempt >= maxAttempts;
      const delaySeconds = Math.min(300, 2 ** Math.min(attempt, 8));
      await client.query(
        `update source_connector_events
            set status=case when $2 then 'REJECTED' else 'PENDING' end,
                error_code=$3,
                last_error_at=now(),
                next_attempt_at=case
                  when $2 then next_attempt_at
                  else now()+make_interval(secs => $4)
                end
          where id=$1`,
        [event.id, terminal, safeConnectorApplyErrorCode(error), delaySeconds],
      );
      await client.query("commit");
      return null;
    }
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Withhold an ACTIVE provider projection whose authenticated point read no
 * longer returns it. The content is retained for a later recheck, but every
 * serving path treats WITHHELD like a tombstone. The transition is fenced on
 * the projection sequence observed by the caller and skipped while an event
 * for the object is still pending, so it never overrides newer inbox evidence.
 */
export async function withholdProviderSourceConnectorObject(
  db: Postgres,
  input: { connectorId: string; objectId: string; sourceSequence: number },
): Promise<boolean> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const withheld = await client.query(
      `update source_connector_objects o
          set lifecycle='WITHHELD',
              provider_withheld_at=now(),
              provider_last_checked_at=now(),
              updated_at=now()
        where o.connector_id=$1 and o.object_id=$2
          and o.lifecycle='ACTIVE'
          and o.source_sequence=$3
          and not exists(
            select 1
              from source_connector_events e
             where e.connector_id=o.connector_id
               and e.object_id=o.object_id
               and e.status='PENDING'
          )`,
      [input.connectorId, input.objectId, input.sourceSequence],
    );
    if (withheld.rowCount !== 1) {
      await client.query("rollback");
      return false;
    }
    await client.query(
      `update external_object_refs r
          set metadata=r.metadata || jsonb_build_object(
                '_akpProvenance',
                coalesce(r.metadata->'_akpProvenance','{}'::jsonb) ||
                jsonb_build_object('lifecycle','WITHHELD')
              ),
              updated_at=now()
         from external_object_provider_links l
        where l.external_ref_id=r.id
          and l.connector_id=$1
          and l.object_id=$2`,
      [input.connectorId, input.objectId],
    );
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function summarizeSourceConnectorInbox(
  db: Postgres,
): Promise<SourceConnectorInboxSummary> {
  const result = await db.pool.query<{
    pending: number;
    immediately_claimable: number;
    blocked_by_gap: number;
    scheduled_retry: number;
    rejected: number;
    next_wake_at: Date | string | null;
  }>(
    `select
       count(*) filter (where e.status='PENDING')::int pending,
       count(*) filter (
         where e.status='PENDING'
           and e.sequence=c.applied_sequence+1
           and e.next_attempt_at<=now()
       )::int immediately_claimable,
       count(*) filter (
         where e.status='PENDING'
           and e.sequence>c.applied_sequence+1
       )::int blocked_by_gap,
       count(*) filter (
         where e.status='PENDING'
           and e.sequence=c.applied_sequence+1
           and e.next_attempt_at>now()
       )::int scheduled_retry,
       count(*) filter (where e.status='REJECTED')::int rejected,
       min(
         case
           when e.status='PENDING'
             and e.sequence=c.applied_sequence+1
             and e.next_attempt_at>now()
           then e.next_attempt_at
           else null
         end
       ) next_wake_at
       from source_connector_events e
       join source_connector_checkpoints c on c.connector_id=e.connector_id
       join source_connector_registrations r on r.id=e.connector_id
      where r.state='ACTIVE'`,
  );
  return {
    pending: Number(result.rows[0]?.pending ?? 0),
    immediatelyClaimable: Number(result.rows[0]?.immediately_claimable ?? 0),
    blockedByGap: Number(result.rows[0]?.blocked_by_gap ?? 0),
    scheduledRetry: Number(result.rows[0]?.scheduled_retry ?? 0),
    rejected: Number(result.rows[0]?.rejected ?? 0),
    nextWakeAt: result.rows[0]?.next_wake_at
      ? new Date(result.rows[0].next_wake_at).toISOString()
      : null,
  };
}

/** The provider-pull settings of a connector registration. */
export interface SourceConnectorProviderRow {
  id: string;
  source_system: string;
  space_id: string;
  connector_mode: string;
  credential_ref: string | null;
  provider_config: Record<string, unknown>;
  state: string;
}

/** A connector registration's provider-pull settings, by id. */
export async function readSourceConnectorProvider(
  db: Postgres,
  connectorId: string,
): Promise<SourceConnectorProviderRow | undefined> {
  const connector = await db.pool.query<SourceConnectorProviderRow>(
    `select id,space_id,source_system,connector_mode,credential_ref,provider_config,state
           from source_connector_registrations
          where id=$1`,
    [connectorId],
  );
  return connector.rows[0];
}

/** A connector registration's webhook public key and state, by id. */
export async function readSourceConnectorWebhookKey(
  db: Postgres,
  connectorId: string,
): Promise<{ id: string; public_key_pem: string; state: string } | undefined> {
  const connector = await db.pool.query<{
    id: string;
    public_key_pem: string;
    state: string;
  }>(
    `select id,public_key_pem,state
           from source_connector_registrations
          where id=$1`,
    [connectorId],
  );
  return connector.rows[0];
}
