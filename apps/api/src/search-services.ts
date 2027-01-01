/**
 * The two parts of a search that a base may give to a hosted service, with a
 * key: the model of meaning and the one that puts the results in order. A key
 * goes only to the address it was given for, one of a closed list, and is
 * never returned, logged or audited.
 */
import {
  VaultRetrievalSettings,
  searchServiceAllowed,
  withoutTrailingSlash,
  type SearchTask,
  type VaultRerankService,
} from "@akp/contracts";
import {
  callVaultService,
  credentialStoreAvailable,
  documentsThatMayLeave,
  forgetUnusedVaultServices,
  forgetVaultServiceUse,
  saveVaultServiceKey,
  spaceModelResidency,
  vaultServiceKey,
  type Postgres,
  type PostgresQueryable,
} from "@akp/postgres";
import {
  ServiceCallError,
  serviceReranker,
  trySearchEmbedding,
  type BoundedCrossEncoderPort,
} from "@akp/retrieval";
import { residencyAllows } from "./model-roles.js";

const allowed = (task: SearchTask, baseUrl: string): boolean =>
  searchServiceAllowed(
    task,
    baseUrl,
    process.env.AKP_EVIDENCE_READER_ALLOWED_ENDPOINTS,
  );

type Keys = Partial<Record<SearchTask, string>>;

/** Settings with the keys that were pasted with them, kept apart. */
export function askedSettings(
  body: unknown,
): { settings: VaultRetrievalSettings; keys: Keys } | null {
  const { apiKeys, ...rest } = (body ?? {}) as { apiKeys?: unknown };
  const parsed = VaultRetrievalSettings.safeParse(rest);
  if (!parsed.success) return null;
  const keys: Keys = {};
  if (apiKeys !== undefined) {
    if (typeof apiKeys !== "object" || !apiKeys) return null;
    for (const [name, value] of Object.entries(apiKeys)) {
      const task =
        name === "embedding"
          ? "EMBEDDING"
          : name === "rerank"
            ? "RERANKER"
            : null;
      const key = typeof value === "string" ? value.trim() : "";
      if (!task || !/^[\x21-\x7e]{8,4000}$/u.test(key)) return null;
      keys[task] = key;
    }
  }
  return { settings: parsed.data, keys };
}

interface Choice {
  task: SearchTask;
  baseUrl: string;
  model: string;
}

function choicesOf(settings: VaultRetrievalSettings): Choice[] {
  const { embedding, rerank } = settings;
  return [
    ...(embedding?.providerKind === "OPENAI_COMPATIBLE"
      ? [
          {
            task: "EMBEDDING" as const,
            baseUrl: withoutTrailingSlash(embedding.baseUrl),
            model: embedding.model,
          },
        ]
      : []),
    ...(rerank?.enabled && rerank.service
      ? [
          {
            task: "RERANKER" as const,
            baseUrl: withoutTrailingSlash(rerank.service.baseUrl),
            model: rerank.service.model,
          },
        ]
      : []),
  ];
}

const idOf = ({ baseUrl, model }: Choice): string => `${baseUrl} ${model}`;

/** Codes a person can act on, as the models of the tasks say them. */
const ANSWERS: Record<string, string> = {
  MODEL_PROVIDER_401: "MODEL_KEY_REFUSED",
  MODEL_PROVIDER_403: "MODEL_KEY_REFUSED",
  MODEL_PROVIDER_404: "MODEL_NOT_IN_SERVICE",
  MODEL_UNREACHABLE: "PROVIDER_UNREACHABLE",
  MODEL_TIMEOUT: "PROVIDER_UNREACHABLE",
  EMBEDDING_MODEL_DIMENSIONS_MISMATCH: "EMBEDDING_MODEL_DIMENSIONS_MISMATCH",
};

export interface CheckedServices {
  settings: VaultRetrievalSettings;
  /** Pasted keys, by the address they are for. */
  newKeys: Array<{ baseUrl: string; apiKey: string }>;
  /** Parts whose model or key is another, or that no service does now. */
  changed: SearchTask[];
}

/**
 * Whether a base may have the services that were asked for, and whether they
 * work with their key: each new one is asked about a couple of words.
 */
export async function checkSearchServices(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    before: VaultRetrievalSettings;
    asked: { settings: VaultRetrievalSettings; keys: Keys };
    fetchImpl: typeof fetch;
  },
): Promise<CheckedServices | { status: number; code: string }> {
  const { settings, keys } = input.asked;
  const choices = choicesOf(settings);
  const had = new Map(
    choicesOf(input.before).map((choice) => [choice.task, idOf(choice)]),
  );
  if (choices.some(({ task, baseUrl }) => !allowed(task, baseUrl)))
    return { status: 400, code: "ENDPOINT_NOT_ALLOWED" };
  if (
    choices.length &&
    !residencyAllows(
      await spaceModelResidency(db, input.spaceId),
      "EXTERNAL_ALLOWED",
    )
  )
    return { status: 400, code: "MODEL_RESIDENCY_FORBIDS_PROVIDER" };
  // One key for each service, whichever part it was pasted in.
  const newKeys = new Map<string, string>();
  for (const { task, baseUrl } of choices) {
    const pasted = keys[task];
    if (pasted) newKeys.set(baseUrl, pasted);
  }
  if (newKeys.size && !credentialStoreAvailable())
    return { status: 503, code: "CREDENTIAL_STORE_UNAVAILABLE" };
  const checked: CheckedServices = {
    settings,
    newKeys: [...newKeys].map(([baseUrl, apiKey]) => ({ baseUrl, apiKey })),
    changed: [...had.keys()].filter(
      (task) => !choices.some((choice) => choice.task === task),
    ),
  };
  for (const choice of choices) {
    const { task, baseUrl, model } = choice;
    if (had.get(task) === idOf(choice) && !newKeys.has(baseUrl)) {
      // The size of its vectors was found out when it was chosen.
      if (task === "EMBEDDING")
        checked.settings = {
          ...checked.settings,
          embedding: input.before.embedding,
        };
      continue;
    }
    const apiKey =
      newKeys.get(baseUrl) ??
      (await vaultServiceKey(db, { ...input, baseUrl }).catch(() => undefined));
    if (!apiKey) return { status: 422, code: "MODEL_KEY_REQUIRED" };
    try {
      if (task === "EMBEDDING") {
        const dimensions = await trySearchEmbedding(
          { baseUrl, model },
          apiKey,
          { fetch: input.fetchImpl },
        );
        checked.settings = {
          ...checked.settings,
          embedding: {
            providerKind: "OPENAI_COMPATIBLE",
            baseUrl,
            model,
            dimensions,
          },
        };
      } else
        await serviceReranker(
          settings.rerank!.service!,
          (work) => work(apiKey),
          { fetch: input.fetchImpl },
        ).scoreMany("one", ["one", "two"]);
    } catch (error) {
      const code = error instanceof ServiceCallError ? error.code : "";
      return { status: 422, code: ANSWERS[code] ?? "MODEL_DID_NOT_ANSWER" };
    }
    checked.changed.push(task);
  }
  return checked;
}

/** Keeps the keys of what was saved and forgets those without use. */
export async function keepSearchServices(
  client: PostgresQueryable,
  input: {
    spaceId: string;
    vaultId: string;
    userId: string;
    checked: CheckedServices;
  },
): Promise<void> {
  for (const key of input.checked.newKeys)
    await saveVaultServiceKey(client, { ...input, ...key });
  for (const task of input.checked.changed)
    await forgetVaultServiceUse(client, input.vaultId, task);
  await forgetUnusedVaultServices(client, input.vaultId);
}

/** The hosted reranker of a base; what may not leave keeps its place. */
export const vaultServiceReranker =
  (db: Postgres, spaceId: string, vaultId: string) =>
  (service: VaultRerankService): BoundedCrossEncoderPort =>
    serviceReranker(
      service,
      (work) =>
        callVaultService(
          db,
          {
            spaceId,
            vaultId,
            task: "RERANKER",
            baseUrl: service.baseUrl,
            model: service.model,
            addressAllowed: allowed("RERANKER", service.baseUrl),
          },
          work,
        ),
      { mayRead: (documentIds) => documentsThatMayLeave(db, documentIds) },
    );
