import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** The variable of the server that holds the key: 32 bytes in hexadecimal. */
export const CREDENTIAL_KEY_VARIABLE = "AKP_CREDENTIALS_KEY";

export type ToolProvider = "jira" | "linear" | "github";
export type CredentialProvider = ToolProvider | "anthropic" | "model-service";

export interface StoredCredential {
  id: string;
  provider: CredentialProvider;
  account: string;
  checkedAt: Date;
}

/**
 * A stored credential is named like the variables that may also hold one, so
 * whoever uses a credential does not care where it is kept.
 */
export const storedCredentialRef = (id: string): string =>
  `STORED_${id.replaceAll("-", "").toUpperCase()}`;

const idOfRef = (reference: string): string | null => {
  const hex = /^STORED_([0-9A-F]{32})$/u.exec(reference)?.[1]?.toLowerCase();
  return hex
    ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u, "$1-$2-$3-$4-$5")
    : null;
};

function keyOf(environment: NodeJS.ProcessEnv): Buffer {
  const key = environment[CREDENTIAL_KEY_VARIABLE]?.trim() ?? "";
  if (!/^[0-9a-f]{64}$/iu.test(key))
    throw new Error("CREDENTIAL_STORE_UNAVAILABLE");
  return Buffer.from(key, "hex");
}

export const credentialStoreAvailable = (
  environment: NodeJS.ProcessEnv = process.env,
): boolean =>
  /^[0-9a-f]{64}$/iu.test(environment[CREDENTIAL_KEY_VARIABLE] ?? "");

/** Bound to its row and space: moved to another one, it does not open. */
const bindingOf = (id: string, spaceId: string) =>
  Buffer.from(`akp-credential:${id}:${spaceId}`.toLowerCase());

function seal(secret: string, key: Buffer, binding: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(binding);
  const text = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), text]);
}

function open(sealed: Buffer, key: Buffer, binding: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAAD(binding);
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([
    decipher.update(sealed.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

export async function saveProviderCredential(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    provider: CredentialProvider;
    secret: string;
    account: string;
    userId: string | null;
  },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into provider_credentials(id,space_id,provider,sealed,account,created_by)
     values($1,$2,$3,$4,$5,$6)`,
    [
      id,
      input.spaceId,
      input.provider,
      seal(input.secret, keyOf(environment), bindingOf(id, input.spaceId)),
      input.account,
      input.userId,
    ],
  );
  return storedCredentialRef(id);
}

/** Forgets credentials of a space that nothing uses any more. */
export async function forgetUnusedCredentials(
  client: PostgresQueryable,
  spaceId: string,
): Promise<void> {
  await client.query(
    `delete from provider_credentials p
      where p.space_id=$1
        and not exists (
          select 1 from source_connector_registrations r
           where r.credential_ref='STORED_'||upper(replace(p.id::text,'-',''))
              or r.provider_config->>'webhookSecretRef'='STORED_'||upper(replace(p.id::text,'-','')))
        and not exists (
          select 1 from ticket_write_back_connectors w
           where w.write_credential_ref='STORED_'||upper(replace(p.id::text,'-','')))
        and not exists (
          select 1 from space_model_roles m
           where m.credential_env='STORED_'||upper(replace(p.id::text,'-','')))`,
    [spaceId],
  );
}

/** Whose account each reference is; a variable of the server has none. */
export async function accountsOfCredentials(
  db: Postgres,
  references: readonly string[],
): Promise<Map<string, StoredCredential>> {
  const ids = references.flatMap((reference) => idOfRef(reference) ?? []);
  if (!ids.length) return new Map();
  const result = await db.pool.query<{
    id: string;
    provider: CredentialProvider;
    account: string;
    checked_at: Date;
  }>(
    `select id,provider,account,checked_at from provider_credentials
      where id=any($1::uuid[])`,
    [ids],
  );
  return new Map(
    result.rows.map((row) => [
      storedCredentialRef(row.id),
      {
        id: row.id,
        provider: row.provider,
        account: row.account,
        checkedAt: row.checked_at,
      },
    ]),
  );
}

/**
 * The environment with the stored credentials of these references opened. A
 * credential only opens for the space it was given to.
 */
export async function withStoredCredentials(
  db: Postgres,
  spaceId: string,
  references: ReadonlyArray<string | null | undefined>,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  const ids = references.flatMap((reference) =>
    reference ? (idOfRef(reference) ?? []) : [],
  );
  if (!ids.length) return environment;
  const result = await db.pool.query<{ id: string; sealed: Buffer }>(
    `select id,sealed from provider_credentials
      where id=any($1::uuid[]) and space_id=$2`,
    [ids, spaceId],
  );
  const opened: NodeJS.ProcessEnv = { ...environment };
  const key = keyOf(environment);
  for (const { id, sealed } of result.rows)
    opened[storedCredentialRef(id)] = open(sealed, key, bindingOf(id, spaceId));
  return opened;
}
