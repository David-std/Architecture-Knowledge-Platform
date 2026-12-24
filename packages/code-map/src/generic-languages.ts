import type { SymbolKind } from "./model.js";

/**
 * To add a language, add an entry to LANGUAGES: how it writes comments and
 * strings, how it closes a block, what its definitions look like and how it
 * imports. The engine in generic.ts asks for one by name only where it has a
 * rule that no other shares.
 *
 * Patterns run at the start of a statement, over the text with its comments
 * and long strings blanked, and every repetition in them is bounded.
 */
export type Lexical =
  | {
      /** The characters it can start with. */
      on: string;
      open: RegExp;
      comment: "line" | "block";
      close?: string | ((open: RegExpExecArray) => string);
      /** What opens another level, where block comments nest. */
      nested?: string;
      /** Only at the start of a line. */
      fresh?: true;
    }
  | {
      on: string;
      /** Without `close`, the whole literal. */
      open: RegExp;
      close?: string | ((open: RegExpExecArray) => string);
      escape?: string;
      /** The closing sign written twice is part of the text. */
      doubled?: true;
      multi?: true;
      /** The opening bracket counts, so that the text may hold pairs. */
      nested?: string | ((open: RegExpExecArray) => string | undefined);
      /** Where code starts and ends inside the text. */
      hole?: readonly [string, string];
      /** Only where a value can start, not after one: a regular expression. */
      value?: true;
      /** It is a sign or a quoted name, not a text. */
      as?: "op" | "id";
      /** The text is code of the same language when this comes before it. */
      codeAfter?: RegExp;
    }
  | { on: string; open: RegExp; heredoc: true };

export interface Definition {
  at: RegExp;
  /**
   * "space": a package or namespace. "owner": a block that adds members to a
   * type declared elsewhere (impl, extension).
   */
  kind: SymbolKind | "space" | "owner";
  /** Also inside the body of a function. */
  nested?: true;
  only?: "top" | "type";
  /** Inside a group such as `const ( … )`. */
  group?: string;
  /** Without a body it is something else: a call, a forward declaration. */
  body?: true;
  /** The first column only. */
  margin?: true;
  /** What its name goes behind when it is used: `local.region`. */
  prefix?: string;
}

export interface Import {
  at: RegExp;
  /**
   * "path": a file from the folder of this one. "module": a file by its
   * dotted name. "name": a declared namespace, or a name inside it.
   * "folder": a package that is a folder.
   */
  as: "path" | "module" | "name" | "folder";
  group?: string;
  /** Its names are used bare, not behind the name of the module. */
  opens?: true;
  /** Whoever imports this file sees what it imports too. */
  passes?: RegExp;
  /**
   * Files a name can stand for: "{}" is the name with slashes, "~" the name
   * of the file that imports.
   */
  files?: readonly string[];
}

export interface LanguageTable {
  name: string;
  extensions: readonly string[];
  /** Languages that share their names, such as C and C++. */
  family?: string;
  lexical: readonly Lexical[];
  word?: RegExp;
  ignoreCase?: true;
  /** Code lies only between these; the rest of the file is a template. */
  code?: { open: RegExp; close: RegExp };
  /** The file itself is one thing that others use by its name. */
  component?: true;
  preprocessor?: true;
  /** A character that takes the meaning from the next one outside strings. */
  escape?: string;
  /** Brackets that pair up; shells leave ")" alone in a `case`. */
  brackets?: string;
  body: "braces" | "end" | "indent" | "statement";
  /** The words of blocks closed by a word. */
  ends?: {
    open: RegExp;
    /** Opens only at the start of a statement: `x if y` does not. */
    lead?: RegExp;
    /** Its own `do` is not another block. */
    loop?: RegExp;
    close: RegExp;
  };
  /** The end of a line ends the statement. */
  lines?: true;
  /** Without a block, what is further in belongs to it. */
  offside?: true;
  definitions: readonly Definition[];
  /** Functions are written `Type name(…)`, without a word of their own. */
  declarator?: true;
  /** Also inside other functions. */
  localFunctions?: true;
  /** Several definitions of one name in a row are its clauses. */
  clauses?: true;
  attributes?: RegExp;
  /** What attributes name is for the compiler: `derive(Debug)`. */
  decoration?: true;
  /** Types of the language itself that a definition may share a name with. */
  builtin?: RegExp;
  /** What announces the types it extends or fulfils. */
  heritage?: RegExp;
  /** Taken from what comes before the name, or from the name. */
  /** The word that takes in the members of another type. */
  mixes?: RegExp;
  exported: {
    yes?: RegExp;
    no?: RegExp;
    name?: RegExp;
    /** Markers such as `private:` and what the members after them are. */
    sections?: Readonly<Record<string, boolean>>;
    /** A class starts with this until a marker says otherwise. */
    members?: false;
    /** Members of an interface are as visible as it is. */
    contracts?: true;
    list?: RegExp;
  };
  /** Who can see what is not exported. */
  hidden?: "file" | "space";
  doc?: RegExp;
  /** A text right before a definition documents it. */
  docString?: true;
  self?: RegExp;
  parent?: RegExp;
  /** A member can be named without its receiver. */
  implicit?: true;
  /** Calls need no parentheses. */
  bareCalls?: true;
  /** Several members share a name and differ in what they take. */
  overloads?: true;
  /** Two types may share a name and differ in how many types they take. */
  arities?: true;
  join?: RegExp;
  parameters: "name" | "name:type" | "type name" | "name type";
  variables?: RegExp;
  /** The sign that creates a variable when no word does. */
  assign?: string;
  /** `Name{…}` makes one. */
  literals?: true;
  space: "file" | "folder" | "repository" | "declared" | "crate";
  separator?: string;
  imports: readonly Import[];
  /** Statements that name nothing of the repository. */
  aside?: RegExp;
  /** Nothing is used without importing it: a foreign name is foreign. */
  closed?: true;
  /** Names count only in these places. */
  positions?: { before: RegExp; signs?: RegExp };
  /** Names are chains: `aws_vpc.main`. */
  dotted?: true;
  /** Types have dots in their own name: `Shop.Cart.Item`. */
  compound?: true;
}

const at = (source: string, flags = "") => new RegExp(source, `duy${flags}`);

const SLASHES: Lexical = { on: "/", open: /\/\//uy, comment: "line" };
const STARS: Lexical = {
  on: "/",
  open: /\/\*/uy,
  comment: "block",
  close: "*/",
};
const NESTED_STARS: Lexical = { ...STARS, nested: "/*" };
const HASH: Lexical = { on: "#", open: /#/uy, comment: "line" };
const DASHES: Lexical = { on: "-", open: /--/uy, comment: "line" };
const TEXT: Lexical = { on: '"', open: /"/uy, close: '"', escape: "\\" };
const LONG_TEXT: Lexical = { ...TEXT, multi: true };
const SINGLE: Lexical = { on: "'", open: /'/uy, close: "'", escape: "\\" };
const CHAR: Lexical = { on: "'", open: /'(?:\\[^\n]|[^\\'\n]){1,12}'/uy };
const TRIPLE: Lexical = {
  on: '"',
  open: /"""/uy,
  close: '"""',
  escape: "\\",
  multi: true,
};
const REGEX: Lexical = {
  on: "/",
  open: /\/(?![/*\s])(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n]){0,400}\]|[^/\\[\n]){1,1000}\/[a-z]{0,8}/uy,
  value: true,
};
const DOLLAR_HOLE = ["${", "}"] as const;
const pairOf = (sign: string) =>
  ({ "(": ")", "[": "]", "{": "}", "<": ">" })[sign] ?? sign;
const opening = (sign: string) => (pairOf(sign) === sign ? undefined : sign);

const C_WORDS = `(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|unsafe|new|virtual|override|base|open|strictfp|data|inline|external|file|ref|required|async|extern|const|volatile|fixed|event|interface(?=\\s+class)|mixin(?=\\s+class))\\s+){0,8}`;

const C_FAMILY: Omit<LanguageTable, "name" | "extensions" | "definitions"> = {
  family: "C",
  lexical: [
    SLASHES,
    STARS,
    {
      on: "RLuU",
      open: /(?:u8|[LuU])?R"([^()\s\\]{0,16})\(/uy,
      close: (open) => `)${open[1]}"`,
      multi: true,
    },
    TEXT,
    CHAR,
  ],
  preprocessor: true,
  body: "braces",
  declarator: true,
  attributes: /\[\[|__attribute__\s*\(|__declspec\s*\(|alignas\s*\(/uy,
  heritage: /^:$/u,
  exported: { no: /\bstatic\b/u },
  hidden: "file",
  self: /^this$/u,
  parameters: "type name",
  literals: true,
  space: "file",
  separator: "::",
  imports: [],
};
const C_TYPES: readonly Definition[] = [
  {
    at: at(
      `(?:typedef\\s+)?(?:struct|union)\\s+(?:\\w+\\s+)?(?<name>\\w+)\\s*(?=\\{)`,
    ),
    kind: "class",
    body: true,
  },
  {
    at: at(`(?:typedef\\s+)?enum\\s+(?<name>\\w+)\\s*(?=[{:])`),
    kind: "enum",
    body: true,
  },
  {
    at: at(
      `(?:(?:static|extern|inline)\\s+){0,3}(?:constexpr|const)\\s+[\\w:<>*& \\t]{1,120}?\\b(?<name>\\w+)\\s{0,8}(?:\\[[^\\]\\n]{0,80}\\]\\s{0,8}){0,3}(?=[={][^=])`,
    ),
    kind: "const",
    only: "top",
  },
];

const SCRIPT: Omit<LanguageTable, "name" | "extensions"> = {
  family: "Script",
  lexical: [
    SLASHES,
    STARS,
    REGEX,
    TEXT,
    SINGLE,
    {
      on: "`",
      open: /`/uy,
      close: "`",
      escape: "\\",
      multi: true,
      hole: DOLLAR_HOLE,
    },
  ],
  word: /[#$]?[\p{L}_$][\p{L}\p{N}_$]*/uy,
  component: true,
  body: "braces",
  lines: true,
  definitions: [
    {
      at: at(
        `(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*(?<name>[\\w$]+)`,
      ),
      kind: "function",
      nested: true,
    },
    {
      at: at(
        `(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(?<name>[\\w$]+)`,
      ),
      kind: "class",
    },
    {
      at: at(`(?:export\\s+)?interface\\s+(?<name>[\\w$]+)`),
      kind: "interface",
    },
    {
      at: at(`(?:export\\s+)?type\\s+(?<name>[\\w$]+)(?=\\s*[<=])`),
      kind: "type",
    },
    {
      at: at(`(?:export\\s+)?(?:const\\s+)?enum\\s+(?<name>[\\w$]+)`),
      kind: "enum",
    },
    {
      at: at(
        `(?:export\\s+)?(?:const|let|var)\\s+(?<name>[\\w$]+)\\s*=\\s*(?:async\\s+)?(?=function\\b|[\\w$]+\\s*=>|\\([^()]{0,400}(?:\\([^()]{0,200}\\)[^()]{0,200}){0,3}\\)\\s*(?::[^=;{}\\n]{1,200})?=>)`,
      ),
      kind: "function",
      nested: true,
    },
    {
      at: at(`(?:export\\s+)?const\\s+(?<name>[\\w$]+)(?=\\s*[:=])`),
      kind: "const",
      only: "top",
    },
    {
      at: at(
        `(?!(?:if|for|while|switch|catch|function|return|with|await|do|else)\\b)(?:(?:public|private|protected|static|async|override|get|set)\\s+){0,4}\\*?(?<name>[\\w$#]+)\\s*(?=\\([^()]{0,400}(?:\\([^()]{0,200}\\)[^()]{0,200}){0,3}\\)\\s*(?::[^=;{}\\n]{1,200})?\\{)`,
      ),
      kind: "function",
      nested: true,
      body: true,
    },
  ],
  heritage: /^(?:extends|implements)$/u,
  exported: { yes: /\bexport\b/u },
  hidden: "file",
  doc: /^\/\*\*/u,
  self: /^this$/u,
  parent: /^super$/u,
  parameters: "name:type",
  variables: /^(?:let|const|var)$/u,
  space: "file",
  imports: [
    {
      at: at(
        `(?:import|export)\\s+(?:type\\s+)?(?:(?<alias>[\\w$]+)\\s*,?\\s*)?(?:\\*\\s*(?:as\\s+(?<module>[\\w$]+)\\s*)?|\\{(?<names>[^{}]{0,4000})\\}\\s*)?(?:from\\s*)?(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`,
      ),
      as: "path",
    },
  ],
  closed: true,
};

const SQL_NAME = `(?:[\\w$]+|"[^"\\n]{1,128}"|\\[[^\\]\\n]{1,128}\\]|\`[^\`\\n]{1,128}\`)`;
const SQL_PATH = `(?<name>${SQL_NAME}(?:\\s{0,4}\\.\\s{0,4}${SQL_NAME}){0,2})`;
const CREATE = `(?:create|alter(?=\\s+(?:or\\s+alter|view|function|procedure|proc)\\b))\\s+(?:or\\s+(?:replace|alter)\\s+)?(?:definer\\s*=\\s*\\S{1,80}\\s+)?`;
const IF_NOT = `(?:if\\s+not\\s+exists\\s+)?`;

const SHARP_TYPE = `[\\w.]{1,120}`;

export const LANGUAGES: readonly LanguageTable[] = [
  {
    name: "Go",
    aside: /package\s+\w+/uy,
    extensions: [".go"],
    lexical: [
      SLASHES,
      STARS,
      TEXT,
      CHAR,
      { on: "`", open: /`/uy, close: "`", multi: true },
    ],
    body: "braces",
    lines: true,
    definitions: [
      {
        at: at(
          `func\\s*\\(\\s*(?:(?<self>\\w+)\\s+)?\\*?\\s*(?<owner>\\w+)(?:\\[[^\\]\\n]{0,200}\\])?\\s*\\)\\s*(?<name>\\w+)`,
        ),
        kind: "method",
      },
      { at: at(`func\\s+(?<name>\\w+)`), kind: "function" },
      {
        at: at(`type\\s+(?<name>\\w+)(?:\\[[^\\]\\n]{1,300}\\])?\\s+struct\\b`),
        kind: "class",
      },
      {
        at: at(
          `type\\s+(?<name>\\w+)(?:\\[[^\\]\\n]{1,300}\\])?\\s+interface\\b`,
        ),
        kind: "interface",
      },
      { at: at(`type\\s+(?<name>\\w+)`), kind: "type" },
      {
        at: at(`(?<name>\\w+)(?:\\[[^\\]\\n]{1,300}\\])?\\s+struct\\b`),
        kind: "class",
        group: "type",
      },
      {
        at: at(`(?<name>\\w+)(?:\\[[^\\]\\n]{1,300}\\])?\\s+interface\\b`),
        kind: "interface",
        group: "type",
      },
      { at: at(`(?<name>\\w+)`), kind: "type", group: "type" },
      { at: at(`(?:const|var)\\s+(?<name>\\w+)`), kind: "const", only: "top" },
      { at: at(`(?<name>\\w+)`), kind: "const", group: "const" },
      {
        at: at(`(?<name>\\w+)(?=\\s*[=,]|\\s+[\\w*[])`),
        kind: "const",
        group: "var",
      },
      { at: at(`(?<name>\\w+)(?=\\()`), kind: "contract", only: "type" },
    ],
    exported: { name: /^\p{Lu}/u },
    hidden: "space",
    parameters: "name type",
    variables: /^(?:var|const)$/u,
    assign: ":=",
    literals: true,
    space: "folder",
    separator: ".",
    imports: [
      {
        at: at(`import\\s+(?:(?<alias>[\\w.]+)\\s+)?(?<path>"[^"\\n]{1,400}")`),
        as: "folder",
      },
      {
        at: at(`(?:(?<alias>[\\w.]+)\\s+)?(?<path>"[^"\\n]{1,400}")`),
        as: "folder",
        group: "import",
      },
    ],
    closed: true,
  },
  {
    name: "C#",
    localFunctions: true,
    arities: true,
    extensions: [".cs"],
    lexical: [
      SLASHES,
      STARS,
      { on: "$", open: /\$"""/uy, close: '"""', multi: true, hole: ["{", "}"] },
      {
        on: "$",
        open: /\$\$"""/uy,
        close: '"""',
        multi: true,
        hole: ["{{", "}}"],
      },
      { on: '"', open: /"""+/uy, close: (open) => open[0], multi: true },
      {
        on: "$@",
        open: /(?:\$@|@\$)"/uy,
        close: '"',
        doubled: true,
        multi: true,
        hole: ["{", "}"],
      },
      { on: "@", open: /@"/uy, close: '"', doubled: true, multi: true },
      { on: "$", open: /\$"/uy, close: '"', escape: "\\", hole: ["{", "}"] },
      TEXT,
      CHAR,
    ],
    word: /@?[\p{L}_][\p{L}\p{N}_]*/uy,
    preprocessor: true,
    body: "braces",
    declarator: true,
    attributes: /\[/uy,
    definitions: [
      { at: at(`namespace\\s+(?<name>[\\w.]+)`), kind: "space" },
      {
        at: at(
          `${C_WORDS}(?:class|struct|record(?:\\s+(?:class|struct))?)\\s+(?<name>\\w+)(?=\\s*[<({:;]|\\s+where\\b)`,
        ),
        kind: "class",
      },
      { at: at(`${C_WORDS}interface\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`${C_WORDS}enum\\s+(?<name>\\w+)`), kind: "enum" },
      {
        at: at(
          `${C_WORDS}delegate\\s+${SHARP_TYPE}(?:<[^;(){}]{1,200}>)?[?\\[\\]]{0,4}\\s+(?<name>\\w+)`,
        ),
        kind: "type",
      },
      {
        at: at(
          `(?:(?:public|private|protected|internal|new)\\s+){0,3}const\\s+[\\w.?\\[\\]]{1,120}\\s+(?<name>\\w+)`,
        ),
        kind: "const",
      },
    ],
    heritage: /^:$/u,
    exported: { yes: /\bpublic\b/u, contracts: true },
    doc: /^(?:\/\/\/|\/\*\*)/u,
    self: /^this$/u,
    parent: /^base$/u,
    implicit: true,
    overloads: true,
    parameters: "type name",
    space: "declared",
    separator: ".",
    imports: [
      {
        at: at(
          `(?:global\\s+)?using\\s+(?:static\\s+)?(?:(?<alias>\\w+)\\s*=\\s*)?(?<path>[\\w.]{1,300})\\s*;`,
        ),
        as: "name",
        opens: true,
      },
    ],
  },
  {
    ...C_FAMILY,
    name: "C",
    extensions: [".c", ".h"],
    definitions: [...C_TYPES],
  },
  {
    ...C_FAMILY,
    name: "C++",
    overloads: true,
    implicit: true,
    extensions: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx", ".ipp", ".inl"],
    definitions: [
      {
        at: at(`(?:inline\\s+)?namespace(?:\\s+(?<name>[\\w:]+))?\\s*(?=\\{)`),
        kind: "space",
      },
      {
        at: at(
          `(?:class|struct)\\s+(?:[A-Z][A-Z0-9_]+\\s+)?(?<name>\\w+)(?:<[^;{}]{1,200}>)?\\s*(?:final\\s*)?(?=[{:][^:])`,
        ),
        kind: "class",
        body: true,
      },
      {
        at: at(`enum\\s+(?:class\\s+|struct\\s+)?(?<name>\\w+)\\s*(?=[{:])`),
        kind: "enum",
        body: true,
      },
      { at: at(`using\\s+(?<name>\\w+)\\s*(?==)`), kind: "type" },
      ...C_TYPES,
    ],
    exported: {
      no: /\bstatic\b/u,
      sections: { public: true, protected: false, private: false },
      members: false,
    },
  },
  {
    name: "Objective-C",
    extensions: [".m", ".mm"],
    family: "C",
    lexical: [
      SLASHES,
      STARS,
      { on: "@", open: /@"/uy, close: '"', escape: "\\" },
      TEXT,
      CHAR,
    ],
    word: /@?[\p{L}_][\p{L}\p{N}_]*/uy,
    preprocessor: true,
    body: "braces",
    ends: {
      open: /^@(?:interface|implementation|protocol)$/u,
      close: /^@end$/u,
    },
    declarator: true,
    definitions: [
      {
        at: at(`@interface\\s+(?<name>\\w+)(?=\\s*[:<\\n{])`),
        kind: "class",
        body: true,
      },
      { at: at(`@interface\\b`), kind: "owner" },
      {
        at: at(`@protocol\\s+(?<name>\\w+)(?!\\s*[;,])`),
        kind: "interface",
        body: true,
      },
      { at: at(`@implementation\\b`), kind: "owner" },
      {
        at: at(`[-+]\\s*(?:\\([^()\\n]{1,200}\\)\\s*)?(?<name>\\w+)`),
        kind: "method",
        only: "type",
      },
      ...C_TYPES,
    ],
    heritage: /^[:<]$/u,
    exported: { no: /\bstatic\b/u },
    hidden: "file",
    self: /^self$/u,
    parent: /^super$/u,
    parameters: "type name",
    space: "file",
    separator: "::",
    imports: [],
  },
  {
    name: "Rust",
    decoration: true,
    builtin: /^(?:str|bool|char|[iuf]\d+|[iu]size)$/u,
    extensions: [".rs"],
    lexical: [
      SLASHES,
      NESTED_STARS,
      {
        on: "rbc",
        open: /(?:b|c)?r(#{0,10})"/uy,
        close: (open) => `"${open[1]}`,
        multi: true,
      },
      { on: "bc", open: /[bc]"/uy, close: '"', escape: "\\", multi: true },
      LONG_TEXT,
      {
        on: "'b",
        open: /b?'(?:\\(?:x[\da-fA-F]{2}|u\{[^}\n]{1,8}\}|[^\n])|[^\\'\n])'/uy,
      },
      { on: "'", open: /'[\p{L}_][\p{L}\p{N}_]*/uy, as: "op" },
      { on: "r", open: /r#(?=[a-z])/uy, as: "op" },
    ],
    body: "braces",
    attributes: /#!?\[/uy,
    definitions: (() => {
      const seen = `(?:pub(?:\\s*\\([^)\\n]{1,80}\\))?\\s+)?`;
      return [
        {
          at: at(
            `${seen}(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+(?:"[^"\\n]{0,20}"\\s*)?)?fn\\s+(?:r#)?(?<name>\\w+)`,
          ),
          kind: "function",
          nested: true,
        },
        {
          at: at(`${seen}(?:struct|union)\\s+(?<name>\\w+)`),
          kind: "class",
          nested: true,
        },
        { at: at(`${seen}enum\\s+(?<name>\\w+)`), kind: "enum", nested: true },
        {
          at: at(`${seen}(?:unsafe\\s+)?(?:auto\\s+)?trait\\s+(?<name>\\w+)`),
          kind: "interface",
        },
        { at: at(`${seen}type\\s+(?<name>\\w+)`), kind: "type", only: "top" },
        {
          at: at(
            `${seen}(?:const|static)\\s+(?:mut\\s+)?(?<name>(?!_\\b)\\w+)(?=\\s*:)`,
          ),
          kind: "const",
        },
        { at: at(`${seen}mod\\s+(?<name>\\w+)\\s*(?=\\{)`), kind: "space" },
        { at: at(`(?:unsafe\\s+)?impl\\b`), kind: "owner" },
        {
          at: at(`macro_rules!\\s*(?<name>\\w+)`),
          kind: "function",
          nested: true,
        },
      ] satisfies Definition[];
    })(),
    heritage: /^:$/u,
    exported: { yes: /\bpub\b/u, contracts: true },
    doc: /^(?:\/\/\/(?!\/)|\/\*\*)/u,
    self: /^self$/u,
    parameters: "name:type",
    variables: /^let$/u,
    literals: true,
    space: "crate",
    separator: "::",
    imports: [
      {
        at: at(
          `(?:pub(?:\\s*\\([^)\\n]{1,80}\\))?\\s+)?use\\s+(?<path>[^;]{1,8000});`,
        ),
        as: "name",
      },
      {
        at: at(
          `(?:pub(?:\\s*\\([^)\\n]{1,80}\\))?\\s+)?mod\\s+(?<path>\\w+)\\s*;`,
        ),
        as: "path",
        files: ["{}.rs", "{}/mod.rs", "~/{}.rs"],
      },
    ],
  },
  {
    name: "PHP",
    extensions: [".php", ".phtml"],
    lexical: [
      SLASHES,
      STARS,
      { on: "#", open: /#(?!\[)/uy, comment: "line" },
      {
        on: "<",
        open: /<<<[ \t]*(["']?)(?<tag>\w+)\1(?=\r?\n)/uy,
        heredoc: true,
      },
      { ...LONG_TEXT, hole: ["{$", "}"] } as Lexical,
      { ...SINGLE, multi: true } as Lexical,
    ],
    word: /\$?[\p{L}_][\p{L}\p{N}_]*/uy,
    code: { open: /<\?(?:php\b|=)?/uy, close: /\?>/uy },
    body: "braces",
    attributes: /#\[/uy,
    definitions: [
      { at: at(`namespace\\s+(?<name>[\\w\\\\]+)`), kind: "space" },
      {
        at: at(
          `(?:(?:public|private|protected|static|final|abstract)\\s+){0,4}function\\s*&?\\s*(?<name>\\w+)(?=\\s*\\()`,
        ),
        kind: "function",
        nested: true,
      },
      {
        at: at(
          `(?:(?:final|abstract|readonly)\\s+){0,3}class\\s+(?<name>\\w+)`,
        ),
        kind: "class",
        nested: true,
      },
      { at: at(`interface\\s+(?<name>\\w+)`), kind: "interface", nested: true },
      { at: at(`trait\\s+(?<name>\\w+)`), kind: "class", nested: true },
      {
        at: at(`enum\\s+(?<name>\\w+)(?=\\s*[:{]|\\s+implements\\b)`),
        kind: "enum",
      },
      {
        at: at(
          `(?:(?:public|private|protected|final)\\s+){0,3}const\\s+(?:[?\\w\\\\|]{1,120}\\s+)?(?<name>\\w+)(?=\\s*=)`,
        ),
        kind: "const",
      },
    ],
    heritage: /^(?:extends|implements)$/u,
    exported: { no: /\b(?:private|protected)\b/u },
    self: /^(?:\$this|self|static)$/u,
    parent: /^parent$/u,
    mixes: /^use$/u,
    parameters: "type name",
    assign: "=",
    space: "declared",
    separator: "\\",
    imports: [
      {
        at: at(
          `use\\s+(?:(?:function|const)\\s+)?(?<path>\\\\?[\\w\\\\]{1,300}(?:\\{[^{};]{1,4000}\\}|\\s+as\\s+\\w+|(?:\\s*,\\s*[\\w\\\\]{1,300}){0,20})?)\\s*;`,
        ),
        as: "name",
      },
      {
        at: at(
          `(?:require|include)(?:_once)?\\s*\\(?\\s*(?:__DIR__\\s*\\.\\s*)?(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`,
        ),
        as: "path",
        opens: true,
      },
    ],
  },
  {
    name: "Ruby",
    extensions: [".rb", ".rake", ".gemspec"],
    lexical: [
      {
        on: "=",
        open: /=begin\b/uy,
        comment: "block",
        close: "\n=end",
        fresh: true,
      },
      HASH,
      {
        on: "<",
        open: /<<[-~](["'`]?)(?<tag>\w+)\1|<<(["'`]?)(?<tag2>[A-Z]\w*)\3/uy,
        heredoc: true,
      },
      {
        on: "%",
        open: /%[qQwWiIrx]?([([{<|!/])/uy,
        close: (open) => pairOf(open[1]!),
        nested: (open) => opening(open[1]!),
        escape: "\\",
        multi: true,
        value: true,
      },
      { ...REGEX, multi: true } as Lexical,
      { ...LONG_TEXT, hole: ["#{", "}"] } as Lexical,
      { ...SINGLE, multi: true } as Lexical,
      {
        on: "`",
        open: /`/uy,
        close: "`",
        escape: "\\",
        multi: true,
        hole: ["#{", "}"],
      },
      { on: "?", open: /\?[A-Za-z](?!\w)/uy, value: true },
    ],
    word: /(?:@{1,2}|\$)?[\p{L}_][\p{L}\p{N}_]*(?:[?!](?![=:]))?/uy,
    body: "end",
    ends: {
      open: /^(?:def|class|module|begin|case|do)$/u,
      lead: /^(?:if|unless|while|until|for)$/u,
      loop: /^(?:while|until|for)$/u,
      close: /^end$/u,
    },
    lines: true,
    definitions: [
      {
        at: at(
          `(?:(?:private|protected|public|module_function|private_class_method|memoize)\\s+)?def\\s+(?:self\\s*\\.\\s*)?(?<name>\\w+[?!]?(?:=(?=\\s*\\())?|[-+*/%<>=!~\\[\\]]{1,3})`,
        ),
        kind: "function",
        nested: true,
      },
      { at: at(`class\\s+(?:\\w+::){0,8}(?<name>[A-Z]\\w*)`), kind: "class" },
      { at: at(`module\\s+(?:\\w+::){0,8}(?<name>[A-Z]\\w*)`), kind: "class" },
      { at: at(`(?<name>[A-Z]\\w*)\\s*=(?![=~>])`), kind: "const" },
    ],
    heritage: /^<$/u,
    mixes: /^(?:include|extend|prepend)$/u,
    exported: {
      no: /\bprivate\b/u,
      sections: { public: true, protected: false, private: false },
    },
    self: /^self$/u,
    implicit: true,
    bareCalls: true,
    join: /^(?:\.|&\.|::)$/u,
    parameters: "name",
    assign: "=",
    space: "repository",
    separator: "::",
    imports: [
      {
        at: at(
          `require_relative\\s*\\(?\\s*(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`,
        ),
        as: "path",
      },
      {
        at: at(`require\\s*\\(?\\s*(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`),
        as: "module",
        files: ["lib/{}.rb"],
      },
    ],
  },
  {
    name: "Swift",
    extensions: [".swift"],
    lexical: [
      SLASHES,
      NESTED_STARS,
      {
        on: "#",
        open: /(#{1,5})"""/uy,
        close: (open) => `"""${open[1]}`,
        multi: true,
      },
      { on: "#", open: /(#{1,5})"/uy, close: (open) => `"${open[1]}` },
      { ...TRIPLE, hole: ["\\(", ")"] } as Lexical,
      { ...TEXT, hole: ["\\(", ")"] } as Lexical,
    ],
    word: /[@#]?[\p{L}_][\p{L}\p{N}_]*/uy,
    preprocessor: true,
    body: "braces",
    lines: true,
    attributes: /@\w+(?:\s*\()?/uy,
    definitions: (() => {
      const words = `(?:(?:public|private|fileprivate|internal|open|package|static|class|final|override|mutating|nonmutating|convenience|required|indirect|nonisolated|isolated|prefix|postfix|infix|lazy|weak|unowned|dynamic|optional|distributed|(?:public|private|fileprivate|internal)\\(set\\))\\s+){0,8}`;
      return [
        {
          at: at(`${words}func\\s+(?<name>\\w+|[-+*/%<>=!&|^~.]{1,4})`),
          kind: "function",
          nested: true,
        },
        {
          at: at(`${words}(?<name>init)[?!]?\\s*(?=[(<])`),
          kind: "method",
          only: "type",
        },
        {
          at: at(
            `${words}(?:class|struct|actor)\\s+(?!func\\b|var\\b|let\\b|subscript\\b)(?<name>\\w+)`,
          ),
          kind: "class",
          nested: true,
        },
        { at: at(`${words}protocol\\s+(?<name>\\w+)`), kind: "interface" },
        { at: at(`${words}enum\\s+(?<name>\\w+)`), kind: "enum", nested: true },
        { at: at(`${words}extension\\b`), kind: "owner" },
        { at: at(`${words}typealias\\s+(?<name>\\w+)`), kind: "type" },
        {
          at: at(`${words}let\\s+(?<name>\\w+)(?=\\s*[:=])`),
          kind: "const",
          only: "top",
        },
      ] satisfies Definition[];
    })(),
    heritage: /^:$/u,
    exported: { yes: /\b(?:public|open)\b/u, contracts: true },
    doc: /^(?:\/\/\/|\/\*\*)/u,
    self: /^self$/iu,
    parent: /^super$/u,
    implicit: true,
    overloads: true,
    parameters: "name:type",
    variables: /^(?:let|var)$/u,
    space: "repository",
    separator: ".",
    imports: [
      {
        at: at(
          `(?:@\\w+\\s+)?import\\s+(?:(?:class|struct|func|enum|protocol)\\s+)?(?<path>\\w+)`,
        ),
        as: "module",
      },
    ],
  },
  {
    name: "Dart",
    localFunctions: true,
    aside: /(?:part\s+of|library)\b[^;\n]{0,400};/uy,
    extensions: [".dart"],
    lexical: [
      SLASHES,
      NESTED_STARS,
      {
        on: "r",
        open: /r("""|'''|"|')/uy,
        close: (open) => open[1]!,
        multi: true,
      },
      { ...TRIPLE, hole: DOLLAR_HOLE } as Lexical,
      {
        on: "'",
        open: /'''/uy,
        close: "'''",
        escape: "\\",
        multi: true,
        hole: DOLLAR_HOLE,
      },
      { ...TEXT, hole: DOLLAR_HOLE } as Lexical,
      { ...SINGLE, hole: DOLLAR_HOLE } as Lexical,
    ],
    word: /[\p{L}_$][\p{L}\p{N}_$]*/uy,
    body: "braces",
    declarator: true,
    attributes: /@[\w.]+(?:\()?/uy,
    definitions: [
      {
        at: at(
          `(?:(?:abstract|base|final|interface|sealed|mixin)\\s+){0,4}class\\s+(?<name>[\\w$]+)`,
        ),
        kind: "class",
      },
      {
        at: at(`(?:base\\s+)?mixin\\s+(?!class\\b)(?<name>[\\w$]+)`),
        kind: "class",
      },
      { at: at(`enum\\s+(?<name>[\\w$]+)`), kind: "enum" },
      {
        at: at(`extension\\s+type\\s+(?:const\\s+)?(?<name>[\\w$]+)`),
        kind: "class",
      },
      { at: at(`extension\\b(?!\\s*[(=.;])`), kind: "owner" },
      { at: at(`typedef\\s+(?<name>[\\w$]+)(?=\\s*[<=])`), kind: "type" },
      {
        at: at(
          `(?:late\\s+)?(?:const|final)\\s+(?:[\\w.]{1,80}(?:<[^;={}]{1,200}>)?\\??\\s+)?(?<name>[\\w$]+)\\s*(?==[^=>])`,
        ),
        kind: "const",
        only: "top",
      },
      {
        at: at(
          `static\\s+const\\s+(?:[\\w.]{1,80}(?:<[^;={}]{1,200}>)?\\??\\s+)?(?<name>[\\w$]+)\\s*(?==[^=>])`,
        ),
        kind: "const",
        only: "type",
      },
    ],
    heritage: /^(?:extends|implements|with|on)$/u,
    exported: { name: /^[^_]/u },
    hidden: "file",
    self: /^this$/u,
    parent: /^super$/u,
    implicit: true,
    join: /^(?:\.|\?\.|\.\.|\?\.\.)$/u,
    parameters: "type name",
    variables: /^(?:var|final|const|late)$/u,
    space: "file",
    separator: ".",
    imports: [
      {
        at: at(
          `(?:import|export|part(?!\\s+of\\b))\\s+(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')(?:\\s+deferred)?(?:\\s+as\\s+(?<module>\\w+))?`,
        ),
        as: "path",
        opens: true,
        passes: /^(?:export|part)/u,
      },
    ],
    closed: true,
  },
  {
    name: "Scala",
    extensions: [".scala", ".sc"],
    lexical: [
      SLASHES,
      NESTED_STARS,
      {
        on: "sfr",
        open: /(?:s|f|raw)"""/uy,
        close: '"""',
        multi: true,
        hole: DOLLAR_HOLE,
      },
      {
        on: "sfr",
        open: /(?:s|f|raw)"/uy,
        close: '"',
        escape: "\\",
        hole: DOLLAR_HOLE,
      },
      { on: '"', open: /"""/uy, close: '"""', multi: true },
      TEXT,
      CHAR,
      { on: "`", open: /`([^`\n]{1,200})`/uy, as: "id" },
    ],
    body: "braces",
    lines: true,
    offside: true,
    attributes: /@\w+(?:\()?/uy,
    definitions: (() => {
      const words = `(?:(?:private|protected)(?:\\[\\w+\\])?\\s+|(?:override|final|sealed|abstract|implicit|lazy|inline|case|open|transparent|opaque|infix)\\s+){0,8}`;
      return [
        { at: at(`package\\s+(?!object\\b)(?<name>[\\w.]+)`), kind: "space" },
        {
          at: at(`${words}def\\s+(?<name>\\w+|[-+*/%<>=!&|^~:?]{1,4})`),
          kind: "function",
          nested: true,
        },
        {
          at: at(`${words}(?:package\\s+)?(?:class|object)\\s+(?<name>\\w+)`),
          kind: "class",
        },
        { at: at(`${words}trait\\s+(?<name>\\w+)`), kind: "interface" },
        { at: at(`${words}enum\\s+(?<name>\\w+)`), kind: "enum" },
        { at: at(`${words}type\\s+(?<name>\\w+)`), kind: "type" },
        {
          at: at(`${words}val\\s+(?<name>\\w+)(?=\\s*[:=])`),
          kind: "const",
          only: "top",
        },
      ] satisfies Definition[];
    })(),
    heritage: /^(?:extends|with|derives)$/u,
    exported: { no: /\b(?:private|protected)\b/u },
    doc: /^\/\*\*/u,
    self: /^this$/u,
    parent: /^super$/u,
    implicit: true,
    overloads: true,
    parameters: "name:type",
    variables: /^(?:val|var)$/u,
    space: "declared",
    separator: ".",
    imports: [
      {
        at: at(
          `import\\s+(?<path>[\\w.]{1,300}(?:\\{[^{}]{1,4000}\\}|\\*)?(?:\\s+as\\s+\\w+)?)`,
        ),
        as: "name",
      },
    ],
  },
  {
    name: "Groovy",
    extensions: [".groovy", ".gvy", ".gradle"],
    lexical: [
      SLASHES,
      STARS,
      { ...TRIPLE, hole: DOLLAR_HOLE } as Lexical,
      { on: "'", open: /'''/uy, close: "'''", escape: "\\", multi: true },
      { ...TEXT, hole: DOLLAR_HOLE } as Lexical,
      SINGLE,
      REGEX,
    ],
    body: "braces",
    lines: true,
    declarator: true,
    attributes: /@[A-Z][\w.]*(?:\()?/uy,
    definitions: [
      { at: at(`package\\s+(?<name>[\\w.]+)`), kind: "space" },
      { at: at(`${C_WORDS}(?:class|trait)\\s+(?<name>\\w+)`), kind: "class" },
      { at: at(`${C_WORDS}interface\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`${C_WORDS}enum\\s+(?<name>\\w+)`), kind: "enum" },
    ],
    heritage: /^(?:extends|implements)$/u,
    exported: { no: /\b(?:private|protected)\b/u },
    self: /^this$/u,
    parent: /^super$/u,
    implicit: true,
    overloads: true,
    parameters: "type name",
    variables: /^(?:def|var|final)$/u,
    space: "declared",
    separator: ".",
    imports: [
      {
        at: at(
          `import\\s+(?:static\\s+)?(?<path>[\\w.]{1,300}(?:\\.\\*)?(?:\\s+as\\s+\\w+)?)`,
        ),
        as: "name",
      },
    ],
  },
  {
    name: "Lua",
    extensions: [".lua"],
    lexical: [
      {
        on: "-",
        open: /--\[(=*)\[/uy,
        comment: "block",
        close: (open) => `]${open[1]}]`,
      },
      DASHES,
      {
        on: "[",
        open: /\[(=*)\[/uy,
        close: (open) => `]${open[1]}]`,
        multi: true,
      },
      TEXT,
      SINGLE,
    ],
    body: "end",
    ends: {
      open: /^(?:function|if|do|repeat)$/u,
      lead: /^(?:while|for)$/u,
      loop: /^(?:while|for)$/u,
      close: /^(?:end|until)$/u,
    },
    lines: true,
    definitions: [
      {
        at: at(
          `(?:local\\s+)?function\\s+(?:(?<owner>\\w+(?:\\.\\w+){0,4})[.:])?(?<name>\\w+)`,
        ),
        kind: "function",
        nested: true,
      },
      {
        at: at(
          `(?:local\\s+)?(?:(?<owner>\\w+(?:\\.\\w+){0,4})\\.)?(?<name>\\w+)\\s*=\\s*(?=function\\b)`,
        ),
        kind: "function",
        nested: true,
      },
      {
        at: at(`(?:local\\s+)?(?<name>[A-Z][A-Z0-9_]+)\\s*=(?!=)`),
        kind: "const",
        only: "top",
      },
    ],
    exported: { no: /\blocal\b/u },
    hidden: "file",
    join: /^[.:]$/u,
    self: /^self$/u,
    parameters: "name",
    variables: /^local$/u,
    space: "file",
    imports: [
      {
        at: at(
          `(?:local\\s+)?(?<module>\\w+)\\s*=\\s*require\\s*\\(?\\s*(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`,
        ),
        as: "module",
        files: ["{}.lua", "{}/init.lua"],
      },
    ],
  },
  {
    name: "Elixir",
    extensions: [".ex", ".exs"],
    lexical: [
      HASH,
      { ...TRIPLE, hole: ["#{", "}"] } as Lexical,
      { on: "~", open: /~[a-zA-Z]"""/uy, close: '"""', multi: true },
      {
        on: "~",
        open: /~[a-zA-Z]([([{<|/"'])/uy,
        close: (open) => pairOf(open[1]!),
        escape: "\\",
        multi: true,
      },
      { ...LONG_TEXT, hole: ["#{", "}"] } as Lexical,
      { ...SINGLE, multi: true } as Lexical,
      { on: "?", open: /\?(?:\\.|[^\s\\])/uy, value: true },
    ],
    word: /@?[\p{L}_][\p{L}\p{N}_]*[?!]?/uy,
    body: "end",
    ends: { open: /^(?:do|fn)$/u, close: /^end$/u },
    lines: true,
    clauses: true,
    attributes: /@(?:doc|spec|impl|moduledoc|deprecated|since)\b[^\n]*/uy,
    definitions: [
      { at: at(`defmodule\\s+(?<name>[\\w.]+)`), kind: "class" },
      { at: at(`defprotocol\\s+(?<name>[\\w.]+)`), kind: "interface" },
      {
        at: at(`defimpl\\s+[\\w.]+\\s*,\\s*for:\\s*(?<owner>[\\w.]+)`),
        kind: "owner",
      },
      {
        at: at(`def(?:p|macrop?|guardp?|delegate)?\\s+(?<name>\\w+[?!]?)`),
        kind: "function",
        only: "type",
      },
    ],
    exported: { no: /\bdef(?:macro|guard)?p\b/u },
    docString: true,
    compound: true,
    self: /^__MODULE__$/u,
    implicit: true,
    bareCalls: true,
    parameters: "name",
    assign: "=",
    space: "repository",
    separator: ".",
    imports: [
      {
        at: at(
          `(?:alias|import|use|require)\\s+(?<path>[\\w.]{1,300}(?:\\{[^{}]{1,2000}\\})?)(?:\\s*,\\s*as:\\s*(?<alias>\\w+))?`,
        ),
        as: "name",
      },
    ],
  },
  {
    name: "Haskell",
    extensions: [".hs"],
    lexical: [
      { on: "-", open: /--+(?![!#$%&*+./<=>?@\\^|~:-])/uy, comment: "line" },
      { on: "{", open: /\{-/uy, comment: "block", close: "-}", nested: "{-" },
      TEXT,
      { on: "'", open: /'(?:\\[^'\n]{1,8}|[^\\'\n])'/uy },
    ],
    word: /[\p{L}_][\p{L}\p{N}_']*/uy,
    body: "indent",
    lines: true,
    clauses: true,
    definitions: [
      { at: at(`module\\s+(?<name>[\\w.]+)`), kind: "space" },
      {
        at: at(
          `(?:data|newtype)\\s+(?:[^=\\n]{0,120}=>\\s*)?(?<name>[A-Z][\\w']*)`,
        ),
        kind: "class",
        margin: true,
      },
      {
        at: at(`type\\s+(?!family\\b|instance\\b)(?<name>[A-Z][\\w']*)`),
        kind: "type",
        margin: true,
      },
      {
        at: at(`class\\s+(?:[^\\n]{0,120}=>\\s*)?(?<name>[A-Z][\\w']*)`),
        kind: "interface",
        margin: true,
      },
      {
        at: at(
          `(?!(?:import|instance|where|deriving|infix[lr]?|foreign|default|data|type|newtype|class|module)\\b)(?<name>[a-z_][\\w']*)(?=\\s*::|[^\\n=]{0,300}=(?!=)|[^\\n|]{0,300}\\|)`,
        ),
        kind: "function",
        margin: true,
      },
      {
        at: at(`(?<name>[a-z_][\\w']*)(?=\\s*::)`),
        kind: "contract",
        only: "type",
      },
    ],
    exported: { list: /module\s+[\w.]+\s*\(/uy },
    bareCalls: true,
    parameters: "name",
    space: "declared",
    separator: ".",
    imports: [
      {
        at: at(
          `import\\s+(?:qualified\\s+)?(?<path>[\\w.]{1,300})(?:\\s+qualified)?(?:\\s+as\\s+(?<module>[\\w.]+))?`,
        ),
        as: "module",
        opens: true,
        files: ["{}.hs"],
      },
    ],
    closed: true,
  },
  {
    name: "R",
    extensions: [".r", ".R"],
    lexical: [
      HASH,
      {
        on: "rR",
        open: /[rR]["'](-*)([([{])/uy,
        close: (open) => `${pairOf(open[2]!)}${open[1]}"`,
        multi: true,
      },
      LONG_TEXT,
      { ...SINGLE, multi: true } as Lexical,
      { on: "`", open: /`([^`\n]{1,200})`/uy, as: "id" },
    ],
    word: /(?:[\p{L}]|\.(?!\d))[\p{L}\p{N}_.]*/uy,
    body: "braces",
    lines: true,
    definitions: [
      {
        at: at(
          '[`"]?(?<name>[\\p{L}.][\\w.]*)[`"]?\\s*(?:<<?-|=)\\s*(?=function\\b|\\\\\\()',
        ),
        kind: "function",
        nested: true,
      },
      {
        at: at(`(?<name>[A-Z][A-Z0-9_.]+)\\s*(?:<-|=)(?!=)`),
        kind: "const",
        only: "top",
      },
    ],
    exported: { name: /^[^.]/u },
    join: /^(?:\$|::|:::|@)$/u,
    parameters: "name",
    assign: "<-",
    space: "repository",
    imports: [
      {
        at: at(`(?:library|require)\\s*\\(\\s*["']?(?<path>[\\w.]+)`),
        as: "module",
      },
      {
        at: at(`source\\s*\\(\\s*(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`),
        as: "path",
        opens: true,
      },
    ],
  },
  {
    name: "Julia",
    extensions: [".jl"],
    lexical: [
      { on: "#", open: /#=/uy, comment: "block", close: "=#", nested: "#=" },
      HASH,
      { ...TRIPLE, hole: ["$(", ")"] } as Lexical,
      { ...LONG_TEXT, hole: ["$(", ")"] } as Lexical,
      { on: "'", open: /'(?:\\[^'\n]{1,8}|[^\\'\n])'/uy, value: true },
      { on: "`", open: /`/uy, close: "`", escape: "\\", multi: true },
    ],
    word: /@?[\p{L}_][\p{L}\p{N}_]*!?(?!=(?!=))|@?[\p{L}_][\p{L}\p{N}_]*/uy,
    body: "end",
    ends: {
      open: /^(?:function|macro|if|for|while|begin|let|do|struct|module|baremodule|quote|try|abstract|primitive)$/u,
      close: /^end$/u,
    },
    lines: true,
    definitions: [
      { at: at(`(?:baremodule|module)\\s+(?<name>\\w+)`), kind: "space" },
      {
        at: at(
          `(?:@\\w+\\s+)?(?:function|macro)\\s+(?:\\w+\\.){0,4}(?<name>\\w+!?)`,
        ),
        kind: "function",
        nested: true,
      },
      {
        at: at(`(?:@\\w+\\s+)?(?:mutable\\s+)?struct\\s+(?<name>\\w+)`),
        kind: "class",
      },
      { at: at(`abstract\\s+type\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`const\\s+(?<name>\\w+)`), kind: "const" },
      {
        at: at(
          `(?:@\\w+\\s+)?(?:\\w+\\.){0,4}(?<name>\\w+!?)(?=\\([^()\\n]{0,300}(?:\\([^()\\n]{0,200}\\)[^()\\n]{0,200}){0,3}\\)(?:::\\w+)?\\s*=(?!=))`,
        ),
        kind: "function",
      },
    ],
    heritage: /^<:$/u,
    exported: { name: /^[^_]/u },
    docString: true,
    overloads: true,
    parameters: "name:type",
    assign: "=",
    space: "repository",
    separator: ".",
    imports: [
      { at: at(`(?:using|import)\\s+(?<path>\\.{0,3}[\\w.]+)`), as: "module" },
      {
        at: at(`include\\s*\\(\\s*(?<path>"[^"\\n]{1,400}")`),
        as: "path",
        opens: true,
      },
    ],
  },
  {
    name: "Perl",
    extensions: [".pl", ".pm", ".t"],
    lexical: [
      {
        on: "=",
        open: /=[a-z]\w*/uy,
        comment: "block",
        close: "\n=cut",
        fresh: true,
      },
      {
        on: "_",
        open: /__(?:END|DATA)__\b/uy,
        comment: "block",
        close: "\0",
        fresh: true,
      },
      HASH,
      { on: "<", open: /<<~?(["']?)(?<tag>[A-Za-z_]\w*)\1/uy, heredoc: true },
      {
        on: "qmy",
        open: /(?:q[qwrx]?|m)\s*([([{</|!#~,])/uy,
        close: (open) => pairOf(open[1]!),
        nested: (open) => opening(open[1]!),
        escape: "\\",
        multi: true,
        value: true,
      },
      {
        on: "sty",
        open: /(?:s|tr|y)(?:\{(?:\\[^\n]|[^{}\\]){0,400}\}\s*\{(?:\\[^\n]|[^{}\\]){0,400}\}|([/|!#,~])(?:\\[^\n]|(?!\1)[^\\\n]){0,400}\1(?:\\[^\n]|(?!\1)[^\\\n]){0,400}\1)[a-z]{0,8}/uy,
        value: true,
      },
      REGEX,
      LONG_TEXT,
      { ...SINGLE, multi: true } as Lexical,
    ],
    word: /\$#?\{?\^?\w+\}?|\$[^\w\s]|[@%]\$?\w+|[\p{L}_]\w*(?:::\w+)*/uy,
    body: "braces",
    definitions: [
      { at: at(`package\\s+(?<name>[\\w:]+)`), kind: "space" },
      { at: at(`sub\\s+(?<name>\\w+)`), kind: "function" },
      { at: at(`use\\s+constant\\s+(?<name>\\w+)`), kind: "const" },
    ],
    exported: { name: /^[^_]/u },
    self: /^(?:\$self|\$class|__PACKAGE__)$/u,
    parameters: "name",
    variables: /^(?:my|our|local)$/u,
    space: "declared",
    separator: "::",
    imports: [
      {
        at: at(`(?:use|require)\\s+(?<path>[A-Za-z_][\\w:]*)`),
        as: "module",
        files: ["{}.pm"],
        opens: true,
      },
    ],
  },
  {
    name: "Zig",
    extensions: [".zig"],
    lexical: [
      SLASHES,
      { on: "\\", open: /\\\\[^\n]*/uy },
      TEXT,
      CHAR,
      { on: "@", open: /@"([^"\n]{1,200})"/uy, as: "id" },
    ],
    word: /@?[\p{L}_][\p{L}\p{N}_]*/uy,
    body: "braces",
    definitions: [
      {
        at: at(
          `(?:pub\\s+)?(?:(?:export|inline|noinline|extern(?:\\s*"[^"\\n]{0,40}")?)\\s+)?fn\\s+(?<name>\\w+)`,
        ),
        kind: "function",
      },
      {
        at: at(
          `(?:pub\\s+)?const\\s+(?<name>\\w+)\\s*=\\s*(?:(?:extern|packed)\\s+)?(?:struct|union|opaque)\\b(?:\\s*\\([^()\\n]{1,80}\\))?\\s*(?=\\{)`,
        ),
        kind: "class",
        nested: true,
      },
      {
        at: at(
          `(?:pub\\s+)?const\\s+(?<name>\\w+)\\s*=\\s*enum\\b(?:\\s*\\([^()\\n]{1,80}\\))?\\s*(?=\\{)`,
        ),
        kind: "enum",
      },
      {
        at: at(`(?:pub\\s+)?const\\s+(?<name>\\w+)(?=\\s*[:=])`),
        kind: "const",
        only: "top",
      },
    ],
    exported: { yes: /\bpub\b/u },
    hidden: "file",
    doc: /^\/\/\//u,
    parameters: "name:type",
    variables: /^(?:const|var)$/u,
    space: "file",
    separator: ".",
    imports: [
      {
        at: at(
          `(?:pub\\s+)?const\\s+(?<module>\\w+)\\s*=\\s*@import\\s*\\(\\s*(?<path>"[^"\\n]{1,400}")\\s*\\)`,
        ),
        as: "path",
      },
    ],
    closed: true,
  },
  {
    name: "Solidity",
    extensions: [".sol"],
    lexical: [SLASHES, STARS, TEXT, SINGLE],
    word: /[\p{L}_$][\p{L}\p{N}_$]*/uy,
    body: "braces",
    definitions: [
      {
        at: at(`(?:abstract\\s+)?(?:contract|library)\\s+(?<name>\\w+)`),
        kind: "class",
      },
      { at: at(`interface\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`struct\\s+(?<name>\\w+)`), kind: "class" },
      { at: at(`enum\\s+(?<name>\\w+)`), kind: "enum" },
      { at: at(`(?:event|error|type)\\s+(?<name>\\w+)`), kind: "type" },
      { at: at(`(?:function|modifier)\\s+(?<name>\\w+)`), kind: "function" },
      {
        at: at(`(?<name>constructor|receive|fallback)\\s*(?=\\()`),
        kind: "method",
        only: "type",
      },
    ],
    heritage: /^is$/u,
    exported: { no: /\b(?:private|internal)\b/u },
    doc: /^(?:\/\/\/|\/\*\*)/u,
    self: /^this$/u,
    parent: /^super$/u,
    implicit: true,
    overloads: true,
    parameters: "type name",
    space: "file",
    separator: ".",
    imports: [
      {
        at: at(
          `import\\s+(?:\\*\\s+as\\s+(?<module>\\w+)\\s+from\\s+|\\{(?<names>[^{}]{1,2000})\\}\\s*from\\s*)?(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}')`,
        ),
        as: "path",
        opens: true,
        passes: /^import/u,
      },
    ],
    closed: true,
  },
  {
    name: "SQL",
    extensions: [".sql"],
    lexical: [
      DASHES,
      NESTED_STARS,
      { on: "eE", open: /[eE]'/uy, close: "'", escape: "\\", multi: true },
      { on: "'", open: /'/uy, close: "'", doubled: true, multi: true },
      {
        on: "$",
        open: /\$([\p{L}_]\w*)?\$/uy,
        close: (open) => open[0],
        multi: true,
        codeAfter: /^(?:as|do)$/iu,
      },
      { on: '"', open: /"([^"\n]{1,128})"/uy, as: "id" },
      { on: "`", open: /`([^`\n]{1,128})`/uy, as: "id" },
      { on: "[", open: /\[([A-Za-z_][^\]\n]{0,127})\]/uy, as: "id" },
    ],
    word: /[@#:]?[\p{L}_][\p{L}\p{N}_$]*/uy,
    ignoreCase: true,
    body: "statement",
    definitions: [
      {
        at: at(
          `${CREATE}(?:(?:global|local|temp|temporary|unlogged|external|virtual|foreign)\\s+){0,3}table\\s+${IF_NOT}${SQL_PATH}`,
          "i",
        ),
        kind: "class",
      },
      {
        at: at(
          `${CREATE}(?:(?:temp|temporary|recursive|materialized)\\s+){0,2}view\\s+${IF_NOT}${SQL_PATH}`,
          "i",
        ),
        kind: "class",
      },
      {
        at: at(
          `${CREATE}(?:aggregate\\s+)?(?:function|procedure|proc)\\s+${IF_NOT}${SQL_PATH}`,
          "i",
        ),
        kind: "function",
      },
      {
        at: at(
          `${CREATE}(?:constraint\\s+)?trigger\\s+${IF_NOT}${SQL_PATH}`,
          "i",
        ),
        kind: "function",
      },
      {
        at: at(`${CREATE}type\\s+${SQL_PATH}(?=\\s+as\\s+enum\\b)`, "i"),
        kind: "enum",
      },
      { at: at(`${CREATE}(?:type|domain)\\s+${SQL_PATH}`, "i"), kind: "type" },
    ],
    exported: {},
    join: /^\.$/u,
    parameters: "name",
    space: "repository",
    separator: ".",
    imports: [],
    positions: {
      before:
        /^(?:from|join|into|update|references|table|only|view|truncate|function|procedure|call|exec|execute|perform|using|exists|on|rowtype)$/iu,
    },
  },
  {
    name: "Shell",
    extensions: [".sh", ".bash", ".zsh", ".ksh", ".bats"],
    lexical: [
      { on: "#", open: /(?<![^\s;(&|])#/uy, comment: "line" },
      {
        on: "<",
        open: /<<-?[ \t]*(["']?)\\?(?<tag>[A-Za-z_]\w*)\1/uy,
        heredoc: true,
      },
      { on: "$", open: /\$'/uy, close: "'", escape: "\\", multi: true },
      {
        on: "$",
        open: /\$\{/uy,
        close: "}",
        nested: "{",
        escape: "\\",
        multi: true,
        hole: ["$(", ")"],
      },
      { on: "$", open: /\$(?:\w+|[#?$!@*-])/uy },
      { ...LONG_TEXT, hole: ["$(", ")"] } as Lexical,
      { on: "'", open: /'/uy, close: "'", multi: true },
    ],
    word: /[\p{L}_][\p{L}\p{N}_-]*(?:::?[\p{L}\p{N}_-]+)*/uy,
    escape: "\\",
    brackets: "{}",
    body: "braces",
    lines: true,
    definitions: [
      {
        at: at(`function\\s+(?<name>[\\w:-]+)`),
        kind: "function",
        nested: true,
      },
      {
        at: at(`(?<name>[\\w:-]+)\\s*(?=\\(\\s*\\))`),
        kind: "function",
        nested: true,
      },
      {
        at: at(`(?:readonly|declare\\s+-r)\\s+(?<name>[A-Z][A-Z0-9_]+)(?==)`),
        kind: "const",
        only: "top",
      },
    ],
    exported: { name: /^[^_]/u },
    bareCalls: true,
    join: /^$/u,
    parameters: "name",
    space: "file",
    imports: [
      {
        at: at(
          `(?:source|\\.)\\s+(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}'|[^\\s"';&|]{1,400})(?:[^\\s"';&|]{1,400})?`,
        ),
        as: "path",
        opens: true,
        passes: /^/u,
      },
    ],
    positions: {
      before:
        /^(?:if|then|do|else|elif|while|until|time|exec|command|trap|not|eval|return)$/u,
      signs: /^(?:;|;;|\||\|\||&&|&|\(|\)|\{|\}|!|`)$/u,
    },
  },
  {
    name: "PowerShell",
    extensions: [".ps1", ".psm1"],
    lexical: [
      { on: "<", open: /<#/uy, comment: "block", close: "#>" },
      HASH,
      {
        on: "@",
        open: /@"[ \t]*(?=\r?\n)/uy,
        close: '\n"@',
        multi: true,
        hole: ["$(", ")"],
      },
      { on: "@", open: /@'[ \t]*(?=\r?\n)/uy, close: "\n'@", multi: true },
      {
        on: '"',
        open: /"/uy,
        close: '"',
        escape: "`",
        doubled: true,
        multi: true,
        hole: ["$(", ")"],
      },
      { on: "'", open: /'/uy, close: "'", doubled: true, multi: true },
      { on: "$", open: /\$\{[^}\n]{1,200}\}/uy },
    ],
    word: /\$(?:\w+:)?\w+|\$[?^$]|[\p{L}_][\p{L}\p{N}_]*(?:-[\p{L}_][\p{L}\p{N}_]*)*/uy,
    ignoreCase: true,
    escape: "`",
    body: "braces",
    lines: true,
    attributes: /\[(?=[\w.]+\()/uy,
    definitions: [
      {
        at: at(
          `(?:function|filter|workflow)\\s+(?:(?:global|script|local|private):)?(?<name>[\\w-]+)`,
          "i",
        ),
        kind: "function",
        nested: true,
      },
      { at: at(`class\\s+(?<name>\\w+)`, "i"), kind: "class" },
      { at: at(`enum\\s+(?<name>\\w+)`, "i"), kind: "enum" },
      {
        at: at(
          `(?:(?:static|hidden)\\s+){0,2}(?:\\[[^\\n]{1,120}?\\]\\s*)?(?<name>\\w+)\\s*(?=\\([^()]{0,400}\\)\\s*\\{)`,
          "i",
        ),
        kind: "method",
        only: "type",
        body: true,
      },
    ],
    heritage: /^:$/u,
    exported: {},
    bareCalls: true,
    join: /^(?:\.|::)$/u,
    self: /^\$this$/iu,
    parameters: "type name",
    space: "file",
    imports: [
      {
        at: at(
          `(?:\\.|Import-Module|using\\s+module)\\s+(?:-Name\\s+)?(?:\\(\\s*Join-Path\\s+\\$\\w+\\s+)?(?<path>"[^"\\n]{1,400}"|'[^'\\n]{1,400}'|[^\\s"';&|()]{1,400})`,
          "i",
        ),
        as: "path",
        opens: true,
        passes: /^/u,
      },
    ],
    positions: {
      before: /^(?:return|in|if|else|process|begin|end|throw)$/iu,
      signs: /^(?:;|\||\|\||&&|&|\(|\{|\}|=|\+=|,|!)$/u,
    },
  },
  {
    ...SCRIPT,
    name: "Vue",
    extensions: [".vue"],
    code: { open: /<script\b[^>]*>/uy, close: /<\/script>/uy },
  },
  {
    ...SCRIPT,
    name: "Svelte",
    extensions: [".svelte"],
    code: { open: /<script\b[^>]*>/uy, close: /<\/script>/uy },
  },
  {
    name: "HCL",
    extensions: [".tf", ".hcl"],
    lexical: [
      HASH,
      SLASHES,
      STARS,
      { on: "<", open: /<<-?(?<tag>\w+)/uy, heredoc: true },
      { ...TEXT, hole: DOLLAR_HOLE } as Lexical,
    ],
    word: /[\p{L}_][\p{L}\p{N}_-]*/uy,
    body: "braces",
    lines: true,
    definitions: [
      {
        at: at(`resource\\s+"(?<owner>[\\w-]+)"\\s+"(?<name>[\\w-]+)"`),
        kind: "class",
      },
      {
        at: at(`(?<owner>data)\\s+"(?<middle>[\\w-]+)"\\s+"(?<name>[\\w-]+)"`),
        kind: "class",
      },
      { at: at(`(?<owner>module)\\s+"(?<name>[\\w-]+)"`), kind: "class" },
      { at: at(`(?<owner>var)iable\\s+"(?<name>[\\w-]+)"`), kind: "const" },
      { at: at(`(?<owner>output)\\s+"(?<name>[\\w-]+)"`), kind: "const" },
      {
        at: at(`(?<name>[\\w-]+)(?=\\s*=[^=])`),
        kind: "const",
        group: "locals",
        prefix: "local",
      },
    ],
    exported: {},
    parameters: "name",
    space: "folder",
    dotted: true,
    imports: [],
    closed: true,
  },
  {
    name: "Protobuf",
    extensions: [".proto"],
    lexical: [SLASHES, STARS, TEXT, SINGLE],
    body: "braces",
    definitions: [
      { at: at(`package\\s+(?<name>[\\w.]+)`), kind: "space" },
      { at: at(`message\\s+(?<name>\\w+)`), kind: "class" },
      { at: at(`enum\\s+(?<name>\\w+)`), kind: "enum" },
      { at: at(`service\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`rpc\\s+(?<name>\\w+)`), kind: "contract", only: "type" },
    ],
    exported: {},
    implicit: true,
    parameters: "type name",
    space: "declared",
    separator: ".",
    imports: [
      {
        at: at(`import\\s+(?:(?:public|weak)\\s+)?(?<path>"[^"\\n]{1,400}")`),
        as: "path",
        opens: true,
      },
    ],
  },
  {
    name: "GraphQL",
    extensions: [".graphql", ".gql", ".graphqls"],
    lexical: [HASH, TRIPLE, TEXT],
    word: /[$@]?[\p{L}_]\w*/uy,
    body: "braces",
    lines: true,
    definitions: [
      { at: at(`(?:type|input)\\s+(?<name>\\w+)`), kind: "class" },
      {
        at: at(`extend\\s+(?:type|interface|input|enum|union)\\b`),
        kind: "owner",
      },
      { at: at(`interface\\s+(?<name>\\w+)`), kind: "interface" },
      { at: at(`enum\\s+(?<name>\\w+)`), kind: "enum" },
      { at: at(`(?:union|scalar)\\s+(?<name>\\w+)`), kind: "type" },
      {
        at: at(`(?:query|mutation|subscription|fragment)\\s+(?<name>\\w+)`),
        kind: "function",
      },
    ],
    heritage: /^implements$/u,
    exported: {},
    docString: true,
    parameters: "name:type",
    space: "repository",
    imports: [],
  },
];

/**
 * Names that any library has: one definition of them in the repository does
 * not mean that a use is of that one.
 */
export const COMMON = new Set(
  `abort accept access acquire action active actual added address after alert align alloc allocate allow allowed amount
  append apply args argument arguments array arrays assert assign async attach attr attribute attributes await back
  backup base basename before begin bind block body bool boolean bootstrap break buffer build builder bytes cache call callback cancel
  capacity cast catch center change changed channel char check children choose class clean cleanup clear click clone close closed
  code collect color column columns combine command comment commit common compare compile complete component compute concat
  config configure confirm connect connection console const construct contains content context continue convert copy
  count create created current cursor data date debug decode decorate default define delay delete deploy describe description dest destroy detach
  detail details dial diff digest dirname disable disconnect dispatch display dispose distinct divide done double download draw
  drop dump duration each echo edit element elements else empty enable encode ends ensure enter entries entry enum
  equal equals error errorf errors escape eval event events every exact except exec execute exists exit expand expect export extend extract fail failed
  failure fatal fetch field fields file filename files fill filter final finalize find finish first flat flatten float flush focus
  fold force foreach fork format forward found free freeze from full func function generate get getenv global group groups grow
  handle handler hash header headers height help hide hint host icon idle image import include increment index info init
  initialize inner input insert install instance integer interface invoke item items iter iterate iterator join json keep
  key keys kill kind label last launch layout least left len length level limit line lines link list listen listener load local lock
  logger login logout lookup loop lower main make manager many mapping mark match matches matcher maximum memory merge message messages method
  middle migrate minimum minus mode model module more most mount move name names native negate nested network next node nodes none normalize
  notify null number object observe offset once open operation option optional options order output override owner package
  pack padding page pair panic parent parse parser part password path pause peek perform permission persist pick ping pipe plan play point poll
  popup port position post prefix prepare prepend present preview previous print printf println process produce product program
  progress project prompt properties property provide provider publish pull push query queue quit quote raise random range
  rank rate read reader ready receive recover redirect reduce refresh region register reject release reload remove rename render repeat
  replace reply report request require reserve reset resize resolve resource respond response rest restart restore result results resume
  retain retry return reverse right role rollback root rotate round route router rows rule rules same sample save scale scan schedule
  schema scope screen scroll search section seek select self send sender serialize serve server service session setting settings setup shape share shift show
  shuffle shutdown side sign signal signature single size skip sleep slice sort source span spawn split stack stage start started state static statement stats
  status step steps stop storage store stream string strings strip style submit subscribe substr substring subtract success suffix sum supports suspend swap switch
  sync system table tables take target task tasks template term test tests text then thread throw tick time timeout timer timestamp title toggle token tokens
  tolist toarray tostring total touch trace track transaction transform translate traverse trigger trim truncate type types undo union unique unit unlock unmarshal
  unregister unsubscribe unwrap update updated upload upper usage user username users valid validate value values verbose verify version view visit wait
  walk warn warning watch where while width window with within without work worker wrap write writer yield zero marshal
  to_string to_owned into_iter as_ref as_mut as_str as_bytes unwrap_or is_empty is_some is_none is_ok is_err and_then push_str
  getvalue setvalue getname setname getid getitem additem additems tojson fromjson hashcode gethashcode compareto isempty equalsto
  sprintf fprintf snprintf malloc calloc realloc memcpy memset strlen strcmp strcpy strdup assertequals setstate initstate
  readline readlines writeline writelines readfile writefile readall tolower toupper startswith endswith indexof lastindexof
  addrange removeat removeall trygetvalue containskey firstordefault singleordefault beginscope trywrite
  usage_error log_info log_error log_warn`
    .split(/\s+/u)
    .filter(Boolean),
);
