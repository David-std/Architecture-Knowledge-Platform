import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { CliError, usage } from "./errors.js";

/** Settings of one server and account; several live side by side. */
export interface Configuration {
  server?: string;
  /** The base commands work in unless they name another. */
  base?: string;
  format?: string;
  language?: string;
}
export const CONFIGURATION_KEYS = [
  "server",
  "base",
  "format",
  "language",
] as const;
export type ConfigurationKey = (typeof CONFIGURATION_KEYS)[number];

interface ConfigFile {
  version: 1;
  active: string;
  configurations: Record<string, Configuration>;
}

export interface StoredCredential {
  token: string;
  /** The only server this token is ever sent to. */
  server: string;
  kind: "AGENT" | "PERSON";
  email: string | null;
  clientName: string;
}

/** An hour's credential for one base, kept so it is not asked for each time. */
export interface CachedAccess {
  token: string;
  expiresAt: string;
  spaceId: string;
  sessionId: string;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/u;

export function configDirectory(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AKP_CONFIG_DIR?.trim()) return path.resolve(env.AKP_CONFIG_DIR);
  if (process.platform === "win32" && env.APPDATA)
    return path.join(env.APPDATA, "akp");
  return path.join(
    env.XDG_CONFIG_HOME?.trim() || path.join(homedir(), ".config"),
    "akp",
  );
}

/** The files of the CLI, readable only by their owner. */
export class ConfigStore {
  constructor(
    readonly directory: string = configDirectory(),
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private read<T>(file: string, fallback: T): T {
    let text: string;
    try {
      text = readFileSync(path.join(this.directory, file), "utf8");
    } catch {
      return fallback;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CliError({
        code: "CONFIG_DAMAGED",
        message: `${path.join(this.directory, file)} cannot be read.`,
        hint: "Correct it, or delete it and sign in again.",
      });
    }
  }

  private write(file: string, value: unknown): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const target = path.join(this.directory, file);
    // Written aside and moved, so two commands at once never leave half.
    const draft = `${target}.${randomUUID()}`;
    writeFileSync(draft, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
    });
    chmodSync(draft, 0o600);
    try {
      renameSync(draft, target);
    } catch (error) {
      rmSync(draft, { force: true });
      throw error;
    }
  }

  private file(): ConfigFile {
    return this.read<ConfigFile>("config.json", {
      version: 1,
      active: "default",
      configurations: { default: {} },
    });
  }

  /** The configuration in use: AKP_CONFIGURATION wins over the active one. */
  get active(): string {
    return this.env.AKP_CONFIGURATION?.trim() || this.file().active;
  }

  list(): Array<{ name: string; active: boolean } & Configuration> {
    const { configurations } = this.file();
    return Object.entries(configurations).map(([name, value]) => ({
      name,
      active: name === this.active,
      ...value,
    }));
  }

  current(): Configuration {
    const { configurations } = this.file();
    const name = this.active;
    if (!Object.hasOwn(configurations, name) && name !== "default")
      throw usage(
        `There is no configuration called ${name}.`,
        "Run 'akp config list' to see them.",
      );
    return configurations[name] ?? {};
  }

  create(name: string): void {
    if (!NAME.test(name))
      throw usage("A configuration name has small letters, digits and dashes.");
    const file = this.file();
    if (Object.hasOwn(file.configurations, name))
      throw usage(`There is already a configuration called ${name}.`);
    file.configurations[name] = {};
    file.active = name;
    this.write("config.json", file);
  }

  activate(name: string): void {
    const file = this.file();
    if (!Object.hasOwn(file.configurations, name))
      throw usage(`There is no configuration called ${name}.`);
    file.active = name;
    this.write("config.json", file);
  }

  remove(name: string): void {
    const file = this.file();
    if (!Object.hasOwn(file.configurations, name))
      throw usage(`There is no configuration called ${name}.`);
    if (name === file.active)
      throw usage("Activate another configuration before deleting this one.");
    delete file.configurations[name];
    this.write("config.json", file);
    this.forgetCredential(name);
  }

  set(key: ConfigurationKey, value: string | null): void {
    const file = this.file();
    const name = this.active;
    const next = { ...file.configurations[name] };
    if (value === null) delete next[key];
    else next[key] = value;
    file.configurations[name] = next;
    this.write("config.json", file);
  }

  credential(name = this.active): StoredCredential | null {
    const all = this.read<Record<string, StoredCredential>>(
      "credentials.json",
      {},
    );
    return Object.hasOwn(all, name) ? all[name]! : null;
  }

  credentials(): Record<string, StoredCredential> {
    return this.read<Record<string, StoredCredential>>("credentials.json", {});
  }

  saveCredential(credential: StoredCredential): void {
    const all = this.credentials();
    all[this.active] = credential;
    this.write("credentials.json", all);
    this.forgetAccess();
  }

  forgetCredential(name = this.active): void {
    const all = this.credentials();
    if (Object.hasOwn(all, name)) {
      delete all[name];
      this.write("credentials.json", all);
    }
    this.forgetAccess(name);
  }

  access(key: string): CachedAccess | null {
    const all = this.read<Record<string, CachedAccess>>("access.json", {});
    const found = Object.hasOwn(all, `${this.active}/${key}`)
      ? all[`${this.active}/${key}`]!
      : null;
    // One that ends within the minute could end on the way.
    return found && Date.parse(found.expiresAt) > Date.now() + 60_000
      ? found
      : null;
  }

  saveAccess(key: string, access: CachedAccess): void {
    const kept = Object.entries(
      this.read<Record<string, CachedAccess>>("access.json", {}),
    ).filter(([, value]) => Date.parse(value.expiresAt) > Date.now());
    this.write("access.json", {
      ...Object.fromEntries(kept),
      [`${this.active}/${key}`]: access,
    });
  }

  forgetAccess(name = this.active): void {
    const all = this.read<Record<string, CachedAccess>>("access.json", {});
    const kept = Object.entries(all).filter(
      ([key]) => !key.startsWith(`${name}/`),
    );
    if (kept.length !== Object.keys(all).length)
      this.write("access.json", Object.fromEntries(kept));
  }
}
