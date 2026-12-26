import { actionSettingsOf } from "./ticket-write-back.js";
import type { Postgres } from "./index.js";
import {
  accountsOfCredentials,
  forgetUnusedCredentials,
  saveProviderCredential,
  type ToolProvider,
} from "./provider-credentials.js";
import { withPostgresTransaction } from "./transactions.js";

/** What a disconnected tool is left with: no variable has this name. */
const NO_CREDENTIAL = "DISCONNECTED";

export interface ToolConnection {
  id: string;
  spaceId: string;
  vaultId: string;
  provider: ToolProvider;
  key: string;
  active: boolean;
  connected: boolean;
  /** Null when its credential is a variable of the server. */
  account: string | null;
  config: Record<string, unknown>;
  health: string | null;
  lastSuccessAt: Date | null;
  lastErrorCode: string | null;
  objects: number;
  writing: {
    enabled: boolean;
    mode: "DRY_RUN" | "LIVE";
    account: string | null;
    /** Where it may create tickets. */
    targets: Array<{ id: string; name: string }>;
  } | null;
}

/** What was chosen for writing; GitHub starts from the repositories it reads. */
function writeTargets(row: {
  source_system: ToolProvider;
  provider_config: Record<string, unknown>;
  action_settings: unknown;
}): Array<{ id: string; name: string }> {
  const settings = actionSettingsOf(row.action_settings);
  const { repositories } = row.provider_config;
  const read =
    row.source_system === "github" && Array.isArray(repositories)
      ? repositories.map(String)
      : null;
  const chosen = settings.createIssueTargets;
  const targets = !read
    ? chosen
    : chosen.length
      ? chosen.filter((target) => read.includes(target))
      : read;
  return targets.map((id) => ({
    id,
    name: settings.createIssueTargetNames[id] ?? id,
  }));
}

/** The Jira, Linear and GitHub connections of these vaults. */
export async function listToolConnections(
  db: Postgres,
  input: { vaultIds: readonly string[]; id?: string },
): Promise<ToolConnection[]> {
  const result = await db.pool.query<{
    id: string;
    space_id: string;
    vault_id: string;
    source_system: ToolProvider;
    connector_key: string;
    state: string;
    credential_ref: string;
    provider_config: Record<string, unknown>;
    provider_health: string | null;
    provider_last_success_at: Date | null;
    provider_last_error_code: string | null;
    objects: number;
    enabled: boolean | null;
    mode: "DRY_RUN" | "LIVE";
    write_credential_ref: string | null;
    action_settings: unknown;
  }>(
    `select r.id,r.space_id,r.vault_id,r.source_system,r.connector_key,r.state,
            r.credential_ref,r.provider_config,c.provider_health,
            c.provider_last_success_at,c.provider_last_error_code,
            (select count(*)::int from source_connector_objects o
              where o.connector_id=r.id and o.lifecycle='ACTIVE') objects,
            w.enabled,w.mode,w.write_credential_ref,w.action_settings
       from source_connector_registrations r
       left join source_connector_checkpoints c on c.connector_id=r.id
       left join ticket_write_back_connectors w on w.connector_id=r.id
      where r.vault_id=any($1::uuid[]) and r.connector_mode='PROVIDER_PULL'
        and ($2::uuid is null or r.id=$2)
      order by r.created_at`,
    [input.vaultIds, input.id ?? null],
  );
  const accounts = await accountsOfCredentials(
    db,
    result.rows.flatMap((row) => [
      row.credential_ref,
      row.write_credential_ref ?? "",
    ]),
  );
  return result.rows.map((row) => ({
    id: row.id,
    spaceId: row.space_id,
    vaultId: row.vault_id,
    provider: row.source_system,
    key: row.connector_key,
    active: row.state === "ACTIVE",
    connected: row.credential_ref !== NO_CREDENTIAL,
    account: accounts.get(row.credential_ref)?.account ?? null,
    config: row.provider_config,
    health: row.provider_health,
    lastSuccessAt: row.provider_last_success_at,
    lastErrorCode: row.provider_last_error_code,
    objects: row.objects,
    writing: row.write_credential_ref
      ? {
          enabled: row.enabled === true,
          mode: row.mode,
          account: accounts.get(row.write_credential_ref)?.account ?? null,
          targets: writeTargets(row),
        }
      : null,
  }));
}

/**
 * Changes a connection: another account, other places, paused or resumed.
 * Another account reads everything again, because what it may see is not what
 * the one before saw.
 */
export async function updateToolConnection(
  db: Postgres,
  input: {
    id: string;
    spaceId: string;
    provider: ToolProvider;
    credential?: { secret: string; account: string };
    config?: Record<string, unknown>;
    active?: boolean;
    userId: string;
  },
): Promise<void> {
  await withPostgresTransaction(db, async (client) => {
    const reference = input.credential
      ? await saveProviderCredential(client, {
          spaceId: input.spaceId,
          provider: input.provider,
          ...input.credential,
          userId: input.userId,
        })
      : null;
    await client.query(
      `update source_connector_registrations
          set credential_ref=coalesce($2,credential_ref),
              provider_config=coalesce($3::jsonb,provider_config),
              state=coalesce($4,state),
              updated_at=now()
        where id=$1`,
      [
        input.id,
        reference,
        input.config ? JSON.stringify(input.config) : null,
        input.active === undefined
          ? null
          : input.active
            ? "ACTIVE"
            : "DISABLED",
      ],
    );
    if (reference || input.config)
      await client.query(
        `update source_connector_checkpoints
            set provider_checkpoint_kind=null,provider_checkpoint_value=null,
                provider_health='AVAILABLE',provider_last_error_code=null
          where connector_id=$1`,
        [input.id],
      );
    await forgetUnusedCredentials(client, input.spaceId);
  });
}

/**
 * Stops reading and writing and forgets the credentials. What it brought
 * stays, marked with its source, until somebody removes it.
 */
export async function disconnectTool(
  db: Postgres,
  input: { id: string; spaceId: string },
): Promise<void> {
  await withPostgresTransaction(db, async (client) => {
    await client.query(
      `update source_connector_registrations
          set state='DISABLED',credential_ref=$2,updated_at=now(),
              provider_config=provider_config-'webhookSecretRef'
        where id=$1`,
      [input.id, NO_CREDENTIAL],
    );
    await client.query(
      "delete from ticket_write_back_connectors where connector_id=$1",
      [input.id],
    );
    await forgetUnusedCredentials(client, input.spaceId);
  });
}
