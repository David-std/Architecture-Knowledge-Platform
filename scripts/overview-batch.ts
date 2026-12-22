/**
 * Batch exchange of model calls for the overview measurement: instead of
 * answering each call live, the requests a run would send are written to
 * files, answered elsewhere, and fed back through the same parsing and
 * validation as a live response.
 *
 * A request is identified by its role and the SHA-256 of its exact body, so a
 * reply can only ever answer the request it was written for.
 *
 *   <dir>/exported.jsonl                  every request ever exported
 *   <dir>/wave-NN/batch-NN/<id>.request.json
 *   <dir>/wave-NN/batch-NN/index.json     ids, roles and sizes
 *   <dir>/wave-NN/index.json              the batches of the wave
 *   <replies>/**\/<id>.reply.json          the model's text, verbatim
 *
 * A reply file holds the model's message text as it would arrive in a live
 * response (for these calls, a JSON document). A request exported earlier
 * whose reply is missing fails like a live call that got no answer, but
 * only in a run given replies: without them it stays out, unexported again.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ModelRoleSetting } from "../packages/contracts/src/index.js";
import {
  ModelCallDeferred,
  ollamaJsonRequestBody,
  parseJsonModelText,
  type JsonModel,
} from "../apps/worker/src/model-json.js";
import type { AnswerWriterProvider } from "../apps/api/src/answer-writer-ollama.js";

export type BatchRole = "COMMUNITY_SUMMARY" | "ANSWER_WRITER";

export interface BatchRequest {
  id: string;
  role: BatchRole;
  /** Where the product would send it, relative to the model endpoint. */
  path: "/api/chat";
  /** The product's request, byte for byte. */
  body: string;
  /** The output limit the product sets, or null when it sets none. */
  maxTokens: number | null;
  characters: number;
  inputTokensEstimated: number;
}

const BATCH_SIZE = 40;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export function batchRequestId(role: BatchRole, body: string): string {
  const prefix = role === "COMMUNITY_SUMMARY" ? "report" : "answer";
  return `${prefix}-${sha(body).slice(0, 32)}`;
}

function filesUnder(root: string, suffix: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(root)) return found;
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(suffix))
        found.set(name.slice(0, -suffix.length), full);
    }
  };
  walk(root);
  return found;
}

export class BatchExchange {
  private readonly exported = new Set<string>();
  private readonly replies: Map<string, string>;
  private readonly expectReplies: boolean;
  private readonly pending = new Map<string, BatchRequest>();
  /** Requests met in this run, by outcome. */
  readonly seen = { answered: 0, missing: 0, deferred: 0 };
  /** Requests met since the caller last cleared it. */
  readonly touched: Array<{
    id: string;
    characters: number;
    outcome: "ANSWERED" | "MISSING" | "DEFERRED";
  }> = [];

  constructor(
    readonly directory: string,
    repliesDirectory?: string,
  ) {
    mkdirSync(directory, { recursive: true });
    const log = path.join(directory, "exported.jsonl");
    if (existsSync(log))
      for (const line of readFileSync(log, "utf8").split(/\r?\n/u))
        if (line.trim())
          this.exported.add((JSON.parse(line) as { id: string }).id);
    this.expectReplies = repliesDirectory !== undefined;
    this.replies = repliesDirectory
      ? filesUnder(repliesDirectory, ".reply.json")
      : new Map();
  }

  /**
   * The model's text for this exact request, or a thrown failure (exported
   * earlier, no reply) or deferral (new: exported with the next wave).
   */
  answer(role: BatchRole, body: string, maxTokens: number | null): string {
    const id = batchRequestId(role, body);
    const reply = this.replies.get(id);
    const touch = (outcome: "ANSWERED" | "MISSING" | "DEFERRED") =>
      this.touched.push({ id, characters: body.length, outcome });
    if (reply !== undefined) {
      this.seen.answered += 1;
      touch("ANSWERED");
      return readFileSync(reply, "utf8");
    }
    if (this.exported.has(id)) {
      // Still out, when no replies were given: neither failed nor new.
      if (!this.expectReplies) {
        this.seen.deferred += 1;
        touch("DEFERRED");
        throw new ModelCallDeferred();
      }
      this.seen.missing += 1;
      touch("MISSING");
      throw new Error("MODEL_CALL_FAILED");
    }
    this.seen.deferred += 1;
    touch("DEFERRED");
    this.pending.set(id, {
      id,
      role,
      path: "/api/chat",
      body,
      maxTokens,
      characters: body.length,
      inputTokensEstimated: Math.ceil(body.length / 4),
    });
    throw new ModelCallDeferred();
  }

  /** Writes the requests deferred in this run as the next wave. */
  flush(): { wave: string; requests: number } | null {
    if (this.pending.size === 0) return null;
    const waves = existsSync(this.directory)
      ? readdirSync(this.directory).filter((name) => /^wave-\d+$/u.test(name))
      : [];
    const wave = `wave-${String(waves.length + 1).padStart(2, "0")}`;
    const requests = [...this.pending.values()];
    const batches: Array<{
      batch: string;
      requests: number;
      inputTokensEstimated: number;
    }> = [];
    for (let start = 0; start < requests.length; start += BATCH_SIZE) {
      const slice = requests.slice(start, start + BATCH_SIZE);
      const batch = `batch-${String(batches.length + 1).padStart(2, "0")}`;
      const folder = path.join(this.directory, wave, batch);
      mkdirSync(folder, { recursive: true });
      for (const request of slice)
        writeFileSync(
          path.join(folder, `${request.id}.request.json`),
          JSON.stringify(request, null, 2) + "\n",
        );
      const index = slice.map(({ body: _body, ...rest }) => rest);
      writeFileSync(
        path.join(folder, "index.json"),
        JSON.stringify(index, null, 2) + "\n",
      );
      batches.push({
        batch,
        requests: slice.length,
        inputTokensEstimated: slice.reduce(
          (sum, request) => sum + request.inputTokensEstimated,
          0,
        ),
      });
    }
    writeFileSync(
      path.join(this.directory, wave, "index.json"),
      JSON.stringify(
        {
          wave,
          requests: requests.length,
          batches,
          reply:
            "Answer each <id>.request.json with <id>.reply.json holding only the model's message text.",
        },
        null,
        2,
      ) + "\n",
    );
    for (const request of requests)
      appendFileSync(
        path.join(this.directory, "exported.jsonl"),
        JSON.stringify({ id: request.id, role: request.role, wave }) + "\n",
      );
    this.pending.clear();
    return { wave, requests: requests.length };
  }
}

/**
 * The space's local summary model, answered through the exchange: its body
 * is built by the same function the live model posts.
 */
export function batchJsonModel(
  setting: Extract<ModelRoleSetting, { providerKind: "OLLAMA_LOCAL" }>,
  exchange: BatchExchange,
): JsonModel {
  return {
    identity: {
      providerKind: "OLLAMA_LOCAL",
      model: setting.model,
      modelDigest: setting.modelDigest,
    },
    complete: async (system, user, schema) =>
      parseJsonModelText(
        exchange.answer(
          "COMMUNITY_SUMMARY",
          ollamaJsonRequestBody(setting.model, system, user, schema),
          null,
        ),
      ),
  };
}

/** A local chat response carrying the model's text, as Ollama returns it. */
export function ollamaChatResponse(model: string, content: string): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      model,
      message: { role: "assistant", content },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 0,
      eval_count: 0,
    }),
  );
}

type WriterIdentity = Omit<AnswerWriterProvider, "generate">;

/** The Answer Writer, answered through the exchange with its exact bytes. */
export function batchAnswerWriter(
  identity: WriterIdentity,
  exchange: BatchExchange,
): AnswerWriterProvider {
  return {
    ...identity,
    generate: async (bytes) => {
      const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const request = JSON.parse(body) as {
        options?: { num_predict?: number };
      };
      return ollamaChatResponse(
        identity.model,
        exchange.answer(
          "ANSWER_WRITER",
          body,
          request.options?.num_predict ?? null,
        ),
      );
    },
  };
}

/** The Answer Writer posting its exact bytes to a local-style endpoint. */
export function liveAnswerWriter(
  identity: WriterIdentity,
  endpoint: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): AnswerWriterProvider {
  return {
    ...identity,
    generate: async (bytes) => {
      const response = await fetchImpl(`${endpoint}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`MODEL_PROVIDER_${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
