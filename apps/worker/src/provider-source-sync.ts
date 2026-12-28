import { createHash } from "node:crypto";
import type {
  SourceConnectorCheckpoint,
  SourceConnectorObject,
  SourceConnectorPort,
} from "@akp/domain";
import {
  appendProviderSourceConnectorEvent,
  applyNextSourceConnectorEvent,
  withholdProviderSourceConnectorObject,
  withStoredCredentials,
  type Postgres,
  type ProviderSourceConnectorEventInput,
  type SourceConnectorObjectLifecycle,
} from "@akp/postgres";
import {
  GitHubSourceConnector,
  JiraCloudSourceConnector,
  LinearSourceConnector,
  ProviderRateLimitedError,
  type ProviderHealthState,
} from "./external-work-connectors.js";

type ProviderConnectorRow = {
  id: string;
  space_id: string;
  vault_id: string;
  source_system: string;
  credential_ref: string;
  provider_config: Record<string, unknown>;
  provider_checkpoint_kind: SourceConnectorCheckpoint["kind"] | null;
  provider_checkpoint_value: string | null;
};

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function safeErrorCode(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const normalized = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 120);
  return normalized || "PROVIDER_SYNC_FAILED";
}

/** The Authorization header for a provider credential and scheme. */
export function providerAuthorizationHeader(
  secret: string,
  scheme: unknown,
  provider: string,
): string {
  const selected =
    stringValue(scheme)?.toUpperCase() ??
    (provider === "jira" ? "BASIC" : provider === "github" ? "BEARER" : "RAW");
  if (selected === "RAW") return secret;
  if (selected === "BEARER") return `Bearer ${secret}`;
  if (selected === "BASIC") {
    return `Basic ${Buffer.from(secret, "utf8").toString("base64")}`;
  }
  throw new Error("PROVIDER_AUTHORIZATION_SCHEME_INVALID");
}

function providerPort(
  row: ProviderConnectorRow,
  environment: NodeJS.ProcessEnv,
): SourceConnectorPort & {
  health(): Promise<{ state: ProviderHealthState; reason?: string }>;
} {
  const secret = environment[row.credential_ref]?.trim();
  if (!secret) throw new Error("PROVIDER_CREDENTIAL_UNAVAILABLE");
  const config = objectRecord(row.provider_config);
  const authorization = providerAuthorizationHeader(
    secret,
    config.authorizationScheme,
    row.source_system,
  );
  const webhookEnabled = Boolean(stringValue(config.webhookSecretRef));
  if (row.source_system === "jira") {
    const baseUrl = stringValue(config.baseUrl);
    const jql = stringValue(config.jql);
    if (!baseUrl) throw new Error("JIRA_BASE_URL_REQUIRED");
    return new JiraCloudSourceConnector({
      baseUrl,
      authorizationHeader: authorization,
      ...(jql ? { jql } : {}),
    });
  }
  if (row.source_system === "linear") {
    const endpoint = stringValue(config.endpoint);
    const teams = Array.isArray(config.teams)
      ? config.teams.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    return new LinearSourceConnector({
      ...(teams.length ? { teams } : {}),
      authorizationHeader: authorization,
      webhookEnabled,
      ...(endpoint ? { endpoint } : {}),
    });
  }
  if (row.source_system === "github") {
    // The adapter only ever calls https://api.github.com; a fine-grained
    // token is a bearer credential.
    if (authorization !== `Bearer ${secret}`) {
      throw new Error("GITHUB_AUTHORIZATION_SCHEME_INVALID");
    }
    const repositories = Array.isArray(config.repositories)
      ? config.repositories.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    if (repositories.length === 0) {
      throw new Error("GITHUB_REPOSITORIES_REQUIRED");
    }
    return new GitHubSourceConnector({
      authorizationHeader: authorization,
      repositories,
    });
  }
  throw new Error("PROVIDER_CONNECTOR_UNSUPPORTED");
}

/** Most projections rechecked with an authenticated point read per sync. */
export const PROVIDER_RECHECK_BATCH_SIZE = 10;
/** Minimum minutes between two point-read rechecks of one projection. */
export const PROVIDER_RECHECK_SPACING_MINUTES = 15;
/**
 * Days a provider tombstone stays in the recheck rotation, so an object the
 * provider restores (Linear keeps trashed issues restorable for 30 days)
 * returns to ACTIVE even though its version did not advance.
 */
export const PROVIDER_TOMBSTONE_RECHECK_RETENTION_DAYS = 30;

/**
 * Idempotency key of a provider observation: the version and what was seen of
 * it, because some changes do not move the version (a repository made public,
 * a renamed status). With the version alone, reading such an object again
 * conflicted and stopped the connector. `episode` separates a restore
 * observation from the original import of the same provider version: each
 * WITHHELD or tombstoned projection sequence may be restored exactly once.
 */
function eventIdentity(
  provider: string,
  object: Pick<
    SourceConnectorObject,
    "objectId" | "sourceVersion" | "operation"
  >,
  seenHash: string,
  episode?: string,
): string {
  const digest = createHash("sha256")
    .update(
      [
        provider,
        object.objectId,
        object.sourceVersion,
        object.operation,
        seenHash,
        ...(episode ? [`RESTORE:${episode}`] : []),
      ].join("\n"),
    )
    .digest("hex");
  return `${provider}:${digest}`;
}

function payloadHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function observedAt(
  metadata: Record<string, unknown>,
  fallback: string,
): string {
  const candidate = stringValue(metadata.updatedAt);
  if (candidate && !Number.isNaN(new Date(candidate).getTime())) {
    return new Date(candidate).toISOString();
  }
  if (!Number.isNaN(new Date(fallback).getTime())) {
    return new Date(fallback).toISOString();
  }
  return new Date().toISOString();
}

/** The sequenced inbox event that records one provider observation. */
function providerObservationEvent(
  connectorId: string,
  provider: string,
  object: SourceConnectorObject,
  fallbackObservedAt: string,
  restoresSourceSequence?: number,
): ProviderSourceConnectorEventInput {
  const restore = restoresSourceSequence !== undefined;
  const metadata = {
    ...object.metadata,
    _akpProviderObservation: {
      providerVerified: true,
      observedVia: "AUTHENTICATED_PROVIDER_ADAPTER",
      sourceVersion: object.sourceVersion,
    },
  };
  const content =
    object.operation === "DELETE" ? null : (object.content ?? null);
  const serialized = {
    operation: object.operation,
    objectId: object.objectId,
    objectType: object.objectType,
    sourceVersion: object.sourceVersion,
    title: object.title ?? null,
    content,
    permissions: object.permissions,
    metadata,
    ...(restore ? { restoresSourceSequence } : {}),
  };
  const seenHash = payloadHash(serialized);
  return {
    connectorId,
    eventId: eventIdentity(
      provider,
      object,
      seenHash,
      restore ? String(restoresSourceSequence) : undefined,
    ),
    // A restore is observed now: the provider version may predate the
    // projection it supersedes.
    occurredAt: restore
      ? observedAt({}, fallbackObservedAt)
      : observedAt(metadata, fallbackObservedAt),
    operation: object.operation,
    objectId: object.objectId,
    objectType: object.objectType,
    sourceVersion: object.sourceVersion,
    title: object.title ?? null,
    content,
    contentType: object.contentType ?? null,
    permissionFidelity: object.permissions.fidelity,
    permissionUncertain: object.permissions.uncertain,
    aclFingerprint: object.permissions.aclFingerprint ?? null,
    metadata,
    payloadHash: seenHash,
    ...(restore ? { restoresSourceSequence } : {}),
  };
}

async function updateLinkedProviderHealth(
  db: Postgres,
  connectorId: string,
  state: ProviderHealthState,
  errorCode: string | null,
): Promise<void> {
  await db.pool.query(
    `update external_object_refs r
        set metadata=r.metadata || jsonb_build_object(
              '_akpProvenance',
              coalesce(r.metadata->'_akpProvenance','{}'::jsonb) ||
              jsonb_build_object(
                'providerHealth',$2::text,
                'providerLastErrorCode',$3::text,
                'providerVerified',true,
                'observationSource','AUTHENTICATED_PROVIDER_ADAPTER'
              )
            ),
            updated_at=now()
       from external_object_provider_links l
      where l.external_ref_id=r.id
        and l.connector_id=$1`,
    [connectorId, state, errorCode],
  );
}

async function updateProviderHealth(
  db: Postgres,
  connectorId: string,
  state: ProviderHealthState,
  errorCode: string | null,
): Promise<void> {
  await db.pool.query(
    `update source_connector_checkpoints
        set provider_health=$2,
            provider_last_error_code=$3,
            updated_at=now()
      where connector_id=$1`,
    [connectorId, state, errorCode],
  );
  await updateLinkedProviderHealth(db, connectorId, state, errorCode);
}

export interface ProviderSyncResult {
  connectorId: string;
  provider: string;
  discovered: number;
  appended: number;
  applied: number;
  /** ACTIVE projections withheld this sync because a point read missed them. */
  withheld: number;
  /** Restores appended for WITHHELD or tombstoned projections visible again. */
  restored: number;
  checkpointAdvanced: boolean;
  health: ProviderHealthState;
  errorCode: string | null;
}

export interface ProviderSyncDependencies {
  providerPort?: (
    row: ProviderConnectorRow,
    environment: NodeJS.ProcessEnv,
  ) => SourceConnectorPort & {
    health(): Promise<{ state: ProviderHealthState; reason?: string }>;
  };
  appendEvent?: typeof appendProviderSourceConnectorEvent;
  applyNextEvent?: typeof applyNextSourceConnectorEvent;
  withholdObject?: typeof withholdProviderSourceConnectorObject;
}

export async function syncProviderSourceConnector(
  db: Postgres,
  connectorId: string,
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: ProviderSyncDependencies = {},
): Promise<ProviderSyncResult> {
  const lockClient = await db.pool.connect();
  let locked = false;
  let provider = "unknown";
  try {
    const lock = await lockClient.query<{ locked: boolean }>(
      "select pg_try_advisory_lock(hashtext($1)) locked",
      [`provider-source-connector:${connectorId}`],
    );
    locked = lock.rows[0]?.locked === true;
    if (!locked) {
      return {
        connectorId,
        provider,
        discovered: 0,
        appended: 0,
        applied: 0,
        withheld: 0,
        restored: 0,
        checkpointAdvanced: false,
        health: "DEGRADED",
        errorCode: "PROVIDER_SYNC_ALREADY_RUNNING",
      };
    }

    const registration = await db.pool.query<ProviderConnectorRow>(
      `select r.id,r.space_id,r.vault_id,r.source_system,r.credential_ref,
              r.provider_config,c.provider_checkpoint_kind,
              c.provider_checkpoint_value
         from source_connector_registrations r
         join source_connector_checkpoints c on c.connector_id=r.id
        where r.id=$1 and r.state='ACTIVE'
          and r.connector_mode='PROVIDER_PULL'`,
      [connectorId],
    );
    const row = registration.rows[0];
    if (!row) throw new Error("PROVIDER_CONNECTOR_NOT_FOUND");
    provider = row.source_system;
    const port = (dependencies.providerPort ?? providerPort)(
      row,
      await withStoredCredentials(
        db,
        row.space_id,
        [row.credential_ref],
        environment,
      ),
    );
    const health = await port.health();
    if (health.state !== "AVAILABLE") {
      await updateProviderHealth(
        db,
        connectorId,
        health.state,
        health.reason ? safeErrorCode(health.reason) : "PROVIDER_UNAVAILABLE",
      );
      return {
        connectorId,
        provider,
        discovered: 0,
        appended: 0,
        applied: 0,
        withheld: 0,
        restored: 0,
        checkpointAdvanced: false,
        health: health.state,
        errorCode: health.reason
          ? safeErrorCode(health.reason)
          : "PROVIDER_UNAVAILABLE",
      };
    }

    const target = await port.checkpoint({
      spaceId: row.space_id,
      vaultId: row.vault_id,
    });
    const from =
      row.provider_checkpoint_kind && row.provider_checkpoint_value
        ? {
            kind: row.provider_checkpoint_kind,
            value: row.provider_checkpoint_value,
          }
        : undefined;

    const sequenceState = await db.pool.query<{ sequence: string | number }>(
      `select greatest(
           c.applied_sequence,
           coalesce((select max(e.sequence) from source_connector_events e
                     where e.connector_id=c.connector_id),0)
         ) sequence
         from source_connector_checkpoints c
        where c.connector_id=$1`,
      [connectorId],
    );
    let discovered = 0;
    let appended = 0;
    let applied = 0;
    let withheld = 0;
    let restored = 0;
    let highestSequence = Number(sequenceState.rows[0]?.sequence ?? 0);

    // Pulled objects, explicit deletions and restores found by rechecks all
    // enter the same sequenced inbox, so one apply order governs them.
    const appendObservation = async (
      object: SourceConnectorObject,
      restoresSourceSequence?: number,
    ): Promise<boolean> => {
      const receipt = await (
        dependencies.appendEvent ?? appendProviderSourceConnectorEvent
      )(
        db,
        providerObservationEvent(
          connectorId,
          provider,
          object,
          target.value,
          restoresSourceSequence,
        ),
      );
      highestSequence = Math.max(highestSequence, receipt.sequence);
      if (!receipt.duplicate) appended += 1;
      return !receipt.duplicate;
    };
    const applyPending = async (): Promise<void> => {
      for (;;) {
        const result = await (
          dependencies.applyNextEvent ?? applyNextSourceConnectorEvent
        )(db, { connectorId });
        if (!result) break;
        applied += 1;
      }
    };
    const markChecked = async (objectId: string): Promise<void> => {
      await db.pool.query(
        `update source_connector_objects
            set provider_last_checked_at=now()
          where connector_id=$1 and object_id=$2`,
        [connectorId, objectId],
      );
    };

    for await (const object of port.pull({
      scope: { spaceId: row.space_id, vaultId: row.vault_id },
      ...(from ? { from } : {}),
      target,
      pageSize: 50,
    })) {
      discovered += 1;
      await appendObservation(object);
    }
    await applyPending();

    let recheckHealth: ProviderHealthState = "AVAILABLE";
    let recheckErrorCode: string | null = null;
    if (port.fetchById) {
      const appendedBeforeRecheck = appended;
      const recheckCandidates = await db.pool.query<{
        object_id: string;
        lifecycle: SourceConnectorObjectLifecycle;
        source_sequence: string | number;
      }>(
        `select o.object_id,o.lifecycle,o.source_sequence
           from source_connector_objects o
          where o.connector_id=$1
            and (
              o.lifecycle in ('ACTIVE','WITHHELD')
              or (
                o.lifecycle='DELETED_TOMBSTONE'
                and o.updated_at > now() - make_interval(days => $4)
              )
            )
            and (
              o.provider_last_checked_at is null
              or o.provider_last_checked_at < now() - make_interval(mins => $2)
            )
            and not exists(
              select 1
                from source_connector_events e
               where e.connector_id=o.connector_id
                 and e.object_id=o.object_id
                 and e.status='PENDING'
            )
          order by o.provider_last_checked_at asc nulls first,
                   o.updated_at,o.object_id
          limit $3`,
        [
          connectorId,
          PROVIDER_RECHECK_SPACING_MINUTES,
          PROVIDER_RECHECK_BATCH_SIZE,
          PROVIDER_TOMBSTONE_RECHECK_RETENTION_DAYS,
        ],
      );

      for (const candidate of recheckCandidates.rows) {
        try {
          const current = await port.fetchById({
            scope: { spaceId: row.space_id, vaultId: row.vault_id },
            objectId: candidate.object_id,
            checkpoint: target,
          });
          if (!current) {
            // Provider point reads are authorization-scoped: a missing
            // object can mean deletion, archival or lost visibility. Without
            // an explicit deletion signal the projection is withheld from
            // every serving path, kept for later rechecks, and the connector
            // stays healthy.
            if (
              candidate.lifecycle === "ACTIVE" &&
              (await (
                dependencies.withholdObject ??
                withholdProviderSourceConnectorObject
              )(db, {
                connectorId,
                objectId: candidate.object_id,
                sourceSequence: Number(candidate.source_sequence),
              }))
            ) {
              withheld += 1;
            }
          } else if (current.objectId !== candidate.object_id) {
            throw new Error("PROVIDER_OBJECT_IDENTITY_MISMATCH");
          } else if (current.operation === "DELETE") {
            // A tombstone the provider still reports deleted needs nothing
            // new; a provider without a deletion timestamp would otherwise
            // version every recheck as a fresh deletion.
            if (candidate.lifecycle !== "DELETED_TOMBSTONE") {
              await appendObservation(current);
            }
          } else if (candidate.lifecycle !== "ACTIVE") {
            // A visible, non-deleted point read proves a WITHHELD or
            // tombstoned projection is back. The restore names the projection
            // sequence it supersedes, so it applies even when the provider
            // version did not advance, and is fenced by any later event.
            if (
              await appendObservation(
                current,
                Number(candidate.source_sequence),
              )
            ) {
              restored += 1;
            }
          }
          await markChecked(candidate.object_id);
        } catch (error) {
          recheckHealth = "DEGRADED";
          recheckErrorCode = safeErrorCode(error);
          break;
        }
      }
      if (appended > appendedBeforeRecheck) await applyPending();
    }

    const unresolved = await db.pool.query<{ count: number }>(
      `select count(*)::int count
         from source_connector_events
        where connector_id=$1 and sequence<=$2
          and status<>'APPLIED'`,
      [connectorId, highestSequence],
    );
    const allEventsApplied = Number(unresolved.rows[0]?.count ?? 0) === 0;
    const checkpointAdvanced =
      allEventsApplied && recheckHealth === "AVAILABLE";
    const finalHealth: ProviderHealthState = checkpointAdvanced
      ? "AVAILABLE"
      : "DEGRADED";
    const finalErrorCode = !allEventsApplied
      ? "PROVIDER_EVENTS_UNAPPLIED"
      : recheckErrorCode;

    if (checkpointAdvanced) {
      await db.pool.query(
        `update source_connector_checkpoints
            set provider_checkpoint_kind=$2,
                provider_checkpoint_value=$3,
                provider_health=$4,
                provider_last_success_at=case when $4='AVAILABLE' then now()
                                              else provider_last_success_at end,
                provider_last_error_code=$5,
                updated_at=now()
          where connector_id=$1`,
        [connectorId, target.kind, target.value, finalHealth, finalErrorCode],
      );
      await updateLinkedProviderHealth(
        db,
        connectorId,
        finalHealth,
        finalErrorCode,
      );
    } else {
      await updateProviderHealth(
        db,
        connectorId,
        "DEGRADED",
        finalErrorCode ?? "PROVIDER_SYNC_DEGRADED",
      );
    }

    return {
      connectorId,
      provider,
      discovered,
      appended,
      applied,
      withheld,
      restored,
      checkpointAdvanced,
      health: finalHealth,
      errorCode: finalErrorCode,
    };
  } catch (error) {
    const errorCode = safeErrorCode(error);
    // An exhausted rate limit is a backoff, not an outage: the checkpoint is
    // held, so the next sync re-reads the same window.
    const health: ProviderHealthState =
      error instanceof ProviderRateLimitedError ? "DEGRADED" : "UNAVAILABLE";
    await updateProviderHealth(db, connectorId, health, errorCode).catch(
      () => undefined,
    );
    return {
      connectorId,
      provider,
      discovered: 0,
      appended: 0,
      applied: 0,
      withheld: 0,
      restored: 0,
      checkpointAdvanced: false,
      health,
      errorCode,
    };
  } finally {
    if (locked) {
      await lockClient
        .query("select pg_advisory_unlock(hashtext($1))", [
          `provider-source-connector:${connectorId}`,
        ])
        .catch(() => undefined);
    }
    lockClient.release();
  }
}

export async function syncConfiguredProviderConnectors(
  db: Postgres,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ProviderSyncResult[]> {
  const rows = await db.pool.query<{ id: string }>(
    `select id
       from source_connector_registrations
      where state='ACTIVE' and connector_mode='PROVIDER_PULL'
      order by id`,
  );
  const results: ProviderSyncResult[] = [];
  for (const row of rows.rows) {
    results.push(await syncProviderSourceConnector(db, row.id, environment));
  }
  return results;
}
