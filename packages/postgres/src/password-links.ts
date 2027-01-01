import type { Postgres } from "./index.js";
import { OrganizationError } from "./organizations.js";

const HOURS = 24;

/**
 * Whoever holds the link takes the account, so it is only for one that is of
 * this organization alone and signs in with a password: an account that also
 * is of another organization, that runs this one, or that signs in with the
 * one of a company is not this owner's to open.
 */
const MINE = `u.password_hash is not null
  and not exists(select 1 from user_identity_links l where l.user_id=u.id)
  and exists(select 1 from organization_memberships m
              where m.user_id=u.id and m.organization_id=$2 and m.role<>'OWNER')
  and not exists(select 1 from organization_memberships m
                  where m.user_id=u.id and m.organization_id<>$2)
  and not exists(select 1 from memberships m join spaces s on s.id=m.space_id
                  where m.user_id=u.id and s.organization_id<>$2)
  and not exists(select 1 from vault_memberships m
                   join vaults v on v.id=m.vault_id
                   join spaces s on s.id=v.space_id
                  where m.user_id=u.id and s.organization_id<>$2)`;

export async function createPasswordLink(
  db: Postgres,
  input: {
    userId: string;
    organizationId: string;
    createdBy: string;
    tokenHash: string;
  },
): Promise<{ expiresAt: Date }> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const person = await client.query(
      `select 1 from users u where u.id=$1 and ${MINE} for update of u`,
      [input.userId, input.organizationId],
    );
    if (!person.rowCount)
      throw new OrganizationError("PASSWORD_LINK_NOT_ALLOWED", 409);
    await client.query(
      "delete from password_links where user_id=$1 and used_at is null",
      [input.userId],
    );
    const made = await client.query<{ expires_at: Date }>(
      `insert into password_links(
         user_id,organization_id,token_hash,created_by_user_id,expires_at
       ) values($1,$2,$3,$4,now()+make_interval(hours => $5))
       returning expires_at`,
      [
        input.userId,
        input.organizationId,
        input.tokenHash,
        input.createdBy,
        HOURS,
      ],
    );
    await client.query("commit");
    return { expiresAt: made.rows[0]!.expires_at };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const OPEN = `from password_links k join users u on u.id=k.user_id
  where k.token_hash=$1 and k.used_at is null and k.expires_at>now()`;

/** Whose link it is. Used, replaced, out of date and never made look the same. */
export async function readPasswordLink(
  db: Postgres,
  tokenHash: string,
): Promise<{ email: string; expiresAt: Date }> {
  const { rows } = await db.pool.query<{ email: string; expiresAt: Date }>(
    `select u.email,k.expires_at "expiresAt" ${OPEN}`,
    [tokenHash],
  );
  if (!rows[0]) throw new OrganizationError("PASSWORD_LINK_NOT_VALID", 404);
  return rows[0];
}

/**
 * Uses the link up. What made it theirs to give has to hold still: someone who
 * has since joined another organization is not opened with it.
 */
export async function takePasswordLink(
  db: Postgres,
  tokenHash: string,
): Promise<{ userId: string; email: string; organizationId: string }> {
  const { rows } = await db.pool.query<{
    userId: string;
    email: string;
    organizationId: string;
  }>(
    `update password_links k set used_at=now()
       from users u
      where k.token_hash=$1 and k.used_at is null and k.expires_at>now()
        and u.id=k.user_id
        and ${MINE.replaceAll("$2", "k.organization_id")}
      returning u.id "userId",u.email,k.organization_id "organizationId"`,
    [tokenHash],
  );
  if (!rows[0]) throw new OrganizationError("PASSWORD_LINK_NOT_VALID", 404);
  return rows[0];
}
