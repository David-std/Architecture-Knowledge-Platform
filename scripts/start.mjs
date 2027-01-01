// Starts what AKP needs in one terminal: API, worker, console and MCP server,
// compiled, with the settings of `.env`. Ctrl+C stops all of them.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import process from "node:process";

const stop = (message) => {
  console.error(`\n${message}\n`);
  process.exit(1);
};

if (existsSync(".env")) process.loadEnvFile(".env");
else stop("There is no .env yet. Write one with: pnpm env:create");

const api = new URL(process.env.AKP_API_URL ?? "http://127.0.0.1:8080");
const webPort = process.env.AKP_WEB_PORT ?? "3000";
const mcpPort = process.env.AKP_MCP_HTTP_PORT ?? "8081";
const console_ = `http://127.0.0.1:${webPort}`;
const parts = [
  {
    name: "api",
    file: "apps/api/dist/apps/api/src/server.js",
    env: { PORT: api.port || "8080" },
    port: api.port || "8080",
    setting: "AKP_API_URL",
  },
  { name: "worker", file: "apps/worker/dist/apps/worker/src/worker.js" },
  {
    name: "mcp",
    file: "apps/mcp/dist/apps/mcp/src/http.js",
    env: { AKP_MCP_HTTP_PORT: mcpPort },
    port: mcpPort,
    setting: "AKP_MCP_HTTP_PORT",
  },
  {
    name: "web",
    file: "apps/web/.next/standalone/apps/web/server.js",
    env: {
      PORT: webPort,
      HOSTNAME: "127.0.0.1",
      AKP_API_URL: api.origin,
      // The console moves to its own folder when it starts.
      AKP_CLI_PACKAGE:
        process.env.AKP_CLI_PACKAGE ??
        path.resolve("apps/cli/dist/akp-cli.tgz"),
      AKP_MCP_URL: process.env.AKP_MCP_URL ?? `http://127.0.0.1:${mcpPort}`,
    },
    port: webPort,
    setting: "AKP_WEB_PORT",
  },
];

const missing = parts.filter(({ file }) => !existsSync(file));
if (missing.length)
  stop(
    `Not compiled yet: ${missing.map(({ name }) => name).join(", ")}. Run: pnpm build`,
  );

const taken = (port) =>
  new Promise((done) => {
    const probe = createServer()
      .once("error", () => done(true))
      .once("listening", () => probe.close(() => done(false)))
      .listen(Number(port), "127.0.0.1");
  });
for (const { name, port, setting } of parts)
  if (port && (await taken(port)))
    stop(
      `Port ${port}, for the ${name}, is in use by another program. Choose another one in .env with ${setting}.`,
    );

const running = new Map();
let ending = false;
const end = (code) => {
  if (ending) return;
  ending = true;
  process.exitCode = code;
  for (const child of running.values()) child.kill();
  setTimeout(() => process.exit(code), 8_000).unref();
};
const colours = { api: 36, worker: 33, mcp: 35, web: 32 };
for (const { name, file, env = {} } of parts) {
  const child = spawn(process.execPath, [path.resolve(file)], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.set(name, child);
  const label = process.stdout.isTTY
    ? `\u001b[${colours[name]}m${name.padEnd(6)}\u001b[0m `
    : `${name.padEnd(6)} `;
  for (const [stream, out] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ]) {
    let rest = "";
    stream.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines)
        // One line for every request would hide what matters.
        if (
          line.trim() &&
          !/"msg":"(?:incoming request|request completed)"/u.test(line)
        )
          out.write(`${label}${line}\n`);
    });
  }
  child.on("exit", (code) => {
    running.delete(name);
    if (!ending) {
      console.error(`\nThe ${name} stopped (${code}). Stopping the rest.`);
      end(code || 1);
    }
  });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => end(0));

const { configuredManagedRepository } =
  await import("../packages/git-store/dist/index.js");
const answers = async (url) =>
  fetch(url, { signal: AbortSignal.timeout(2_000) })
    .then((response) => response.ok)
    .catch(() => false);
for (let tries = 0; tries < 120 && !ending; tries += 1) {
  if (
    (await answers(`${api.origin}/health/readiness`)) &&
    (await answers(`${console_}/login`))
  ) {
    console.log(
      `\nAKP is ready: ${console_}\nApproved knowledge: ${configuredManagedRepository()}\nCtrl+C stops it.\n`,
    );
    break;
  }
  await new Promise((next) => setTimeout(next, 1_000));
}
