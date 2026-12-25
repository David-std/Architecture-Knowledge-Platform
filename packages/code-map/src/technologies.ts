import type { Technology } from "./model.js";

type Kind = Technology["kind"];

/** What well-known libraries are, by the start of their name. */
const KNOWN: ReadonlyArray<readonly [RegExp, Kind]> = [
  [
    /^(?:next|react|vue|nuxt|@angular\/core|svelte|astro|express|fastify|@nestjs\/core|koa|hono|django|flask|fastapi|spring-boot.*|quarkus.*|ktor.*|micronaut.*|android.*|androidx\.compose.*|electron|expo|react-native)$/u,
    "framework",
  ],
  [
    /^(?:pg|postgres.*|mysql.*|mongodb.*|mongoose|redis|ioredis|sqlite.*|better-sqlite3|psycopg.*|sqlalchemy|prisma|@prisma\/client|h2|flyway.*|room.*|neo4j.*)$/u,
    "database",
  ],
  [
    /^(?:typescript|eslint.*|prettier|vitest|jest|tsx|turbo|vite|webpack|esbuild|playwright|@playwright\/.*|ruff|mypy|pytest|junit.*|mockito.*|gradle.*|maven.*|docker|dependency-cruiser|rollup|babel.*|@types\/.*)$/u,
    "tool",
  ],
];

const kindOf = (name: string): Kind =>
  KNOWN.find(([pattern]) => pattern.test(name))?.[1] ?? "library";

export interface Declared {
  name: string;
  version?: string;
}

/** What a package file says it depends on, and how it describes itself. */
export function readManifest(
  file: string,
  text: string,
): { name?: string; description?: string; runs: boolean; uses: Declared[] } {
  const base = file.split("/").at(-1)!;
  const uses: Declared[] = [];
  if (base === "package.json") {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { runs: false, uses };
    }
    for (const group of ["dependencies", "devDependencies"])
      for (const [name, version] of Object.entries(
        (json[group] as Record<string, unknown> | undefined) ?? {},
      ))
        uses.push(
          typeof version === "string" && /\d/u.test(version)
            ? { name, version: version.replace(/^[\^~]/u, "") }
            : { name },
        );
    const scripts = (json.scripts ?? {}) as Record<string, unknown>;
    return {
      ...(typeof json.name === "string" ? { name: json.name } : {}),
      ...(typeof json.description === "string" && json.description
        ? { description: json.description }
        : {}),
      runs: Boolean(json.bin ?? scripts.start ?? scripts.dev),
      uses,
    };
  }
  if (base === "pyproject.toml" || /^requirements.*\.txt$/u.test(base)) {
    const lines =
      base === "pyproject.toml"
        ? [...text.matchAll(/^\s*"([A-Za-z0-9_.[\]-]+)\s*([^"]*)"/gmu)]
        : [...text.matchAll(/^([A-Za-z0-9_.[\]-]+)\s*([=<>~!][^\s;#]*)?/gmu)];
    for (const [, name, rule] of lines) {
      const version = /\d[\w.]*/u.exec(rule ?? "")?.[0];
      uses.push({
        name: name!.replace(/\[.*\]/u, "").toLowerCase(),
        ...(version ? { version } : {}),
      });
    }
    const name = /^name\s*=\s*"([^"]+)"/mu.exec(text)?.[1];
    const description = /^description\s*=\s*"([^"]+)"/mu.exec(text)?.[1];
    return {
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      runs: /^\[project\.scripts\]/mu.test(text),
      uses,
    };
  }
  if (base === "pom.xml") {
    const own = text.replace(/<parent>[\s\S]*?<\/parent>/u, "");
    for (const [, block] of text.matchAll(
      /<(?:dependency|parent)>([\s\S]*?)<\/(?:dependency|parent)>/gu,
    )) {
      const name = /<artifactId>([^<]+)</u.exec(block!)?.[1];
      const version = /<version>([^<$]+)</u.exec(block!)?.[1];
      if (name) uses.push({ name, ...(version ? { version } : {}) });
    }
    const name = /<artifactId>([^<]+)</u.exec(own)?.[1];
    const description = /<description>([^<]+)</u.exec(own)?.[1];
    return {
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      runs: text.includes("spring-boot-maven-plugin"),
      uses,
    };
  }
  if (/^build\.gradle(?:\.kts)?$/u.test(base)) {
    for (const [, , name, version] of text.matchAll(
      /["']([\w.-]+):([\w.-]+)(?::([\w.-]+))?["']/gu,
    ))
      uses.push({
        name: name!,
        ...(version ? { version } : {}),
      });
    return { runs: /application|spring|android/u.test(text), uses };
  }
  return { runs: false, uses };
}

export function technology(
  name: string,
  version: string | undefined,
  modules: string[],
): Technology {
  return {
    name,
    ...(version ? { version } : {}),
    kind: kindOf(name),
    modules,
  };
}
