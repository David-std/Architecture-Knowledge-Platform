import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Postgres } from "@akp/postgres";
import {
  DOCTOR_ACTIVE_INGEST_STATES,
  backupCheck,
  graphChecks,
  isDoctorActiveIngestState,
  managedGitCheck,
  modelRoutingCheck,
  overallDoctorStatus,
  renderDoctorReport,
  syntheticFixtureResidueCheck,
  type DoctorReport,
} from "../src/operator/doctor.js";

describe("doctor rendering", () => {
  it("returns the worst bounded status for machine automation", () => {
    expect(
      overallDoctorStatus([
        { id: "a", label: "A", status: "OK", summary: "ok" },
        { id: "b", label: "B", status: "UNKNOWN", summary: "unknown" },
      ]),
    ).toBe("UNKNOWN");
    expect(
      overallDoctorStatus([
        { id: "a", label: "A", status: "WARN", summary: "warn" },
        { id: "b", label: "B", status: "FAIL", summary: "fail" },
      ]),
    ).toBe("FAIL");
  });

  it("counts only worker-active ingest states and excludes terminal or gated states", () => {
    expect(DOCTOR_ACTIVE_INGEST_STATES).toEqual([
      "RECEIVED",
      "HASHED",
      "STORED",
      "NORMALIZING",
      "ANALYZING",
      "PLANNED",
      "DRAFTED",
      "VALIDATING",
    ]);

    for (const state of DOCTOR_ACTIVE_INGEST_STATES) {
      expect(isDoctorActiveIngestState(state)).toBe(true);
    }
    for (const state of [
      "REVIEW_REQUIRED",
      "AUTO_APPROVED",
      "MERGED",
      "INDEXED",
      "EVALUATED",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
      "NO_MATERIAL",
      "QUARANTINED",
    ]) {
      expect(isDoctorActiveIngestState(state)).toBe(false);
    }
  });

  it("reports disabled model routing without requiring a provider", () => {
    expect(modelRoutingCheck({ AKP_LLM_PROVIDER: "disabled" })).toMatchObject({
      id: "model-routing",
      status: "OK",
      details: {
        mode: "DISABLED",
        externalProviderRequired: false,
        secretsExposed: false,
      },
    });
  });

  it("reports role-policy routing without exposing endpoint URLs or keys", () => {
    const check = modelRoutingCheck({
      AKP_MODEL_ROLE_POLICIES_JSON: JSON.stringify([
        {
          role: "KNOWLEDGE_COMPILE",
          provider: "openai-compatible",
          model: "local-compiler",
          endpointRef: "local",
          dataResidency: "LOCAL_ONLY",
          fallbackRolesOrModels: [],
        },
      ]),
      AKP_MODEL_ENDPOINTS_JSON: JSON.stringify({
        local: {
          baseUrl: "http://127.0.0.1:11434/v1",
          dataResidency: "LOCAL_ONLY",
          apiKeyEnv: "LOCAL_MODEL_KEY",
        },
      }),
      LOCAL_MODEL_KEY: "must-not-be-rendered",
    });
    expect(check).toMatchObject({
      id: "model-routing",
      status: "OK",
      details: {
        mode: "ROLE_POLICY",
        endpointCount: 1,
        secretsExposed: false,
      },
    });
    expect(JSON.stringify(check)).not.toContain("must-not-be-rendered");
    expect(JSON.stringify(check)).not.toContain("11434");
  });

  it("fails safely on unresolved model endpoint references", () => {
    expect(
      modelRoutingCheck({
        AKP_MODEL_ROLE_POLICIES_JSON: JSON.stringify([
          {
            role: "KNOWLEDGE_COMPILE",
            provider: "openai-compatible",
            model: "compiler",
            endpointRef: "missing",
            dataResidency: "LOCAL_ONLY",
          },
        ]),
        AKP_MODEL_ENDPOINTS_JSON: "{}",
      }),
    ).toMatchObject({
      id: "model-routing",
      status: "FAIL",
      details: { code: "MODEL_ENDPOINT_REF_UNRESOLVED" },
    });
  });

  it("renders the same diagnostic state in human-readable form", () => {
    const report: DoctorReport = {
      schemaVersion: 1,
      generatedAt: "2026-09-20T05:00:00.000Z",
      overall: "WARN",
      checks: [
        {
          id: "backup-recency",
          label: "Backup recency",
          status: "WARN",
          summary: "Latest backup is old.",
          details: { ageHours: 48 },
        },
      ],
    };
    const rendered = renderDoctorReport(report);
    expect(rendered).toContain("AKP doctor: WARN");
    expect(rendered).toContain("[WARN] Backup recency");
    expect(rendered).toContain('\"ageHours\":48');
  });

  it("warns when known synthetic benchmark vaults remain in the operator database", async () => {
    const query = vi.fn(async (sql: string) => {
      expect(sql).toContain("synthetic://akp-scale/%");
      return {
        rows: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            vault_key: "agent-ab-architecture",
            name: "Agent comparison architecture",
            canonical_path: "benchmark/agent-ab/product-architecture",
            total: 1,
          },
        ],
      };
    });
    await expect(
      syntheticFixtureResidueCheck({
        pool: { query },
      } as unknown as Postgres),
    ).resolves.toMatchObject({
      id: "synthetic-fixture-residue",
      status: "WARN",
      details: {
        total: 1,
        truncated: false,
        vaults: [
          {
            vaultKey: "agent-ab-architecture",
            canonicalPath: "benchmark/agent-ab/product-architecture",
          },
        ],
      },
    });
  });

  it("reports a clean database when no synthetic fixture markers remain", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await expect(
      syntheticFixtureResidueCheck({
        pool: { query },
      } as unknown as Postgres),
    ).resolves.toMatchObject({
      status: "OK",
      details: { total: 0, vaults: [] },
    });
  });

  it("reports current CODE graph health without treating retired history as stale", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("with ranked as")) {
        return {
          rows: [
            {
              graph_domain: "CODE",
              active: 1,
              stale: 0,
              failed: 0,
              building: 0,
              retired: 1,
              latest_update: new Date("2026-09-20T05:00:00.000Z"),
            },
          ],
        };
      }
      if (sql.includes("from projects p")) {
        return {
          rows: [
            {
              repository: "akp-project:vault:payments",
              slug: "payments",
              requested_sha: "a".repeat(40),
              active_graph_sha: "a".repeat(40),
              active_freshness: "FRESH",
              provider: "akp-code-map",
              provider_version: "1",
              last_build: new Date("2026-09-20T05:00:00.000Z"),
              node_count: 42,
              edge_count: 51,
              warning_count: "37",
              warnings: [{ code: "CODE_MAP_GAP" }],
              last_failure_code: "CODE_MAP_UNREADABLE",
              last_failure_at: new Date("2026-09-20T04:00:00.000Z"),
            },
          ],
        };
      }
      throw new Error("UNEXPECTED_DOCTOR_QUERY");
    });
    const result = await graphChecks({
      pool: { query },
    } as unknown as Postgres);

    expect(result.graphs).toMatchObject({
      details: {
        domains: {
          CODE: {
            active: 1,
            stale: 0,
            failed: 0,
            retired: 1,
          },
        },
      },
    });
    expect(result.code).toMatchObject({
      status: "OK",
      details: {
        projects: [
          {
            repository: "akp-project:vault:payments",
            requestedSha: "a".repeat(40),
            activeGraphSha: "a".repeat(40),
            stale: false,
            provider: "akp-code-map",
            providerVersion: "1",
            nodeCount: 42,
            edgeCount: 51,
            warningCount: 37,
            lastFailure: {
              code: "CODE_MAP_UNREADABLE",
              unrecovered: false,
            },
            status: "OK",
          },
        ],
      },
    });
    expect(JSON.stringify(result.code)).not.toContain("root_path");
  });
});

describe("doctor on what is on the disk", () => {
  let root: string;
  const hoursAgo = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  const backup = (folder: string, content: string) => {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, folder, "manifest.json"), content);
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "akp-doctor-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("reads a manifest written by Windows PowerShell", () => {
    backup("backups/latest", `\uFEFF{"createdAt":"${hoursAgo(1)}"}`);
    expect(backupCheck({}, root).status).toBe("OK");
  });

  it("finds the newest backup, whatever its folder is called", () => {
    expect(backupCheck({}, root).status).toBe("WARN");
    backup("backups/latest", `{"createdAt":"${hoursAgo(90)}"}`);
    expect(backupCheck({}, root).status).toBe("WARN");
    backup("backups/2026-12-25", `{"createdAt":"${hoursAgo(2)}"}`);
    backup("backups/broken", "{");
    expect(backupCheck({}, root)).toMatchObject({
      status: "OK",
      details: { ageHours: 2 },
    });
  });

  it("knows the daily backups of a public node", () => {
    const name = hoursAgo(3)
      .replace(/\.\d+Z$/u, "Z")
      .replace(/[-:]/gu, "");
    mkdirSync(path.join(root, "backups/node", name), { recursive: true });
    writeFileSync(path.join(root, "backups/node", name, "SHA256SUMS"), "");
    expect(backupCheck({}, root).status).toBe("OK");
    expect(
      backupCheck({ AKP_BACKUP_DIR: "backups/node" }, root).details?.ageHours,
    ).toBeCloseTo(3, 1);
  });

  it("says when no backup can be read", () => {
    backup("backups/latest", "{");
    expect(backupCheck({}, root).status).toBe("FAIL");
  });

  it("looks for approved knowledge where AKP keeps it", () => {
    const summary = managedGitCheck({}).summary;
    expect(summary).not.toContain("not configured");
    expect(
      managedGitCheck({ AKP_MANAGED_REPO: path.join(root, "none") }).status,
    ).toBe("FAIL");
  });

  it("does not print the settings that it could not read", () => {
    const check = modelRoutingCheck({
      AKP_MODEL_ROLE_POLICIES_JSON: "[{}]",
      AKP_MODEL_ENDPOINTS_JSON: '{"a":{"apiKey":sk-not-for-the-screen}}',
    });
    expect(check.status).toBe("FAIL");
    expect(JSON.stringify(check)).not.toContain("sk-not");
  });
});
