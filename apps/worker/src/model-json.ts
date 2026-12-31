/**
 * One structured call to the model a space assigned to a role: a fixed system
 * prompt, the untrusted document as the user message, and a JSON schema the
 * answer must follow. Shared by source screening and document classification
 * so both use the same pinned local models and the same hosted client.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ModelRole, ModelRoleSetting } from "@akp/contracts";
import { observeProviderCall } from "@akp/observability";
import { ChatJsonModel, type ChatFetch } from "@akp/retrieval";
import {
  askAssistant,
  watchedModelCall,
  withStoredCredentials,
  type Postgres,
} from "@akp/postgres";

export interface ModelIdentity {
  providerKind:
    "OLLAMA_LOCAL" | "ANTHROPIC" | "OPENAI_COMPATIBLE" | "ASSISTANT";
  model: string;
  modelDigest?: string;
}

/** A picture that goes with a call, for a model that can see. */
export interface ModelImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  data: string;
}

export interface JsonModel {
  identity: ModelIdentity;
  complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    image?: ModelImage,
  ): Promise<unknown>;
  /** The same model, told what the next calls are about. */
  about?(subject: { vaultId: string; title: string }): JsonModel;
}

/**
 * A call that was not made now: its request was handed to someone who will
 * answer it later. Unlike a failure it records nothing, so the same call is
 * made again on a later pass.
 */
export class ModelCallDeferred extends Error {
  constructor() {
    super("MODEL_CALL_DEFERRED");
    this.name = "ModelCallDeferred";
  }
}

/**
 * The assistant of someone on the team does the call when it next works. The
 * first time it is left for them, and the call is made again on a later pass.
 */
export class AssistantJsonModel implements JsonModel {
  readonly identity: ModelIdentity = {
    providerKind: "ASSISTANT",
    model: "assistant",
  };

  constructor(
    private readonly queue: { db: Postgres; spaceId: string; role: ModelRole },
    private readonly subject?: { vaultId: string; title: string },
  ) {}

  about(subject: { vaultId: string; title: string }): JsonModel {
    return new AssistantJsonModel(this.queue, subject);
  }

  async complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.subject) throw new Error("ASSISTANT_TASK_SUBJECT_REQUIRED");
    const { answer } = await askAssistant(this.queue.db, {
      spaceId: this.queue.spaceId,
      vaultId: this.subject.vaultId,
      role: this.queue.role,
      title: this.subject.title,
      instructions: system,
      material: user,
      answerSchema: schema,
      requestedBy: null,
    });
    if (answer === null) throw new ModelCallDeferred();
    return answer;
  }
}

/** What a rewritten page of a document takes, and no less for the others. */
const LONGEST_ANSWER_TOKENS = 8192;
/** About three signs make a token; a picture takes some two thousand. */
const roomFor = (text: string, image: boolean) =>
  image && text.length > 6_000 ? 16_384 : 8192;

/** The exact `/api/chat` body of one structured call to a local model. */
export function ollamaJsonRequestBody(
  model: string,
  system: string,
  user: string,
  schema: Record<string, unknown>,
  image?: ModelImage,
): string {
  return JSON.stringify({
    model,
    stream: false,
    format: schema,
    options: {
      temperature: 0,
      seed: 7,
      num_ctx: roomFor(system + user, Boolean(image)),
    },
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: user,
        ...(image ? { images: [image.data] } : {}),
      },
    ],
  });
}

/** Reads the model's text the way a live response is read. */
export function parseJsonModelText(content: string): unknown {
  return JSON.parse(content);
}

export class OllamaJsonModel implements JsonModel {
  readonly identity: ModelIdentity;
  private digestChecked = false;

  constructor(
    private readonly setting: Extract<
      ModelRoleSetting,
      { providerKind: "OLLAMA_LOCAL" }
    >,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.identity = {
      providerKind: "OLLAMA_LOCAL",
      model: setting.model,
      modelDigest: setting.modelDigest,
    };
  }

  private async assertPinnedDigest(): Promise<void> {
    if (this.digestChecked) return;
    const response = await this.fetchImpl(`${this.setting.baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = (await response.json()) as {
      models?: Array<{ name?: string; model?: string; digest?: string }>;
    };
    const installed = body.models?.find(
      (entry) =>
        entry.name === this.setting.model || entry.model === this.setting.model,
    );
    if (installed?.digest !== this.setting.modelDigest)
      throw new Error("MODEL_DIGEST_MISMATCH");
    this.digestChecked = true;
  }

  async complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    image?: ModelImage,
  ): Promise<unknown> {
    await this.assertPinnedDigest();
    const response = await this.fetchImpl(`${this.setting.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.setting.timeoutMs ?? 120_000),
      body: ollamaJsonRequestBody(
        this.setting.model,
        system,
        user,
        schema,
        image,
      ),
    });
    if (!response.ok) throw new Error(`MODEL_PROVIDER_${response.status}`);
    const body = (await response.json()) as { message?: { content?: string } };
    return parseJsonModelText(body.message?.content ?? "");
  }
}

export class AnthropicJsonModel implements JsonModel {
  readonly identity: ModelIdentity;

  constructor(
    private readonly setting: Extract<
      ModelRoleSetting,
      { providerKind: "ANTHROPIC" }
    >,
    private readonly client: Pick<Anthropic, "messages"> = new Anthropic({
      apiKey: process.env[setting.credentialEnv],
    }),
  ) {
    this.identity = { providerKind: "ANTHROPIC", model: setting.model };
  }

  async complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    image?: ModelImage,
  ): Promise<unknown> {
    const response = await this.client.messages.create({
      model: this.setting.model,
      max_tokens: LONGEST_ANSWER_TOKENS,
      system,
      messages: [
        {
          role: "user",
          content: image
            ? [
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: image.mediaType,
                    data: image.data,
                  },
                },
                { type: "text", text: user },
              ]
            : user,
        },
      ],
      output_config: {
        effort: this.setting.effort ?? "low",
        format: { type: "json_schema", schema },
      },
    });
    if (response.stop_reason !== "end_turn")
      throw new Error(
        `MODEL_NOT_COMPLETED_${String(response.stop_reason).toUpperCase()}`,
      );
    return JSON.parse(
      response.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join(""),
    );
  }
}

/** Any service that speaks chat completions. */
export class ServiceJsonModel implements JsonModel {
  readonly identity: ModelIdentity;
  private readonly model: ChatJsonModel;

  constructor(
    setting: Extract<ModelRoleSetting, { providerKind: "OPENAI_COMPATIBLE" }>,
    apiKey: string,
    fetchImpl?: ChatFetch,
  ) {
    this.identity = {
      providerKind: setting.providerKind,
      model: setting.model,
    };
    this.model = new ChatJsonModel({
      baseUrl: setting.baseUrl,
      model: setting.model,
      apiKey,
      timeoutMs: setting.timeoutMs,
      fetch: fetchImpl,
    });
  }

  async complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    image?: ModelImage,
  ): Promise<unknown> {
    return JSON.parse(
      (await this.model.answer(system, user, schema, image)).text,
    );
  }
}

/** The space's model for a role, or null when its credential is absent. */
export function createJsonModel(
  setting: ModelRoleSetting,
  queue?: { db: Postgres; spaceId: string; role: ModelRole },
): JsonModel | null {
  if (setting.providerKind === "ASSISTANT")
    return queue ? new AssistantJsonModel(queue) : null;
  if (setting.providerKind === "OLLAMA_LOCAL")
    return observedJsonModel(new OllamaJsonModel(setting), queue);
  const { credentialEnv } = setting;
  const withKey = (apiKey: string): JsonModel =>
    setting.providerKind === "ANTHROPIC"
      ? new AnthropicJsonModel(setting, new Anthropic({ apiKey }))
      : new ServiceJsonModel(setting, apiKey);
  if (credentialEnv.startsWith("STORED_")) {
    if (!queue) return null;
    // A key pasted in the console is opened only for the call that needs it.
    return observedJsonModel(
      {
        identity: { providerKind: setting.providerKind, model: setting.model },
        complete: async (system, user, schema, image) => {
          const opened = await withStoredCredentials(queue.db, queue.spaceId, [
            credentialEnv,
          ]);
          const apiKey = opened[credentialEnv];
          if (!apiKey) throw new Error("MODEL_KEY_UNAVAILABLE");
          return withKey(apiKey).complete(system, user, schema, image);
        },
      },
      queue,
    );
  }
  const apiKey = process.env[credentialEnv]?.trim();
  return apiKey ? observedJsonModel(withKey(apiKey), queue) : null;
}

/**
 * Counts each structured call as a model-route activation of its provider,
 * and keeps whether the model of the task answered, for whoever chose it.
 */
export function observedJsonModel(
  model: JsonModel,
  task?: { db: Postgres; spaceId: string; role: ModelRole },
): JsonModel {
  const provider = {
    ANTHROPIC: "anthropic",
    OPENAI_COMPATIBLE: "openai-compatible",
    OLLAMA_LOCAL: "ollama-local",
    ASSISTANT: "assistant",
  }[model.identity.providerKind];
  return {
    identity: model.identity,
    complete: (system, user, schema, image) =>
      observeProviderCall("model-route", provider, () => {
        const call = () => model.complete(system, user, schema, image);
        return task
          ? watchedModelCall(
              task.db,
              {
                spaceId: task.spaceId,
                role: task.role,
                model: model.identity.model,
              },
              call,
            )
          : call();
      }),
  };
}
