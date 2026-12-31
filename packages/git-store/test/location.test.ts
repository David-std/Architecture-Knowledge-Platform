import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configuredManagedRepository } from "../src/index.js";

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

describe("where approved knowledge is kept", () => {
  it("is where the settings say", () => {
    expect(configuredManagedRepository({ AKP_MANAGED_REPO: "/srv/k" })).toBe(
      path.resolve("/srv/k"),
    );
  });

  it("is never the temporary folder nor inside the installation", () => {
    // Folders of its own: the real ones may hold a repository already.
    const empty = mkdtempSync(path.join(tmpdir(), "akp-location-"));
    folders.push(empty);
    for (const name of ["TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE"])
      vi.stubEnv(name, empty);
    const kept = configuredManagedRepository({});
    expect(kept.startsWith(path.join(homedir(), ".akp"))).toBe(true);
    expect(path.relative(process.cwd(), kept).startsWith("..")).toBe(true);
    // One left there by an earlier version stops it, instead of starting over.
    mkdirSync(path.join(empty, "akp-managed-knowledge", ".git"), {
      recursive: true,
    });
    expect(() => configuredManagedRepository({})).toThrow(
      "MANAGED_REPOSITORY_IN_TEMPORARY_FOLDER",
    );
  });
});
