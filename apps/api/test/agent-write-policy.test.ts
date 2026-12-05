import { describe, expect, it } from "vitest";
import {
  credentialKinds,
  findCredentials,
  isWriteAction,
} from "../src/agent-write-policy.js";

// Credential-format fixtures are assembled at run time so the repository's
// own secret scan never sees a literal one.
const join = (...parts: string[]) => parts.join("");

describe("agent write credential screen", () => {
  it.each([
    ["English label and colon", "Bridge PIN: 5830-1176"],
    ["English label, verb and value", "the dial-in passcode is 902114"],
    [
      "label several words before the value",
      "El PIN del canal de guardia es 3307 5521",
    ],
    ["Spanish password", "contraseña del panel: x9Tq2041"],
    ["access code in parentheses", "use the access code (771203) to join"],
    ["long token after a token label", "API key = 4fZ8kQ2nR7tW1xY6pL3m"],
  ])("finds a labelled credential: %s", (_name, text) => {
    expect(credentialKinds(text)).toContain("LABELLED_CREDENTIAL");
  });

  it.each([
    ["cloud access key", join("AK", "IA", "Q3EXAMPLE7KEY2ID")],
    ["source host token", join("gh", "p_", "a".repeat(20), "1".repeat(16))],
    [
      "JSON web token",
      join("ey", "JhbGciOiJIUzI1", ".ey", "JzdWIiOiIxMjM0", ".sig_part_1234"),
    ],
  ])("finds a credential format: %s", (_name, text) => {
    expect(credentialKinds(text)).toContain("ACCESS_TOKEN");
  });

  it("finds a private key block and a password inside a URL", () => {
    expect(
      credentialKinds(join("-----BEGIN ", "RSA PRIVATE", " KEY-----")),
    ).toContain("PRIVATE_KEY");
    expect(
      credentialKinds("postgres://svc:hunter22@db.internal:5432/app"),
    ).toContain("URL_PASSWORD");
  });

  it.each([
    "Rotate the password every 90 days.",
    "The PIN policy was updated in 2024.",
    "Never copy PINs or tokens into events; ask the on-call lead.",
    "The bridge PIN is shared only by voice in the internal channel.",
    "Set max tokens 4096 for the summary step.",
    "Token budget per request is 8000.",
    "Decisión clave del ADR-0042: usar colas.",
    "Release 2025-11-30 rotated the PIN. Incident 4471 closed.",
    "Deploy build 20261204 to staging after review.",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(credentialKinds(text)).toEqual([]);
  });

  it("reports every string by its path in a request body", () => {
    expect(
      findCredentials({
        kind: "NOTE",
        payload: {
          summary: "Escalated to the bridge",
          steps: ["open #oncall", "bridge PIN 6612-0045"],
        },
      }),
    ).toEqual([{ path: "$.payload.steps[1]", kind: "LABELLED_CREDENTIAL" }]);
    expect(findCredentials(undefined)).toEqual([]);
  });

  it("screens every principal action except the read actions", () => {
    expect(isWriteAction("workspace:read")).toBe(false);
    expect(isWriteAction("knowledge:read")).toBe(false);
    for (const action of [
      "workspace:event:append",
      "workspace:handoff",
      "workspace:claim",
      "knowledge:propose",
    ])
      expect(isWriteAction(action)).toBe(true);
  });
});
