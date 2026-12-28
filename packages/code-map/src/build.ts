import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  CODE_MAP_VERSION,
  isTestPath,
  type CodeMap,
  type LanguageExtractor,
  type MapEdge,
  type MapModule,
  type SourceFile,
  type Technology,
} from "./model.js";
import { readManifest, technology, type Declared } from "./technologies.js";

const run = promisify(execFile);

const MANIFEST =
  /(?:^|\/)(?:package\.json|pyproject\.toml|requirements[^/]*\.txt|pom\.xml|build\.gradle(?:\.kts)?)$/u;
/** Written by a tool: it says nothing of how the project is thought. */
const GENERATED =
  /(?:^|\/)(?:node_modules|dist|build|out|target|vendor|coverage|\.next|generated)\/|\.(?:min\.js|data\.ts|d\.ts|generated\.\w+)$/u;
/** Code the map cannot read; it says so rather than looking complete. */
const UNREAD: Readonly<Record<string, string>> = {
  ".c": "C",
  ".cc": "C++",
  ".cpp": "C++",
  ".cs": "C#",
  ".dart": "Dart",
  ".ex": "Elixir",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".lua": "Lua",
  ".php": "PHP",
  ".ps1": "PowerShell",
  ".py": "Python",
  ".rb": "Ruby",
  ".rs": "Rust",
  ".scala": "Scala",
  ".sh": "Shell",
  ".sql": "SQL",
  ".svelte": "Svelte",
  ".swift": "Swift",
  ".vue": "Vue",
};

const shortHash = (text: string) =>
  createHash("sha256").update(text).digest("base64url").slice(0, 12);

const MOST_FILES = 20_000;
const LARGEST_FILE = 1_500_000;

export interface BuildOptions {
  root: string;
  extractors: readonly LanguageExtractor[];
  repository?: string;
  say?: (message: string) => void;
}

const git = async (root: string, ...args: string[]) =>
  (
    await run("git", ["-C", root, ...args], {
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    })
  ).stdout;

/** The files Git knows of, so that nothing ignored is ever read. */
async function trackedFiles(root: string): Promise<string[]> {
  const listed = await git(
    root,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  );
  // One deleted without a commit is still listed, and is simply not there.
  return [...new Set(listed.split("\0").filter(Boolean))]
    .filter((file) => existsSync(path.join(root, file)))
    .sort();
}

/** The nearest folder with a package file; otherwise its first two. */
function moduleOf(file: string, folders: ReadonlySet<string>): string {
  for (
    let folder = path.posix.dirname(file);
    folder !== ".";
    folder = path.posix.dirname(folder)
  )
    if (folders.has(folder)) return folder;
  const parts = file.split("/").slice(0, -1);
  return parts.length
    ? parts.slice(0, folders.size > 1 ? 1 : 2).join("/")
    : ".";
}

/**
 * What the rest of the code leans on. Tests lean on everything, so they do
 * not count; imports count for less than real uses.
 */
function ranks(
  ids: readonly string[],
  edges: readonly MapEdge[],
  fileOf: (id: string) => string,
): Map<string, number> {
  const index = new Map(ids.map((id, position) => [id, position]));
  const out = new Float64Array(ids.length);
  const links: Array<[number, number, number]> = [];
  for (const { from, to, kind, lines } of edges) {
    if (isTestPath(fileOf(from))) continue;
    const [a, b] = [index.get(from), index.get(to)];
    if (a === undefined || b === undefined) continue;
    const weight = kind === "imports" ? 0.3 : Math.min(lines.length, 3);
    links.push([a, b, weight]);
    out[a]! += weight;
  }
  let score = new Float64Array(ids.length).fill(1 / ids.length);
  for (let round = 0; round < 30; round += 1) {
    const next = new Float64Array(ids.length).fill(0.15 / ids.length);
    for (const [a, b, weight] of links)
      next[b]! += (0.85 * score[a]! * weight) / out[a]!;
    score = next;
  }
  return new Map(
    ids.map((id, position) => [
      id,
      Number((score[position]! * 1e4).toFixed(3)),
    ]),
  );
}

export async function buildCodeMap(options: BuildOptions): Promise<CodeMap> {
  const { say = () => undefined } = options;
  const root = path.resolve(options.root);
  const commit = (await git(root, "rev-parse", "HEAD")).trim();
  const dirty = Boolean((await git(root, "status", "--porcelain")).trim());
  const tracked = (await trackedFiles(root)).filter(
    (file) => !GENERATED.test(file),
  );
  const gaps: string[] = [];
  const manifests = new Map<string, string>();
  for (const file of tracked.filter((name) => MANIFEST.test(name)))
    manifests.set(
      file,
      await readFile(path.join(root, file), "utf8").catch(() => ""),
    );

  const readable = new Set(
    options.extractors.flatMap(({ extensions }) => extensions),
  );
  const wanted = tracked.filter((file) =>
    readable.has(path.posix.extname(file)),
  );
  if (wanted.length > MOST_FILES)
    gaps.push(
      `Only the first ${MOST_FILES} of ${wanted.length} files were read.`,
    );
  const sources: SourceFile[] = [];
  for (const file of wanted.slice(0, MOST_FILES)) {
    const text = await readFile(path.join(root, file), "utf8").catch(
      () => null,
    );
    if (text === null) gaps.push(`${file}: could not be read`);
    else if (text.length > LARGEST_FILE) gaps.push(`${file}: too large`);
    else sources.push({ path: file, text });
  }

  const unread = new Map<string, number>();
  for (const file of tracked) {
    const language = UNREAD[path.posix.extname(file)];
    if (language && !readable.has(path.posix.extname(file)))
      unread.set(language, (unread.get(language) ?? 0) + 1);
  }
  if (unread.size)
    gaps.push(
      `Languages without a reader: ${[...unread]
        .map(([name, files]) => `${name} (${files} files)`)
        .join(", ")}.`,
    );

  const map: CodeMap = {
    version: CODE_MAP_VERSION,
    repository: options.repository ?? path.basename(root),
    commit,
    dirty,
    languages: [],
    technologies: [],
    modules: [],
    files: [],
    symbols: [],
    edges: [],
    gaps,
  };
  const libraries = new Map<string, string[]>();
  const docs = new Map<string, string>();
  const drafts = [];
  for (const extractor of options.extractors) {
    const files = sources.filter(({ path: file }) =>
      extractor.extensions.includes(path.posix.extname(file)),
    );
    if (!files.length) continue;
    say(`${extractor.language}: ${files.length} files`);
    const read = await extractor.extract({ root, files, manifests });
    // One by one: a call does not take the hundreds of thousands of a big
    // repository as arguments.
    for (const symbol of read.symbols) drafts.push(symbol);
    for (const edge of read.edges) map.edges.push(edge);
    read.libraries.forEach((names, file) => libraries.set(file, names));
    read.docs.forEach((doc, file) => docs.set(file, doc));
    for (const gap of read.gaps) gaps.push(gap);
  }

  const symbolFile = new Map(drafts.map(({ id, file }) => [id, file]));
  const fileOf = (id: string) => symbolFile.get(id) ?? id;
  const score = ranks(
    [...sources.map(({ path: file }) => file), ...symbolFile.keys()],
    map.edges,
    fileOf,
  );
  const linesOf = new Map(
    sources.map(({ path: file, text }) => [file, text.split(/\r?\n/u)]),
  );
  map.symbols = drafts.map((draft) => ({
    ...draft,
    hash: shortHash(
      linesOf
        .get(draft.file)!
        .slice(draft.line - 1, draft.end)
        .join("\n"),
    ),
    rank: score.get(draft.id) ?? 0,
  }));

  const folders = new Set(
    [...manifests.keys()]
      .map((file) => path.posix.dirname(file))
      .filter((folder) => folder !== "."),
  );
  const readerOf = (file: string) =>
    options.extractors.find(({ extensions }) =>
      extensions.includes(path.posix.extname(file)),
    )!;
  const languageOf = (file: string) => {
    const reader = readerOf(file);
    return reader.languageOf?.(file) ?? reader.language;
  };
  map.files = sources.map(({ path: file, text }) => {
    const doc = docs.get(file);
    return {
      path: file,
      module: moduleOf(file, folders),
      language: languageOf(file),
      lines: text.split("\n").length,
      test: isTestPath(file),
      hash: shortHash(text),
      libraries: libraries.get(file) ?? [],
      ...(doc ? { doc } : {}),
      rank: score.get(file) ?? 0,
    };
  });

  const languages = new Map<string, CodeMap["languages"][number]>();
  for (const { path: file, language: name, lines } of map.files) {
    const known = languages.get(name) ?? {
      name,
      files: 0,
      lines: 0,
      reading: readerOf(file).reading,
    };
    known.files += 1;
    known.lines += lines;
    languages.set(name, known);
  }
  map.languages = [...languages.values()].sort(
    (left, right) => right.lines - left.lines,
  );

  map.modules = modulesOf(map, manifests, fileOf);
  map.technologies = technologiesOf(map, manifests);
  for (const module of map.modules)
    module.technologies = map.technologies
      .filter(
        ({ kind, modules }) =>
          kind !== "language" && modules.includes(module.id),
      )
      .map(({ name }) => name);
  return map;
}

function modulesOf(
  map: CodeMap,
  manifests: ReadonlyMap<string, string>,
  fileOf: (id: string) => string,
): MapModule[] {
  const module = new Map(map.files.map((file) => [file.path, file.module]));
  const links = new Map<string, Map<string, number>>();
  const test = new Set(
    map.files.filter((file) => file.test).map((file) => file.path),
  );
  for (const { from, to, lines } of map.edges) {
    if (test.has(fileOf(from))) continue;
    const [a, b] = [module.get(fileOf(from)), module.get(fileOf(to))];
    if (!a || !b || a === b) continue;
    const known = links.get(a) ?? new Map<string, number>();
    known.set(b, (known.get(b) ?? 0) + lines.length);
    links.set(a, known);
  }
  return [...new Set(module.values())].sort().map((id) => {
    const files = map.files.filter((file) => file.module === id);
    const manifest = [...manifests].find(
      ([file]) => path.posix.dirname(file) === id,
    );
    const said = manifest && readManifest(...manifest);
    return {
      id,
      name: said?.name ?? id,
      kind: !said ? "folder" : said.runs ? "application" : "package",
      ...(said?.description ? { description: said.description } : {}),
      files: files.length,
      lines: files.reduce((sum, file) => sum + file.lines, 0),
      languages: [...new Set(files.map((file) => file.language))],
      technologies: [],
      dependsOn: [...(links.get(id) ?? [])]
        .map(([target, uses]) => ({ id: target, uses }))
        .sort((left, right) => right.uses - left.uses),
    };
  });
}

function technologiesOf(
  map: CodeMap,
  manifests: ReadonlyMap<string, string>,
): Technology[] {
  const own = new Set(map.modules.map(({ name }) => name));
  const found = new Map<string, { version?: string; modules: Set<string> }>();
  const note = ({ name, version }: Declared, module: string) => {
    if (own.has(name) || name === "node") return;
    const known = found.get(name) ?? { modules: new Set<string>() };
    if (version && !known.version) known.version = version;
    known.modules.add(module);
    found.set(name, known);
  };
  const ids = new Set(map.modules.map(({ id }) => id));
  for (const [file, text] of manifests) {
    const folder = path.posix.dirname(file);
    if (folder !== "." && !ids.has(folder)) continue;
    for (const declared of readManifest(file, text).uses)
      note(declared, folder);
  }
  for (const file of map.files)
    for (const name of file.libraries)
      if (found.has(name)) note({ name }, file.module);
  return [
    ...map.languages.map(({ name }) => ({
      name,
      kind: "language" as const,
      modules: map.modules
        .filter(({ languages }) => languages.includes(name))
        .map(({ id }) => id),
    })),
    ...[...found]
      .map(([name, { version, modules }]) =>
        technology(name, version, [...modules].sort()),
      )
      .sort(
        (left, right) =>
          right.modules.length - left.modules.length ||
          left.name.localeCompare(right.name),
      ),
  ];
}
