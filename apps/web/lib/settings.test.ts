import { describe, expect, it } from "vitest";
import {
  localModelValue,
  errorCode,
  isSuccessCode,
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

  it("names a credential variable for a hosted model, never a key", () => {
    const setting = modelRoleFromForm(
      form({ providerKind: "ANTHROPIC", model: "hosted-writer-1" }),
    );
    expect(setting).toEqual({
      providerKind: "ANTHROPIC",
      model: "hosted-writer-1",
      credentialEnv: "ANTHROPIC_API_KEY",
    });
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
    expect(isSuccessCode("MODEL_DIGEST_MATCHES")).toBe(true);
    expect(isSuccessCode("CREDENTIAL_MISSING")).toBe(false);
    expect(resultMessage("SOMETHING_NEW")).toContain("SOMETHING_NEW");
    expect(resultMessage(undefined)).toBeNull();
  });
});
