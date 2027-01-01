import { localized, t } from "./i18n";

/* What the API answers about the map of a repository, as far as it is shown.
   The console does not depend on the workspace packages, so it is said here. */
export type SymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "method"
  | "const"
  | "contract";
export type EdgeKind = "imports" | "calls" | "uses" | "extends" | "implements";
export type ModuleKind = "application" | "package" | "folder";

export interface SymbolBrief {
  id: string;
  name: string;
  kind: SymbolKind;
  file: string;
  line: number;
  end: number;
  signature?: string;
  doc?: string;
}
export interface Place {
  file: string;
  lines: number[];
  within?: string;
  test?: boolean;
}
export interface SymbolReport extends SymbolBrief {
  module: string;
  exported: boolean;
  members: SymbolBrief[];
  usedBy: Place[];
  uses: Array<{ symbol: SymbolBrief; kind: EdgeKind }>;
  fulfils: SymbolBrief[];
  fulfilledBy: SymbolBrief[];
}
export interface MapNode {
  id: string;
  name: string;
  kind: "module" | "folder" | "file" | "symbol";
  detail?: string;
  purpose?: string;
  symbolKind?: SymbolKind;
  size: number;
  rank: number;
  test?: boolean;
  outside?: boolean;
  module?: {
    kind: ModuleKind;
    files: number;
    languages: string[];
    technologies: string[];
  };
}
export interface MapLink {
  from: string;
  to: string;
  uses: number;
}
export interface Technology {
  name: string;
  version?: string;
  kind: "language" | "framework" | "library" | "database" | "tool";
  modules: string[];
}
export interface NamingDocument {
  id: string;
  title: string;
  path: string;
  type: string;
}
interface Answer {
  project: string;
  commit: string;
  madeAt: string;
}
export interface PlaceAnswer extends Answer {
  at: string;
  nodes: MapNode[];
  links: MapLink[];
  here: {
    purpose?: string;
    module?: {
      id: string;
      name: string;
      kind: ModuleKind;
      description?: string;
      files: number;
      lines: number;
      languages: string[];
      technologies: string[];
      dependsOn: Array<{ id: string; uses: number }>;
    };
    file?: {
      path: string;
      module: string;
      language: string;
      lines: number;
      test: boolean;
      libraries: string[];
      doc?: string;
    };
    usedBy?: string[];
    /** Test files that use it; the whole repository has none of its own. */
    tests?: string[];
    repository?: string;
    dirty?: boolean;
    files?: number;
    symbols?: number;
    languages?: Array<{
      name: string;
      files: number;
      lines: number;
      /** How its uses are known: by their types, or only by the name. */
      reading?: "types" | "names";
    }>;
    technologies?: Technology[];
    gaps?: string[];
    main: SymbolBrief[];
    knowledge: NamingDocument[];
  };
}
export interface SymbolAnswer extends Answer {
  symbol?: SymbolReport;
  /** Several share the name. */
  symbols?: SymbolBrief[];
  knowledge?: NamingDocument[];
}
export interface SearchAnswer extends Answer {
  symbols: SymbolBrief[];
}
export interface FileAnswer extends Answer {
  file?: { path: string };
  files?: Array<{ path: string }>;
}
export interface ClassBox extends SymbolBrief {
  members: SymbolBrief[];
}
export interface ClassesAnswer extends Answer {
  diagram: {
    boxes: ClassBox[];
    lines: Array<{ from: string; to: string; kind: EdgeKind }>;
  };
}
export interface ImpactAnswer extends Answer {
  impact: {
    changed: SymbolBrief[];
    direct: Place[];
    indirect: Array<{ file: string; distance: number; test: boolean }>;
    tests: Array<{ file: string; distance: number }>;
    unknown: string[];
  };
  knowledge: NamingDocument[];
}
/** Where a tool connected to a base may create tickets. */
export interface TicketPlace {
  vaultId: string;
  connectorId: string;
  provider: string;
  target: string;
  name: string;
}

export interface MappedProject {
  id: string;
  slug: string;
  vaultId: string;
  repositoryUrl?: string | null;
  tickets?: (Omit<TicketPlace, "vaultId"> & { chosen: boolean }) | null;
  map: { commit: string; dirty: boolean; madeAt: string } | null;
  behind?: boolean;
  askedAt?: string | null;
}

/** "Architecture-Knowledge-Platform", as it is called where it is kept. */
export const projectTitle = ({ slug, repositoryUrl }: MappedProject): string =>
  repositoryUrl?.split("/").filter(Boolean).at(-1) ?? slug;

/** What the screen may ask, and the only values each question takes. */
export const QUESTIONS = {
  map: ["at"],
  symbol: ["ref"],
  file: ["path"],
  impact: ["ref"],
  classes: ["at"],
  search: ["q", "limit"],
} as const satisfies Record<string, readonly string[]>;
export type Question = keyof typeof QUESTIONS;

export function questionRoute(
  project: string,
  question: Question,
  values: URLSearchParams,
): string {
  const asked = new URLSearchParams();
  for (const name of QUESTIONS[question])
    for (const value of values.getAll(name)) asked.append(name, value);
  const query = asked.toString();
  return `/v1/projects/${encodeURIComponent(project)}/map${
    question === "map" ? "" : `/${question}`
  }${query ? `?${query}` : ""}`;
}

export const VIEWS = ["mapa", "clases", "impacto"] as const;
export type View = (typeof VIEWS)[number];

/** Where someone is in the map; all of it is in the address. */
export interface Where {
  project: string;
  at: string;
  view: View;
  /** The part whose details are open. */
  seen: string | null;
  /** What changes, in the impact view. */
  changing: string[];
}

export function readWhere(
  params: Pick<URLSearchParams, "get" | "getAll">,
  fallback: string,
): Where {
  const view = params.get("vista");
  return {
    project: params.get("proyecto") || fallback,
    at: params.get("en") ?? "",
    view: VIEWS.find((one) => one === view) ?? "mapa",
    seen: params.get("ver"),
    changing: params.getAll("cambia"),
  };
}

export function whereHref(where: Where): string {
  const params = new URLSearchParams({ proyecto: where.project });
  if (where.at) params.set("en", where.at);
  if (where.view !== "mapa") params.set("vista", where.view);
  if (where.seen) params.set("ver", where.seen);
  if (where.view === "impacto")
    for (const one of where.changing) params.append("cambia", one);
  return `/code?${params}`;
}

/** Symbols are named inside their file; anything else is a path. */
export const isSymbolId = (id: string): boolean => id.includes("#");
export const fileOfId = (id: string): string => id.split("#")[0]!;
export const lastPart = (path: string): string =>
  path.split("/").at(-1) || path;
export const parentOf = (path: string): string =>
  path.split("/").slice(0, -1).join("/");

/** A long name loses its middle, where it says the least. */
export function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  const tail = Math.ceil((length - 1) * 0.6);
  return `${text.slice(0, length - 1 - tail)}…${text.slice(-tail)}`;
}

/** A path loses whole folders from its middle: "apps/…/routes/audit.ts". */
export function shortenPath(path: string, length: number): string {
  if (path.length <= length) return path;
  const parts = path.split("/");
  for (let hidden = 1; hidden < parts.length - 1; hidden += 1) {
    const short = [parts[0], "…", ...parts.slice(1 + hidden)].join("/");
    if (short.length <= length) return short;
  }
  return shorten(parts.at(-1)!, length);
}

/** "TSX", "GO", "JAVA": how a file ends says its language in any of them. */
export function fileMark(path: string): string {
  const [name = "", ...ends] = lastPart(path).replace(/^\./u, "").split(".");
  return (ends.at(-1) ?? name.slice(0, 2)).slice(0, 4).toUpperCase();
}

const SYMBOL_WORDS: Readonly<
  Record<SymbolKind, readonly [mark: string, word: string]>
> = localized(() => ({
  function: ["ƒ", t("Función")],
  class: ["C", t("Clase")],
  interface: ["I", t("Interfaz")],
  type: ["T", t("Tipo")],
  enum: ["E", t("Enumeración")],
  method: ["m", t("Método")],
  const: ["k", t("Constante")],
  contract: ["m", t("Miembro de un contrato")],
}));
export const symbolMark = (kind: SymbolKind): string => SYMBOL_WORDS[kind][0];
export const symbolWord = (kind: SymbolKind): string => SYMBOL_WORDS[kind][1];

const MODULE_WORDS: Readonly<Record<ModuleKind, string>> = localized(() => ({
  application: t("Aplicación"),
  package: t("Paquete"),
  folder: t("Carpeta"),
}));
export const moduleWord = (kind: ModuleKind): string => MODULE_WORDS[kind];

/** The part of a name that tells it apart, when no other one shares it. */
export function moduleTitle(id: string, all: readonly string[]): string {
  if (id === ".") return t("Raíz");
  const last = lastPart(id);
  return all.some((other) => other !== id && lastPart(other) === last)
    ? id
    : last;
}

/** The levels above a place: its module, then folder by folder. */
export function crumbsOf(
  at: string,
  modules: readonly string[],
): Array<{ at: string; label: string }> {
  if (!at) return [];
  const module = modules
    .filter((id) => id !== "." && (at === id || at.startsWith(`${id}/`)))
    .sort((left, right) => right.length - left.length)[0];
  const rest = module
    ? at
        .slice(module.length + 1)
        .split("/")
        .filter(Boolean)
    : at.split("/");
  const crumbs = module ? [{ at: module, label: module }] : [];
  let path = module ?? "";
  for (const part of rest) {
    path = path ? `${path}/${part}` : part;
    crumbs.push({ at: path, label: part });
  }
  return crumbs;
}

export function countOf(value: number, one: string, many: string): string {
  return `${groupDigits(value)} ${value === 1 ? one : many}`;
}
/** "13 382": the same in both languages, and never read as a decimal. */
export const groupDigits = (value: number): string =>
  String(Math.round(value)).replace(/\B(?=(\d{3})+$)/gu, "\u202f");

export interface FileUse {
  file: string;
  lines: number[];
  within: string[];
}
/** One entry per file, with every function and line of it. */
export function byFile(places: readonly Place[]): FileUse[] {
  const files = new Map<string, FileUse>();
  for (const { file, lines, within } of places) {
    const known = files.get(file) ?? { file, lines: [], within: [] };
    known.lines = [...new Set([...known.lines, ...lines])].sort(
      (left, right) => left - right,
    );
    if (within && !known.within.includes(within)) known.within.push(within);
    files.set(file, known);
  }
  return [...files.values()];
}

/** Files by the module they are in, the one with most of them first. */
export function byModule<Item extends { file: string }>(
  items: readonly Item[],
  modules: readonly string[],
): Array<{ module: string; items: Item[] }> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const module = crumbsOf(item.file, modules)[0]!.at;
    const home = modules.includes(module) ? module : ".";
    groups.set(home, [...(groups.get(home) ?? []), item]);
  }
  return [...groups]
    .map(([module, held]) => ({ module, items: held }))
    .sort(
      (left, right) =>
        right.items.length - left.items.length ||
        left.module.localeCompare(right.module),
    );
}

export interface Neighbour {
  id: string;
  uses?: number;
}
/** What a part uses and who uses it, among what is drawn around it. */
export function neighboursOf(
  id: string,
  links: readonly MapLink[],
): { uses: Neighbour[]; usedBy: Neighbour[] } {
  const most = (left: MapLink, right: MapLink) => right.uses - left.uses;
  return {
    uses: links
      .filter(({ from }) => from === id)
      .sort(most)
      .map(({ to, uses }) => ({ id: to, uses })),
    usedBy: links
      .filter(({ to }) => to === id)
      .sort(most)
      .map(({ from, uses }) => ({ id: from, uses })),
  };
}

const DATABASE = "database:";
export const isDatabaseId = (id: string): boolean => id.startsWith(DATABASE);
export const databaseName = (id: string): string => id.slice(DATABASE.length);
/** Databases as parts of the whole, under the modules that talk to them. */
export function withDatabases(answer: PlaceAnswer): {
  nodes: MapNode[];
  links: MapLink[];
} {
  const shown = new Set(answer.nodes.map(({ id }) => id));
  const databases = (answer.here.technologies ?? []).filter(
    ({ kind }) => kind === "database",
  );
  return {
    nodes: [
      ...answer.nodes,
      ...databases.map(({ name }) => ({
        id: `${DATABASE}${name}`,
        name,
        kind: "module" as const,
        size: 0,
        rank: 0,
        outside: true,
      })),
    ],
    links: [
      ...answer.links,
      ...databases.flatMap(({ name, modules }) =>
        modules
          .filter((module) => shown.has(module))
          .map((module) => ({
            from: module,
            to: `${DATABASE}${name}`,
            uses: 1,
          })),
      ),
    ],
  };
}

/** Each language's part of the lines, in hundredths that add up. */
export function languageShares(
  languages: ReadonlyArray<{ name: string; lines: number }>,
): Array<{ name: string; share: number }> {
  const total = languages.reduce((sum, { lines }) => sum + lines, 0);
  return total
    ? [...languages]
        .sort((left, right) => right.lines - left.lines)
        .map(({ name, lines }) => ({ name, share: (100 * lines) / total }))
    : [];
}

/** Of a kind, the ones most modules use first. */
export const technologiesOf = (
  technologies: readonly Technology[],
  kind: Technology["kind"],
): Technology[] =>
  technologies
    .filter((one) => one.kind === kind)
    .sort(
      (left, right) =>
        right.modules.length - left.modules.length ||
        left.name.localeCompare(right.name),
    );
