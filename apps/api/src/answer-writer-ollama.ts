/**
 * Explicit opt-in local-only Ollama transport. Source bytes must already pass
 * current identity/revision/dual-review checks BEFORE calling generate().
 * No caller-supplied URL, model, token, prompt or redirect is accepted.
 */
export interface AnswerWriterProvider {
  readonly model: string;
  readonly modelDigestSha256: string;
  readonly codeCommitSha: string;
  readonly id: string;
  generate(requestBytes: Uint8Array): Promise<Uint8Array>;
}
/** Private DEV timing only. Never carries prompts, responses, URLs, identities or hashes. */
export interface OllamaWriterPhaseTiming {
  schema: "akp.local-writer-phase-timing.v2";
  phase: "PRECHECK" | "PIN" | "CHAT" | "DONE";
  pinMs: number | null;
  chatMs: number | null;
  totalMs: number;
}
/** The one being answered and those that wait for it. */
const MAX_ASKED_AT_ONCE = 8;
const HEX = /^[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const MODEL = /^[a-zA-Z0-9_.:-]{1,100}$/u;
const assert = (ok: boolean, code: string) => {
  if (!ok) throw Error("ANSWER_WRITER_PROVIDER_" + code);
};
async function capped(resp: Response, limit: number): Promise<Uint8Array> {
  assert(resp.ok, "HTTP_ERROR");
  if (Number(resp.headers.get("content-length") ?? 0) > limit)
    throw Error("ANSWER_WRITER_PROVIDER_RESPONSE_TOO_LARGE");
  const reader = resp.body?.getReader();
  assert(!!reader, "EMPTY_PROVIDER_BODY");
  const chunks: Uint8Array[] = [];
  let count = 0;
  try {
    for (;;) {
      const next = await reader!.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > limit)
        throw Error("ANSWER_WRITER_PROVIDER_RESPONSE_TOO_LARGE");
      chunks.push(next.value);
    }
  } finally {
    reader?.releaseLock();
  }
  const merged = new Uint8Array(count);
  let i = 0;
  for (const chunk of chunks) {
    merged.set(chunk, i);
    i += chunk.byteLength;
  }
  return merged;
}
export class PinnedOllamaAnswerWriter implements AnswerWriterProvider {
  readonly id = "local-ollama-answer-writer-v2";
  readonly model: string;
  readonly modelDigestSha256: string;
  readonly codeCommitSha: string;
  private readonly base: "http://127.0.0.1:11434" | "http://127.0.0.1:11439";
  /** Whole-call budget (pin + chat); a cold model or long context needs more. */
  private readonly timeoutMs: number;
  /** One call at a time, so as not to overload the card; the rest wait. */
  private turn: Promise<unknown> = Promise.resolve();
  private asked = 0;
  private lastPhaseTiming: OllamaWriterPhaseTiming | null = null;
  /** Local diagnostic access only; never serialize or return via API. */
  getLastPhaseTiming(): OllamaWriterPhaseTiming | null {
    return this.lastPhaseTiming;
  }
  constructor(config: {
    model: string;
    modelDigestSha256: string;
    codeCommitSha: string;
    /** Local DEV isolation only; never accepts arbitrary external destinations. */
    baseUrl?: "http://127.0.0.1:11434" | "http://127.0.0.1:11439";
    timeoutMs?: number;
  }) {
    // A model not in memory takes long to load, and the question is kept: who
    // asked need not be waiting.
    const timeoutMs = config.timeoutMs ?? 240_000;
    assert(
      Number.isSafeInteger(timeoutMs) &&
        timeoutMs >= 1000 &&
        timeoutMs <= 600000,
      "INVALID_TIMEOUT",
    );
    this.timeoutMs = timeoutMs;
    assert(MODEL.test(config.model), "UNSAFE_MODEL_NAME");
    assert(
      config.baseUrl === undefined ||
        config.baseUrl === "http://127.0.0.1:11434" ||
        config.baseUrl === "http://127.0.0.1:11439",
      "UNSAFE_PROVIDER_BASE",
    );
    this.base = config.baseUrl ?? "http://127.0.0.1:11434";
    assert(HEX.test(config.modelDigestSha256), "DIGEST_REQUIRED");
    assert(COMMIT.test(config.codeCommitSha), "COMMIT_REQUIRED");
    this.model = config.model;
    this.modelDigestSha256 = config.modelDigestSha256;
    this.codeCommitSha = config.codeCommitSha;
  }
  /** Questions asked at once are answered in order, up to a limit. */
  async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
    assert(this.asked < MAX_ASKED_AT_ONCE, "PROVIDER_BUSY");
    this.asked += 1;
    const answer = this.turn.then(() => this.answer(requestBytes));
    this.turn = answer.catch(() => undefined);
    try {
      return await answer;
    } finally {
      this.asked -= 1;
    }
  }
  private async answer(requestBytes: Uint8Array): Promise<Uint8Array> {
    this.lastPhaseTiming = null;
    const started = performance.now();
    let pinStarted: number | null = null;
    let chatStarted: number | null = null;
    let pinMs: number | null = null;
    let phase: OllamaWriterPhaseTiming["phase"] = "PRECHECK";
    try {
      assert(
        requestBytes.length > 0 && requestBytes.length <= 65536,
        "REQUEST_SIZE",
      );
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(
          new TextDecoder("utf8", { fatal: true }).decode(requestBytes),
        );
      } catch {}
      assert(
        typeof parsed === "object" &&
          !!parsed &&
          !Array.isArray(parsed) &&
          (parsed as { model?: unknown }).model === this.model,
        "MODEL_MISMATCH",
      );
      // Pin before sending any protected SOURCE bytes. The local Ollama server
      // must advertise the expected immutable digest for the configured model.
      const signal = AbortSignal.timeout(this.timeoutMs);
      phase = "PIN";
      pinStarted = performance.now();
      const tags = await fetch(this.base + "/api/tags", {
        signal,
        redirect: "error",
        cache: "no-store",
      });
      const bytes = await capped(tags, 65536);
      let registry: unknown = null;
      try {
        registry = JSON.parse(
          new TextDecoder("utf8", { fatal: true }).decode(bytes),
        );
      } catch {}
      const models =
        typeof registry === "object" &&
        registry !== null &&
        !Array.isArray(registry)
          ? (registry as { models?: unknown }).models
          : null;
      assert(
        Array.isArray(models) &&
          models.some(
            (m) =>
              typeof m === "object" &&
              m !== null &&
              (m as { name?: unknown }).name === this.model &&
              (m as { digest?: unknown }).digest === this.modelDigestSha256,
          ),
        "MODEL_DIGEST_MISMATCH",
      );
      pinMs = Math.round(performance.now() - pinStarted);
      phase = "CHAT";
      chatStarted = performance.now();
      const provider = await fetch(this.base + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: new Uint8Array(requestBytes),
        signal,
        redirect: "error",
      });
      // Keep the turn through body consumption, not only
      // until response headers arrive. finally must run after this settles.
      const result = await capped(provider, 262144);
      phase = "DONE";
      return result;
    } finally {
      // Counts elapsed time for the interrupted stage as well as successes.
      // No SOURCE bytes or provider error details are retained.
      this.lastPhaseTiming = Object.freeze({
        schema: "akp.local-writer-phase-timing.v2",
        phase,
        pinMs:
          pinMs ??
          (pinStarted === null
            ? null
            : Math.round(performance.now() - pinStarted)),
        chatMs:
          chatStarted === null
            ? null
            : Math.round(performance.now() - chatStarted),
        totalMs: Math.round(performance.now() - started),
      });
    }
  }
}
