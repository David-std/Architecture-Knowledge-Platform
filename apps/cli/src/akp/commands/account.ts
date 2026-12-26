import { spawn } from "node:child_process";
import { hostname, userInfo } from "node:os";
import type { Self } from "../client.js";
import { AkpClient } from "../client.js";
import {
  CONFIGURATION_KEYS,
  type ConfigurationKey,
  type StoredCredential,
} from "../config.js";
import { CliError, EXIT, usage } from "../errors.js";
import { FORMATS } from "../output.js";
import { option, text, type CommandSpec, type Context } from "../spec.js";

interface DeviceSignIn {
  deviceCode: string;
  userCode: string;
  verificationPath: string;
  verificationUrl?: string | null;
  expiresAt: string;
  intervalSeconds: number;
}

/** Opens the page in the browser of whoever is there; if not, they have the link. */
function openBrowser(url: string): void {
  // Only an address of the web is ever given to the system to open.
  if (!/^https?:\/\/[^\s"'<>|&^]+$/u.test(url)) return;
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command as string, args as string[], {
    stdio: "ignore",
    detached: true,
  });
  child.on("error", () => undefined);
  child.unref();
}

const described = (self: Self, context: Context) => ({
  server: context.client.server,
  configuration: context.store.active,
  account: self.person.email,
  name: self.person.name,
  as:
    context.client.signedInAs === "ENVIRONMENT"
      ? "AKP_API_TOKEN"
      : self.connection.kind === "AGENT"
        ? "an agent of this person"
        : "this person",
  application: self.connection.clientName,
  actions: self.connection.allowedActions,
  expiresIfUnused: self.connection.expiresAt || null,
  base: context.store.current().base ?? null,
  bases: self.bases.map(({ name }) => name),
});

export function serverOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usage(
      `${value} is not an address.`,
      "Write it like https://akp.example.com.",
    );
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    if (url.protocol !== "http:")
      throw usage("The address of the server starts with https:// or http://.");
  return url.origin;
}

export async function signIn(
  context: Context,
  /** Open the browser even when nobody sees this terminal. */
  { browser = false } = {},
): Promise<unknown> {
  const { store } = context;
  const requested = option(context, "server");
  if (requested) store.set("server", serverOf(requested));
  const client = requested ? new AkpClient(store) : context.client;
  if (
    client.server.startsWith("http://") &&
    !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|$)/u.test(client.server)
  )
    context.say(
      "Warning: this address is not encrypted (http). Use it only in a network you trust.",
    );
  const kind = context.options.asMe ? "PERSON" : "AGENT";
  const clientName =
    option(context, "name") ?? `akp CLI (${userInfo().username}@${hostname()})`;
  const started = await client.call<DeviceSignIn>("/v1/connections/device", {
    method: "POST",
    anonymous: true,
    body: { clientName: clientName.slice(0, 120), kind },
  });
  const page =
    started.verificationUrl ?? `${client.server}${started.verificationPath}`;
  const url = `${page}?codigo=${started.userCode}`;
  // Always said, even with --quiet: without it nobody could go on.
  process.stderr.write(
    `Open this page and approve the code ${started.userCode}:\n\n  ${url}\n\nWaiting for the approval…\n`,
  );
  if (browser || (context.options.browser !== false && process.stderr.isTTY))
    openBrowser(url);
  const until = Date.parse(started.expiresAt);
  while (Date.now() < until) {
    await new Promise((resolve) =>
      setTimeout(resolve, started.intervalSeconds * 1000),
    );
    try {
      const done = await client.call<{
        token: string;
        connection: { kind: StoredCredential["kind"]; clientName: string };
      }>("/v1/connections/device/token", {
        method: "POST",
        anonymous: true,
        body: { deviceCode: started.deviceCode },
      });
      const credential = {
        token: done.token,
        server: client.server,
        kind: done.connection.kind,
        clientName: done.connection.clientName,
        email: null as string | null,
      };
      const before = store.credential();
      store.saveCredential(credential);
      const signedIn = new AkpClient(store);
      const self = await signedIn.self();
      store.saveCredential({ ...credential, email: self.person.email });
      if (before)
        context.say(
          `The earlier connection of ${before.email ?? "this configuration"} stays listed in the console until you disconnect it.`,
        );
      // The usual base may be of another server, or out of reach by now.
      const usual = store.current().base;
      if (usual && !self.bases.some(({ key }) => key === usual))
        store.set("base", null);
      if (!store.current().base && self.bases.length === 1)
        store.set("base", self.bases[0]!.key);
      return described(self, { ...context, client: signedIn });
    } catch (error) {
      if (error instanceof CliError && error.code === "DEVICE_SIGN_IN_PENDING")
        continue;
      if (error instanceof CliError && error.code === "DEVICE_SIGN_IN_DENIED")
        throw new CliError({
          code: error.code,
          message: "The connection was refused in the console.",
          exitCode: EXIT.NOT_ALLOWED,
        });
      throw error;
    }
  }
  throw new CliError({
    code: "DEVICE_SIGN_IN_EXPIRED",
    message: "Nobody approved the code in time.",
    hint: "Run 'akp auth login' again.",
    exitCode: EXIT.TIMED_OUT,
  });
}

function key(value: string): ConfigurationKey {
  if (!(CONFIGURATION_KEYS as readonly string[]).includes(value))
    throw usage(
      `There is no setting called ${value}.`,
      `They are: ${CONFIGURATION_KEYS.join(", ")}.`,
    );
  return value as ConfigurationKey;
}

export const ACCOUNT_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["auth", "login"],
    summary: "Connect this computer: you approve it in the console",
    audience: "ANYONE",
    options: [
      {
        flags: "--server <url>",
        description: "Address of AKP; it is remembered",
      },
      {
        flags: "--as-me",
        description:
          "With your own permissions, for you to use; without it, as an agent of yours",
      },
      {
        flags: "--name <name>",
        description: "How it will be listed in the console",
      },
      { flags: "--no-browser", description: "Do not open the browser" },
    ],
    examples: [
      "akp auth login --server https://akp.example.com",
      "akp auth login --as-me",
    ],
    run: (context) => signIn(context),
  },
  {
    path: ["auth", "status"],
    summary: "Who you are, what you reach and until when",
    audience: "AGENT",
    run: async (context) => described(await context.client.self(), context),
  },
  {
    path: ["auth", "list"],
    summary: "The accounts of this computer, one per configuration",
    audience: "ANYONE",
    output: {
      columns: [
        { field: "configuration", title: "configuration" },
        { field: "account", title: "account" },
        { field: "as", title: "as" },
        { field: "server", title: "server" },
      ],
    },
    run: async ({ store }) => {
      const credentials = store.credentials();
      return store
        .list()
        .filter(({ name }) => Object.hasOwn(credentials, name))
        .map(({ name, server }) => ({
          configuration: name,
          account: credentials[name]!.email,
          as: credentials[name]!.kind,
          server: server ?? null,
        }));
    },
  },
  {
    path: ["auth", "logout"],
    summary: "Disconnect this computer, here and in the server",
    audience: "ANYONE",
    run: async (context) => {
      if (!context.store.credential())
        return { signedOut: false, reason: "This computer was not signed in." };
      let revoked = true;
      try {
        await context.client.call("/v1/connections/self", {
          method: "DELETE",
          asConnection: true,
        });
      } catch (error) {
        // Already invalid there; without the server it must be said.
        revoked =
          error instanceof CliError && error.exitCode === EXIT.NOT_SIGNED_IN;
      }
      context.store.forgetCredential();
      if (!revoked)
        context.say(
          "The server did not answer: disconnect it as well in 'Mis agentes', in the console.",
        );
      return { signedOut: true, revokedInServer: revoked };
    },
  },
  {
    path: ["auth", "print-access-token"],
    summary: "An hour's token for one base, for other tools",
    audience: "AGENT",
    output: { text: (value: { token: string }) => value.token },
    examples: [
      "akp auth print-access-token --base notes --format value --fields token",
    ],
    run: async (context) => {
      if (context.client.signedInAs !== "AGENT")
        throw usage("Only the connection of an agent is exchanged for tokens.");
      const base = await context.client.base(context.global.base);
      const { token, expiresAt } = await context.client.access(base.id);
      return { token, expiresAt, vaultId: base.id };
    },
  },
  {
    path: ["config", "list"],
    summary: "The configurations of this computer",
    audience: "ANYONE",
    output: {
      columns: [
        { field: "name", title: "name" },
        { field: "active", title: "active" },
        { field: "server", title: "server" },
        { field: "base", title: "base" },
        { field: "format", title: "format" },
      ],
    },
    run: async ({ store }) => store.list(),
  },
  {
    path: ["config", "get"],
    summary: "The value of a setting",
    audience: "ANYONE",
    arguments: [
      { name: "setting", description: CONFIGURATION_KEYS.join(", ") },
    ],
    run: async (context) => {
      const name = key(text(context, 0));
      return {
        [name]:
          name === "server"
            ? context.client.server
            : (context.store.current()[name] ?? null),
      };
    },
  },
  {
    path: ["config", "set"],
    summary: "Change a setting: server, base, format or language",
    audience: "ANYONE",
    arguments: [
      { name: "setting", description: CONFIGURATION_KEYS.join(", ") },
      { name: "value", description: "Its new value" },
    ],
    examples: [
      "akp config set base course-notes",
      "akp config set language es",
    ],
    run: async (context) => {
      const name = key(text(context, 0));
      let value = text(context, 1);
      if (name === "server") value = serverOf(value);
      if (name === "base") value = (await context.client.base(value)).key;
      if (name === "language" && !["es", "en"].includes(value))
        throw usage("The language is es or en.");
      if (name === "format" && !(FORMATS as readonly string[]).includes(value))
        throw usage(`The format is one of ${FORMATS.join(", ")}.`);
      context.store.set(name, value);
      return { [name]: value };
    },
  },
  {
    path: ["config", "unset"],
    summary: "Forget a setting",
    audience: "ANYONE",
    arguments: [
      { name: "setting", description: CONFIGURATION_KEYS.join(", ") },
    ],
    run: async (context) => {
      const name = key(text(context, 0));
      context.store.set(name, null);
      return { [name]: null };
    },
  },
  {
    path: ["config", "create"],
    summary: "Start another configuration and use it",
    audience: "ANYONE",
    arguments: [{ name: "name", description: "Its name, such as work" }],
    run: async (context) => {
      context.store.create(text(context, 0));
      return { active: text(context, 0) };
    },
  },
  {
    path: ["config", "activate"],
    summary: "Use another configuration from now on",
    audience: "ANYONE",
    arguments: [{ name: "name", description: "One of 'akp config list'" }],
    run: async (context) => {
      context.store.activate(text(context, 0));
      return { active: text(context, 0) };
    },
  },
  {
    path: ["config", "delete"],
    summary: "Delete a configuration and its account in this computer",
    audience: "ANYONE",
    arguments: [{ name: "name", description: "One that is not active" }],
    run: async (context) => {
      context.store.remove(text(context, 0));
      return { deleted: text(context, 0) };
    },
  },
];
