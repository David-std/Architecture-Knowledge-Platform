/**
 * The chat-completions protocol, which most model services speak and each
 * understands a little differently.
 */
export type ChatFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/** Where to post, from a host, a base path or the whole address. */
export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.username || url.password)
    throw new Error("A model service address must not embed credentials");
  const path = url.pathname.replace(/\/+$/u, "");
  url.pathname = path.endsWith("/chat/completions")
    ? path
    : path.endsWith("/v1") || path.endsWith("/openai")
      ? `${path}/chat/completions`
      : `${path}/v1/chat/completions`;
  return url.toString();
}

/**
 * Posts a request. Models that reason before they answer refuse to have their
 * temperature set and count their length under another name: a request that is
 * refused as written goes once more the way they take it.
 */
export async function postChat(
  fetchImpl: ChatFetch,
  url: string,
  request: {
    body: Record<string, unknown>;
    apiKey?: string | undefined;
    signal: AbortSignal;
  },
): Promise<Response> {
  const post = (body: Record<string, unknown>) =>
    fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(request.apiKey
          ? { authorization: `Bearer ${request.apiKey}` }
          : {}),
      },
      body: JSON.stringify(body),
      signal: request.signal,
      redirect: "error",
    });
  const response = await post(request.body);
  const { temperature, max_tokens: length, ...rest } = request.body;
  if (response.status !== 400 || (temperature ?? length) === undefined)
    return response;
  return post({
    ...rest,
    ...(length === undefined ? {} : { max_completion_tokens: length }),
  });
}

/** A picture that goes with a question. */
export interface ChatImage {
  mediaType: string;
  data: string;
}

export interface ChatJsonAnswer {
  text: string;
  promptTokens: number;
  answerTokens: number;
}

/**
 * One question answered in JSON. The schema is asked for the way the protocol
 * says; a service that does not know that way gets it in words. Whoever calls
 * checks the answer either way.
 */
export class ChatJsonModel {
  private readonly url: string;
  private inWords = false;

  constructor(
    private readonly options: {
      baseUrl: string;
      model: string;
      apiKey: string;
      timeoutMs?: number | undefined;
      fetch?: ChatFetch | undefined;
    },
  ) {
    this.url = chatCompletionsUrl(options.baseUrl);
  }

  async answer(
    system: string,
    user: string,
    schema: Record<string, unknown>,
    image?: ChatImage,
  ): Promise<ChatJsonAnswer> {
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? 120_000);
    const ask = (inWords: boolean) =>
      postChat(this.options.fetch ?? fetch, this.url, {
        apiKey: this.options.apiKey,
        signal,
        body: {
          model: this.options.model,
          stream: false,
          messages: [
            {
              role: "system",
              content: inWords
                ? `${system}\n\nAnswer only with one JSON object that follows this JSON schema:\n${JSON.stringify(schema)}`
                : system,
            },
            {
              role: "user",
              content: image
                ? [
                    { type: "text", text: user },
                    {
                      type: "image_url",
                      image_url: {
                        url: `data:${image.mediaType};base64,${image.data}`,
                      },
                    },
                  ]
                : user,
            },
          ],
          response_format: inWords
            ? { type: "json_object" }
            : {
                type: "json_schema",
                json_schema: { name: "answer", schema },
              },
        },
      });
    let response = await ask(this.inWords);
    if (!this.inWords && (response.status === 400 || response.status === 422)) {
      response = await ask(true);
      // Remembered only when it was the way of asking that was wrong.
      if (response.ok) this.inWords = true;
    }
    if (!response.ok) throw new Error(`MODEL_PROVIDER_${response.status}`);
    const reply = (await response.json()) as {
      choices?: Array<{
        finish_reason?: string | null;
        message?: { content?: unknown };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = reply.choices?.[0];
    const text = choice?.message?.content;
    // Cut short or refused is not an answer.
    if ((choice?.finish_reason ?? "stop") !== "stop")
      throw new Error(
        `MODEL_NOT_COMPLETED_${String(choice?.finish_reason).toUpperCase()}`,
      );
    if (typeof text !== "string") throw new Error("MODEL_ANSWER_EMPTY");
    return {
      text: text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gu, ""),
      promptTokens: reply.usage?.prompt_tokens ?? 0,
      answerTokens: reply.usage?.completion_tokens ?? 0,
    };
  }
}

/**
 * The text a chat model answers to a few messages. What fails says only what
 * kind of failure it was, after the name of the task.
 */
export async function completeChat(
  fetchImpl: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>,
  url: string,
  input: {
    apiKey: string | undefined;
    model: string;
    messages: ReadonlyArray<{ role: "system" | "user"; content: string }>;
    timeoutMs: number;
    jsonResponseFormat: boolean;
    failure: string;
  },
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  const failed = (otherwise: string) =>
    new Error(
      `${input.failure}_${controller.signal.aborted ? "TIMEOUT" : otherwise}`,
    );
  try {
    let response: Response;
    try {
      response = await postChat(fetchImpl, url, {
        apiKey: input.apiKey,
        signal: controller.signal,
        body: {
          model: input.model,
          messages: input.messages,
          temperature: 0,
          max_tokens: 512,
          stream: false,
          ...(input.jsonResponseFormat
            ? { response_format: { type: "json_object" } }
            : {}),
        },
      });
    } catch {
      throw failed("NETWORK_ERROR");
    }
    if (!response.ok)
      throw new Error(`${input.failure}_HTTP_${response.status}`);
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw failed("RESPONSE_INVALID");
    }
    const choice = (
      payload as {
        choices?: Array<{
          finish_reason?: unknown;
          message?: { content?: unknown };
        }>;
      } | null
    )?.choices?.[0];
    const content = choice?.message?.content;
    if (
      typeof content !== "string" ||
      (choice?.finish_reason !== undefined &&
        choice.finish_reason !== null &&
        choice.finish_reason !== "stop")
    )
      throw new Error(`${input.failure}_RESPONSE_INVALID`);
    return content;
  } finally {
    clearTimeout(timer);
  }
}
