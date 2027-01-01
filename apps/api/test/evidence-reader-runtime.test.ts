import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  ModelRoleSetting,
  modelRoleFromStored,
  type ModelRoleSetting as ModelRoleSettingType,
} from "@akp/contracts";
import {
  ResidencyBoundedAdmission,
  UnavailableReaderAdmission,
} from "@akp/retrieval-engine";
import {
  createRequestReaderResolver,
  deploymentReaderBoundary,
  spaceReaderEndpoint,
} from "../src/evidence-reader-runtime.js";
import { loadApiRuntimeConfig } from "../src/runtime-config.js";
import type { Postgres } from "@akp/postgres";
import { endpointAllowed, verifyModelRole } from "../src/model-roles.js";

const config = loadApiRuntimeConfig({
  AKP_EVIDENCE_VERIFIER_PROVIDER: "cross-encoder-reader",
  AKP_EVIDENCE_VERIFIER_MODE: "LAYERED",
  AKP_EVIDENCE_READER_BASE_URL: "http://127.0.0.1:11434",
  AKP_EVIDENCE_READER_MODEL: "local-reader",
}).evidenceReader!;
const hosted: ModelRoleSettingType = {
  providerKind: "OPENAI_COMPATIBLE",
  model: "hosted-reader",
  baseUrl: "https://models.example.test/v1",
  credentialEnv: "AKP_READER_TEST_API_KEY",
};
const deploymentPipeline = { evaluateBatch: vi.fn(async () => []) };
const shortlist = { id: "shortlist", scoreBatch: async () => [] };

function resolver(choice: ModelRoleSettingType | undefined) {
  return createRequestReaderResolver({
    config,
    shortlist,
    admissionTimeoutMs: 1000,
    deploymentPipeline,
    allowedEndpoints: ["https://models.example.test/v1"],
    loadReaderRole: async () => choice,
    spaceResidency: async () => "EXTERNAL_ALLOWED",
    documentBoundaries: async () => new Map(),
  });
}

describe("Evidence Reader model role", () => {
  it("accepts a hosted chat-completions Reader only for the Reader role", () => {
    expect(ModelRoleSetting.safeParse(hosted).success).toBe(true);
    expect(
      ModelRoleSetting.safeParse({ ...hosted, baseUrl: "http://x.test" })
        .success,
    ).toBe(false);
    expect(
      ModelRoleSetting.safeParse({ ...hosted, credentialEnv: "SECRET" })
        .success,
    ).toBe(false);
    const row = {
      providerKind: "OPENAI_COMPATIBLE",
      model: hosted.model,
      modelDigest: null,
      baseUrl: "https://models.example.test/v1",
      credentialEnv: "AKP_READER_TEST_API_KEY",
      options: {},
      updatedAt: new Date(0).toISOString(),
    };
    expect(
      modelRoleFromStored({ ...row, role: "EVIDENCE_READER" })?.setting,
    ).toEqual(hosted);
    expect(
      modelRoleFromStored({ ...row, role: "ANSWER_WRITER" })?.setting,
    ).toEqual(hosted);
  });

  it("runs a hosted Reader only at an allowed endpoint with its credential", async () => {
    expect(
      endpointAllowed(
        { ...hosted, baseUrl: "https://models.example.test/v1/" },
        ["https://models.example.test/v1"],
      ),
    ).toBe(true);
    expect(
      endpointAllowed(
        { ...hosted, baseUrl: "https://models.example.test/v1/x" },
        ["https://models.example.test/v1"],
      ),
    ).toBe(false);
    // A known service takes only the keys that were pasted for it.
    const known = { baseUrl: "https://api.openai.com/v1" };
    const pasted = `STORED_${"A".repeat(32)}`;
    expect(endpointAllowed({ ...known, credentialEnv: pasted }, [])).toBe(true);
    expect(endpointAllowed({ ...hosted, ...known }, [])).toBe(false);
    expect(endpointAllowed({ ...hosted, credentialEnv: pasted }, [])).toBe(
      false,
    );
    expect(
      await verifyModelRole(
        {} as Postgres,
        "space",
        "EVIDENCE_READER",
        hosted,
        fetch,
        [],
      ),
    ).toEqual({
      ok: false,
      code: "ENDPOINT_NOT_ALLOWED",
    });
    expect(
      spaceReaderEndpoint(
        hosted,
        config,
        ["https://models.example.test/v1"],
        {},
      ),
    ).toBeNull();
    expect(
      spaceReaderEndpoint(hosted, config, ["https://models.example.test/v1"], {
        AKP_READER_TEST_API_KEY: "k",
      }),
    ).toMatchObject({ baseUrl: hosted.baseUrl, apiKey: "k" });
  });

  it("judges the deployment Reader's residency by its endpoint", () => {
    expect(deploymentReaderBoundary(config).residency).toBe("LOCAL_ONLY");
    expect(
      deploymentReaderBoundary({ baseUrl: "https://models.example.test" })
        .residency,
    ).toBe("EXTERNAL_ALLOWED");
  });
});

describe("request Reader resolution", () => {
  it("keeps the deployment Reader when nothing is chosen", async () => {
    expect(
      await resolver(undefined)({ spaceId: randomUUID(), reader: undefined }),
    ).toEqual({});
  });

  it("builds a local Reader for a larger read budget without a residency guard", async () => {
    const overrides = await resolver(undefined)({
      spaceId: randomUUID(),
      reader: { readPassages: 8 },
    });
    expect(overrides.evidenceAdmissionPipeline).toBeDefined();
    expect(overrides.evidenceAdmissionPipeline).not.toBe(deploymentPipeline);
    expect(overrides.evidenceAdmissionPipeline).not.toBeInstanceOf(
      ResidencyBoundedAdmission,
    );
  });

  it("guards a hosted Reader by residency and fails closed when it cannot run", async () => {
    const previous = process.env.AKP_READER_TEST_API_KEY;
    process.env.AKP_READER_TEST_API_KEY = "k";
    try {
      const guarded = await resolver(hosted)({
        spaceId: randomUUID(),
        reader: undefined,
      });
      expect(guarded.evidenceAdmissionPipeline).toBeInstanceOf(
        ResidencyBoundedAdmission,
      );
    } finally {
      if (previous === undefined) delete process.env.AKP_READER_TEST_API_KEY;
      else process.env.AKP_READER_TEST_API_KEY = previous;
    }
    const unavailable = await resolver(hosted)({
      spaceId: randomUUID(),
      reader: undefined,
    });
    expect(unavailable.evidenceAdmissionPipeline).toBeInstanceOf(
      UnavailableReaderAdmission,
    );
  });
});
