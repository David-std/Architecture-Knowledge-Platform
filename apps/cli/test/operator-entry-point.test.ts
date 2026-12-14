import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  OperatorGuardError,
  resolveOperatorDatabase,
} from "../src/operator/database-guard.js";
import {
  INGEST_DISPOSITIONS,
  QUARANTINE_DISPOSITIONS,
  parseDisposition,
  parseEvidenceObject,
} from "../src/operator/reconciliation-input.js";
import {
  configuredTokenProvisioning,
  validateConfiguredTokenScopes,
} from "../src/operator/token-provisioning.js";
import { vaultRegistrationRequest } from "../src/vault-registration.js";

const cliRoot = path.resolve(import.meta.dirname, "..");
const repositoryRoot = path.resolve(cliRoot, "../..");
const SPACE = "00000000-0000-0000-0000-000000000003";

function guardCode(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    if (error instanceof OperatorGuardError) return error.code;
    throw error;
  }
  return undefined;
}

describe("operator database guard", () => {
  it("requires an explicit DATABASE_URL", () => {
    expect(guardCode(() => resolveOperatorDatabase({}))).toBe(
      "OPERATOR_DATABASE_URL_REQUIRED",
    );
    expect(
      guardCode(() => resolveOperatorDatabase({ DATABASE_URL: "   " })),
    ).toBe("OPERATOR_DATABASE_URL_REQUIRED");
  });

  it("rejects malformed and non-PostgreSQL URLs", () => {
    expect(
      guardCode(() => resolveOperatorDatabase({ DATABASE_URL: "not a url" })),
    ).toBe("OPERATOR_DATABASE_URL_INVALID");
    expect(
      guardCode(() =>
        resolveOperatorDatabase({ DATABASE_URL: "mysql://127.0.0.1/akp" }),
      ),
    ).toBe("OPERATOR_DATABASE_URL_INVALID");
  });

  it.each([
    "postgres://akp:secret@127.0.0.1:5432/akp",
    "postgres://akp:secret@127.10.0.4:5432/akp",
    "postgresql://akp:secret@localhost/akp",
    "postgres://akp:secret@[::1]:5432/akp",
    "postgres:///akp?host=/var/run/postgresql",
  ])("accepts the node's own database: %s", (databaseUrl) => {
    const target = resolveOperatorDatabase({ DATABASE_URL: databaseUrl });
    expect(target.loopback).toBe(true);
    expect(target.databaseUrl).toBe(databaseUrl);
    expect(JSON.stringify({ ...target, databaseUrl: "" })).not.toContain(
      "secret",
    );
  });

  it.each([
    "postgres://akp:secret@postgres:5432/akp",
    "postgres://akp:secret@db.example.internal/akp",
    "postgres://akp:secret@10.0.0.5/akp",
  ])("refuses another host without acknowledgement: %s", (databaseUrl) => {
    expect(
      guardCode(() => resolveOperatorDatabase({ DATABASE_URL: databaseUrl })),
    ).toBe("OPERATOR_REMOTE_DATABASE_REFUSED");
    const target = resolveOperatorDatabase(
      { DATABASE_URL: databaseUrl },
      { allowRemoteDatabase: true },
    );
    expect(target.loopback).toBe(false);
  });

  it("does not echo the password in a refusal", () => {
    try {
      resolveOperatorDatabase({
        DATABASE_URL: "postgres://akp:do-not-print@db.example.internal/akp",
      });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("do-not-print");
    }
  });
});

describe("operator token provisioning", () => {
  const scopes = JSON.stringify({
    spaces: [
      {
        spaceId: SPACE,
        pathPrefix: null,
        permissions: ["source:read", "knowledge:read", "knowledge:read"],
      },
    ],
  });

  it("returns only a hash and canonical scopes", () => {
    const token = "a-private-token-of-sufficient-length";
    const provisioning = configuredTokenProvisioning({
      AKP_API_TOKEN: token,
      AKP_API_TOKEN_SCOPES: scopes,
    });
    expect(provisioning.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(provisioning)).not.toContain(token);
    expect(provisioning.scopes.spaces[0]?.permissions).toEqual([
      "knowledge:read",
      "source:read",
    ]);
  });

  it.each([
    [{ AKP_API_TOKEN: "short", AKP_API_TOKEN_SCOPES: scopes }, /24 characters/],
    [
      { AKP_API_TOKEN: "dev-admin-token", AKP_API_TOKEN_SCOPES: scopes },
      /non-default/,
    ],
    [
      { AKP_API_TOKEN: "a-private-token-of-sufficient-length" },
      /AKP_API_TOKEN_SCOPES is required/,
    ],
    [
      {
        AKP_API_TOKEN: "a-private-token-of-sufficient-length",
        AKP_API_TOKEN_SCOPES: "{",
      },
      /valid JSON/,
    ],
  ])("rejects an unsafe configuration", (environment, message) => {
    expect(() => configuredTokenProvisioning(environment)).toThrow(message);
  });

  it.each([
    [{ spaces: [] }, /cannot be empty/],
    [
      { spaces: [{ spaceId: SPACE, permissions: ["knowledge:read"] }] },
      /pathPrefix explicitly/,
    ],
    [
      {
        spaces: [
          { spaceId: SPACE, pathPrefix: "../x", permissions: ["admin"] },
        ],
      },
      /without dot segments/,
    ],
    [
      { spaces: [{ spaceId: SPACE, pathPrefix: null, permissions: ["root"] }] },
      /supported permissions/,
    ],
    [
      {
        spaces: [
          { spaceId: "space", pathPrefix: null, permissions: ["admin"] },
        ],
      },
      /valid UUID/,
    ],
  ])("rejects malformed scopes", (value, message) => {
    expect(() => validateConfiguredTokenScopes(value)).toThrow(message);
  });
});

describe("operator reconciliation input", () => {
  it("accepts only the documented dispositions", () => {
    for (const value of QUARANTINE_DISPOSITIONS) {
      expect(parseDisposition(QUARANTINE_DISPOSITIONS, value, "q")).toBe(value);
    }
    expect(() =>
      parseDisposition(
        QUARANTINE_DISPOSITIONS,
        "TERMINAL_FIXTURE_DISPOSITION",
        "quarantine",
      ),
    ).toThrow("Invalid quarantine disposition.");
    expect(
      parseDisposition(
        INGEST_DISPOSITIONS,
        "TERMINAL_FIXTURE_DISPOSITION",
        "ingest",
      ),
    ).toBe("TERMINAL_FIXTURE_DISPOSITION");
  });

  it.each(["[]", "null", "1", "{"])(
    "requires a JSON object as evidence: %s",
    (value) => {
      expect(() => parseEvidenceObject(value)).toThrow(
        "--evidence must be a JSON object.",
      );
    },
  );
});

describe("API client vault registration", () => {
  it("sends the VaultRegistration body without resolving the path locally", () => {
    expect(
      vaultRegistrationRequest({
        vaultKey: "team-notes",
        name: "Team notes",
        spaceId: SPACE,
        localPath: "/srv/vaults/team-notes",
        visibility: "TEAM",
        defaultBranch: "main",
        contentRoot: ["."],
        sourceRoot: [],
        evalPack: "generic",
      }),
    ).toEqual({
      vaultKey: "team-notes",
      name: "Team notes",
      spaceId: SPACE,
      visibility: "TEAM",
      gitRepository: null,
      defaultBranch: "main",
      localPath: "/srv/vaults/team-notes",
      contentRoots: ["."],
      sourceRoots: [],
      evalPack: {
        name: "generic",
        version: "1",
        enabled: true,
        criticalCases: [],
      },
    });
  });
});

describe("client and operator separation", () => {
  const forbidden =
    /from\s+["'](?:@akp\/(?:postgres|vault-importer|git-store|object-store)|pg)["']/u;

  it("keeps database packages out of every client module", () => {
    const clientModules = readdirSync(path.join(cliRoot, "src")).filter(
      (name) => name.endsWith(".ts"),
    );
    expect(clientModules).toContain("main.ts");
    for (const name of clientModules) {
      const source = readFileSync(path.join(cliRoot, "src", name), "utf8");
      expect(source, name).not.toMatch(forbidden);
      expect(source, name).not.toContain("DATABASE_URL");
    }
  });

  it("refuses a remote database before connecting", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        path.join(cliRoot, "src", "operator", "main.ts"),
        "db",
        "migrate",
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          DATABASE_URL: "postgres://akp:akp@db.example.invalid:5432/akp",
        },
        timeout: 60_000,
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ERROR: OPERATOR_REMOTE_DATABASE_REFUSED");
    expect(result.stderr).not.toContain("    at ");
  }, 90_000);
});
