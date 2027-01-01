/**
 * Runtime side of per-space model roles: building the answer Writer a space
 * chose and checking a choice can run here. Only roles the product runs are
 * accepted (the answer Writer and source screening). Credentials stay in the
 * server environment: a setting may only name a provider-key variable, hosted providers keep their
 * official endpoint, and local providers are limited to loopback ports, so an
 * administrator cannot point a secret at an arbitrary destination.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
  LOCAL_MODEL_BASE_URLS,
  MODEL_SERVICES,
  ModelRole,
  isModelResidencyCompatible,
  modelRoleAcceptsProvider,
  modelRoleFromStored,
  modelRoleResidency,
  type ModelRoleSetting,
} from "@akp/contracts";
import {
  loadModelRoleRows,
  watchedModelCall,
  spaceModelResidency,
  withStoredCredentials,
  type Postgres,
} from "@akp/postgres";
import {
  OpenAICompatibleQueryCorrector,
  OpenAICompatibleQueryTranslator,
  type QueryCorrectorPort,
  type QueryTransformerPort,
} from "@akp/retrieval";
import { tryModel } from "./model-trial.js";
import { AnthropicAnswerWriter } from "./answer-writer-anthropic.js";
import { AssistantAnswerWriter } from "./answer-writer-assistant.js";
import { ServiceAnswerWriter } from "./answer-writer-service.js";
import {
  PinnedOllamaAnswerWriter,
  type AnswerWriterProvider,
} from "./answer-writer-ollama.js";

export const MODEL_ROLES = ModelRole.options;

/** The space's valid stored choices, by role. */
export async function loadModelRoles(
  db: Postgres,
  spaceId: string,
): Promise<
  Partial<Record<ModelRole, ModelRoleSetting & { updatedAt: string }>>
> {
  const roles: Partial<
    Record<ModelRole, ModelRoleSetting & { updatedAt: string }>
  > = {};
  for (const row of await loadModelRoleRows(db, spaceId)) {
    const parsed = modelRoleFromStored(row);
    if (parsed)
      roles[parsed.role] = { ...parsed.setting, updatedAt: parsed.updatedAt };
  }
  return roles;
}

/** Whether the space's model residency allows the provider to process text. */
export function residencyAllows(
  spaceResidency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null,
  providerResidency: "LOCAL_ONLY" | "EXTERNAL_ALLOWED",
): boolean {
  return isModelResidencyCompatible(
    spaceResidency ?? "LOCAL_ONLY",
    providerResidency,
  );
}

/**
 * Whether a key may be sent to an endpoint: a known service takes the keys
 * pasted for it, and any other must be one the deployment allows. Compared
 * without trailing slashes, never by prefix.
 */
export function endpointAllowed(
  setting: { baseUrl: string; credentialEnv: string },
  allowed: readonly string[],
): boolean {
  const same = (entry: string) =>
    entry.replace(/\/+$/u, "") === setting.baseUrl.replace(/\/+$/u, "");
  return (
    allowed.some(same) ||
    (setting.credentialEnv.startsWith("STORED_") &&
      MODEL_SERVICES.some(({ baseUrl }) => same(baseUrl)))
  );
}

/**
 * Why a space cannot use a choice for a role, or null when it can: the role
 * must run that provider, a hosted endpoint must be one the deployment
 * allows, and the space's residency must allow the provider. Saving a choice
 * and testing an unsaved one apply the same rules.
 */
export function modelRoleRejection(
  role: ModelRole,
  setting: ModelRoleSetting,
  space: {
    residency: "LOCAL_ONLY" | "ORG_APPROVED" | "EXTERNAL_ALLOWED" | null;
    allowedEndpoints: readonly string[];
  },
):
  | "MODEL_ROLE_PROVIDER_NOT_SUPPORTED"
  | "ENDPOINT_NOT_ALLOWED"
  | "MODEL_RESIDENCY_FORBIDS_PROVIDER"
  | null {
  if (!modelRoleAcceptsProvider(role, setting.providerKind))
    return "MODEL_ROLE_PROVIDER_NOT_SUPPORTED";
  if (
    setting.providerKind === "OPENAI_COMPATIBLE" &&
    !endpointAllowed(setting, space.allowedEndpoints)
  )
    return "ENDPOINT_NOT_ALLOWED";
  return residencyAllows(space.residency, modelRoleResidency(setting))
    ? null
    : "MODEL_RESIDENCY_FORBIDS_PROVIDER";
}

/** The key a choice runs with: pasted in the console, or a server variable. */
async function credentialOf(
  db: Postgres,
  spaceId: string,
  setting: ModelRoleSetting,
): Promise<string | undefined> {
  if (!("credentialEnv" in setting)) return undefined;
  const environment = await withStoredCredentials(db, spaceId, [
    setting.credentialEnv,
  ]).catch(() => process.env);
  return environment[setting.credentialEnv]?.trim() || undefined;
}

/** Whether the role's credential is present, without revealing it. */
export const credentialPresent = async (
  db: Postgres,
  spaceId: string,
  setting: ModelRoleSetting,
): Promise<boolean> =>
  !("credentialEnv" in setting) ||
  Boolean(await credentialOf(db, spaceId, setting));

/**
 * Asks a service whether it knows a key and has the model, without sending
 * any knowledge. A service that lists no models is taken at its word.
 */
export async function serviceKeyWorks(
  setting: Extract<
    ModelRoleSetting,
    { providerKind: "ANTHROPIC" | "OPENAI_COMPATIBLE" }
  >,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"WORKS" | "REFUSED" | "UNREACHABLE" | "NO_SUCH_MODEL"> {
  const anthropic = setting.providerKind === "ANTHROPIC";
  const base = anthropic ? "https://api.anthropic.com/v1" : setting.baseUrl;
  try {
    const list = `${base.replace(/\/+$/u, "")}/models${anthropic ? "?limit=1000" : ""}`;
    const response = await fetchImpl(list, {
      headers: anthropic
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      // Some answer a key they do not know with a plain 400.
      return [400, 401, 403].includes(response.status)
        ? "REFUSED"
        : "UNREACHABLE";
    const { data } = (await response.json().catch(() => ({}))) as {
      data?: Array<{ id?: unknown }>;
    };
    const known = Array.isArray(data)
      ? data.map(({ id }) => String(id).replace(/^models\//u, ""))
      : [];
    // Anthropic also takes shorter names than those it lists.
    const has = (name: string) =>
      known.some((id) => id === name || (anthropic && id.startsWith(name)));
    return !known.length || has(setting.model.replace(/^models\//u, ""))
      ? "WORKS"
      : "NO_SUCH_MODEL";
  } catch {
    return "UNREACHABLE";
  }
}

/** Languages a question is said in when its space has a translator. */
const TRANSLATED_TO = ["es", "en"] as const;

/** The same object, whose call to its model is kept as good or bad. */
function watched<
  K extends string,
  T extends Record<K, (...input: never[]) => Promise<unknown>>,
>(
  target: T,
  method: K,
  use: { db: Postgres; spaceId: string; role: ModelRole; model: string },
): T {
  return Object.create(target, {
    [method]: {
      value: (...input: never[]) =>
        watchedModelCall(use.db, use, () => target[method](...input)),
    },
  }) as T;
}

/** Where a chat model answers about a question, or undefined. */
async function chatOf(
  db: Postgres,
  spaceId: string,
  setting: ModelRoleSetting,
): Promise<
  | {
      baseUrl: string;
      model: string;
      apiKey?: string;
      timeoutMs?: number;
      jsonResponseFormat?: boolean;
    }
  | undefined
> {
  if (
    setting.providerKind === "ASSISTANT" ||
    !residencyAllows(
      await spaceModelResidency(db, spaceId),
      modelRoleResidency(setting),
    )
  )
    return undefined;
  if (setting.providerKind === "OLLAMA_LOCAL")
    return {
      baseUrl: setting.baseUrl,
      model: setting.model,
      ...(setting.timeoutMs ? { timeoutMs: setting.timeoutMs } : {}),
    };
  const apiKey = await credentialOf(db, spaceId, setting);
  return apiKey
    ? {
        baseUrl:
          setting.providerKind === "ANTHROPIC"
            ? "https://api.anthropic.com/v1"
            : setting.baseUrl,
        model: setting.model,
        apiKey,
        // Not every service takes this field; all take the instructions.
        jsonResponseFormat: false,
      }
    : undefined;
}

/**
 * The translator a space chose, or undefined. A question goes on in its own
 * words when the translator fails, so nothing here stops a search.
 */
export function createSpaceTranslatorResolver(db: Postgres) {
  return async (spaceId: string): Promise<QueryTransformerPort | undefined> => {
    const setting = (await loadModelRoles(db, spaceId)).QUERY_TRANSLATOR;
    const chat = setting && (await chatOf(db, spaceId, setting));
    return chat
      ? watched(
          new OpenAICompatibleQueryTranslator({
            ...chat,
            corpusLanguages: TRANSLATED_TO,
          }),
          "transform",
          { db, spaceId, role: "QUERY_TRANSLATOR", model: chat.model },
        )
      : undefined;
  };
}

/** The model a space chose for the words of a search nobody understood. */
export function createSpaceCorrectorResolver(db: Postgres) {
  return async (spaceId: string): Promise<QueryCorrectorPort | undefined> => {
    const setting = (await loadModelRoles(db, spaceId)).QUERY_CORRECTOR;
    const chat = setting && (await chatOf(db, spaceId, setting));
    return chat
      ? watched(new OpenAICompatibleQueryCorrector(chat), "propose", {
          db,
          spaceId,
          role: "QUERY_CORRECTOR",
          model: chat.model,
        })
      : undefined;
  };
}

/**
 * Resolves a space's ANSWER_WRITER choice to a Writer. Instances are cached
 * per setting so a local model's queue and a hosted client are
 * reused across requests. Returns undefined when the deployment Writer applies,
 * and throws ANSWER_WRITER_UNAVAILABLE when the chosen credential is absent or
 * the space's model residency does not allow the Writer that would run.
 */
export function createSpaceWriterResolver(
  db: Postgres,
  codeCommitSha: string,
  deploymentWriterResidency: "LOCAL_ONLY" | "EXTERNAL_ALLOWED",
) {
  const cache = new Map<string, AnswerWriterProvider>();
  return async (spaceId: string): Promise<AnswerWriterProvider | undefined> => {
    const residency = await spaceModelResidency(db, spaceId);
    const setting = (await loadModelRoles(db, spaceId)).ANSWER_WRITER;
    if (!setting) {
      if (!residencyAllows(residency, deploymentWriterResidency))
        throw new Error("ANSWER_WRITER_UNAVAILABLE");
      return undefined;
    }
    const { updatedAt: _updatedAt, ...choice } = setting;
    const apiKey = await credentialOf(db, spaceId, choice);
    if (
      ("credentialEnv" in choice && !apiKey) ||
      !residencyAllows(residency, modelRoleResidency(choice))
    )
      throw new Error("ANSWER_WRITER_UNAVAILABLE");
    const key = JSON.stringify(choice);
    // An assistant answers later: its work is counted where it waits.
    const kept = (each: AnswerWriterProvider) =>
      choice.providerKind === "ASSISTANT"
        ? each
        : watched(each, "generate", {
            db,
            spaceId,
            role: "ANSWER_WRITER",
            model: choice.model,
          });
    const cached = cache.get(key);
    if (cached) return kept(cached);
    const writer =
      choice.providerKind === "ASSISTANT"
        ? new AssistantAnswerWriter(codeCommitSha)
        : choice.providerKind === "OLLAMA_LOCAL"
          ? new PinnedOllamaAnswerWriter({
              model: choice.model,
              modelDigestSha256: choice.modelDigest,
              codeCommitSha,
              baseUrl: choice.baseUrl,
              ...(choice.timeoutMs ? { timeoutMs: choice.timeoutMs } : {}),
            })
          : choice.providerKind === "OPENAI_COMPATIBLE"
            ? new ServiceAnswerWriter({
                model: choice.model,
                baseUrl: choice.baseUrl,
                apiKey: apiKey!,
                codeCommitSha,
                timeoutMs: choice.timeoutMs,
              })
            : new AnthropicAnswerWriter({
                model: choice.model,
                codeCommitSha,
                client: new Anthropic({
                  apiKey,
                }),
                ...(choice.effort ? { effort: choice.effort } : {}),
              });
    cache.set(key, writer);
    return kept(writer);
  };
}

interface OllamaTags {
  models?: Array<{
    name?: string;
    model?: string;
    digest?: string;
    capabilities?: string[];
  }>;
}

export interface LocalModel {
  baseUrl: (typeof LOCAL_MODEL_BASE_URLS)[number];
  model: string;
  modelDigest: string;
  /** Whether it can look at a picture; absent when its server does not say. */
  seesPictures?: boolean;
  /** What it is for: writing, or only making vectors; absent when not said. */
  uses?: Array<"WRITING" | "VECTORS">;
}

/**
 * The models installed on the loopback servers a space may choose, so a
 * person picks one instead of copying its digest. A server that is not
 * running simply contributes none.
 */
export async function installedLocalModels(
  fetchImpl: typeof fetch = fetch,
): Promise<LocalModel[]> {
  const found = await Promise.all(
    LOCAL_MODEL_BASE_URLS.map(async (baseUrl): Promise<LocalModel[]> => {
      try {
        const response = await fetchImpl(baseUrl + "/api/tags", {
          signal: AbortSignal.timeout(1500),
        });
        if (!response.ok) return [];
        const { models = [] } = (await response.json()) as OllamaTags;
        return models.flatMap(({ name, model, digest, capabilities }) => {
          const label = name ?? model;
          if (!label || !/^[a-f0-9]{64}$/u.test(digest ?? "")) return [];
          return [
            {
              baseUrl,
              model: label,
              modelDigest: digest!,
              ...(capabilities
                ? {
                    seesPictures: capabilities.includes("vision"),
                    uses: [
                      ...(capabilities.includes("completion")
                        ? ["WRITING" as const]
                        : []),
                      ...(capabilities.includes("embedding")
                        ? ["VECTORS" as const]
                        : []),
                    ],
                  }
                : {}),
            },
          ];
        });
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

/**
 * Checks that a choice does its task here without sending any knowledge: a
 * local model must be installed with the pinned digest, a service must have
 * its key and the model, and either has to answer a small question.
 */
export async function verifyModelRole(
  db: Postgres,
  spaceId: string,
  role: ModelRole,
  setting: ModelRoleSetting,
  fetchImpl: typeof fetch = fetch,
  allowedEndpoints: readonly string[] = [],
): Promise<{ ok: boolean; code: string }> {
  if (setting.providerKind === "OPENAI_COMPATIBLE") {
    if (!endpointAllowed(setting, allowedEndpoints))
      return { ok: false, code: "ENDPOINT_NOT_ALLOWED" };
  }
  // There is nothing to call: it works when a person of the team connects one.
  if (setting.providerKind === "ASSISTANT")
    return { ok: true, code: "ASSISTANT_WHEN_CONNECTED" };
  if ("credentialEnv" in setting) {
    const apiKey = await credentialOf(db, spaceId, setting);
    return apiKey
      ? tryModel(role, setting, apiKey, fetchImpl)
      : { ok: false, code: "CREDENTIAL_MISSING" };
  }
  const installed = await localModelInstalled(setting, fetchImpl);
  return installed.ok ? tryModel(role, setting, "", fetchImpl) : installed;
}

/** Whether a local model is on its server, with the pinned digest. */
export async function localModelInstalled(
  setting: { baseUrl: string; model: string; modelDigest: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; code: string }> {
  try {
    const response = await fetchImpl(setting.baseUrl + "/api/tags", {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ok: false, code: "PROVIDER_UNREACHABLE" };
    const body = (await response.json()) as OllamaTags;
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

/** Whether its server says that a local model cannot look at pictures. */
export async function cannotSeePictures(
  setting: ModelRoleSetting,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (setting.providerKind !== "OLLAMA_LOCAL") return false;
  return (await installedLocalModels(fetchImpl)).some(
    ({ baseUrl, modelDigest, seesPictures }) =>
      baseUrl === setting.baseUrl &&
      modelDigest === setting.modelDigest &&
      seesPictures === false,
  );
}
