import { CODE_MAP_VERSION, type CodeMap } from "./model.js";

const LIMITS = {
  files: 20_000,
  symbols: 400_000,
  edges: 2_000_000,
  modules: 5_000,
  technologies: 5_000,
} as const;
const SYMBOL_KINDS = new Set([
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "method",
  "const",
  "contract",
]);
const EDGE_KINDS = new Set([
  "imports",
  "calls",
  "uses",
  "extends",
  "implements",
]);

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, most = 2_000): value is string =>
  typeof value === "string" && value.length <= most && !value.includes("\0");
const maybe = (value: unknown, most?: number) =>
  value === undefined || text(value, most);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const listOf = (value: unknown, test: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(test);
/** Inside the repository: never a disk path of whoever made the map. */
const inside = (value: unknown): value is string =>
  text(value, 1_024) &&
  value !== "" &&
  !/^(?:[A-Za-z]:|[\\/])|\\|(?:^|\/)\.\.(?:\/|$)/u.test(value);

/**
 * A map comes from somebody's computer: it is checked whole before anything
 * is answered from it. Returns why it is refused, or the map.
 */
export function readCodeMap(value: unknown): CodeMap | { refused: string } {
  const refused = (what: string) => ({ refused: what });
  if (!record(value) || value.version !== CODE_MAP_VERSION)
    return refused("version");
  if (!text(value.repository, 200) || !value.repository)
    return refused("repository");
  if (typeof value.commit !== "string" || !/^[a-f0-9]{40}$/u.test(value.commit))
    return refused("commit");
  if (typeof value.dirty !== "boolean") return refused("dirty");
  for (const [name, most] of Object.entries(LIMITS))
    if (!Array.isArray(value[name]) || (value[name] as unknown[]).length > most)
      return refused(name);
  if (!listOf(value.gaps, (gap) => text(gap))) return refused("gaps");
  if (
    !listOf(
      value.languages,
      (one) =>
        record(one) &&
        text(one.name, 60) &&
        count(one.files) &&
        count(one.lines) &&
        (one.reading === "types" || one.reading === "names"),
    )
  )
    return refused("languages");
  if (
    !listOf(
      value.technologies,
      (one) =>
        record(one) &&
        text(one.name, 300) &&
        maybe(one.version, 100) &&
        text(one.kind, 40) &&
        listOf(one.modules, (id) => text(id)),
    )
  )
    return refused("technologies");
  if (
    !listOf(
      value.modules,
      (one) =>
        record(one) &&
        inside(one.id) &&
        text(one.name, 300) &&
        text(one.kind, 40) &&
        maybe(one.description) &&
        count(one.files) &&
        count(one.lines) &&
        listOf(one.languages, (name) => text(name, 60)) &&
        listOf(one.technologies, (name) => text(name, 300)) &&
        listOf(
          one.dependsOn,
          (link) => record(link) && inside(link.id) && count(link.uses),
        ),
    )
  )
    return refused("modules");
  const known = new Set<string>();
  if (
    !listOf(value.files, (one) => {
      if (
        !record(one) ||
        !inside(one.path) ||
        !inside(one.module) ||
        !text(one.language, 60) ||
        !count(one.lines) ||
        typeof one.test !== "boolean" ||
        !text(one.hash, 64) ||
        !maybe(one.doc) ||
        !count(one.rank) ||
        !listOf(one.libraries, (name) => text(name, 300))
      )
        return false;
      known.add(one.path);
      return true;
    })
  )
    return refused("files");
  if (
    !listOf(value.symbols, (one) => {
      if (
        !record(one) ||
        !text(one.id, 1_500) ||
        !text(one.file, 1_024) ||
        !known.has(one.file) ||
        !text(one.name, 500) ||
        !SYMBOL_KINDS.has(String(one.kind)) ||
        !count(one.line) ||
        !count(one.end) ||
        typeof one.exported !== "boolean" ||
        !maybe(one.signature) ||
        !maybe(one.doc) ||
        !maybe(one.owner) ||
        !text(one.hash, 64) ||
        !count(one.rank) ||
        (one.also !== undefined && !listOf(one.also, count))
      )
        return false;
      known.add(one.id);
      return true;
    })
  )
    return refused("symbols");
  if (
    !listOf(
      value.edges,
      (one) =>
        record(one) &&
        typeof one.from === "string" &&
        known.has(one.from) &&
        typeof one.to === "string" &&
        known.has(one.to) &&
        EDGE_KINDS.has(String(one.kind)) &&
        listOf(one.lines, count),
    )
  )
    return refused("edges");
  return value as unknown as CodeMap;
}
