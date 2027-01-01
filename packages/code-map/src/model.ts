/**
 * The map of a repository at one commit: what it is made of, what each part
 * does and how the parts depend on each other. It holds names, signatures and
 * the first words of documentation, never the source itself.
 */
export const CODE_MAP_VERSION = 1;

export type SymbolKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "method"
  | "const"
  /** A member that an interface asks for and others fulfil. */
  | "contract";

export type EdgeKind =
  | "imports"
  | "calls"
  | "uses"
  | "extends"
  /** From a class or member to the contract it fulfils. */
  | "implements";

/**
 * How a language was read. "types": each use is tied to what it resolves to.
 * "names": there is no reader of its types, so a use is tied only when its
 * name leaves no doubt, and some uses are missing.
 */
export type Reading = "types" | "names";

export interface MapFile {
  path: string;
  module: string;
  language: string;
  lines: number;
  test: boolean;
  hash: string;
  /** Libraries it imports from outside the repository. */
  libraries: string[];
  /** What the comment at its top says it is for. */
  doc?: string;
  rank: number;
}

export interface MapSymbol {
  /** path#Owner.name, unique in the map. */
  id: string;
  file: string;
  name: string;
  kind: SymbolKind;
  line: number;
  end: number;
  exported: boolean;
  signature?: string;
  /** The first sentence of its documentation, as its author wrote it. */
  doc?: string;
  /** The class or interface it is a member of. */
  owner?: string;
  /** Lines of its other declarations: a type and a value of one name. */
  also?: number[];
  /** Changes when its text does; tells two commits apart without the text. */
  hash: string;
  rank: number;
}

export interface MapEdge {
  /** A symbol id, or a file path for what happens outside any symbol. */
  from: string;
  to: string;
  kind: EdgeKind;
  /** Lines of the file of `from` where it happens. */
  lines: number[];
}

export interface Technology {
  name: string;
  version?: string;
  kind: "language" | "framework" | "library" | "database" | "tool";
  /** Modules that declare or import it. */
  modules: string[];
}

export interface MapModule {
  /** Its folder: "apps/api". "." is the root. */
  id: string;
  name: string;
  kind: "application" | "package" | "folder";
  description?: string;
  files: number;
  lines: number;
  languages: string[];
  technologies: string[];
  dependsOn: Array<{ id: string; uses: number }>;
}

export interface CodeMap {
  version: typeof CODE_MAP_VERSION;
  repository: string;
  commit: string;
  /** Uncommitted changes were on disk when it was made. */
  dirty: boolean;
  languages: Array<{
    name: string;
    files: number;
    lines: number;
    reading: Reading;
  }>;
  technologies: Technology[];
  modules: MapModule[];
  files: MapFile[];
  symbols: MapSymbol[];
  edges: MapEdge[];
  /** What could not be read, so that nobody takes the map for complete. */
  gaps: string[];
}

/** What reading one language gives; everything else is worked out from it. */
export interface Extraction {
  symbols: Array<Omit<MapSymbol, "rank" | "hash">>;
  edges: MapEdge[];
  /** Outside libraries by file. */
  libraries: Map<string, string[]>;
  docs: Map<string, string>;
  gaps: string[];
}

export interface SourceFile {
  /** From the root of the repository, with forward slashes. */
  path: string;
  text: string;
}

/**
 * Reads the files of its language. `files` are all the ones of the language;
 * `manifests` the package files of the repository, by path.
 */
export interface LanguageExtractor {
  language: string;
  reading: Reading;
  /** The language of one file, when the reader takes several. */
  languageOf?(path: string): string;
  extensions: readonly string[];
  extract(input: {
    root: string;
    files: readonly SourceFile[];
    manifests: ReadonlyMap<string, string>;
  }): Promise<Extraction>;
}

export const isTestPath = (path: string): boolean =>
  /(?:^|\/)(?:tests?|__tests__|e2e|spec|androidTest)\/|\.(?:test|spec)\.|(?:^|\/)test_[^/]+\.py$|_test\.py$|(?:Test|Tests|IT)\.(?:java|kt)$/u.test(
    path,
  );

/** The first sentence of a comment, short and on one line. */
export function firstSentence(comment: string): string | undefined {
  const text = comment
    .replaceAll("\r\n", "\n")
    .replace(/^\s*(?:\/\*\*?|"""|''')|(?:\*\/|"""|''')\s*$/gu, "")
    .replace(/^\s*\* ?/gmu, "")
    .replace(/^\s*(?:\/\/|#) ?/gmu, "")
    .replace(/\{@link ([^}]+)\}/gu, "$1")
    .split(/\n\s*@|\n\s*\n/u)[0]!
    .replace(/\s+/gu, " ")
    .trim();
  if (!text) return undefined;
  const sentence = /^.*?[.!?](?=\s|$)/u.exec(text)?.[0] ?? text;
  return sentence.length > 220 ? `${sentence.slice(0, 219)}…` : sentence;
}
