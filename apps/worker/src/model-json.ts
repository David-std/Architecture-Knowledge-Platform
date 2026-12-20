/**
 * One structured call to the model a space assigned to a role: a fixed system
 * prompt, the untrusted document as the user message, and a JSON schema the
 * answer must follow. Shared by source screening and document classification
 * so both use the same pinned local models and the same hosted client.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ModelRoleSetting } from "@akp/contracts";
import { observeProviderCall } from "@akp/observability";

export interface ModelIdentity {
  providerKind: "OLLAMA_LOCAL" | "ANTHROPIC";
  model: string;
  modelDigest?: string;
}

export interface JsonModel {
  identity: ModelIdentity;
  complete(
    system: string,
    user: string,
    schema: Record<string, unknown>,
  ): Promise<unknown>;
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

/** The exact `/api/chat` body of one structured call to a local model. */
export function ollamaJsonRequestBody(
  model: string,
  system: string,
  user: string,
  schema: Record<string, unknown>,
): string {
  return JSON.stringify({
    model,
    stream: false,
    format: schema,
    options: { temperature: 0, seed: 7, num_ctx: 8192 },
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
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
  ): Promise<unknown> {
    await this.assertPinnedDigest();
    const response = await this.fetchImpl(`${this.setting.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(this.setting.timeoutMs ?? 120_000),
      body: ollamaJsonRequestBody(this.setting.model, system, user, schema),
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
  ): Promise<unknown> {
    const response = await this.client.messages.create({
      model: this.setting.model,
      max_tokens: 2048,
      system,
      messages: [{ role: "user", content: user }],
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

/** The space's model for a role, or null when its credential is absent. */
export function createJsonModel(setting: ModelRoleSetting): JsonModel | null {
  if (setting.providerKind === "OLLAMA_LOCAL")
    return observedJsonModel(new OllamaJsonModel(setting));
  // Hosted chat-completions endpoints serve only the Evidence Reader role.
  if (setting.providerKind !== "ANTHROPIC") return null;
  if (!process.env[setting.credentialEnv]?.trim()) return null;
  return observedJsonModel(new AnthropicJsonModel(setting));
}

/** Counts each structured call as a model-route activation of its provider. */
export function observedJsonModel(model: JsonModel): JsonModel {
  const provider =
    model.identity.providerKind === "ANTHROPIC" ? "anthropic" : "ollama-local";
  return {
    identity: model.identity,
    complete: (system, user, schema) =>
      observeProviderCall("model-route", provider, () =>
        model.complete(system, user, schema),
      ),
  };
}
