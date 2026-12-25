import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { apiOperations } from "@akp/contracts";
import { Command } from "commander";
import { beforeAll, describe, expect, it } from "vitest";
import { fieldsOf, operationCommands } from "../src/akp/commands/operations.js";
import { addGlobalOptions, register } from "../src/akp/spec.js";

const root = path.resolve(import.meta.dirname, "..");
let commands: Array<{ command: string; summary: string }>;

beforeAll(async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", path.join(root, "src/main.ts"), "commands"],
    { cwd: root, maxBuffer: 32 * 1024 * 1024 },
  );
  commands = JSON.parse(stdout).commands;
}, 120_000);

describe("the command line covers the platform", () => {
  it("has a command for each operation of the contract", () => {
    const names = new Set(commands.map(({ command }) => command.slice(4)));
    expect(
      apiOperations()
        .filter(({ command }) => !names.has(command))
        .map(({ id, command }) => `${id}: ${command}`),
    ).toEqual([]);
  });

  it("names each command once and says what it does", () => {
    const names = commands.map(({ command }) => command);
    expect(new Set(names).size).toBe(names.length);
    for (const { command, summary } of commands)
      expect(summary, command).toBeTruthy();
  });

  it("gives every input an option of its own", () => {
    for (const operation of apiOperations()) {
      const flags = fieldsOf(operation).map(({ flag }) => flag);
      expect(new Set(flags).size, operation.command).toBe(flags.length);
    }
    // Commander refuses two options with one name: this would throw.
    const program = new Command();
    addGlobalOptions(program);
    register(program, [], operationCommands(new Set()));
    expect(program.commands.length).toBeGreaterThan(20);
  });

  it("sends nothing with --dry-run, also from the earliest commands", async () => {
    for (const args of [
      ["review", "r1", "--decision", "APPROVE", "--reason", "x"],
      ["lint", "run"],
    ]) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "src/main.ts", ...args, "--dry-run"],
        {
          cwd: root,
          env: {
            ...process.env,
            // Nobody listens there: sending it would fail.
            AKP_API_URL: "http://127.0.0.1:9",
            AKP_API_TOKEN: "none",
          },
        },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        dryRun: true,
        method: "POST",
      });
    }
  }, 60_000);
});
