import { spawnSync } from "node:child_process";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  PasswordInputError,
  readPasswordFromStream,
} from "../src/operator/password-input.js";

const cliRoot = path.resolve(import.meta.dirname, "..");

describe("akp-operator user set-password input", () => {
  it("takes the first line of piped standard input", async () => {
    expect(
      await readPasswordFromStream(
        Readable.from(["una frase de paso larga\r\nignored second line\n"]),
      ),
    ).toBe("una frase de paso larga");
    expect(
      await readPasswordFromStream(
        Readable.from([Buffer.from("split "), Buffer.from("chunks here")]),
      ),
    ).toBe("split chunks here");
  });

  it("refuses empty and oversized input", async () => {
    await expect(
      readPasswordFromStream(Readable.from(["\n"])),
    ).rejects.toBeInstanceOf(PasswordInputError);
    await expect(
      readPasswordFromStream(Readable.from(["x".repeat(5000)])),
    ).rejects.toBeInstanceOf(PasswordInputError);
  });

  it("has no option that accepts the password as an argument", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/operator/main.ts",
        "user",
        "set-password",
        "--help",
      ],
      {
        cwd: cliRoot,
        encoding: "utf8",
        env: { ...process.env },
        timeout: 60_000,
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--email <email>");
    expect(result.stdout).not.toMatch(/--password/u);
  }, 90_000);
});
