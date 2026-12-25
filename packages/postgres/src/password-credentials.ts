import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Postgres } from "./index.js";

/**
 * Local account passwords. A password is stored only as a scrypt hash in a
 * self-describing format, `scrypt$ln=<log2 N>,r=<r>,p=<p>$<salt>$<key>`, with
 * base64url salt and key, so parameters can be raised later without a schema
 * change: verification always uses the parameters recorded with the hash.
 *
 * Parameters: N = 2^17, r = 8, p = 1, a 16-byte random salt and a 32-byte
 * key. This is the OWASP Password Storage baseline for scrypt and needs
 * 128 * N * r = 128 MiB per hash; `PASSWORD_HASH_MAX_CONCURRENCY` bounds how
 * many run at once so a burst of sign-ins cannot exhaust memory.
 */
export const PASSWORD_HASH_PARAMETERS = Object.freeze({
  algorithm: "scrypt",
  logN: 17,
  r: 8,
  p: 1,
  saltBytes: 16,
  keyBytes: 32,
});

/** Hashes verified with parameters outside these bounds are refused. */
const PARAMETER_BOUNDS = Object.freeze({
  logN: [14, 20],
  r: [8, 16],
  p: [1, 4],
});

export const PASSWORD_HASH_MAX_CONCURRENCY = 2;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

interface ScryptParameters {
  logN: number;
  r: number;
  p: number;
}

let running = 0;
const waiting: Array<() => void> = [];

async function withHashSlot<T>(operation: () => Promise<T>): Promise<T> {
  if (running >= PASSWORD_HASH_MAX_CONCURRENCY)
    await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await operation();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

function derive(
  password: string,
  salt: Buffer,
  keyBytes: number,
  parameters: ScryptParameters,
): Promise<Buffer> {
  const N = 2 ** parameters.logN;
  return withHashSlot(
    () =>
      new Promise<Buffer>((resolve, reject) =>
        scrypt(
          normalizePassword(password),
          salt,
          keyBytes,
          {
            N,
            r: parameters.r,
            p: parameters.p,
            // Twice the working set so Node's own accounting never refuses it.
            maxmem: 256 * N * parameters.r,
          },
          (error, key) => (error ? reject(error) : resolve(key)),
        ),
      ),
  );
}

/** NFKC so the same password typed on different keyboards hashes the same. */
function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

/** Hashes a password with the current parameters and a fresh random salt. */
export async function hashPassword(password: string): Promise<string> {
  const { logN, r, p, saltBytes, keyBytes } = PASSWORD_HASH_PARAMETERS;
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt, keyBytes, { logN, r, p });
  return `scrypt$ln=${logN},r=${r},p=${p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export interface ParsedPasswordHash extends ScryptParameters {
  salt: Buffer;
  key: Buffer;
}

/** Parses a stored hash; null when it is not a well-formed, bounded scrypt hash. */
export function parsePasswordHash(encoded: string): ParsedPasswordHash | null {
  const match =
    /^scrypt\$ln=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/u.exec(
      encoded,
    );
  if (!match) return null;
  const logN = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);
  const within = (value: number, [min, max]: readonly number[]) =>
    Number.isInteger(value) && value >= min! && value <= max!;
  if (
    !within(logN, PARAMETER_BOUNDS.logN) ||
    !within(r, PARAMETER_BOUNDS.r) ||
    !within(p, PARAMETER_BOUNDS.p)
  )
    return null;
  const salt = Buffer.from(match[4]!, "base64url");
  const key = Buffer.from(match[5]!, "base64url");
  if (salt.length < 16 || key.length < 32 || key.length > 64) return null;
  return { logN, r, p, salt, key };
}

/**
 * Whether the password matches the stored hash, compared in constant time.
 * A missing or malformed hash still costs one full derivation (against a
 * fixed dummy hash), so the time taken does not reveal whether an account or
 * a password exists.
 */
export async function verifyPassword(
  password: string,
  encoded: string | null | undefined,
): Promise<boolean> {
  const parsed = encoded ? parsePasswordHash(encoded) : null;
  const target = parsed ?? (await dummyHash());
  const derived = await derive(password, target.salt, target.key.length, {
    logN: target.logN,
    r: target.r,
    p: target.p,
  });
  const equal =
    derived.length === target.key.length &&
    timingSafeEqual(derived, target.key);
  return Boolean(parsed) && equal;
}

let dummy: Promise<ParsedPasswordHash> | null = null;
function dummyHash(): Promise<ParsedPasswordHash> {
  dummy ??= hashPassword(randomBytes(32).toString("base64url")).then(
    (encoded) => parsePasswordHash(encoded)!,
  );
  return dummy;
}

/**
 * Common passwords and base words. A password is refused when, lower-cased,
 * it equals an entry, or when stripping digits and symbols from its ends
 * leaves an entry (`Password2024!!` or `qwerty123456`).
 */
const COMMON_PASSWORDS = new Set([
  "123456789012",
  "1234567890123",
  "12345678901234",
  "123123123123",
  "111111111111",
  "000000000000",
  "abcdefghijkl",
  "abc123abc123",
  "qwertyuiopas",
  "qwertyuiop12",
  "qwertyuiop123",
  "1q2w3e4r5t6y",
  "1qaz2wsx3edc",
  "zaq12wsxcde3",
  "asdfghjkl123",
  "iloveyou1234",
  "passwordpassword",
  "password1234",
  "password12345",
  "password123456",
  "letmeinletmein",
  "welcomewelcome",
  "changemechangeme",
  "correcthorsebatterystaple",
  "trustno1trustno1",
]);

const COMMON_BASE_WORDS = new Set([
  "password",
  "passw0rd",
  "p@ssw0rd",
  "p@ssword",
  "contrasena",
  "contraseña",
  "qwerty",
  "qwertyuiop",
  "asdfgh",
  "asdfghjkl",
  "zxcvbn",
  "letmein",
  "welcome",
  "bienvenido",
  "admin",
  "administrator",
  "administrador",
  "changeme",
  "secret",
  "secreto",
  "iloveyou",
  "monkey",
  "dragon",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "superman",
  "batman",
  "master",
  "shadow",
  "trustno1",
  "login",
  "default",
  "akp",
  "knowledge",
]);

export type PasswordPolicyViolation =
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_TOO_LONG"
  | "PASSWORD_TOO_COMMON"
  | "PASSWORD_CONTAINS_ACCOUNT_NAME";

/**
 * Length-based policy (NIST SP 800-63B): at least 12 and at most 256
 * characters after NFKC normalization, not a common password and not built
 * around the account's e-mail name. No composition rules.
 */
export function passwordPolicyViolations(
  password: string,
  account: { email?: string } = {},
): PasswordPolicyViolation[] {
  const normalized = normalizePassword(password);
  const length = [...normalized].length;
  const violations: PasswordPolicyViolation[] = [];
  if (length < PASSWORD_MIN_LENGTH) violations.push("PASSWORD_TOO_SHORT");
  if (length > PASSWORD_MAX_LENGTH) violations.push("PASSWORD_TOO_LONG");
  const lower = normalized.toLowerCase();
  const core = lower.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  const distinct = new Set(lower).size;
  if (
    COMMON_PASSWORDS.has(lower) ||
    COMMON_BASE_WORDS.has(core) ||
    distinct <= 2
  )
    violations.push("PASSWORD_TOO_COMMON");
  const name = account.email?.split("@")[0]?.toLowerCase() ?? "";
  if (name.length >= 3 && lower.includes(name))
    violations.push("PASSWORD_CONTAINS_ACCOUNT_NAME");
  return violations;
}

/** Normalized e-mail used for lookup and throttling. */
export function normalizeAccountEmail(email: string): string {
  return email.normalize("NFKC").trim().toLowerCase();
}

/** Stable hash identifying an account or address in throttle and audit rows. */
export function signInSubjectHash(
  scope: "ACCOUNT" | "ADDRESS",
  value: string,
): string {
  return createHash("sha256").update(`${scope}:${value}`).digest("hex");
}

export interface SignInAccount {
  id: string;
  email: string;
  passwordHash: string | null;
  /** The user's ACTIVE HUMAN principal; a session needs one. */
  principalId: string | null;
}

/** Looks up the account for an e-mail address, case-insensitively. */
export async function findSignInAccount(
  db: Postgres,
  email: string,
): Promise<SignInAccount | null> {
  const result = await db.pool.query<{
    id: string;
    email: string;
    password_hash: string | null;
    principal_id: string | null;
  }>(
    `select u.id,u.email,u.password_hash,
            (select p.id from principals p
              where p.user_id=u.id and p.kind='HUMAN' and p.state='ACTIVE'
              order by p.created_at limit 1) principal_id
       from users u
      where lower(u.email)=$1
      order by u.created_at
      limit 1`,
    [normalizeAccountEmail(email)],
  );
  const row = result.rows[0];
  return row
    ? {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        principalId: row.principal_id,
      }
    : null;
}

/**
 * Stores a new password hash for an account, revokes its open Web sessions
 * and clears its sign-in lockout. Returns null for an unknown e-mail.
 */
export async function setLocalAccountPassword(
  db: Postgres,
  input: { email: string; passwordHash: string },
): Promise<{
  userId: string;
  email: string;
  revokedWebSessions: number;
} | null> {
  if (!parsePasswordHash(input.passwordHash))
    throw new Error("PASSWORD_HASH_INVALID");
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const updated = await client.query<{ id: string; email: string }>(
      `update users set password_hash=$2,password_updated_at=now()
        where id=(select id from users where lower(email)=$1 order by created_at limit 1)
        returning id,email`,
      [normalizeAccountEmail(input.email), input.passwordHash],
    );
    const user = updated.rows[0];
    if (!user) {
      await client.query("rollback");
      return null;
    }
    const revoked = await client.query(
      "update web_sessions set revoked_at=now() where user_id=$1 and revoked_at is null",
      [user.id],
    );
    await client.query(
      "delete from sign_in_throttle where scope='ACCOUNT' and subject_hash=$1",
      [signInSubjectHash("ACCOUNT", normalizeAccountEmail(user.email))],
    );
    await client.query("commit");
    return {
      userId: user.id,
      email: user.email,
      revokedWebSessions: revoked.rowCount ?? 0,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Space roles an operator may give a person. */
export const SPACE_MEMBER_ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;
export type SpaceMemberRole = (typeof SPACE_MEMBER_ROLES)[number];

/**
 * Adds a person to a space: creates the account when the e-mail is new and
 * records the space role. Vault access stays a separate grant, and the
 * account has no password until the operator sets one. Adding an existing
 * member with the same role changes nothing.
 */
export async function addSpaceMember(
  db: Postgres,
  input: {
    email: string;
    displayName: string;
    spaceId: string;
    role: SpaceMemberRole;
  },
): Promise<{
  userId: string;
  email: string;
  spaceId: string;
  role: SpaceMemberRole;
  accountCreated: boolean;
  membershipCreated: boolean;
}> {
  if (!SPACE_MEMBER_ROLES.includes(input.role))
    throw new Error("SPACE_MEMBER_ROLE_INVALID");
  const email = normalizeAccountEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+$/u.test(email))
    throw new Error("ACCOUNT_EMAIL_INVALID");
  const displayName = input.displayName.normalize("NFKC").trim();
  if (!displayName || displayName.length > 200)
    throw new Error("ACCOUNT_DISPLAY_NAME_INVALID");
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const space = await client.query("select 1 from spaces where id=$1", [
      input.spaceId,
    ]);
    if (!space.rowCount) throw new Error("SPACE_NOT_FOUND");
    const existing = await client.query<{ id: string; email: string }>(
      "select id,email from users where lower(email)=$1 order by created_at limit 1",
      [email],
    );
    let user = existing.rows[0];
    const accountCreated = !user;
    if (!user) {
      const inserted = await client.query<{ id: string; email: string }>(
        "insert into users(email,display_name) values($1,$2) returning id,email",
        [email, displayName],
      );
      user = inserted.rows[0]!;
    }
    const membership = await client.query(
      `insert into memberships(user_id,space_id,role,path_prefix)
       values($1,$2,$3,null)
       on conflict(user_id,space_id,role,path_prefix) do nothing`,
      [user.id, input.spaceId, input.role],
    );
    await client.query("commit");
    return {
      userId: user.id,
      email: user.email,
      spaceId: input.spaceId,
      role: input.role,
      accountCreated,
      membershipCreated: (membership.rowCount ?? 0) > 0,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
