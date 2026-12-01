/**
 * Per-space model roles: which provider and model a team space uses for each
 * model-backed job. Only roles that the product actually runs are accepted
 * (today the answer Writer). Credentials stay in the server environment: a
 * setting may only name a provider-key variable, hosted providers keep their
 * official endpoint, and local providers are limited to loopback ports, so an
 * administrator cannot point a secret at an arbitrary destination.
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Postgres } from "@akp/postgres";
import { AnthropicAnswerWriter } from "./answer-writer-anthropic.js";
import {
  PinnedOllamaAnswerWriter,
  type AnswerWriterProvider,
} from "./answer-writer-ollama.js";

export const MODEL_ROLES = ["ANSWER_WRITER"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

const LOCAL_BASE_URLS = [
  "http://127.0.0.1:11434",
  "http://127.0.0.1:11439",
] as const;
/** Environment variables that may hold a provider key. */
const CREDENTIAL_ENV = /^(ANTHROPIC_API_KEY|AKP_[A-Z0-9_]{1,48}_API_KEY)$/u;

export const ModelRoleSetting = z.discriminatedUnion("providerKind", [
  z
    .object({
      providerKind: z.literal("OLLAMA_LOCAL"),
      model: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/u),
      modelDigest: z.string().regex(/^[a-f0-9]{64}$/u),
      baseUrl: z.enum(LOCAL_BASE_URLS).default("http://127.0.0.1:11434"),
      timeoutMs: z.number().int().min(1000).max(600000).optional(),
    })
    .strict(),
  z
    .object({
      providerKind: z.literal("ANTHROPIC"),
      model: z.string().regex(/^[a-z][a-z0-9.:-]{1,100}$/u),
      credentialEnv: z
        .string()
        .regex(CREDENTIAL_ENV)
        .default("ANTHROPIC_API_KEY"),
      effort: z.enum(["low", "medium", "high"]).optional(),
    })
    .strict(),
]);
export type ModelRoleSetting = z.infer<typeof ModelRoleSetting>;

interface RoleRow {
  role: ModelRole;
  provider_kind: "OLLAMA_LOCAL" | "ANTHROPIC";
  model: string;
  model_digest: string | null;
  base_url: string | null;
  credential_env: string | null;
  options: Record<string, unknown>;
  updated_at: string;
}

function rowToSetting(row: RoleRow): ModelRoleSetting | null {
  const parsed = ModelRoleSetting.safeParse(
    row.provider_kind === "OLLAMA_LOCAL"
      ? {
          providerKind: row.provider_kind,
          model: row.model,
          modelDigest: row.model_digest,
          baseUrl: row.base_url ?? undefined,
          ...(typeof row.options.timeoutMs === "number"
            ? { timeoutMs: row.options.timeoutMs }
            : {}),
        }
      : {
          providerKind: row.provider_kind,
          model: row.model,
          credentialEnv: row.credential_env ?? undefined,
          ...(typeof row.options.effort === "string"
            ? { effort: row.options.effort }
            : {}),
        },
  );
  return parsed.success ? parsed.data : null;
}

export async function loadModelRoles(
  db: Postgres,
  spaceId: string,
): Promise<
  Partial<Record<ModelRole, ModelRoleSetting & { updatedAt: string }>>
> {
  const result = await db.pool.query<RoleRow>(
    `select role,provider_kind,model,model_digest,base_url,credential_env,
            options,updated_at
       from space_model_roles where space_id=$1`,
    [spaceId],
  );
  const roles: Partial<
    Record<ModelRole, ModelRoleSetting & { updatedAt: string }>
  > = {};
  for (const row of result.rows) {
    const setting = rowToSetting(row);
    if (setting)
      roles[row.role] = { ...setting, updatedAt: String(row.updated_at) };
  }
  return roles;
}

export async function saveModelRole(
  db: Postgres,
  spaceId: string,
  role: ModelRole,
  setting: ModelRoleSetting | null,
  actorId: string,
): Promise<void> {
  if (!setting) {
    await db.pool.query(
      "delete from space_model_roles where space_id=$1 and role=$2",
      [spaceId, role],
    );
    return;
  }
  const local = setting.providerKind === "OLLAMA_LOCAL";
  await db.pool.query(
    `insert into space_model_roles(space_id,role,provider_kind,model,model_digest,
                                   base_url,credential_env,options,updated_at,updated_by)
     values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now(),$9)
     on conflict (space_id,role) do update
       set provider_kind=excluded.provider_kind, model=excluded.model,
           model_digest=excluded.model_digest, base_url=excluded.base_url,
           credential_env=excluded.credential_env, options=excluded.options,
           updated_at=now(), updated_by=excluded.updated_by`,
    [
      spaceId,
      role,
      setting.providerKind,
      setting.model,
      local ? setting.modelDigest : null,
      local ? setting.baseUrl : null,
      local ? null : setting.credentialEnv,
      JSON.stringify(
        local
          ? setting.timeoutMs
            ? { timeoutMs: setting.timeoutMs }
            : {}
          : setting.effort
            ? { effort: setting.effort }
            : {},
      ),
      actorId,
    ],
  );
}

/** Whether the role's credential is present, without revealing it. */
export function credentialPresent(setting: ModelRoleSetting): boolean {
  return setting.providerKind === "OLLAMA_LOCAL"
    ? true
    : !!process.env[setting.credentialEnv]?.trim();
}

/**
 * Resolves a space's ANSWER_WRITER choice to a Writer. Instances are cached
 * per setting so a local model's single-flight guard and a hosted client are
 * reused across requests. Returns undefined when the space has no choice, and
 * throws ANSWER_WRITER_UNAVAILABLE when the chosen credential is absent.
 */
export function createSpaceWriterResolver(db: Postgres, codeCommitSha: string) {
  const cache = new Map<string, AnswerWriterProvider>();
  return async (spaceId: string): Promise<AnswerWriterProvider | undefined> => {
    const setting = (await loadModelRoles(db, spaceId)).ANSWER_WRITER;
    if (!setting) return undefined;
    const { updatedAt: _updatedAt, ...choice } = setting;
    if (!credentialPresent(choice))
      throw new Error("ANSWER_WRITER_UNAVAILABLE");
    const key = JSON.stringify(choice);
    const cached = cache.get(key);
    if (cached) return cached;
    const writer =
      choice.providerKind === "OLLAMA_LOCAL"
        ? new PinnedOllamaAnswerWriter({
            model: choice.model,
            modelDigestSha256: choice.modelDigest,
            codeCommitSha,
            baseUrl: choice.baseUrl,
            ...(choice.timeoutMs ? { timeoutMs: choice.timeoutMs } : {}),
          })
        : new AnthropicAnswerWriter({
            model: choice.model,
            codeCommitSha,
            client: new Anthropic({
              apiKey: process.env[choice.credentialEnv],
            }),
            ...(choice.effort ? { effort: choice.effort } : {}),
          });
    cache.set(key, writer);
    return writer;
  };
}

/**
 * Checks that a choice can run on this deployment without sending any
 * knowledge: a local model must be installed with the pinned digest, and a
 * hosted provider's credential variable must be set.
 */
export async function verifyModelRole(
  setting: ModelRoleSetting,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; code: string }> {
  if (setting.providerKind === "ANTHROPIC")
    return credentialPresent(setting)
      ? { ok: true, code: "CREDENTIAL_PRESENT" }
      : { ok: false, code: "CREDENTIAL_MISSING" };
  try {
    const response = await fetchImpl(setting.baseUrl + "/api/tags", {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ok: false, code: "PROVIDER_UNREACHABLE" };
    const body = (await response.json()) as {
      models?: Array<{ name?: string; model?: string; digest?: string }>;
    };
    const model = body.models?.find(
      (entry) => entry.name === setting.model || entry.model === setting.model,
    );
    if (!model) return { ok: false, code: "MODEL_NOT_INSTALLED" };
    return model.digest === setting.modelDigest
      ? { ok: true, code: "MODEL_DIGEST_MATCHES" }
      : { ok: false, code: "MODEL_DIGEST_MISMATCH" };
  } catch {
    return { ok: false, code: "PROVIDER_UNREACHABLE" };
  }
}
