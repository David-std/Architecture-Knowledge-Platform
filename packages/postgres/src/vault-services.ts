import type { Postgres } from "./index.js";
import { admitPaidCall, modelErrorCode } from "./model-role-state.js";
import {
  saveProviderCredential,
  withStoredCredentials,
} from "./provider-credentials.js";
import { spaceModelResidency } from "./model-roles.js";
import type { PostgresQueryable } from "./transactions.js";

/** The parts of a search a service may do, as `@akp/contracts` names them. */
type SearchTask = "EMBEDDING" | "RERANKER";

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/u, "");

export interface VaultServiceUse {
  spaceId: string;
  vaultId: string;
  task: SearchTask;
  baseUrl: string;
  model: string;
  /** Whether keys may go there: `searchServiceAllowed` of `@akp/contracts`. */
  addressAllowed: boolean;
}

/** The key a base has for a service, or undefined. */
export async function vaultServiceKey(
  db: Postgres,
  use: Pick<VaultServiceUse, "spaceId" | "vaultId" | "baseUrl">,
): Promise<string | undefined> {
  const { rows } = await db.pool.query<{ credential_ref: string }>(
    `select k.credential_ref from vault_service_keys k
       join vaults v on v.id=k.vault_id
      where k.vault_id=$1 and v.space_id=$2 and k.base_url=$3`,
    [use.vaultId, use.spaceId, withoutTrailingSlash(use.baseUrl)],
  );
  const reference = rows[0]?.credential_ref;
  return reference
    ? (await withStoredCredentials(db, use.spaceId, [reference]))[reference]
    : undefined;
}

/**
 * One call to the service that does a part of the search of a base. What the
 * space allows, the address and the key are looked at each time, so taking
 * any of them away stops the next call. It counts in the monthly limit, and
 * how it went is kept.
 */
export async function callVaultService<T>(
  db: Postgres,
  use: VaultServiceUse,
  work: (apiKey: string) => Promise<T>,
): Promise<T> {
  try {
    if (!use.addressAllowed) throw new Error("ENDPOINT_NOT_ALLOWED");
    if ((await spaceModelResidency(db, use.spaceId)) !== "EXTERNAL_ALLOWED")
      throw new Error("MODEL_RESIDENCY_FORBIDS_PROVIDER");
    const apiKey = await vaultServiceKey(db, use);
    if (!apiKey) throw new Error("MODEL_KEY_UNAVAILABLE");
    await admitPaidCall(db, use.spaceId);
    const done = await work(apiKey);
    await recordVaultServiceUse(db, use);
    return done;
  } catch (error) {
    await recordVaultServiceUse(db, use, modelErrorCode(error));
    throw error;
  }
}

async function recordVaultServiceUse(
  db: Postgres,
  use: VaultServiceUse,
  error: string | null = null,
): Promise<void> {
  await db.pool
    .query(
      `insert into vault_service_uses(
         vault_id,task,model,last_ok_at,last_failed_at,last_error)
       values($1,$2,$3,case when $4::text is null then now() end,
              case when $4 is not null then now() end,$4)
       on conflict(vault_id,task) do update set
         model=excluded.model,
         last_ok_at=coalesce(excluded.last_ok_at,vault_service_uses.last_ok_at),
         last_failed_at=coalesce(excluded.last_failed_at,
                                 vault_service_uses.last_failed_at),
         last_error=coalesce(excluded.last_error,vault_service_uses.last_error)`,
      [use.vaultId, use.task, use.model, error],
    )
    // The search matters more than keeping how it went.
    .catch(() => undefined);
}

/** Keeps the key of a base for a service, instead of the one it had. */
export async function saveVaultServiceKey(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    vaultId: string;
    baseUrl: string;
    apiKey: string;
    userId: string | null;
  },
): Promise<void> {
  const at = [input.vaultId, withoutTrailingSlash(input.baseUrl)];
  await client.query(
    `with gone as (
       delete from vault_service_keys where vault_id=$1 and base_url=$2
       returning credential_ref)
     delete from provider_credentials p using gone
      where 'STORED_'||upper(replace(p.id::text,'-',''))=gone.credential_ref`,
    at,
  );
  const reference = await saveProviderCredential(client, {
    spaceId: input.spaceId,
    provider: "model-service",
    secret: input.apiKey,
    account: `…${input.apiKey.slice(-4)}`,
    userId: input.userId,
  });
  await client.query(
    `insert into vault_service_keys(vault_id,base_url,credential_ref)
     values($1,$2,$3)`,
    [...at, reference],
  );
}

/**
 * Forgets the keys of a base that neither its settings nor the index it is
 * searched with use, and how a part went that no service does any more.
 */
export async function forgetUnusedVaultServices(
  client: PostgresQueryable,
  vaultId: string,
): Promise<void> {
  await client.query(
    `with gone as (
       delete from vault_service_keys k using vaults v
        where k.vault_id=$1 and v.id=k.vault_id
          and k.base_url is distinct from
              rtrim(v.retrieval_config#>>'{settings,embedding,baseUrl}','/')
          and k.base_url is distinct from
              rtrim(v.retrieval_config#>>'{settings,rerank,service,baseUrl}','/')
          and not exists (
            select 1 from embedding_generations g
             where g.vault_id=k.vault_id and g.status='ACTIVE'
               and g.configuration_version='service-v1@'||k.base_url)
       returning k.credential_ref)
     delete from provider_credentials p using gone
      where 'STORED_'||upper(replace(p.id::text,'-',''))=gone.credential_ref`,
    [vaultId],
  );
}

/** Forgets how a part went, when its model or its key change. */
export async function forgetVaultServiceUse(
  client: PostgresQueryable,
  vaultId: string,
  task: SearchTask,
): Promise<void> {
  await client.query(
    "delete from vault_service_uses where vault_id=$1 and task=$2",
    [vaultId, task],
  );
}

/** Of some documents, those whose text may be sent to a service. */
export async function documentsThatMayLeave(
  db: Postgres,
  documentIds: readonly string[],
): Promise<Set<string>> {
  const { rows } = await db.pool.query<{ id: string }>(
    `select d.id::text id from knowledge_documents d
      where d.id::text=any($1::text[])
        and not exists (select 1 from documents_kept_here k
                         where k.document_id=d.id)`,
    [[...new Set(documentIds)]],
  );
  return new Set(rows.map(({ id }) => id));
}

/** How many passages of a base are not sent to the service of its vectors. */
export async function passagesKeptHere(
  db: Postgres,
  vaultId: string,
): Promise<number> {
  const { rows } = await db.pool.query<{ kept: number }>(
    `select count(*)::int kept
       from knowledge_units u
       join knowledge_documents d on d.id=u.document_id
       join vault_index_revisions i
         on i.vault_id=u.vault_id and i.corpus_revision=u.corpus_revision
      where u.vault_id=$1 and u.embedding_eligible
        and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
        and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
        and d.refresh_status not in ('STALE_BLOCKED','INVALID')
        and exists (select 1 from documents_kept_here k
                     where k.document_id=d.id)`,
    [vaultId],
  );
  return rows[0]?.kept ?? 0;
}

/** For which addresses a base has a key and since when, never the keys. */
export async function readVaultServiceKeys(
  db: Postgres,
  vaultId: string,
): Promise<Array<{ baseUrl: string; savedAt: Date }>> {
  const { rows } = await db.pool.query<{ baseUrl: string; savedAt: Date }>(
    `select k.base_url "baseUrl",p.checked_at "savedAt"
       from vault_service_keys k join provider_credentials p
         on k.credential_ref='STORED_'||upper(replace(p.id::text,'-',''))
      where k.vault_id=$1 order by 1`,
    [vaultId],
  );
  return rows;
}

/** A part of the search of a base that a service does, and how it goes. */
export interface VaultServiceState {
  spaceId: string;
  vaultId: string;
  vaultName: string;
  role: SearchTask;
  model: string;
  baseUrl: string;
  lastOkAt: Date | null;
  lastFailedAt: Date | null;
  lastError: string | null;
}

/** What the services chosen by some bases do, by base and part. */
export async function readVaultServices(
  db: Postgres,
  scope: { spaceIds: readonly string[]; vaultIds?: readonly string[] },
): Promise<VaultServiceState[]> {
  const { rows } = await db.pool.query<VaultServiceState>(
    `select v.space_id "spaceId",v.id "vaultId",v.name "vaultName",
            c.role,c.chosen->>'model' model,c.chosen->>'baseUrl' "baseUrl",
            u.last_ok_at "lastOkAt",u.last_failed_at "lastFailedAt",
            u.last_error "lastError"
       from vaults v
       cross join lateral (values
         ('EMBEDDING',v.retrieval_config#>'{settings,embedding}'),
         ('RERANKER',case when v.retrieval_config#>>'{settings,rerank,enabled}'='true'
                          then v.retrieval_config#>'{settings,rerank,service}' end)
       ) c(role,chosen)
       left join vault_service_uses u
         on u.vault_id=v.id and u.task=c.role and u.model=c.chosen->>'model'
      where v.space_id=any($1::uuid[]) and v.enabled
        and ($2::uuid[] is null or v.id=any($2::uuid[]))
        and (c.role='RERANKER' and jsonb_typeof(c.chosen)='object'
             or c.chosen->>'providerKind'='OPENAI_COMPATIBLE')
      order by v.name,c.role`,
    [scope.spaceIds, scope.vaultIds ?? null],
  );
  return rows;
}

export const vaultServiceFails = ({
  lastOkAt,
  lastFailedAt,
}: Pick<VaultServiceState, "lastOkAt" | "lastFailedAt">): boolean =>
  !!lastFailedAt && (!lastOkAt || lastOkAt < lastFailedAt);
