/**
 * One small question to a model before it is given a task: whether it exists
 * in its service, answers in the shape tasks ask for and, for the one that
 * looks at pages, whether it sees. Nothing of what is known here is sent.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ModelRole, ModelRoleSetting } from "@akp/contracts";
import { ChatJsonModel } from "@akp/retrieval";

/** The figure 4827 in black on white, 261 by 90. */
const PICTURE = {
  mediaType: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAQUAAABaAQAAAACZQn6qAAACNElEQVR4Ae1WS27cMAylm0E6iwD1MosA9U3io/Qmw6O5N1GALLL0IgtP4Vh9/MiiJsFcIEPAFD/PFElRhrtM1+n847of3huibdGtH9+jHy8d6vzoxrZaykqJThl363fOTD9FUllcS5iPM9ErnZn+tTEckWBdiDZhCBPJERNsM5zqEqVS2CXByuJJwnZyBMMw+SPBAhni2ici7MJ3SJPAZKlkiE0NhwNSeLp35+CrIVbVjqL86WhFG80i5rAL9ej6HROLnWhUXhDLwVUqwmWM+VgQEPxldlPcpaBkrfUYIvXR28qGmAZYec4kq9KMrI3iLou1pbgaBI9Qx3XVLCetZ3/VBQZi+DiSrErJV++HHVxPpJuzll4aYz3d1APHHlpHwcKYTTmO7AHGTAhGpIFEUJ+1GJVInzYtmcWppAg7lnfSMa8nEhAWcrZJfpOSfSvBaAz4QAkPywIWSBF2LBMGcMJAS2GWjOIUYcfBD/cSh82kXmGqTqb28nb2IRrNVnq0qxL/Eb5YkNxvFvxGz5l/5QULbrx/E9q7LzAiLTaMmOVhPuOJWAQ9KbVcJO7Fxqv7CXFZ7KddvNhU36yS9duK1QScRYSYVuuvzapiKqIj3IZ+ob/dPoAVccJVPxG9h6/gPmJNppj1QlyEci6qi3VQCawvQowxwigPKH7XaqbtAA+KFBYQfT2NeIEDAnkG7asYuFFPbrcr7opMkFPax6ZYsC5dTHuPHITbH1tohohfnUQL+V6I/9dFwJHW7DyvAAAAAElFTkSuQmCC",
};
const NUMBER = "4827";
const SYSTEM = "Answer only with the JSON object that is asked for.";
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer"],
  properties: { answer: { type: "string" } },
};
/** A local model may have to be loaded first. */
const LONGEST_MS = 120_000;

export type TrialCode =
  | "MODEL_ANSWERS"
  | "MODEL_SEES_PICTURES"
  | "MODEL_CANNOT_SEE_PICTURES"
  | "MODEL_ANSWER_NOT_JSON"
  | "MODEL_NOT_IN_SERVICE"
  | "MODEL_KEY_REFUSED"
  | "MODEL_DID_NOT_ANSWER"
  | "PROVIDER_UNREACHABLE";

async function ask(
  setting: ModelRoleSetting,
  apiKey: string,
  sees: boolean,
  fetchImpl: typeof fetch,
): Promise<string> {
  const user = sees
    ? "Which number is written in the picture? Put its figures in answer."
    : "Put the word ready in answer.";
  const signal = AbortSignal.timeout(LONGEST_MS);
  if (setting.providerKind === "ANTHROPIC") {
    const client = new Anthropic({ apiKey, fetch: fetchImpl, maxRetries: 0 });
    const reply = await client.messages.create(
      {
        model: setting.model,
        max_tokens: 1024,
        system: SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              ...(sees
                ? [
                    {
                      type: "image" as const,
                      source: {
                        type: "base64" as const,
                        media_type: PICTURE.mediaType,
                        data: PICTURE.data,
                      },
                    },
                  ]
                : []),
              { type: "text" as const, text: user },
            ],
          },
        ],
        output_config: { format: { type: "json_schema", schema: SCHEMA } },
      },
      { signal },
    );
    return reply.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");
  }
  if (setting.providerKind === "OPENAI_COMPATIBLE")
    return (
      await new ChatJsonModel({
        baseUrl: setting.baseUrl,
        model: setting.model,
        apiKey,
        timeoutMs: LONGEST_MS,
        fetch: fetchImpl,
      }).answer(SYSTEM, user, SCHEMA, sees ? PICTURE : undefined)
    ).text;
  if (setting.providerKind !== "OLLAMA_LOCAL") throw new Error("NO_MODEL");
  const response = await fetchImpl(`${setting.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify({
      model: setting.model,
      stream: false,
      format: SCHEMA,
      options: { temperature: 0, seed: 7 },
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: user,
          ...(sees ? { images: [PICTURE.data] } : {}),
        },
      ],
    }),
  });
  if (!response.ok) throw new Error(`MODEL_PROVIDER_${response.status}`);
  const reply = (await response.json()) as { message?: { content?: string } };
  return reply.message?.content ?? "";
}

export async function tryModel(
  role: ModelRole,
  setting: ModelRoleSetting,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; code: TrialCode }> {
  const sees = role === "IMAGE_READER";
  let text: string;
  try {
    text = await ask(setting, apiKey, sees, fetchImpl);
  } catch (error) {
    const { status, message = "" } = error as Error & { status?: number };
    const answered = status ?? Number(/_(\d{3})$/u.exec(message)?.[1]);
    const code =
      answered === 404
        ? "MODEL_NOT_IN_SERVICE"
        : answered === 401 || answered === 403
          ? "MODEL_KEY_REFUSED"
          : sees && answered === 400
            ? "MODEL_CANNOT_SEE_PICTURES"
            : answered || message.startsWith("MODEL_")
              ? "MODEL_DID_NOT_ANSWER"
              : "PROVIDER_UNREACHABLE";
    return { ok: false, code };
  }
  let answer: unknown;
  try {
    answer = (JSON.parse(text) as { answer?: unknown }).answer;
  } catch {
    answer = undefined;
  }
  if (typeof answer !== "string")
    return { ok: false, code: "MODEL_ANSWER_NOT_JSON" };
  if (!sees) return { ok: true, code: "MODEL_ANSWERS" };
  return answer.replace(/\D/gu, "").includes(NUMBER)
    ? { ok: true, code: "MODEL_SEES_PICTURES" }
    : { ok: false, code: "MODEL_CANNOT_SEE_PICTURES" };
}
