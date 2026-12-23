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
  ModelRole,
  isModelResidencyCompatible,
  modelRoleAcceptsProvider,
  modelRoleFromStored,
  modelRoleResidency,
  type ModelRoleSetting,
} from "@akp/contracts";
import {
  loadModelRoleRows,
  spaceModelResidency,
  type Postgres,
} from "@akp/postgres";
import { AnthropicAnswerWriter } from "./answer-writer-anthropic.js";
import { AssistantAnswerWriter } from "./answer-writer-assistant.js";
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
 * Whether a hosted Reader endpoint is one the deployment allows; compared
 * without trailing slashes, never by prefix.
 */
export function readerEndpointAllowed(
  baseUrl: string,
  allowed: readonly string[],
): boolean {
  const normalized = baseUrl.replace(/\/+$/u, "");
  return allowed.some((entry) => entry.replace(/\/+$/u, "") === normalized);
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
    !readerEndpointAllowed(setting.baseUrl, space.allowedEndpoints)
  )
    return "ENDPOINT_NOT_ALLOWED";
  return residencyAllows(space.residency, modelRoleResidency(setting))
    ? null
    : "MODEL_RESIDENCY_FORBIDS_PROVIDER";
}

/** Whether the role's credential is present, without revealing it. */
export function credentialPresent(setting: ModelRoleSetting): boolean {
  return setting.providerKind === "OLLAMA_LOCAL" ||
    setting.providerKind === "ASSISTANT"
    ? true
    : !!process.env[setting.credentialEnv]?.trim();
}

/**
 * Resolves a space's ANSWER_WRITER choice to a Writer. Instances are cached
 * per setting so a local model's single-flight guard and a hosted client are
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
    if (
      choice.providerKind === "OPENAI_COMPATIBLE" ||
      !credentialPresent(choice) ||
      !residencyAllows(residency, modelRoleResidency(choice))
    )
      throw new Error("ANSWER_WRITER_UNAVAILABLE");
    const key = JSON.stringify(choice);
    const cached = cache.get(key);
    if (cached) return cached;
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

interface OllamaTags {
  models?: Array<{ name?: string; model?: string; digest?: string }>;
}

export interface LocalModel {
  baseUrl: (typeof LOCAL_MODEL_BASE_URLS)[number];
  model: string;
  modelDigest: string;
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
        return models.flatMap(({ name, model, digest }) => {
          const label = name ?? model;
          return label && /^[a-f0-9]{64}$/u.test(digest ?? "")
            ? [{ baseUrl, model: label, modelDigest: digest! }]
            : [];
        });
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

/**
 * Checks that a choice can run on this deployment without sending any
 * knowledge: a local model must be installed with the pinned digest, and a
 * hosted provider's credential variable must be set.
 */
export async function verifyModelRole(
  setting: ModelRoleSetting,
  fetchImpl: typeof fetch = fetch,
  allowedReaderEndpoints: readonly string[] = [],
): Promise<{ ok: boolean; code: string }> {
  if (setting.providerKind === "OPENAI_COMPATIBLE") {
    if (!readerEndpointAllowed(setting.baseUrl, allowedReaderEndpoints))
      return { ok: false, code: "ENDPOINT_NOT_ALLOWED" };
    return credentialPresent(setting)
      ? { ok: true, code: "CREDENTIAL_PRESENT" }
      : { ok: false, code: "CREDENTIAL_MISSING" };
  }
  // There is nothing to call: it works when a person of the team connects one.
  if (setting.providerKind === "ASSISTANT")
    return { ok: true, code: "ASSISTANT_WHEN_CONNECTED" };
  if (setting.providerKind === "ANTHROPIC")
    return credentialPresent(setting)
      ? { ok: true, code: "CREDENTIAL_PRESENT" }
      : { ok: false, code: "CREDENTIAL_MISSING" };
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
