import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VaultImportProfile } from "@akp/vault-importer";

export function writeImportReport(
  reportPath: string,
  contents: string,
): boolean {
  try {
    writeFileSync(reportPath, contents, "utf8");
    return true;
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }

  // Some Windows Controlled Folder Access configurations reject Node writes to
  // Documents while permitting an explicit PowerShell copy. Keep the fallback
  // narrow, argument-safe and auditable.
  const temporaryPath = path.join(tmpdir(), `akp-report-${process.pid}.md`);
  writeFileSync(temporaryPath, contents, "utf8");
  const copy = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Copy-Item -LiteralPath $env:AKP_REPORT_SOURCE -Destination $env:AKP_REPORT_TARGET -Force",
    ],
    {
      env: {
        ...process.env,
        AKP_REPORT_SOURCE: temporaryPath,
        AKP_REPORT_TARGET: reportPath,
      },
      encoding: "utf8",
      windowsHide: true,
    },
  );
  try {
    unlinkSync(temporaryPath);
  } catch {
    // The operating system will eventually clean its temporary directory.
  }
  if (copy.status !== 0) {
    console.warn(
      `Report persistence was blocked by Windows folder policy: ${copy.stderr || copy.stdout}`,
    );
    return false;
  }
  return true;
}

export function readImportProfile(profilePath: string): VaultImportProfile {
  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(profilePath), "utf8"),
  );
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error("Import profile must be a JSON object.");
  }
  return parsed as VaultImportProfile;
}
