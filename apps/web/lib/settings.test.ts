import { describe, expect, it } from "vitest";
import {
  localModelValue,
  errorCode,
  isSuccessCode,
  modelWork,
  modelRoleFromForm,
  resultMessage,
} from "./settings";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe("modelRoleFromForm", () => {
  it("builds a pinned local model and keeps the parts of the chosen option", () => {
    expect(
      modelRoleFromForm(
        form({
          providerKind: "OLLAMA_LOCAL",
          localModel: localModelValue({
            model: "qwen2.5:7b",
            modelDigest: "a".repeat(64),
            baseUrl: "http://127.0.0.1:11439",
          }),
          timeoutSeconds: "120",
        }),
      ),
    ).toEqual({
      providerKind: "OLLAMA_LOCAL",
      model: "qwen2.5:7b",
      modelDigest: "a".repeat(64),
      baseUrl: "http://127.0.0.1:11439",
      timeoutMs: 120000,
    });
  });

  const hosted = (values: Record<string, string>) =>
    modelRoleFromForm(
      form({ providerKind: "HOSTED", model: "m-1", ...values }),
    );
  const openai = "https://api.openai.com/v1";

  it("sends a pasted key with the service it is for", () => {
    expect(hosted({ service: openai, apiKey: "sk-pasted" })).toMatchObject({
      providerKind: "OPENAI_COMPATIBLE",
      baseUrl: openai,
      apiKey: "sk-pasted",
    });
    expect(hosted({ service: "ANTHROPIC", apiKey: "sk-pasted" })).toMatchObject(
      { providerKind: "ANTHROPIC", apiKey: "sk-pasted" },
    );
  });

  it("uses a kept key again, only for its own service", () => {
    const kept = { keptService: openai, credentialEnv: "STORED_A" };
    expect(hosted({ service: openai, ...kept })).toEqual({
      providerKind: "OPENAI_COMPATIBLE",
      baseUrl: openai,
      model: "m-1",
      credentialEnv: "STORED_A",
    });
    expect(() => hosted({ service: "ANTHROPIC", ...kept })).toThrow(
      "MODEL_KEY_REQUIRED",
    );
  });
});

describe("hosted Evidence Reader form", () => {
  it("sends the endpoint and the credential variable name", () => {
    expect(
      modelRoleFromForm(
        form({
          providerKind: "OPENAI_COMPATIBLE",
          model: "hosted-reader",
          baseUrl: "https://models.example.test/v1/",
          credentialEnv: "AKP_READER_API_KEY",
        }),
      ),
    ).toEqual({
      providerKind: "OPENAI_COMPATIBLE",
      model: "hosted-reader",
      baseUrl: "https://models.example.test/v1",
      credentialEnv: "AKP_READER_API_KEY",
    });
  });
});

describe("result wording", () => {
  it("reads API codes out of failed requests", () => {
    expect(
      errorCode(new Error('AKP 400: {"code":"INVALID_MODEL_ROLE_SETTING"}')),
    ).toBe("INVALID_MODEL_ROLE_SETTING");
    expect(errorCode(new Error("network down"))).toBe("REQUEST_FAILED");
  });

  it("separates success from failure and explains unknown codes", () => {
    expect(isSuccessCode("MODEL_ANSWERS")).toBe(true);
    expect(isSuccessCode("CREDENTIAL_MISSING")).toBe(false);
    expect(resultMessage("SOMETHING_NEW")).toContain("SOMETHING_NEW");
    expect(resultMessage(undefined)).toBeNull();
  });
});

describe("whether the model of a task does its work", () => {
  const state = {
    lastOkAt: null,
    lastFailedAt: null,
    lastError: null,
    waiting: 0,
    waitingSince: null,
    lastAnsweredAt: null,
    without: 0,
  };
  const service = {
    providerKind: "ANTHROPIC" as const,
    model: "m",
    credentialEnv: "STORED_X",
  };
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();

  it("is said from its last call", () => {
    expect(modelWork(null, state)).toBeNull();
    expect(modelWork(service, state)?.tone).toBe("quiet");
    expect(modelWork(service, { ...state, lastOkAt: ago(5) })).toEqual({
      tone: "ok",
      text: "Trabajó bien hace 5 min.",
    });
    expect(
      modelWork(service, {
        ...state,
        lastOkAt: ago(5),
        lastFailedAt: ago(2),
        lastError: "MODEL_PROVIDER_402",
      }),
    ).toEqual({
      tone: "attention",
      text: "Falló hace 2 min: falta saldo en el servicio.",
    });
  });

  it("is what waits, when assistants do it", () => {
    const assistant = {
      providerKind: "ASSISTANT" as const,
      model: "assistant" as const,
    };
    const waits = modelWork(assistant, { ...state, waiting: 7 });
    expect(waits?.tone).toBe("attention");
    expect(waits?.text).toContain("Hay 7 trabajos esperando.");
    expect(
      modelWork(assistant, { ...state, lastAnsweredAt: ago(60) })?.text,
    ).toBe("Nada pendiente. El último lo hizo un asistente hace 1 h.");
  });
});
