import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  COMMON,
  LANGUAGES,
  type Definition,
  type Import,
  type LanguageTable,
  type Lexical,
} from "./generic-languages.js";
import {
  firstSentence,
  isTestPath,
  type EdgeKind,
  type Extraction,
  type LanguageExtractor,
  type SymbolKind,
} from "./model.js";
import { Ledger } from "./scan.js";

interface Token {
  /** "pre" is a whole line for the preprocessor. */
  t: "id" | "num" | "str" | "op" | "pre";
  v: string;
  at: number;
  to: number;
  line: number;
  column: number;
  /** It is the first of its line. */
  fresh: boolean;
  /** The comment right above it. */
  doc?: string;
}

const LONG_SIGNS = new Set(
  "... === !== <=> ?-> **= ?.. ::: ..= ..< &&= ||= ;; :: -> => ?. := == != <= >= .. && || <- |> += -= *= /= %= |= &= ^= ++ -- ** ?? &. <: !!".split(
    " ",
  ),
);
const WORD = /[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /\d[\w]*(?:'\d\w*)*(?:\.\d[\w]*)?/uy;
const DIRECTIVE =
  /#[ \t]*(if|ifdef|ifndef|else|elif|elifdef|elseif|endif|define|include|import|undef|pragma|region|endregion|error|warning|line|nullable)\b/uy;
/** After one of these words a value starts, as after a sign. */
const BEFORE_VALUE =
  /^(?:return|typeof|in|of|and|or|not|if|elsif|when|unless|while|until|case|then|do|else|await|yield)$/u;
const NOT_OF_THE_FILE =
  /copyright|licen[cs]e|SPDX|eslint|shellcheck|rubocop|frozen_string_literal|auto-?generated|@ts-|coding:/iu;

const read = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

const signsOf = new WeakMap<LanguageTable, Map<string, Lexical[]>>();
function lexicalOf(language: LanguageTable): Map<string, Lexical[]> {
  let known = signsOf.get(language);
  if (!known) {
    known = new Map();
    for (const rule of language.lexical)
      for (const sign of rule.on)
        known.set(sign, [...(known.get(sign) ?? []), rule]);
    signsOf.set(language, known);
  }
  return known;
}

/** Walks a text once and tells code from comments and strings. */
class Scanner {
  readonly tokens: Token[] = [];
  readonly comments: Array<[number, number]> = [];
  readonly strings: Array<[number, number]> = [];
  readonly templates: Array<[number, number]> = [];
  /** Comments before the first token. */
  readonly opening: Array<{ text: string; from: number; to: number }> = [];
  private at = 0;
  private line = 1;
  private lineStart = 0;
  private fresh = true;
  private lastDoc: { text: string; to: number; line: boolean } | null = null;
  private heredocs: string[] = [];
  private readonly rules: Map<string, Lexical[]>;
  private readonly word: RegExp;

  constructor(
    readonly text: string,
    readonly language: LanguageTable,
  ) {
    this.rules = lexicalOf(language);
    this.word = language.word ?? WORD;
    if (text.charCodeAt(0) === 0xfeff) this.at = 1;
    if (text.startsWith("#!", this.at) && text[this.at + 2] !== "[") {
      const end = text.indexOf("\n", this.at);
      this.comments.push([this.at, end < 0 ? text.length : end]);
      this.at = end < 0 ? text.length : end;
    }
    if (language.code) this.template();
    this.run(null);
  }

  private advance(to: number): void {
    for (
      let end = this.text.indexOf("\n", this.at);
      end >= 0 && end < to;
      end = this.text.indexOf("\n", end + 1)
    ) {
      this.line += 1;
      this.lineStart = end + 1;
    }
    this.at = to;
  }

  /** Jumps to where the code starts again. */
  private template(): void {
    const from = this.at;
    const open = new RegExp(this.language.code!.open.source, "gu");
    let start = from;
    for (;;) {
      open.lastIndex = start;
      const found = open.exec(this.text);
      const comment = this.language.component
        ? this.text.indexOf("<!--", start)
        : -1;
      if (found && comment >= 0 && comment < found.index) {
        const end = this.text.indexOf("-->", comment);
        if (end < 0) break;
        start = end + 3;
        continue;
      }
      if (!found) break;
      this.templates.push([from, found.index + found[0].length]);
      this.advance(found.index + found[0].length);
      this.fresh = true;
      return;
    }
    this.templates.push([from, this.text.length]);
    this.advance(this.text.length);
  }

  private push(t: Token["t"], v: string, from: number, to: number): Token {
    const token: Token = {
      t,
      v,
      at: from,
      to,
      line: this.line,
      column: from - this.lineStart,
      fresh: this.fresh,
    };
    if (this.fresh && this.lastDoc && this.lastDoc.to >= this.line - 1)
      token.doc = this.lastDoc.text;
    this.lastDoc = null;
    this.fresh = false;
    this.tokens.push(token);
    return token;
  }

  private comment(from: number, to: number, line: boolean): void {
    const { text } = this;
    const first = this.line;
    const alone = this.fresh;
    this.comments.push([from, to]);
    this.advance(to);
    const said = text.slice(from, to);
    if (!alone) return;
    if (!this.tokens.length) {
      const last = this.opening.at(-1);
      if (line && last && last.to === first - 1) {
        last.text += `\n${said}`;
        last.to = this.line;
      } else this.opening.push({ text: said, from: first, to: this.line });
    }
    if (this.language.doc && !this.language.doc.test(said)) {
      this.lastDoc = null;
      return;
    }
    if (line && this.lastDoc?.line && this.lastDoc.to === first - 1) {
      this.lastDoc.text += `\n${said}`;
      this.lastDoc.to = this.line;
    } else this.lastDoc = { text: said, to: this.line, line };
  }

  private endOfLine(from: number): number {
    const end = this.text.indexOf("\n", from);
    return end < 0 ? this.text.length : end;
  }

  private bodiesOfHeredocs(): void {
    for (const tag of this.heredocs) {
      const from = this.at;
      let at = from;
      while (at < this.text.length) {
        const end = this.endOfLine(at);
        const line = this.text.slice(at, end).trim();
        const over =
          line === tag ||
          (line.startsWith(tag) && /^[;,)\].]/u.test(line.slice(tag.length)));
        if (over) {
          at = this.text.indexOf(tag, at) + tag.length;
          break;
        }
        at = Math.min(end + 1, this.text.length);
      }
      this.strings.push([from, at]);
      this.advance(at);
      this.fresh = false;
    }
    this.heredocs = [];
  }

  /** Whether what comes next is a value and not a sign between two. */
  private expectsValue(): boolean {
    const last = this.tokens.at(-1);
    if (!last || last.t === "pre") return true;
    if (last.t === "op") return !/^[)\]}]$/u.test(last.v);
    if (last.t !== "id") return false;
    if (BEFORE_VALUE.test(last.v)) return true;
    return (
      Boolean(this.language.bareCalls) &&
      /\s/u.test(this.text[this.at - 1] ?? "")
    );
  }

  private literal(rule: Lexical): boolean {
    const { text } = this;
    const from = this.at;
    const open = read(rule.open, text, from);
    if (!open) return false;
    if ("comment" in rule) {
      if (rule.fresh && from !== this.lineStart) return false;
      if (rule.comment === "line") {
        let end = this.endOfLine(from);
        if (this.language.code) {
          const close = text
            .slice(from, end)
            .search(new RegExp(this.language.code.close.source, "u"));
          if (close >= 0) end = from + close;
        }
        this.comment(from, text[end - 1] === "\r" ? end - 1 : end, true);
        return true;
      }
      const close =
        typeof rule.close === "function" ? rule.close(open) : rule.close!;
      let depth = 1;
      let at = from + open[0].length;
      while (depth) {
        const end = text.indexOf(close, at);
        const inner = rule.nested ? text.indexOf(rule.nested, at) : -1;
        if (end < 0) {
          at = text.length;
          break;
        }
        if (inner >= 0 && inner < end) {
          depth += 1;
          at = inner + rule.nested!.length;
        } else {
          depth -= 1;
          at = end + close.length;
        }
      }
      this.comment(from, at, false);
      return true;
    }
    if ("heredoc" in rule) {
      this.heredocs.push(open.groups?.tag ?? open.groups?.tag2 ?? "");
      this.push("str", "", from, from + open[0].length);
      this.at = from + open[0].length;
      return true;
    }
    if (rule.value) {
      const last = this.tokens.at(-1);
      if (/[a-z]/iu.test(text[from]!)) {
        if (last && /^(?:->|sub|::|\.|\{)$/u.test(last.v)) return false;
      } else if (!this.expectsValue()) return false;
    }
    let to = from + open[0].length;
    if (!rule.close) {
      if (rule.as === "op") this.push("op", open[0], from, to);
      else if (rule.as === "id") this.push("id", open[1]!, from, to);
      else {
        this.push("str", open[0], from, to);
        this.strings.push([from + 1, to - 1]);
      }
      this.advance(to);
      return true;
    }
    const close =
      typeof rule.close === "function" ? rule.close(open) : rule.close;
    const last = this.tokens.at(-1);
    const token = this.push("str", "", from, to);
    if (rule.codeAfter && last && rule.codeAfter.test(last.v)) {
      this.at = to;
      this.hole(close);
      token.to = this.at;
      return true;
    }
    const nested =
      typeof rule.nested === "function" ? rule.nested(open) : rule.nested;
    let depth = 0;
    let piece = to;
    this.advance(to);
    while (this.at < text.length) {
      const sign = text[this.at]!;
      if (rule.hole && text.startsWith(rule.hole[0], this.at)) {
        const [start] = rule.hole;
        if (start === "{" && text[this.at + 1] === "{") {
          this.at += 2;
          continue;
        }
        this.strings.push([piece, this.at]);
        // "{$x}" opens before the sign that belongs to the name.
        this.at += start === "{$" ? 1 : start.length;
        this.hole(rule.hole[1]);
        piece = this.at;
      } else if (
        sign === rule.escape &&
        !(rule.doubled && text.startsWith(close, this.at))
      ) {
        this.advance(Math.min(this.at + 2, text.length));
      } else if (text.startsWith(close, this.at)) {
        if (rule.doubled && text.startsWith(close, this.at + close.length)) {
          this.at += 2 * close.length;
        } else if (depth) {
          depth -= 1;
          this.at += close.length;
        } else break;
      } else if (nested && sign === nested) {
        depth += 1;
        this.at += 1;
      } else if (sign === "\n") {
        if (!rule.multi) break;
        this.advance(this.at + 1);
      } else this.at += 1;
    }
    this.strings.push([piece, Math.min(this.at, text.length)]);
    to = text.startsWith(close, this.at) ? this.at + close.length : this.at;
    this.advance(Math.min(to, text.length));
    token.to = this.at;
    if (piece === from + open[0].length)
      token.v = text.slice(piece, Math.max(piece, this.at - close.length));
    return true;
  }

  /** Code inside a text, between a pair of round brackets of its own. */
  private hole(close: string): void {
    this.fresh = false;
    this.push("op", "(", this.at, this.at);
    this.run(close);
    this.fresh = false;
    this.push("op", ")", this.at, this.at);
  }

  private run(stop: string | null): void {
    const { text, language } = this;
    let depth = 0;
    while (this.at < text.length) {
      const sign = text[this.at]!;
      if (sign === "\n") {
        this.advance(this.at + 1);
        this.fresh = true;
        if (this.heredocs.length) this.bodiesOfHeredocs();
        continue;
      }
      if (sign === " " || sign === "\t" || sign === "\r" || sign === "\f") {
        this.at += 1;
        continue;
      }
      if (stop && !depth && text.startsWith(stop, this.at)) {
        this.at += stop.length;
        return;
      }
      if (language.code && !stop) {
        const close = read(language.code.close, text, this.at);
        if (close) {
          this.push("op", ";", this.at, this.at);
          this.template();
          continue;
        }
      }
      if (sign === "#" && this.fresh && language.preprocessor) {
        const directive = read(DIRECTIVE, text, this.at);
        if (directive) {
          let end = this.endOfLine(this.at);
          while (
            /\\\r?$/u.test(text.slice(Math.max(0, end - 2), end)) &&
            end < text.length
          )
            end = this.endOfLine(end + 1);
          this.push("pre", directive[1]!, this.at, end);
          this.advance(end);
          continue;
        }
      }
      if (sign === language.escape) {
        const next = text[this.at + 1] === "\r" ? 3 : 2;
        this.advance(Math.min(this.at + next, text.length));
        continue;
      }
      const rules = this.rules.get(sign);
      if (rules?.some((rule) => this.literal(rule))) continue;
      const word = read(this.word, text, this.at);
      if (word) {
        this.push("id", word[0], this.at, this.at + word[0].length);
        this.at += word[0].length;
        continue;
      }
      const number = read(NUMBER, text, this.at);
      if (number) {
        this.push("num", "", this.at, this.at + number[0].length);
        this.at += number[0].length;
        continue;
      }
      const three = text.slice(this.at, this.at + 3);
      const two = three.slice(0, 2);
      const op = LONG_SIGNS.has(three)
        ? three
        : LONG_SIGNS.has(two)
          ? two
          : sign;
      this.push("op", op, this.at, this.at + op.length);
      this.at += op.length;
      if (stop) {
        if ("([{".includes(op)) depth += 1;
        else if (")]}".includes(op)) depth = Math.max(0, depth - 1);
      }
    }
  }
}

// Without the "u": a sign made of two units must leave two spaces.
const spaces = (text: string) => text.replace(/[^\n]/g, " ");

function blank(
  text: string,
  ranges: ReadonlyArray<readonly [number, number]>,
): string {
  const pieces: string[] = [];
  let at = 0;
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (to <= at) continue;
    pieces.push(
      text.slice(at, Math.max(at, from)),
      spaces(text.slice(Math.max(at, from), to)),
    );
    at = to;
  }
  pieces.push(text.slice(at));
  return pieces.join("");
}

interface Pairs {
  /** For every opening bracket or word, the token that closes it; or -1. */
  closes: Int32Array;
  /** The innermost bracket open at each token; or -1. */
  outer: Int32Array;
}

function pair(tokens: readonly Token[], language: LanguageTable): Pairs {
  const closes = new Int32Array(tokens.length).fill(-1);
  const outer = new Int32Array(tokens.length).fill(-1);
  const brackets = language.brackets ?? "([{)]}";
  const { ends } = language;
  let open: Array<{ at: number; v: string }> = [];
  /** What was open at each #if: its other branches start from there. */
  const branches: Array<Array<{ at: number; v: string }>> = [];
  let loop = -1;
  let bracket = -1;
  const inner = () => {
    bracket = -1;
    for (let at = open.length - 1; at >= 0; at -= 1)
      if (open[at]!.v !== "word") {
        bracket = open[at]!.at;
        break;
      }
  };
  tokens.forEach((token, index) => {
    outer[index] = bracket;
    const { t, v } = token;
    if (t === "pre") {
      if (v.startsWith("if")) branches.push([...open]);
      else if (v.startsWith("el")) {
        open = [...(branches.at(-1) ?? open)];
        inner();
      } else if (v === "endif") branches.pop();
      return;
    }
    if (t === "op" && v.length === 1 && brackets.includes(v)) {
      if ("([{".includes(v)) {
        open.push({ at: index, v });
        bracket = index;
        return;
      }
      if (!")]}".includes(v)) return;
      const wanted = v === ")" ? "(" : v === "]" ? "[" : "{";
      let at = open.length - 1;
      while (at >= 0 && open[at]!.v !== wanted) {
        // A stray ")" closes nothing; a "}" closes what was left open.
        if (v !== "}" && open[at]!.v === "{") return;
        at -= 1;
      }
      if (at < 0) return;
      closes[open[at]!.at] = index;
      open.length = at;
      inner();
      outer[index] = bracket;
      return;
    }
    if (t !== "id" || !ends) return;
    const last = tokens[index - 1];
    const next = tokens[index + 1];
    if (last && /^(?:\.|::|&\.)$/u.test(last.v) && last.t === "op") return;
    if (last?.v === ":" && last.to === token.at) return;
    if (next?.v === ":" && next.at === token.to) return;
    if (ends.close.test(v)) {
      let at = open.length - 1;
      while (at >= 0 && open[at]!.v !== "word") at -= 1;
      if (at < 0) return;
      // Inside brackets "end" is the last place of a list.
      if (at < open.length - 1 && open.at(-1)!.v === "[") return;
      closes[open[at]!.at] = index;
      open.length = at;
      inner();
      return;
    }
    const leads =
      ends.lead?.test(v) &&
      (token.fresh ||
        !last ||
        (last.t === "op" && !/^[)\]}]$/u.test(last.v)) ||
        /^(?:then|else|do|begin|and|or|not|return)$/u.test(last.v)) &&
      last?.v !== "return";
    if (leads && ends.loop?.test(v)) loop = token.line;
    if (v === "do" && loop === token.line && ends.loop) {
      loop = -1;
      if (!leads) {
        // Lua opens with the "do" itself; there the loop word opens instead.
        return;
      }
    }
    if (!leads && !ends.open.test(v)) return;
    if (v === "def" && isEndless(tokens, index)) return;
    if (
      v.startsWith("@") &&
      /^[;,(]$/u.test(tokens[index + 2]?.v ?? "") &&
      v === "@protocol"
    )
      return;
    open.push({ at: index, v: "word" });
  });
  return { closes, outer };
}

/** `def total = items.sum`, without an `end`. */
function isEndless(tokens: readonly Token[], index: number): boolean {
  const { line } = tokens[index]!;
  let depth = 0;
  for (let at = index + 2; tokens[at]?.line === line; at += 1) {
    const { v, t, to } = tokens[at]!;
    if (t !== "op") {
      if (!depth && tokens[at - 1]!.v !== ".") return false;
      continue;
    }
    if (v === "(") depth += 1;
    else if (v === ")") depth -= 1;
    else if (v === "=" && !depth)
      return tokens[at + 1]?.at !== to && tokens[at + 1]?.v !== "(";
    else if (!depth && v !== ".") return false;
  }
  return false;
}

interface Reference {
  chain: string[];
  token: number;
}

interface Variable {
  type?: string | undefined;
  /** Where the value it starts with is. */
  value?: number | undefined;
}

/** The variables of a function; of two with one name, the innermost counts. */
type Locals = Map<
  string,
  Array<Variable & { at: number; from: number; to: number }>
>;

interface Parameter extends Variable {
  name?: number;
  optional: boolean;
  many: boolean;
  text: string;
}

interface Def {
  unit: Unit;
  /** What others call it by. */
  key: string;
  name: string;
  kind: SymbolKind;
  first: number;
  last: number;
  token: number;
  line: number;
  end: number;
  exported: boolean;
  signature?: string | undefined;
  doc?: string | undefined;
  space: string;
  /** Where it can be found: its own space and the headers that announce it. */
  spaces: Set<string>;
  /** The type or function it is written in. */
  parent?: Def | undefined;
  owner?: Def | undefined;
  /** Written away from its type: `func (s *Store)`, `Store::open`, `impl`. */
  ownerChain?: string[] | undefined;
  /** `M` in `function M.open()`. */
  behind?: string | undefined;
  body: boolean;
  /** It only opens a block of members for a type declared elsewhere. */
  block?: true;
  contract?: Reference | undefined;
  bases: Reference[];
  fields: Map<string, Variable & { unit: Unit; within: Def }>;
  parameters?: Parameter[] | undefined;
  open?: number;
  returns?: string | undefined;
  value?: Variable;
  receiver?: string | undefined;
  generics?: number;
  /** A method added to a type from outside: `Find(this Store store)`. */
  extends?: true;
  prototype?: true;
  id?: string;
  /** The definition this is only the announcement of. */
  real?: Def;
  locals?: Locals;
}

type Named = { space: string; name?: string } | "foreign";

interface Imported {
  rule: Import;
  path: string;
  alias?: string | undefined;
  module?: string | undefined;
  names?: string | undefined;
  head: string;
  line: number;
  space: string;
}

interface Unit {
  path: string;
  text: string;
  language: LanguageTable;
  family: string;
  tokens: Token[];
  closes: Int32Array;
  outer: Int32Array;
  /** The definition each token is inside of, as a position in `defs`; or -1. */
  within: Int32Array;
  /** Tokens that are not a use: names being declared, labels, imports. */
  quiet: Uint8Array;
  code: string;
  mask: string;
  defs: Def[];
  space: string;
  imports: Imported[];
  names: Map<string, Named>;
  /** Files and namespaces whose names can be written bare here. */
  opened: Set<string>;
  /** Files whose names whoever imports this one sees too. */
  passes: Set<string>;
  /** C++: the names of namespaces it opens. */
  namespaces: Set<string>;
  templates: Array<[number, number]>;
  component?: Def;
  locals?: Locals;
  test: boolean;
}

const isTypeKind = (kind: SymbolKind) =>
  kind === "class" || kind === "interface" || kind === "enum";
const isType = ({ kind }: Def) => isTypeKind(kind) || kind === "type";
const isCallable = ({ kind }: Def) =>
  kind === "function" || kind === "method" || kind === "contract";

const NOT_A_DECLARATION =
  /^(?:if|for|while|switch|return|else|do|case|default|goto|using|import|export|typedef|new|throw|delete|catch|try|finally|lock|foreach|yield|await|assert|friend|template|rethrow|package|library|part)$/u;
const AFTER_PARAMETERS =
  /^(?:const|override|noexcept|final|async|sync|throws|throw|where|volatile|try|requires|native|__attribute__)$/u;
const MODIFIER =
  /^(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|unsafe|virtual|override|extern|external|const|constexpr|consteval|inline|volatile|async|late|covariant|required|factory|mut|let|var|val|pub|new|explicit|friend|register|ref|out|in|params|this|typename|struct|class|enum|union|mutable|weak|unowned|lazy|def|open|fileprivate|event|transient|synchronized|memory|storage|calldata|payable|immutable|optional|repeated|get|set|crate|some|any|dyn|impl|inout|scoped|comptime|noalias)$/u;
/** Behind these a value answers as what it holds. */
const HOLDER =
  /^(?:std::)?(?:Arc|Rc|Box|shared_ptr|unique_ptr|optional|Task|ValueTask|Future|FutureOr)\s*<(.*)>$/su;
const PASSES_THROUGH = /^(?:await|clone)$/u;
const STATEMENT =
  /^(?:create|go|insert|alter|exec|execute|drop|select|set|print|grant|update|delete|comment|use|commit|begin)$/iu;

/** The name of a type, without what surrounds it; null when it is a list or a function. */
function typeChain(text: string | undefined): string[] | null {
  if (!text) return null;
  let rest = text.trim();
  for (;;) {
    const word =
      /^(?:[&*?!\s:]|\.{3}|'\w+)+|^([a-z_]\w*)\s+(?=[\w&*'\\:?])/u.exec(rest);
    if (!word || (word[1] && !MODIFIER.test(word[1]))) break;
    rest = rest.slice(word[0].length);
  }
  const held = HOLDER.exec(rest.replace(/[&*?!\s]+$/u, ""));
  if (held) return typeChain(held[1]);
  const name =
    /^\\?[\p{L}_$][\p{L}\p{N}_$]*(?:(?:::|\.|\\)[\p{L}_$][\p{L}\p{N}_$]*)*/u.exec(
      rest,
    );
  if (!name) return null;
  if (/^\s*(?:\[|<[^>]*>\s*\[|\.\.\.)/u.test(rest.slice(name[0].length)))
    return null;
  return name[0].split(/::|\.|\\/u).filter(Boolean);
}

/** The first sentence of a comment of any language. */
function documentation(comment: string | undefined): string | undefined {
  if (!comment) return undefined;
  const synopsis = /\.SYNOPSIS\s*\n([\s\S]*?)(?=\n\s*\.[A-Z]{4,}|#>|$)/u.exec(
    comment,
  );
  const text = (synopsis?.[1] ?? comment)
    .replace(
      /<see(?:also)?\s+(?:cref|langword|href)="(?:\w:)?([^"]{1,200})"\s*\/?>/gu,
      "$1",
    )
    .replace(/<(?:param|returns|typeparam|exception|example)\b[\s\S]*$/u, "")
    .replace(/<\/?[a-z]\w*(?:\s[^<>\n]{0,200})?\/?>/gu, " ")
    .split("\n")
    .map((line) =>
      line
        .replace(
          /^\s*(?:\/\/[/!<]*|\/\*[*!]*|--+\s?\|?|#+[=']?|;+|%+|\*+(?!\*)|\{-+\|?|"""|=begin|=pod|<#)\s?/u,
          "",
        )
        .replace(/\s*(?:\*+\/|-\}|=#|#>|"""|=end|=cut)\s*$/u, "")
        .replace(/^\s*[@\\]brief\s+/u, ""),
    )
    .map((line) =>
      /[\p{L}\p{N}]/u.test(line)
        ? line.replace(/^[=\-*~#\s]{3,}|[=\-*~#\s]{3,}$/gu, "")
        : "",
    )
    .join("\n")
    .replace(/^\s+/u, "")
    .split(/\n\s*(?:[@\\](?:param|return)|- (?:Parameter|Returns))/u)[0]!;
  return firstSentence(text);
}

interface Scope {
  kind: "top" | "type" | "code";
  def?: Def | undefined;
  /** Its last token. */
  to: number;
  /** The bracket it lives in; -1 for the file. */
  open: number;
  space: string;
  group?: string | undefined;
  visible?: boolean | undefined;
}

const groupsOf = (language: LanguageTable) =>
  new Set(
    [...language.definitions, ...language.imports].flatMap(({ group }) =>
      group ? [group] : [],
    ),
  );

/** Finds what a file declares: names, owners, extents, bases and fields. */
class Reader {
  private readonly tokens: Token[];
  private readonly closes: Int32Array;
  private readonly outer: Int32Array;
  private readonly language: LanguageTable;
  private readonly groups: Set<string>;
  private readonly scopes: Scope[];
  private pending: string | undefined;

  constructor(private readonly unit: Unit) {
    this.tokens = unit.tokens;
    this.closes = unit.closes;
    this.outer = unit.outer;
    this.language = unit.language;
    this.groups = groupsOf(unit.language);
    this.scopes = [
      { kind: "top", to: unit.tokens.length, open: -1, space: unit.space },
    ];
  }

  private get scope(): Scope {
    return this.scopes.at(-1)!;
  }

  read(): void {
    const { tokens, language, unit } = this;
    if (language.component) this.component();
    let forced = -1;
    let index = 0;
    while (index < tokens.length) {
      while (this.scopes.length > 1 && index > this.scope.to) this.scopes.pop();
      const token = tokens[index]!;
      if (token.t === "pre") {
        this.directive(index);
        index += 1;
        continue;
      }
      const { scope } = this;
      const last = tokens[index - 1];
      const inside = this.outer[index]!;
      const start =
        index === forced ||
        ((token.fresh ||
          !last ||
          last.t === "pre" ||
          /^[;{}]$/u.test(last.v) ||
          inside === index - 1) &&
          (inside === scope.open || inside < 0 || tokens[inside]!.v === "{"));
      if (
        start && token.t !== "op"
          ? true
          : start && "[-@+#~(".includes(token.v[0] ?? " ")
      ) {
        if (token.doc) this.pending = token.doc;
        else if (index !== forced && token.t !== "str" && last?.t !== "str")
          this.pending = undefined;
        if (language.docString && token.t === "str") {
          this.pending = token.v || unit.text.slice(token.at, token.to);
          index += 1;
          continue;
        }
        const next = this.attribute(index);
        if (next > index) {
          if (language.decoration) unit.quiet.fill(1, index, next);
          forced = next;
          index = next;
          continue;
        }
        const { sections } = language.exported;
        const visible = sections?.[token.v];
        if (
          visible !== undefined &&
          scope.kind === "type" &&
          (tokens[index + 1]?.v === ":" ||
            (language.lines && (tokens[index + 1]?.fresh ?? true)))
        ) {
          scope.visible = visible;
          index += tokens[index + 1]?.v === ":" ? 2 : 1;
          forced = index;
          continue;
        }
        const jump = this.define(index);
        if (jump > index) {
          this.pending = undefined;
          index = jump;
          continue;
        }
        if (scope.kind === "type" && scope.def) this.field(index, scope.def);
        // What a variable starts with declares nothing.
        if (language.declarator && !language.lines && scope.kind !== "code") {
          let at = index;
          while (tokens[at] && !/^(?:[=;{}(]|=>)$/u.test(tokens[at]!.v))
            at += 1;
          if (tokens[at]?.v === "=") {
            index = Math.max(this.statement(at), index) + 1;
            continue;
          }
        }
      }
      if (
        token.v === "{" &&
        token.t === "op" &&
        this.scope.kind !== "code" &&
        this.closes[index]! > 0
      )
        this.scopes.push({
          kind: "code",
          def: scope.def,
          to: this.closes[index]!,
          open: index,
          space: scope.space,
        });
      index += 1;
    }
    this.nest();
  }

  /** The file is a thing by itself, named as the file. */
  private component(): void {
    const { unit } = this;
    const name = path.posix.basename(unit.path, path.posix.extname(unit.path));
    unit.component = {
      ...this.draft(0, 0, name, "class"),
      line: 1,
      last: this.tokens.length - 1,
      end: unit.text.replace(/\n$/u, "").split("\n").length,
      body: true,
    };
    unit.defs.push(unit.component);
  }

  /** `include Comparable`, `use Loggable;`: the type takes their members. */
  private mix(index: number, def: Def): number {
    const { tokens, unit } = this;
    const last = this.statement(index);
    for (let at = index + 1; at <= last && tokens[at]!.v !== "{"; at += 1) {
      if (tokens[at]!.t !== "id") continue;
      const chain = [tokens[at]!.v];
      const token = at;
      while (
        /^(?:::|\\)$/u.test(tokens[at + 1]?.v ?? "") &&
        tokens[at + 2]?.t === "id"
      ) {
        at += 2;
        chain.push(tokens[at]!.v);
      }
      if (/^\p{Lu}/u.test(chain[0]!)) def.bases.push({ chain, token });
    }
    unit.quiet[index] = 1;
    return last + 1;
  }

  /** Which definition every token is inside of. */
  private nest(): void {
    const { defs, within } = this.unit;
    defs
      .map((def, position) => ({ def, position }))
      .filter(({ def }) => !def.prototype)
      .sort((a, b) => a.def.first - b.def.first || b.def.last - a.def.last)
      .forEach(({ def, position }) =>
        within.fill(position, def.first, def.last + 1),
      );
  }

  private directive(index: number): void {
    const { unit } = this;
    const token = this.tokens[index]!;
    const text = unit.text.slice(token.at, token.to);
    if (token.v === "include" || token.v === "import") {
      const file = /[<"]([^>"\n]{1,400})[>"]/u.exec(text)?.[1];
      if (file)
        unit.imports.push({
          rule: { at: DIRECTIVE, as: "path", opens: true, passes: /^/u },
          path: file,
          head: "",
          line: token.line,
          space: this.scope.space,
        });
    } else if (token.v === "define" && unit.family === "C") {
      const macro = /^#\s*define\s+(\w+)(\([^)\n]*\))?[ \t]*(\S?)/u.exec(text);
      if (!macro || (!macro[2] && (!macro[3] || macro[3] === "/"))) return;
      const signature = macro[2] ? `#define ${macro[1]}${macro[2]}` : undefined;
      unit.defs.push({
        ...this.draft(index, index, macro[1]!, macro[2] ? "function" : "const"),
        end: token.line + (text.match(/\n/gu)?.length ?? 0),
        exported: true,
        body: true,
        signature,
        doc: documentation(token.doc),
      });
    }
  }

  /** Steps over what decorates a definition. */
  private attribute(index: number): number {
    const { attributes } = this.language;
    const token = this.tokens[index]!;
    let at = index;
    if (attributes) {
      const found = read(attributes, this.unit.mask, token.at);
      if (found) {
        const end = token.at + found[0].length;
        while (this.tokens[at] && this.tokens[at]!.at < end - 1) at += 1;
        const bracket = /[([]$/u.test(found[0]) ? this.closes[at]! : -1;
        // The second bracket of "[[nodiscard]]" is inside the first.
        if (/[([]$/u.test(found[0])) {
          const first =
            this.closes[index]! > bracket ? this.closes[index]! : bracket;
          if (first < 0) return index;
          at = first;
        }
        while (this.tokens[at] && this.tokens[at]!.at < end) at += 1;
        if (bracket >= 0) at = Math.max(at, bracket + 1);
        return at > index ? at : index;
      }
    }
    if (
      this.unit.family === "C" &&
      token.v === "template" &&
      this.tokens[index + 1]?.v === "<"
    ) {
      const end = this.angle(index + 1);
      if (end > 0) return end + 1;
    }
    return index;
  }

  /** The end of `<…>`, or -1 when it is a comparison. */
  angle(index: number): number {
    return angle(this.tokens, this.closes, index);
  }

  /** The line goes on: what comes next still belongs to the statement. */
  private continues(index: number): boolean {
    const token = this.tokens[index]!;
    const last = this.tokens[index - 1]!;
    if (token.t === "op")
      return (
        /^(?:\{|\.|\?\.|&\.|->|=>|=|\||\|\||&&|\+|\*|:|\?|<|\|>|\?\?|>>=)$/u.test(
          token.v,
        ) && !(token.v === "*" || token.v === "{" ? last.v === "}" : false)
      );
    if (
      token.t === "id" &&
      /^(?:where|extends|with|implements|throws|do|on|derives)$/u.test(token.v)
    )
      return true;
    return last.t === "op" && !/^(?:[)\]}>;?!*]|\+\+|--)$/u.test(last.v);
  }

  /** The last token of the statement that `index` is in. */
  private statement(index: number): number {
    const { tokens, closes, language } = this;
    for (let at = index; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      if (token.t === "pre" && at > index) return at - 1;
      if (language.lines && token.fresh && at > index && !this.continues(at))
        return at - 1;
      if (token.t === "op") {
        if (token.v === ";") return at;
        if (/^[)\]}]$/u.test(token.v)) return at - 1;
      }
      if (closes[at]! > at) at = closes[at]!;
    }
    return tokens.length - 1;
  }

  private offside(first: number, from: number): number {
    const { tokens, closes } = this;
    const { column } = tokens[first]!;
    for (let at = from; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      if (token.fresh && at > first && token.column <= column) return at - 1;
      if (token.v === "}" && token.t === "op") return at - 1;
      if (closes[at]! > at) at = closes[at]!;
    }
    return tokens.length - 1;
  }

  /**
   * Where a definition ends: `head` is the end of its signature in the text,
   * `inside` the first token of its body, or -1 when it has none.
   */
  private extent(
    first: number,
    name: number,
    kind: SymbolKind,
  ): { head: number; inside: number; last: number; open: number } {
    const { tokens, closes, language } = this;
    const whole = (last: number) => ({
      head:
        tokens[last]?.v === ";" ? tokens[last]!.at : (tokens[last]?.to ?? 0),
      inside: -1,
      last,
      open: -1,
    });
    const callable =
      kind === "function" || kind === "method" || kind === "contract";
    if (language.body === "statement") return this.sqlExtent(name, callable);
    if (language.body === "indent") {
      const last = this.offside(first, name + 1);
      let head = name;
      while (
        head < last &&
        !/^(?:=|\||where)$/u.test(tokens[head + 1]!.v) &&
        tokens[head + 1]!.line <= tokens[first]!.line + 3
      )
        head += 1;
      return {
        head: tokens[head]!.to,
        inside: Math.min(name + 1, last),
        last,
        open: -1,
      };
    }
    if (language.ends) {
      let opener = -1;
      let at = first;
      for (; at < tokens.length; at += 1) {
        const token = tokens[at]!;
        if (
          at > first &&
          token.fresh &&
          token.v !== "do" &&
          this.outer[at] === this.outer[first] &&
          !(at <= name || /^[,(]$/u.test(tokens[at - 1]!.v))
        )
          break;
        if (token.t === "id" && closes[at]! > at) {
          opener = at;
          if (at >= name) {
            at += 1;
            break;
          }
        } else if (token.t === "op" && closes[at]! > at && token.v !== "{")
          at = closes[at]!;
        else if (token.t === "op" && token.v === ";" && at > name) break;
      }
      if (opener >= 0) {
        const last = closes[opener]!;
        const stop = Math.min(at, last);
        let head = stop - 1;
        while (head > name && /^(?:do|then|=)$/u.test(tokens[head]!.v))
          head -= 1;
        // Lua: the parameters come after the word that opens.
        if (
          tokens[opener]!.v === "function" &&
          opener > name &&
          tokens[opener + 1]?.v === "("
        )
          head = Math.max(opener, closes[opener + 1]!);
        return {
          head: tokens[head]!.to,
          inside: Math.max(stop, head + 1),
          last,
          open: -1,
        };
      }
      if (!language.declarator) return whole(this.statement(first));
    }
    if (kind === "const" || kind === "type") return whole(this.statement(name));
    let colon = false;
    const named = isTypeKind(kind);
    for (let at = name + 1; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      if (token.t === "pre") continue;
      if (language.offside && named && token.fresh && tokens[at - 1]!.v === ":")
        return {
          head: tokens[at - 2]!.to,
          inside: at,
          last: this.offside(first, at),
          open: this.outer[first]!,
        };
      if (language.lines && token.fresh && !this.continues(at)) {
        if (
          language.offside &&
          token.column > tokens[first]!.column &&
          !callable
        ) {
          const last = this.offside(first, at);
          return { head: tokens[at - 1]!.to, inside: at, last, open: -1 };
        }
        return whole(at - 1);
      }
      if (token.t !== "op") continue;
      if (token.v === "(" || token.v === "[") {
        if (language.brackets) continue;
        if (closes[at]! < 0) return whole(at);
        at = closes[at]!;
      } else if (token.v === "<") {
        const end = this.angle(at);
        if (end > 0) at = end;
      } else if (token.v === "{") {
        const end = closes[at]!;
        const last = tokens[at - 1]!;
        const ofType =
          (callable &&
            language.name === "Go" &&
            /^(?:interface|struct)$/u.test(last.v)) ||
          (callable &&
            last.v === ":" &&
            end > 0 &&
            tokens[end + 1]?.v === "{") ||
          (colon &&
            callable &&
            this.unit.family === "C" &&
            last.t === "id" &&
            /^[,{]$/u.test(tokens[end + 1]?.v ?? ""));
        if (ofType && end > 0) {
          at = end;
          continue;
        }
        return {
          head: tokens[at - 1]!.to,
          inside: at + 1,
          last: end > 0 ? end : tokens.length - 1,
          open: at,
        };
      } else if (token.v === ";") return whole(at);
      else if (token.v === ":") colon = true;
      else if (token.v === "}" || (token.v === ")" && !language.brackets))
        return whole(at - 1);
      else if (token.v === "=" && named) continue;
      // The values a constructor starts its fields with, before its body.
      else if (token.v === "=" && colon && language.parameters === "type name")
        continue;
      else if (token.v === "=" || token.v === "=>") {
        const next = tokens[at + 1];
        const head = tokens[at - 1]!.to;
        if (next?.v === "{" && closes[at + 1]! > 0)
          return { head, inside: at + 2, last: closes[at + 1]!, open: at + 1 };
        // `const x = (a) => …` in a script: the arrow opens the body, not "=".
        if (token.v === "=" && callable && language.component) continue;
        const last = language.offside
          ? this.offside(first, at + 1)
          : this.statement(at + 1);
        return { head, inside: at + 1, last, open: this.outer[at]! };
      }
    }
    return whole(tokens.length - 1);
  }

  private sqlExtent(
    name: number,
    callable: boolean,
  ): { head: number; inside: number; last: number; open: number } {
    const { tokens, closes } = this;
    let depth = 0;
    let head = -1;
    let last = tokens.length - 1;
    for (let at = name + 1; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      const word = token.t === "id" ? token.v.toLowerCase() : "";
      if (token.t === "op" && token.v === ";" && !depth) {
        last = at;
        break;
      }
      if (word === "go" && token.fresh && !depth) {
        last = at - 1;
        break;
      }
      if (
        !callable &&
        token.fresh &&
        STATEMENT.test(word) &&
        tokens[at - 1]!.v === ")"
      ) {
        last = at - 1;
        break;
      }
      if (
        callable &&
        head < 0 &&
        /^(?:as|is|begin|language|declare)$/u.test(word)
      )
        head = tokens[at - 1]!.to;
      if (callable) {
        const next = tokens[at + 1]?.v.toLowerCase() ?? "";
        if (
          word === "case" ||
          (word === "begin" && !/^(?:;|tran|transaction|work)$/u.test(next))
        ) {
          if (tokens[at - 1]!.v.toLowerCase() !== "end") depth += 1;
        } else if (
          word === "end" &&
          !/^(?:if|loop|while|repeat|for)$/u.test(next)
        )
          depth = Math.max(0, depth - 1);
      }
      if (token.t === "op" && closes[at]! > at) at = closes[at]!;
    }
    return {
      head: head > 0 ? head : callable ? tokens[last]!.at : tokens[name]!.to,
      inside: Math.min(name + 1, last),
      last,
      open: -1,
    };
  }

  private draft(
    first: number,
    token: number,
    key: string,
    kind: SymbolKind,
  ): Def {
    const { unit, scope } = this;
    return {
      unit,
      key: this.language.ignoreCase ? key.toLowerCase() : key,
      name: key,
      kind,
      first,
      last: first,
      token,
      line: this.tokens[first]?.line ?? 1,
      end: this.tokens[first]?.line ?? 1,
      exported: true,
      space: scope.space,
      spaces: new Set(),
      parent: scope.def,
      body: false,
      bases: [],
      fields: new Map(),
    };
  }

  private signature(first: number, head: number): string | undefined {
    const from = this.tokens[first]!.at;
    const text = this.unit.code
      .slice(from, Math.min(head, from + 2_000))
      .replace(/\s+/gu, " ")
      .replace(/\s*(?:=>|=|\bdo|\bthen|\{)\s*$/u, "")
      .trim();
    return text.length > 240 ? `${text.slice(0, 239)}…` : text || undefined;
  }

  private exported(def: Def, first: number): boolean {
    const { exported } = this.language;
    const { scope } = this;
    if (scope.kind === "code") return false;
    const head = this.unit.mask.slice(
      this.tokens[first]!.at,
      this.tokens[def.token]!.at,
    );
    const container = scope.kind === "type" ? scope.def : undefined;
    if (
      exported.contracts &&
      container &&
      (container.contract ||
        (container.kind === "interface" && container.exported))
    )
      return true;
    if (exported.list) {
      const list = read(
        exported.list,
        this.unit.mask,
        Math.max(0, this.unit.mask.search(/^module\b/mu)),
      );
      if (list) {
        const end = this.unit.mask.indexOf("where", list.index);
        return new RegExp(
          `(?<![\\w'])${def.key.replace(/[^\w']/gu, "")}(?![\\w'])`,
          "u",
        ).test(this.unit.mask.slice(list.index + list[0].length, end));
      }
    }
    return (
      (exported.yes?.test(head) ?? true) &&
      !(exported.no?.test(head) ?? false) &&
      (exported.name?.test(def.key) ?? true) &&
      (scope.kind !== "type" || scope.visible !== false)
    );
  }

  /** Reads the definition or import at `index`; gives where to go on from. */
  private define(index: number): number {
    const { language, unit, tokens, scope } = this;
    const token = tokens[index]!;
    if (
      token.t === "id" &&
      this.groups.has(token.v) &&
      !scope.group &&
      scope.kind === "top"
    ) {
      const next = tokens[index + 1];
      const close = this.closes[index + 1] ?? -1;
      if (next && /^[({]$/u.test(next.v) && close > 0) {
        this.scopes.push({
          ...scope,
          group: token.v,
          to: close,
          open: index + 1,
        });
        return index + 2;
      }
    }
    const aside = language.aside && read(language.aside, unit.mask, token.at);
    if (aside) {
      let at = index;
      for (; tokens[at] && tokens[at]!.at < token.at + aside[0].length; at += 1)
        unit.quiet[at] = 1;
      return at;
    }
    if (scope.kind === "type" && scope.def && language.mixes?.test(token.v))
      return this.mix(index, scope.def);
    for (const rule of language.imports) {
      if ((rule.group ?? "") !== (scope.group ?? "")) continue;
      const found = read(rule.at, unit.mask, token.at);
      if (!found) continue;
      return this.import(rule, found, index);
    }
    for (const rule of language.definitions) {
      if ((rule.group ?? "") !== (scope.group ?? "")) continue;
      if (
        scope.kind === "code"
          ? !rule.nested
          : rule.only && rule.only !== scope.kind
      )
        continue;
      if (rule.margin && token.column) continue;
      if (rule.kind === "contract" && scope.def?.kind !== "interface") continue;
      const found = read(rule.at, unit.mask, token.at);
      if (!found) continue;
      const jump = this.rule(rule, found, index);
      if (jump > index) return jump;
    }
    return language.declarator &&
      (scope.kind !== "code" || language.localFunctions)
      ? this.declarator(index)
      : index;
  }

  private import(rule: Import, found: RegExpExecArray, index: number): number {
    const { unit, tokens } = this;
    const [from, to] = found.indices!.groups!.path!;
    const written = this.tokenAt(index, from);
    const exact = tokens[written]!;
    const inner = exact.t === "str" && exact.at === from;
    unit.imports.push({
      rule,
      path: (inner
        ? unit.text.slice(exact.at, exact.to)
        : unit.code.slice(from, to)
      ).replace(/^["']|["']$/gu, ""),
      alias: found.groups?.alias,
      module: found.groups?.module,
      names: found.groups?.names,
      head: found[0].slice(0, 12),
      line: tokens[index]!.line,
      space: this.scope.space,
    });
    const end = found.index + found[0].length;
    let at = index;
    while (tokens[at] && tokens[at]!.at < end) {
      unit.quiet[at] = 1;
      at += 1;
    }
    return at;
  }

  /** The token that starts at or covers a place of the text. */
  private tokenAt(from: number, place: number): number {
    let at = from;
    while (at + 1 < this.tokens.length && this.tokens[at + 1]!.at <= place)
      at += 1;
    return at;
  }

  private rule(
    rule: Definition,
    found: RegExpExecArray,
    first: number,
  ): number {
    const { unit, tokens, language, scope } = this;
    if (rule.kind === "owner") return this.block(first, found);
    const range = found.indices?.groups?.name;
    if (rule.kind === "space") return this.namespace(first, found, range);
    if (!range) return first;
    const token = this.tokenAt(first, range[1] - 1);
    let key =
      language.body === "statement"
        ? tokens[token]!.v
        : unit.code.slice(...range);
    if (key === "_") return first;
    const { owner, middle } = found.groups ?? {};
    const dotted = [owner ?? rule.prefix, middle, key]
      .filter(Boolean)
      .join(".");
    if (language.dotted) key = dotted;
    const member = scope.kind === "type" ? scope.def : undefined;
    let kind = rule.kind;
    if (kind === "function" && member) kind = "method";
    const extent = this.extent(first, token, kind);
    if (rule.body && extent.inside < 0) return first;
    if (kind === "method" && member?.kind === "interface" && extent.inside < 0)
      kind = "contract";
    // The clauses of a function are one function.
    const previous = unit.defs.at(-1);
    if (
      language.clauses &&
      (rule.kind === "function" || rule.kind === "contract") &&
      previous?.key === key &&
      previous.parent === scope.def &&
      isCallable(previous)
    ) {
      previous.last = Math.max(previous.last, extent.last);
      previous.end = this.endLine(previous.last);
      unit.quiet[token] = 1;
      return this.enter(previous, extent, first);
    }
    const def = this.draft(first, token, key, kind);
    if (!language.dotted && owner) {
      if (rule.kind === "method") def.ownerChain = [owner];
      else {
        def.behind = owner;
        def.name = `${owner}.${key}`;
      }
    }
    def.receiver = found.groups?.self;
    return this.finish(def, extent, member);
  }

  private endLine(last: number): number {
    const token = this.tokens[last]!;
    const text = this.unit.text.slice(token.at, token.to);
    return token.line + (text.match(/\n/gu)?.length ?? 0);
  }

  /** Fills in a definition once its extent is known and goes into its body. */
  private finish(
    def: Def,
    extent: { head: number; inside: number; last: number; open: number },
    member: Def | undefined,
  ): number {
    const { unit, tokens, closes, language } = this;
    def.last = Math.max(def.token, extent.last);
    def.end = this.endLine(def.last);
    def.body = extent.inside >= 0;
    if (member) {
      if (member.block) def.ownerChain = member.ownerChain;
      else def.owner = member;
    }
    def.exported = this.exported(def, def.first);
    def.doc = documentation(this.pending);
    if (!def.doc && def.body) {
      const help = tokens[extent.inside]?.doc;
      if (help && /\.SYNOPSIS/u.test(help)) def.doc = documentation(help);
    }
    if (def.kind !== "const")
      def.signature = this.signature(def.first, extent.head);
    unit.quiet[def.token] = 1;
    // Its own type, named to say whose it is, is not a use of it.
    if (def.ownerChain && !member)
      for (let at = def.first; at < def.token; at += 1)
        if (
          def.ownerChain.includes(tokens[at]!.v) &&
          /^(?:::|\)|\[|<|\.)$/u.test(tokens[at + 1]!.v)
        )
          unit.quiet[at] = 1;
    if (def.kind === "const") {
      const sign =
        tokens[def.token + 1]?.v === ":" ? def.token + 2 : def.token + 1;
      let at = sign;
      while (at < def.last && tokens[at]!.v !== "=") at += 1;
      def.value = {
        ...(at > sign
          ? { type: unit.code.slice(tokens[sign]!.at, tokens[at - 1]!.to) }
          : {}),
        ...(tokens[at]?.v === "=" ? { value: at + 1 } : {}),
      };
    }
    let open = def.token + 1;
    if (tokens[open]?.v === "<") open = this.angle(open) + 1;
    if (language.name === "Go" && tokens[open]?.v === "[")
      open = closes[open]! + 1;
    if (def.key.startsWith("operator") && tokens[open]?.v !== "(")
      while (open < def.last && tokens[open]!.v !== "(") open += 1;
    if (tokens[open]?.v === "=" && !isType(def))
      while (
        open < def.last &&
        tokens[open]!.v !== "(" &&
        tokens[open]!.v !== "=>"
      )
        open += 1;
    const takes =
      def.kind !== "const" &&
      open > 0 &&
      tokens[open]?.v === "(" &&
      closes[open]! > 0 &&
      open <= def.last;
    if (takes) {
      def.open = open;
      def.parameters = readParameters(unit, open);
      for (const { name } of def.parameters)
        if (name !== undefined) unit.quiet[name] = 1;
      if (def.parameters[0] && /^this\b/u.test(def.parameters[0].text))
        def.extends = true;
      def.parameters = def.parameters.filter(
        ({ text }) => !/^&?\s*(?:'\w+\s+)?(?:mut\s+)?self\b/u.test(text),
      );
      const end = extent.head;
      const after = unit.code.slice(
        tokens[closes[open]!]!.to,
        Math.max(end, tokens[closes[open]!]!.to),
      );
      def.returns =
        language.parameters === "type name"
          ? (/^\s*->\s*(.+)$/su.exec(after)?.[1] ??
            (/^\s*:\s*([^{]+)$/su.exec(after)?.[1] && unit.family === "PHP"
              ? /^\s*:\s*([^{]+)$/su.exec(after)![1]
              : unit.code.slice(tokens[def.first]!.at, tokens[def.token]!.at)))
          : /^\s*(?:->|:)?\s*\(?\s*([^{]+)/su.exec(after)?.[1];
    } else if (isCallable(def) && language.parameters === "type name") {
      def.returns = unit.code.slice(
        tokens[def.first]!.at,
        tokens[def.token]!.at,
      );
    }
    if (isType(def)) {
      if (language.arities) def.generics = typeArguments(unit, def.token + 1);
      if (def.kind !== "type")
        this.heritage(
          def,
          def.token + 1,
          extent.inside < 0 ? def.last : extent.inside - 1,
        );
      for (const parameter of def.parameters ?? [])
        if (parameter.name !== undefined)
          this.keepField(def, parameter.name, parameter);
    } else if (member && def.key === "__construct")
      for (const parameter of def.parameters ?? [])
        if (
          parameter.name !== undefined &&
          /^(?:public|private|protected|readonly)\b/u.test(parameter.text)
        )
          this.keepField(member, parameter.name, parameter);
    unit.defs.push(def);
    if (def.kind === "enum" && extent.inside >= 0)
      this.values(extent.inside, extent.last);
    if (extent.inside < 0) return Math.max(def.last, def.token) + 1;
    return this.enter(def, extent, def.first);
  }

  private keepField(def: Def, name: number, variable: Variable): void {
    this.unit.quiet[name] = 1;
    def.fields.set(this.tokens[name]!.v.replace(/^\$/u, ""), {
      type: variable.type,
      value: variable.value,
      unit: this.unit,
      within: def,
    });
  }

  private enter(
    def: Def,
    extent: { inside: number; last: number; open: number },
    first: number,
  ): number {
    if (extent.inside < 0) return Math.max(extent.last, first) + 1;
    const type =
      isType(def) && def.kind !== "type" && this.language.body !== "statement";
    this.scopes.push({
      kind: type ? "type" : "code",
      def,
      to: extent.last,
      open: extent.open,
      space: this.scope.space,
      visible:
        type && this.language.exported.members === false
          ? !/^class\b/u.test(
              this.unit.mask.slice(
                this.tokens[def.first]!.at,
                this.tokens[def.first]!.at + 6,
              ),
            )
          : undefined,
    });
    return Math.max(extent.inside, first + 1);
  }

  /** The values of an enumeration are names, not uses. */
  private values(from: number, to: number): void {
    const { tokens, closes, unit } = this;
    for (let at = from; at < to; at += 1) {
      const { v, t, fresh } = tokens[at]!;
      if (v === ";" && t === "op") return;
      if (closes[at]! > at) at = closes[at]!;
      else if (
        t === "id" &&
        (fresh || /^(?:[{,]|case)$/u.test(tokens[at - 1]!.v)) &&
        v !== "case"
      )
        unit.quiet[at] = 1;
    }
  }

  private namespace(
    first: number,
    found: RegExpExecArray,
    range: [number, number] | undefined,
  ): number {
    const { tokens, closes, language, unit, scope } = this;
    const name = range ? unit.code.slice(...range) : "";
    const end = found.index + found[0].length;
    let at = first;
    while (tokens[at] && tokens[at]!.at < end) {
      unit.quiet[at] = 1;
      at += 1;
    }
    const separator = language.separator ?? ".";
    const joined = (base: string) =>
      !name || unit.family === "C"
        ? base
        : base && !base.endsWith("|")
          ? `${base}${separator}${name}`
          : `${base}${name}`;
    if (name && unit.family === "C")
      name.split("::").forEach((part) => unit.namespaces.add(part));
    if (tokens[at]?.v === "{" && closes[at]! > 0) {
      this.scopes.push({
        ...scope,
        kind: "top",
        space: joined(scope.space),
        to: closes[at]!,
        open: at,
      });
      return at + 1;
    }
    if (language.ends && closes[first]! > 0) {
      this.scopes.push({ ...scope, kind: "top", to: closes[first]! });
      return at;
    }
    // Without a block it holds for the rest of the file; Scala stacks them.
    scope.space = language.offside ? joined(scope.space) : name;
    if (scope.open < 0) unit.space = scope.space;
    return at;
  }

  /** `impl Trait for Type`, `extension Type: Protocol`, `@implementation Type`. */
  private block(first: number, found: RegExpExecArray): number {
    const { tokens, closes, language, unit, scope } = this;
    let at = this.tokenAt(first, found.index + found[0].length - 1) + 1;
    if (tokens[at]?.v === "<") at = this.angle(at) + 1;
    if (at <= first) return first;
    let chain: string[] = [];
    let token = at;
    let contract: Reference | undefined;
    const def = this.draft(first, first, "", "class");
    const closing = language.ends ? closes[first]! : -1;
    let inside = closing > 0 ? at : -1;
    let last = closing;
    const { join } = language;
    for (; at < tokens.length; at += 1) {
      const { v, t, fresh } = tokens[at]!;
      if (closing > 0 && fresh) break;
      if (v === "{" && t === "op") {
        inside = at + 1;
        last = closes[at]!;
        break;
      }
      if (v === ";" || v === "where") {
        if (v === "where") {
          while (tokens[at] && tokens[at]!.v !== "{") at += 1;
          at -= 1;
          continue;
        }
        return first;
      }
      if (v === "for" || v === "on") {
        if (v === "for") contract = { chain, token };
        chain = [];
      } else if (language.heritage?.test(v) && chain.length) {
        const until = closing > 0 ? at + 40 : tokens.length;
        this.heritage(def, at, until);
        while (
          tokens[at + 1] &&
          tokens[at + 1]!.v !== "{" &&
          !(closing > 0 && tokens[at + 1]!.fresh)
        )
          at += 1;
      } else if (v === "<") {
        const end = this.angle(at);
        if (end > 0) at = end;
      } else if (v === "(" || v === "[") {
        chain = [];
        if (closes[at]! < 0) return first;
        at = closes[at]!;
      } else if (t === "id") {
        const linked =
          at > 0 && (join ?? JOIN).test(tokens[at - 1]!.v) && chain.length;
        chain = linked ? [...chain, v] : [v];
        token = at;
      }
    }
    if (inside < 0 || last < 0) return first;
    const owner = found.groups?.owner;
    if (owner) chain = [owner];
    def.block = true;
    def.key = chain.at(-1) ?? "";
    def.name = def.key;
    def.ownerChain = chain;
    def.token = token;
    def.contract = contract;
    def.last = last;
    def.end = tokens[last]!.line;
    unit.defs.push(def);
    this.scopes.push({
      kind: "type",
      def,
      to: last,
      open: tokens[inside - 1]?.v === "{" ? inside - 1 : -1,
      space: scope.space,
    });
    return inside;
  }

  private heritage(def: Def, from: number, to: number): void {
    const { tokens, closes, language } = this;
    if (!language.heritage) return;
    let on = false;
    for (let at = from; at <= to && at < tokens.length; at += 1) {
      const { v, t } = tokens[at]!;
      if (language.heritage.test(v)) {
        on = true;
        continue;
      }
      if (t === "op") {
        if (v === "{" || v === ";" || v === "=") return;
        if (v === "(" || v === "[") {
          if (closes[at]! < 0) return;
          at = closes[at]!;
        } else if (v === "<") {
          const end = this.angle(at);
          if (end > 0) at = end;
        }
        continue;
      }
      if (/^(?:where|when|requires|permits)$/u.test(v)) return;
      if (!on || t !== "id" || MODIFIER.test(v)) continue;
      const chain = [v];
      const token = at;
      while (
        (language.join ?? JOIN).test(tokens[at + 1]?.v ?? "") &&
        tokens[at + 2]?.t === "id"
      ) {
        chain.push(tokens[at + 2]!.v);
        at += 2;
      }
      def.bases.push({ chain, token });
    }
  }

  /** `Type name(…) {`: the languages without a word for functions. */
  private declarator(first: number): number {
    const { tokens, closes, unit, language, scope } = this;
    if (NOT_A_DECLARATION.test(tokens[first]!.v)) return first;
    const local = scope.kind === "code";
    if (
      local &&
      (tokens[first]!.t !== "id" ||
        /^(?:final|var|const|late|else|on|when|checked|unchecked|unsafe|fixed)$/u.test(
          tokens[first]!.v,
        ))
    )
      return first;
    const member = scope.kind === "type" ? scope.def : undefined;
    let words = 0;
    let name = -1;
    let key = "";
    for (let at = first; at < Math.min(tokens.length, first + 300); at += 1) {
      const token = tokens[at]!;
      if (language.lines && token.fresh && at > first) return first;
      if (token.t === "id") {
        if (token.v === "operator") {
          let end = at + 1;
          if (tokens[end]?.v === "(" && closes[end] === end + 1) end += 2;
          else
            while (tokens[end] && tokens[end]!.v !== "(" && end < at + 8)
              end += 1;
          if (tokens[end]?.v !== "(") return first;
          name = at;
          key = `operator${unit.code.slice(token.to, tokens[end - 1]!.to).trim()}`;
          words += 1;
          at = end - 1;
          continue;
        }
        name = at;
        key = token.v;
        words += 1;
        continue;
      }
      if (token.t !== "op") return first;
      if (/^(?:::|\.|\*|\*\*|&|&&|\?|~|\^)$/u.test(token.v)) continue;
      if (token.v === "<") {
        const end = this.angle(at);
        if (end < 0) return first;
        at = end;
        continue;
      }
      if (token.v === "[") {
        if (closes[at]! < 0) return first;
        at = closes[at]!;
        continue;
      }
      const getter =
        name > first &&
        tokens[name - 1]!.v === "get" &&
        language.name === "Dart" &&
        /^(?:\{|=>|;)$/u.test(token.v);
      if (token.v !== "(" && !getter) return first;
      const before = tokens[at - 1]!;
      const named =
        name >= 0 &&
        (before.t === "id" || before.v === ">" || key.startsWith("operator"));
      if (!getter && !named) {
        if (closes[at]! < 0) return first;
        at = closes[at]!;
        words += 1;
        continue;
      }
      if (NOT_A_DECLARATION.test(key) && !key.startsWith("operator"))
        return first;
      const chain: string[] = [];
      let back = name - 1;
      let destroys = false;
      if (tokens[back]?.v === "~") {
        destroys = true;
        back -= 1;
      }
      while (back > first && /^(?:::|\.)$/u.test(tokens[back]!.v)) {
        back -= 1;
        if (tokens[back]!.v === ">")
          while (back > first && tokens[back]!.v !== "<") back -= 1;
        if (tokens[back]!.v === "<") back -= 1;
        if (tokens[back]?.t !== "id") break;
        chain.unshift(tokens[back]!.v);
        back -= 1;
      }
      const container = member?.block ? member.ownerChain?.at(-1) : member?.key;
      const builds =
        key === container ||
        (chain.length > 0 && (key === chain.at(-1) || chain[0] === container));
      const close = getter ? at - 1 : closes[at]!;
      if (close < 0) return first;
      const after = tokens[close + 1];
      const typed = back >= first && words - chain.length >= 2;
      if (
        !typed &&
        !builds &&
        !destroys &&
        !getter &&
        !key.startsWith("operator")
      ) {
        // A macro that wraps the type: go on and look for the name after it.
        if (after && (after.t === "id" || after.v === "*") && !after.fresh) {
          at = close;
          continue;
        }
        return first;
      }
      const fine =
        getter ||
        !after ||
        (after.t === "op"
          ? /^(?:\{|;|=>|:|=|->|&|&&|\[)$/u.test(after.v)
          : AFTER_PARAMETERS.test(after.v)) ||
        after.t === "pre";
      if (!fine) {
        if (after.t === "id" && !after.fresh && words >= 1) {
          at = close;
          continue;
        }
        return first;
      }
      if (language.lines && after?.v !== "{") return first;
      const def = this.draft(
        first,
        name,
        destroys ? `~${key}` : key,
        member ? "method" : "function",
      );
      const extent = this.extent(first, close, "function");
      // Inside a function only a body tells it from a call.
      if (local && extent.inside < 0) return first;
      if (unit.family === "C") {
        if (
          extent.inside >= 0 &&
          /^=\s*(?:0|default|delete)/u.test(
            unit.code.slice(tokens[close + 1]?.at ?? 0).slice(0, 20),
          )
        )
          extent.inside = -1;
        if (chain.length && !member) {
          def.ownerChain = chain;
          def.kind = "method";
        }
        if (extent.inside < 0) {
          const pure = /=\s*0\s*;?$/u.test(
            unit.code.slice(tokens[close]!.to, tokens[extent.last]!.to),
          );
          if (pure) def.kind = "contract";
          else if (!member) def.prototype = true;
        }
      } else if (member && extent.inside < 0 && !builds) def.kind = "contract";
      return this.finish(def, extent, member);
    }
    return first;
  }

  /** What a type holds, by name, to know what `this.store.open()` opens. */
  private field(first: number, def: Def): void {
    const { tokens, closes, unit, language } = this;
    if (tokens[first]!.t !== "id") return;
    const end = this.statement(first);
    const style = language.parameters;
    if (style === "name type") {
      if (def.kind !== "class") {
        if (def.kind === "interface") this.embedded(first, end, def);
        return;
      }
      const names = [first];
      let at = first + 1;
      while (tokens[at]?.v === "," && tokens[at + 1]?.t === "id") {
        names.push(at + 1);
        at += 2;
      }
      if (at > end || tokens[at]!.v === "." || tokens[at]!.t === "str")
        return this.embedded(first, end, def);
      const type = unit.code.slice(
        tokens[at]!.at,
        tokens[tokens[end]!.t === "str" ? end - 1 : end]!.to,
      );
      for (const name of names) this.keepField(def, name, { type });
      return;
    }
    if (style === "name:type") {
      for (let at = first; at <= end; at += 1) {
        const token = tokens[at]!;
        if (token.t === "op" && closes[at]! > at) at = closes[at]!;
        if (token.t !== "id" || MODIFIER.test(token.v)) continue;
        const next = tokens[at + 1];
        if (next?.v === ":") {
          let to = at + 2;
          for (; to <= end && !/^[,;={]$/u.test(tokens[to]!.v); to += 1) {
            if (tokens[to]!.v === "<") to = Math.max(to, this.angle(to));
            else if (closes[to]! > to) to = closes[to]!;
          }
          if (to <= at + 2) return;
          this.keepField(def, at, {
            type: unit.code.slice(
              tokens[at + 2]!.at,
              tokens[Math.min(to, tokens.length) - 1]!.to,
            ),
          });
          at = to;
          if (tokens[at]?.v !== ",") return;
        } else {
          if (next?.v === "=") this.keepField(def, at, { value: at + 2 });
          return;
        }
      }
      return;
    }
    if (style !== "type name") return;
    let name = -1;
    for (let at = first; at <= end; at += 1) {
      const token = tokens[at]!;
      if (token.t === "id") name = at;
      else if (token.v === "<") {
        const close = this.angle(at);
        if (close < 0) return;
        at = close;
      } else if (token.v === "[" && closes[at]! > at) at = closes[at]!;
      else if (/^(?:[=;,{:]|=>)$/u.test(token.v)) {
        if (name <= first) return;
        this.keepField(def, name, {
          type: unit.code.slice(tokens[first]!.at, tokens[name]!.at),
          ...(token.v === "=" ? { value: at + 1 } : {}),
        });
        return;
      } else if (!/^(?:\.|::|\*|\*\*|&|\?|\||\\)$/u.test(token.v)) return;
    }
  }

  /** A type named alone in another gives it its members. */
  private embedded(first: number, end: number, def: Def): void {
    const { tokens } = this;
    if (tokens.slice(first, end + 1).some(({ v }) => v === "|" || v === "~"))
      return;
    const chain = [tokens[first]!.v];
    let at = first;
    while (tokens[at + 1]?.v === "." && tokens[at + 2]?.t === "id") {
      chain.push(tokens[at + 2]!.v);
      at += 2;
    }
    def.bases.push({ chain, token: first });
    def.fields.set(chain.at(-1)!, {
      type: chain.join("."),
      unit: this.unit,
      within: def,
    });
  }
}

const JOIN = /^(?:\.|\?\.|->|::|\?->|\\)$/u;

function angle(
  tokens: readonly Token[],
  closes: Int32Array,
  index: number,
): number {
  let depth = 0;
  for (let at = index; at < Math.min(tokens.length, index + 250); at += 1) {
    const { t, v } = tokens[at]!;
    if (t !== "op") continue;
    if (v === "<") depth += 1;
    else if (v === ">") {
      depth -= 1;
      if (!depth) return at;
    } else if (v === "(" || v === "[") {
      if (closes[at]! < 0) return -1;
      at = closes[at]!;
    } else if (/^(?:[;{})\]]|\|\||==|!=|<=|>=|<-|\+=|\|>)$/u.test(v)) return -1;
  }
  return -1;
}

/** The parameters between a pair of brackets, as each language orders them. */
function readParameters(unit: Unit, open: number): Parameter[] {
  const { tokens, closes, code, language } = unit;
  const style = language.parameters;
  const close = closes[open]!;
  const found: Parameter[] = [];
  const piece = (from: number, to: number): void => {
    if (from > to) return;
    const first = tokens[from]!;
    // Dart: a group of optional ones, by name or by place.
    if (
      /^[{[]$/u.test(first.v) &&
      closes[from] === to &&
      style === "type name"
    ) {
      const before = found.length;
      split(from, to);
      for (const parameter of found.slice(before)) parameter.optional = true;
      return;
    }
    let start = from;
    while (/^(?:\[|#|@.*)$/u.test(tokens[start]!.v) && start < to) {
      const jump = tokens[start]!.v === "[" ? closes[start]! + 1 : start + 1;
      if (jump > to || jump <= start) break;
      start = jump;
    }
    let equal = start;
    while (equal <= to && !/^(?:=|\\)$/u.test(tokens[equal]!.v)) {
      if (tokens[equal]!.v === "<")
        equal = Math.max(equal, angle(tokens, closes, equal));
      else if (closes[equal]! > equal) equal = closes[equal]!;
      equal += 1;
    }
    const end = Math.min(equal, to + 1) - 1;
    const text = code.slice(
      tokens[start]!.at,
      tokens[Math.max(start, end)]!.to,
    );
    const parameter: Parameter = {
      optional: equal <= to,
      many: /\.\.\.|^params\b|^\*{1,2}\w/u.test(text),
      text,
    };
    found.push(parameter);
    if (style === "name:type" || style === "name") {
      let colon = start;
      while (colon <= end && tokens[colon]!.v !== ":") colon += 1;
      let name = colon - 1;
      while (name > start && tokens[name]!.t !== "id") name -= 1;
      if (tokens[name]?.t === "id") parameter.name = name;
      if (colon < end)
        parameter.type = code.slice(tokens[colon + 1]!.at, tokens[end]!.to);
      if (style === "name" && colon <= end) parameter.optional = true;
      return;
    }
    if (style === "type name") {
      let name = end;
      while (
        name > start &&
        (tokens[name]!.t !== "id" || tokens[name - 1]!.v === "[")
      )
        name -= 1;
      if (tokens[name]!.t !== "id") return;
      if (name === start) {
        if (unit.family !== "C" && unit.language.name !== "C#")
          parameter.name = name;
        else parameter.type = text;
        return;
      }
      if (JOIN.test(tokens[name - 1]!.v)) {
        if (!/^(?:this|super)$/u.test(tokens[name - 2]?.v ?? ""))
          parameter.type = text;
        else unit.quiet[name] = 1;
        return;
      }
      parameter.name = name;
      parameter.type = code.slice(tokens[start]!.at, tokens[name]!.at);
      return;
    }
    if (
      first.t === "id" &&
      start < end &&
      tokens[start + 1]!.v !== "." &&
      tokens[start + 1]!.v !== "["
    ) {
      parameter.name = start;
      parameter.type = code.slice(tokens[start + 1]!.at, tokens[end]!.to);
    } else if (
      first.t === "id" &&
      start < end &&
      tokens[start + 1]!.v === "["
    ) {
      parameter.name = start;
      parameter.type = "[]";
    }
  };
  const split = (from: number, to: number): void => {
    let start = from + 1;
    for (let at = start; at < to; at += 1) {
      const { v } = tokens[at]!;
      if (v === "<") at = Math.max(at, angle(tokens, closes, at));
      else if (closes[at]! > at) at = closes[at]!;
      else if (v === ",") {
        piece(start, at - 1);
        start = at + 1;
      }
    }
    piece(start, to - 1);
  };
  split(open, close);
  if (style === "name type" && found.some(({ name }) => name !== undefined)) {
    // Go: in `a, b int` the type of the last is the type of all.
    let type: string | undefined;
    let at = close;
    for (const parameter of [...found].reverse()) {
      if (parameter.name !== undefined) type = parameter.type;
      else {
        while (
          at > open &&
          !(tokens[at]!.t === "id" && tokens[at]!.v === parameter.text)
        )
          at -= 1;
        if (at > open) parameter.name = at;
        parameter.type = type;
      }
    }
  }
  if (found.length === 1 && found[0]!.text === "void") return [];
  return found;
}

type State =
  | { is: "type"; def: Def; above?: true }
  | { is: "space"; key: string }
  /** A namespace whose names are looked for as if they were bare. */
  | { is: "loose" }
  | { is: "foreign" }
  | { is: "unknown" };

const FOREIGN: State = { is: "foreign" };
const UNKNOWN: State = { is: "unknown" };

/** Ties every use to its definition, or leaves it out when there is a doubt. */
class Linker {
  private readonly units = new Map<string, Unit>();
  private readonly byKey = new Map<string, Def[]>();
  private readonly bySpace = new Map<string, Map<string, Def[]>>();
  private readonly spaces = new Set<string>();
  private readonly namespaces = new Set<string>();
  private readonly members = new Map<Def, Map<string, Def[]>>();
  /** For the first part of a partial type, all of them; for another, the first. */
  private readonly parts = new Map<Def, Def[]>();
  private readonly byName = new Map<string, string[]>();
  private readonly bases = new Map<Def, Def[]>();
  private readonly doubts = new Map<string, number>();
  private readonly used = new Map<Unit, Map<string, Set<string>>>();
  private readonly evaluating = new Set<object>();
  private readonly positions = new Map<Def, number>();
  private readonly spaceImports: Array<{
    unit: Unit;
    space: string;
    line: number;
  }> = [];

  constructor(
    units: readonly Unit[],
    private readonly ledger: Ledger,
    private readonly packages: readonly Package[],
  ) {
    for (const unit of units) {
      this.units.set(unit.path, unit);
      this.put(this.byName, path.posix.basename(unit.path), unit.path);
      for (const name of unit.namespaces) this.namespaces.add(name);
      unit.defs.forEach((def, position) => this.positions.set(def, position));
    }
  }

  private put<T>(map: Map<string, T[]>, key: string, value: T): void {
    const known = map.get(key);
    if (known) known.push(value);
    else map.set(key, [value]);
  }

  private scoped(unit: Unit, key: string): string {
    return `${unit.family}\0${key}`;
  }

  private named(unit: Unit, key: string): readonly Def[] {
    return (
      this.byKey.get(
        this.scoped(unit, unit.language.ignoreCase ? key.toLowerCase() : key),
      ) ?? []
    );
  }

  private register(def: Def, space: string): void {
    const key = this.scoped(def.unit, space);
    let names = this.bySpace.get(key);
    if (!names) this.bySpace.set(key, (names = new Map()));
    this.put(names, def.key, def);
    def.spaces.add(space);
  }

  private join(unit: Unit, space: string, name: string): string {
    return space && !space.endsWith("|")
      ? `${space}${unit.language.separator ?? "."}${name}`
      : `${space}${name}`;
  }

  private hasSpace(unit: Unit, space: string): boolean {
    return this.spaces.has(this.scoped(unit, space));
  }

  link(): void {
    const all = [...this.units.values()].flatMap(({ defs }) => defs);
    for (const unit of this.units.values()) this.addSpace(unit, unit.space);
    this.joinParts(all);
    for (const def of all) {
      this.addSpace(def.unit, def.space);
      if (def.block || def.prototype || def.ownerChain) continue;
      this.put(this.byKey, this.scoped(def.unit, def.key), def);
      if (def.owner) this.member(def);
      else if (!def.parent || !isCallable(def.parent))
        this.register(def, def.space);
    }
    for (const unit of this.units.values()) this.imports(unit);
    for (const unit of this.units.values()) this.sight(unit);
    for (const def of all)
      if (def.block)
        def.owner = this.type(def.unit, def.ownerChain!, def.parent);
      else if (def.ownerChain && !def.parent?.block) this.adopt(def);
    for (const def of all) {
      if (!def.parent?.block || !def.ownerChain) continue;
      def.owner = def.parent.owner;
      if (def.owner) this.member(def);
      else if (def.ownerChain.length)
        def.name = `${def.ownerChain.join(".")}.${def.key}`;
      this.put(this.byKey, this.scoped(def.unit, def.key), def);
    }
    this.announced(all);
    this.declare(all);
    this.inherit(all);
    for (const unit of this.units.values()) this.uses(unit);
    for (const { unit, space, line } of this.spaceImports)
      for (const file of this.used.get(unit)?.get(space) ?? [])
        this.ledger.edge(unit.path, file, "imports", line);
    for (const [language, count] of [...this.doubts].sort())
      this.ledger.gaps.push(
        `${language}: ${count} uses had several candidates, or a name too common to be sure, and were left out.`,
      );
  }

  private addSpace(unit: Unit, space: string): void {
    const separator = unit.language.separator ?? ".";
    const nests =
      unit.language.space === "declared" || unit.language.space === "crate";
    for (let name = space; !this.hasSpace(unit, name);) {
      this.spaces.add(this.scoped(unit, name));
      const cut = nests ? name.lastIndexOf(separator) : -1;
      if (cut < 0) return;
      name = name.slice(0, cut);
    }
  }

  /** The parts of a partial class, or a class and its companion, are one. */
  private joinParts(all: readonly Def[]): void {
    const first = new Map<string, Def>();
    for (const def of all) {
      if (!isType(def) || def.kind === "type" || def.block) continue;
      const companion = def.unit.language.offside;
      if (!companion && !/\bpartial\s/u.test(def.signature ?? "")) continue;
      const key = this.scoped(
        def.unit,
        [
          companion ? def.unit.path : "",
          def.space,
          def.generics ?? 0,
          def.owner?.name ?? "",
          def.key,
        ].join("\0"),
      );
      const known = first.get(key);
      if (!known) first.set(key, def);
      else {
        this.parts.set(known, [...(this.parts.get(known) ?? [known]), def]);
        this.parts.set(def, [known]);
      }
    }
  }

  private whole(def: Def): Def {
    const parts = this.parts.get(def);
    return parts?.length === 1 ? parts[0]! : def;
  }

  private partsOf(def: Def): readonly Def[] {
    const whole = this.whole(def);
    return this.parts.get(whole) ?? [whole];
  }

  private member(def: Def): void {
    const owner = this.whole(def.owner!);
    let names = this.members.get(owner);
    if (!names) this.members.set(owner, (names = new Map()));
    this.put(names, def.key, def);
  }

  private membersOf(def: Def, key: string): readonly Def[] {
    return this.members.get(this.whole(def))?.get(key) ?? [];
  }

  /** Gives a member written away from its type to that type. */
  private adopt(def: Def): void {
    const chain = def.ownerChain!;
    def.owner = this.type(def.unit, chain, def.parent);
    if (def.owner) this.member(def);
    else if (def.unit.family === "C" && this.namespaces.has(chain.at(-1)!)) {
      def.kind = "function";
      this.register(def, def.space);
    } else def.name = `${chain.join(".")}.${def.key}`;
    this.put(this.byKey, this.scoped(def.unit, def.key), def);
  }

  /** In C a header announces what a source defines: they are one thing. */
  private announced(all: readonly Def[]): void {
    const taken = new Set<Def>();
    for (const def of all) {
      if (def.unit.family !== "C" || def.body || def.block || !isCallable(def))
        continue;
      const candidates = (
        def.prototype
          ? this.named(def.unit, def.key)
          : def.owner
            ? this.membersOf(def.owner, def.key)
            : []
      ).filter(
        (one) =>
          one !== def &&
          one.body &&
          one.parent !== def.parent &&
          !taken.has(one) &&
          (!def.prototype ||
            (one.kind === "function" &&
              (one.exported || one.unit === def.unit))),
      );
      const alike = candidates.filter(
        (one) => one.parameters?.length === def.parameters?.length,
      );
      const real =
        def.prototype && candidates.length > 1
          ? undefined
          : (alike[0] ?? (candidates.length === 1 ? candidates[0] : undefined));
      if (!real) continue;
      real.doc ??= def.doc;
      if (def.prototype) {
        this.register(real, def.space);
        continue;
      }
      taken.add(real);
      def.real = real;
      real.exported = def.exported;
      const without = (list: readonly Def[] | undefined) =>
        (list ?? []).filter((one) => one !== def);
      this.members
        .get(this.whole(def.owner!))!
        .set(def.key, without(this.membersOf(def.owner!, def.key)));
      const key = this.scoped(def.unit, def.key);
      this.byKey.set(key, without(this.byKey.get(key)));
    }
  }

  private declare(all: readonly Def[]): void {
    const one = (def: Def) => {
      def.id = this.ledger.declare({
        file: def.unit.path,
        owner: def.owner?.id,
        name: def.owner ? def.key : def.name,
        kind: def.kind,
        line: def.line,
        end: def.end,
        exported: def.exported,
        signature: def.signature,
        doc: def.doc,
      });
    };
    const real = all.filter((def) => !def.block && !def.prototype && !def.real);
    // The owner first: a member takes its name from it.
    for (const def of real) if (isType(def) && !def.ownerChain) one(def);
    for (const def of real) if (isType(def) && def.ownerChain) one(def);
    for (const def of real) if (!isType(def)) one(def);
  }

  private inherit(all: readonly Def[]): void {
    const contracts: Array<[Def, Def]> = [];
    for (const def of all) {
      const subject = def.block ? def.owner : def;
      const references = def.contract
        ? [def.contract, ...def.bases]
        : def.bases;
      for (const reference of references) {
        const { unit } = def;
        for (let at = 0; at < reference.chain.length; at += 1)
          unit.quiet[reference.token + 2 * at] = 1;
        const target = this.type(
          unit,
          reference.chain,
          def.parent ?? def,
          true,
          typeArguments(unit, reference.token + 2 * reference.chain.length - 1),
        );
        if (!target || target === subject) continue;
        const from = subject?.unit === unit ? subject.id! : unit.path;
        this.edge(
          unit,
          from,
          target,
          target.kind === "interface" && subject?.kind !== "interface"
            ? "implements"
            : "extends",
          unit.tokens[reference.token]!.line,
        );
        if (reference === def.contract) contracts.push([def, target]);
        if (!subject) continue;
        const whole = this.whole(subject);
        this.bases.set(whole, [...(this.bases.get(whole) ?? []), target]);
      }
    }
    for (const [block, target] of contracts)
      for (const def of block.unit.defs)
        if (def.parent === block) this.fulfil(def, [target]);
    const separate = new Set(contracts.map(([block]) => block.owner));
    for (const def of all) {
      if (!def.owner || !def.id || !isCallable(def) || def.parent?.contract)
        continue;
      const { language } = def.unit;
      // Go: a type that holds another does not fulfil it. Rust says it per block.
      if (
        language.parameters === "name type" ||
        (separate.has(def.owner) && language.space === "crate")
      )
        continue;
      if (this.builds(def)) continue;
      this.fulfil(def, this.ancestors(def.owner));
    }
  }

  private ancestors(def: Def): Def[] {
    const seen = new Set([this.whole(def)]);
    for (const one of seen)
      for (const base of this.bases.get(one) ?? []) seen.add(this.whole(base));
    seen.delete(this.whole(def));
    return [...seen];
  }

  private fulfil(def: Def, bases: readonly Def[]): void {
    for (const base of bases) {
      const same = this.membersOf(base, def.key).filter(isCallable);
      const alike =
        same.length > 1
          ? same.filter(
              ({ parameters }) => parameters?.length === def.parameters?.length,
            )
          : same;
      if (alike.length === 1 && alike[0]!.id)
        this.edge(def.unit, def.id!, alike[0]!, "implements", def.line);
    }
  }

  private builds(def: Def): boolean {
    return (
      def.key === def.owner?.key ||
      /^(?:init|initialize|constructor|__construct|new)$/u.test(def.key)
    );
  }

  private edge(
    unit: Unit,
    from: string,
    target: Def,
    kind: EdgeKind,
    line: number,
  ): void {
    const { id } = target;
    if (!id) return;
    this.ledger.edge(from, id, kind, line);
    if (target.unit === unit) return;
    let spaces = this.used.get(unit);
    if (!spaces) this.used.set(unit, (spaces = new Map()));
    const files = spaces.get(target.space);
    if (files) files.add(target.unit.path);
    else spaces.set(target.space, new Set([target.unit.path]));
  }

  private doubt(unit: Unit): void {
    if (this.counting)
      this.doubts.set(
        unit.language.name,
        (this.doubts.get(unit.language.name) ?? 0) + 1,
      );
  }
  /** Only while uses are being tied, not while types are being worked out. */
  private counting = false;

  // ---- imports ----

  private file(
    unit: Unit,
    name: string,
    rule: Import,
    anywhere: boolean,
  ): string | undefined {
    const folder = path.posix.dirname(unit.path);
    const stem = path.posix.basename(unit.path, path.posix.extname(unit.path));
    const names = (rule.files ?? ["{}"]).flatMap((form) => {
      const written = form.replace("{}", name).replace("~", stem);
      return [
        written,
        ...unit.language.extensions.map(
          (extension) => `${written}${extension}`,
        ),
      ];
    });
    if (rule.as === "path")
      for (const one of names) {
        const place = path.posix.join(folder, one);
        if (this.units.get(place)?.family === unit.family) return place;
      }
    if (!anywhere) return undefined;
    const found = new Set<string>();
    for (const one of names) {
      const tail = path.posix.normalize(one).replace(/^(?:\.\.?\/)+/u, "");
      for (const place of this.byName.get(path.posix.basename(tail)) ?? [])
        if (
          this.units.get(place)!.family === unit.family &&
          (place === tail || place.endsWith(`/${tail}`))
        )
          found.add(place);
    }
    return found.size === 1 ? [...found][0] : undefined;
  }

  private library(unit: Unit, name: string): void {
    if (/^[@\w][\w.@/:\\-]*$/u.test(name)) this.ledger.library(unit.path, name);
  }

  private imports(unit: Unit): void {
    for (const given of unit.imports) {
      if (given.rule.as === "path") this.importPath(unit, given);
      else if (given.rule.as === "module") this.importModule(unit, given);
      else if (given.rule.as === "folder") this.importFolder(unit, given);
      else this.importNames(unit, given);
    }
  }

  private see(unit: Unit, given: Imported, file: string): void {
    this.ledger.edge(unit.path, file, "imports", given.line);
    if (given.rule.opens) unit.opened.add(file);
    if (given.rule.passes?.test(given.head)) unit.passes.add(file);
  }

  private importPath(unit: Unit, given: Imported): void {
    let name = given.path;
    let anywhere =
      unit.family === "C" ||
      unit.language.name === "Protobuf" ||
      unit.family === "PHP";
    if (name.includes("$")) {
      name = name.replace(/^.*(?:\}|\)|\$\w+)["']*[\\/]?/u, "");
      anywhere = true;
    }
    if (/^[@~]\//u.test(name)) {
      name = name.slice(2);
      anywhere = true;
    }
    name = name.replaceAll("\\", "/");
    let file: string | undefined;
    const own = /^package:(\w+)\/(.+)$/u.exec(name);
    if (own) {
      const pack = this.packages.find(
        (one) => one.language === "Dart" && one.name === own[1],
      );
      const place = pack && path.posix.join(pack.folder, "lib", own[2]!);
      if (place && this.units.has(place)) file = place;
      else if (pack) return;
      else name = own[1]!;
    } else if (name) file = this.file(unit, name, given.rule, anywhere);
    const listed = (given.names ?? "")
      .split(",")
      .map((one) =>
        /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/u.exec(one),
      )
      .filter((one) => one !== null);
    if (file && file !== unit.path) {
      this.see(unit, given, file);
      const target = this.units.get(file)!;
      if (given.module) unit.names.set(given.module, { space: file });
      if (given.alias)
        unit.names.set(given.alias, {
          space: file,
          name: target.component?.key ?? given.alias,
        });
      for (const one of listed)
        unit.names.set(one[2] ?? one[1]!, { space: file, name: one[1]! });
      return;
    }
    for (const one of [
      given.module,
      given.alias,
      ...listed.map((item) => item[2] ?? item[1]),
    ])
      if (one) unit.names.set(one, "foreign");
    if (
      !name ||
      /^[./]/u.test(name) ||
      (unit.language.bareCalls && /\.\w+$/u.test(name))
    )
      return;
    if (unit.family === "PHP") return;
    this.library(
      unit,
      name
        .split("/")
        .slice(0, name.startsWith("@") ? 2 : 1)
        .join("/"),
    );
  }

  private importModule(unit: Unit, given: Imported): void {
    const { language } = unit;
    const name = given.path;
    const file = given.rule.files
      ? this.file(
          unit,
          name.replaceAll(language.separator ?? ".", "/"),
          given.rule,
          true,
        )
      : undefined;
    if (file && file !== unit.path) {
      const space =
        language.space === "declared" ? this.units.get(file)!.space : file;
      this.see(unit, given, file);
      if (given.rule.opens) unit.opened.add(space);
      if (given.module) unit.names.set(given.module, { space });
      return;
    }
    if (given.module) unit.names.set(given.module, "foreign");
    const head = name.split(/[./]|::/u)[0]!;
    if (
      !head ||
      (language.space === "repository" &&
        [...this.units.keys()].some(
          (one) => one.includes(`/${head}/`) && one.startsWith("Sources/"),
        ))
    )
      return;
    this.library(unit, language.space === "declared" ? name : head);
  }

  private importFolder(unit: Unit, given: Imported): void {
    const own = this.packages.find(
      (one) =>
        one.language === unit.language.name &&
        (given.path === one.name || given.path.startsWith(`${one.name}/`)),
    );
    const folder =
      own &&
      path.posix.join(own.folder, given.path.slice(own.name.length + 1) || ".");
    const segments = given.path.split("/");
    const last = /^v\d+$/u.test(segments.at(-1)!)
      ? segments.at(-2)!
      : segments.at(-1)!;
    if (folder !== undefined && this.hasSpace(unit, folder)) {
      const inside = this.bySpace.get(this.scoped(unit, folder));
      const sample = inside && [...inside.values()][0]?.[0]?.unit;
      const said =
        sample &&
        /^package\s+(\w+)/mu.exec(sample.mask)?.[1]?.replace(/_test$/u, "");
      if (given.alias === ".") unit.opened.add(folder);
      else unit.names.set(given.alias ?? said ?? last, { space: folder });
      this.spaceImports.push({ unit, space: folder, line: given.line });
      return;
    }
    unit.names.set(
      given.alias ?? last.replace(/^go-|\.v\d+$|-go$/gu, ""),
      "foreign",
    );
    if (!own)
      this.library(
        unit,
        segments[0]!.includes(".")
          ? segments.slice(0, 3).join("/")
          : given.path,
      );
  }

  private importNames(unit: Unit, given: Imported): void {
    const separator = unit.language.separator ?? ".";
    for (const { segments, alias, all } of expand(given.path, separator)) {
      if (!segments.length) continue;
      const name = given.alias ?? alias ?? segments.at(-1)!;
      if (unit.language.compound) {
        const full = segments.join(separator);
        unit.names.set(name, { space: full });
        if (/^(?:import|use)/u.test(given.head)) unit.opened.add(full);
        const target = this.named(unit, full).filter(isType);
        if (target.length === 1)
          this.ledger.edge(
            unit.path,
            target[0]!.unit.path,
            "imports",
            given.line,
          );
        else if (!target.length) this.library(unit, segments[0]!);
        continue;
      }
      if (unit.language.space === "crate") {
        const place = this.crate(unit, segments, given.space);
        if (!place) {
          if (
            !this.named(unit, segments[0]!).some((def) => def.unit === unit)
          ) {
            if (!all) unit.names.set(name, "foreign");
            this.library(
              unit,
              /^(?:core|alloc)$/u.test(segments[0]!) ? "std" : segments[0]!,
            );
          }
          continue;
        }
        if (all) {
          const space = place.name
            ? this.join(unit, place.space, place.name)
            : place.space;
          unit.opened.add(space);
          this.spaceImports.push({ unit, space, line: given.line });
        } else {
          unit.names.set(name, place);
          this.importTarget(unit, place, given.line);
        }
        continue;
      }
      const full = segments.join(separator);
      if (all || (given.rule.opens && !given.alias)) {
        if (this.hasSpace(unit, full)) {
          unit.opened.add(full);
          this.spaceImports.push({ unit, space: full, line: given.line });
        } else this.library(unit, this.vendor(segments, separator));
        continue;
      }
      const space = segments.slice(0, -1).join(separator);
      const known =
        this.bySpace.get(this.scoped(unit, space))?.has(segments.at(-1)!) ||
        this.hasSpace(unit, full);
      if (known) {
        const place = { space, name: segments.at(-1)! };
        unit.names.set(name, place);
        this.importTarget(unit, place, given.line);
      } else {
        unit.names.set(name, "foreign");
        this.library(unit, this.vendor(segments, separator));
      }
    }
  }

  private vendor(segments: readonly string[], separator: string): string {
    return segments
      .slice(0, /^(?:org|com|io|net)$/u.test(segments[0]!) ? 3 : 2)
      .join(separator);
  }

  private importTarget(
    unit: Unit,
    place: { space: string; name?: string },
    line: number,
  ): void {
    const found = this.at(unit, place);
    if (found && found.unit !== unit)
      this.ledger.edge(unit.path, found.unit.path, "imports", line);
    else if (place.name)
      this.spaceImports.push({
        unit,
        space: this.join(unit, place.space, place.name),
        line,
      });
  }

  /** Where a Rust path points at, or null when it leaves the repository. */
  private crate(
    unit: Unit,
    segments: readonly string[],
    space: string,
  ): { space: string; name?: string } | null {
    const [head] = segments;
    let rest = segments.slice(1);
    let base: string;
    if (head === "crate") base = `${space.split("|")[0]!}|`;
    else if (head === "self") base = space;
    else if (head === "super") {
      base = above(space);
      while (rest[0] === "super") {
        base = above(base);
        rest = rest.slice(1);
      }
    } else if (this.hasSpace(unit, this.join(unit, space, head!))) {
      base = space;
      rest = [...segments];
    } else {
      const own = this.packages.find(
        (one) => one.language === "Rust" && one.name === head,
      );
      if (!own) return null;
      base = `${own.folder}|`;
    }
    const name = rest.at(-1);
    for (const segment of rest.slice(0, -1))
      base = this.join(unit, base, segment);
    return { space: base, ...(name ? { name } : {}) };
  }

  /** What an imported name is; also through a module that exports it again. */
  private at(
    unit: Unit,
    { space, name }: { space: string; name?: string },
  ): Def | undefined {
    if (!name) return undefined;
    const direct = this.bySpace.get(this.scoped(unit, space))?.get(name) ?? [];
    if (direct.length) return this.pick(unit, direct, undefined);
    if (
      unit.language.space !== "crate" ||
      this.hasSpace(unit, this.join(unit, space, name))
    )
      return undefined;
    const root = space.slice(0, space.indexOf("|") + 1);
    const inside = this.named(unit, name).filter(
      (def) =>
        !def.owner &&
        def.exported &&
        def.space.startsWith(root) &&
        !(def.parent && isCallable(def.parent)),
    );
    return inside.length === 1 ? inside[0] : undefined;
  }

  /** The files and namespaces whose names a file can write bare. */
  private sight(unit: Unit): void {
    const { opened, language } = unit;
    if (language.space === "file") {
      const seen = new Set([...opened].filter((file) => this.units.has(file)));
      for (const file of seen) {
        if (seen.size > 3_000) break;
        for (const next of this.units.get(file)?.passes ?? []) seen.add(next);
      }
      for (const file of seen) opened.add(file);
    }
    opened.add(unit.space);
    if (language.space === "declared") {
      opened.add("");
      const separator = language.separator ?? ".";
      if (language.name !== "PHP")
        for (
          let cut = unit.space.lastIndexOf(separator);
          cut > 0;
          cut = unit.space.lastIndexOf(separator, cut - 1)
        )
          opened.add(unit.space.slice(0, cut));
    }
  }

  // ---- names ----

  private hidden(unit: Unit, def: Def): boolean {
    if (def.exported) return false;
    if (/\bprivate\b/u.test(def.signature ?? "") && def.unit !== unit)
      return true;
    if (!def.unit.language.hidden) return false;
    return def.unit.language.hidden === "file"
      ? def.unit !== unit
      : def.space !== unit.space;
  }

  /** The one that fits, or nothing and a doubt more. */
  private pick(
    unit: Unit,
    given: readonly Def[],
    args: number | undefined,
    generics?: number,
  ): Def | undefined {
    let found = [...new Set(given.map((def) => this.whole(def)))];
    if (found.length > 1 && !unit.test) {
      const real = found.filter((def) => !def.unit.test);
      if (real.length) found = real;
    }
    if (
      found.length > 1 &&
      generics !== undefined &&
      unit.language.arities &&
      found.every(isType)
    )
      found = found.filter((def) => (def.generics ?? 0) === generics);
    if (found.length > 1 && args !== undefined)
      found = found.filter((def) => takes(def, args));
    if (found.length === 1) return found[0];
    if (given.length) this.doubt(unit);
    return undefined;
  }

  private sure(name: string): boolean {
    return (
      name.length >= 4 && !COMMON.has(name.toLowerCase().replace(/[?!]$/u, ""))
    );
  }

  private encloses(outer: Def, within: Def | undefined): boolean {
    for (let at = within; at; at = at.parent) if (at === outer) return true;
    return false;
  }

  private bare(
    unit: Unit,
    name: string,
    within: Def | undefined,
    only: "types" | "any",
    args?: number,
    called = false,
    generics?: number,
  ): Def | "foreign" | undefined {
    const alias = unit.names.get(name);
    if (alias === "foreign") return "foreign";
    if (alias) {
      const found = this.at(unit, alias);
      return found && (only === "any" || isType(found)) ? found : undefined;
    }
    let all = this.named(unit, name).filter(
      (def) =>
        (isType(def) ||
          (only === "any" && !def.owner && !def.ownerChain && !def.behind)) &&
        !(
          unit.language.space === "crate" &&
          /^macro_rules/u.test(def.signature ?? "")
        ) &&
        !(
          def.parent &&
          isCallable(def.parent) &&
          !this.encloses(def.parent, within)
        ),
    );
    if (!all.length) return undefined;
    if (unit.language.arities && generics !== undefined) {
      const same = all.filter(
        (def) => !isType(def) || (def.generics ?? 0) === generics,
      );
      if (same.length) all = same;
    }
    const here = all.filter((def) => def.unit === unit);
    if (here.length === 1) return here[0];
    if (here.length) {
      // The nearest one hides the others.
      for (let at = within; at; at = at.parent) {
        const near = here.filter((def) => def.parent === at);
        if (near.length) return this.pick(unit, near, args, generics);
      }
      const top = here.filter(
        (def) => !def.parent || def.parent === unit.component,
      );
      const space = within?.space ?? unit.space;
      const same = top.filter((def) => def.space === space);
      return this.pick(
        unit,
        same.length ? same : top.length ? top : here,
        args,
        generics,
      );
    }
    // A type inside another needs the name of that other in front.
    const nested = unit.language.implicit && !unit.language.bareCalls;
    const open = all.filter(
      (def) => !this.hidden(unit, def) && !(nested && def.owner),
    );
    const seen = open.filter(
      (def) =>
        !def.owner &&
        [...def.spaces].some(
          (space) => unit.opened.has(space) || space === within?.space,
        ),
    );
    if (seen.length) return this.pick(unit, seen, args, generics);
    if (unit.language.closed || !open.length) return undefined;
    // A function named without calling it may well be a variable.
    const plain =
      open.every(isType) ||
      called ||
      open.every(({ kind }) => kind === "const") ||
      unit.language.bareCalls;
    if (!this.sure(name) || !plain) {
      this.doubt(unit);
      return undefined;
    }
    return this.pick(unit, open, undefined, generics);
  }

  private enclosing(within: Def | undefined): Def[] {
    const found: Def[] = [];
    for (let at = within; at; at = at.parent) {
      const type = at.block ? at.owner : isType(at) ? at : at.owner;
      if (type && !found.includes(type)) found.push(type);
    }
    return found;
  }

  /** A type by its written name, from where it is written. */
  private type(
    unit: Unit,
    chain: readonly string[],
    within: Def | undefined,
    base = false,
    generics?: number,
  ): Def | undefined {
    const [head] = chain;
    if (!head) return undefined;
    if (unit.language.compound) {
      const found = this.named(
        unit,
        this.expanded(unit, chain).join("."),
      ).filter(isType);
      return found.length === 1 ? found[0] : undefined;
    }
    let state: State | undefined;
    if (/^(?:Self|self|static|\$this)$/u.test(head) && !base) {
      const [own] = this.enclosing(within);
      state = own && { is: "type", def: own };
    }
    for (const type of state ? [] : this.enclosing(within)) {
      const inner = this.membersOf(type, head).filter(isType);
      if (inner.length === 1) state = { is: "type", def: inner[0]! };
      if (state) break;
    }
    if (!state) {
      const found = this.bare(
        unit,
        head,
        within,
        "types",
        undefined,
        false,
        chain.length === 1 ? generics : undefined,
      );
      if (found && found !== "foreign") state = { is: "type", def: found };
      else if (found === "foreign") return undefined;
      else state = this.spaceFrom(unit, head, within);
    }
    for (const name of chain.slice(1)) {
      if (!state) return undefined;
      if (state.is === "type") {
        const inner: Def[] = this.membersOf(state.def, name).filter(isType);
        state = inner.length === 1 ? { is: "type", def: inner[0]! } : undefined;
      } else if (state.is === "space") {
        const found = this.at(unit, { space: state.key, name });
        const deeper = this.join(unit, state.key, name);
        state =
          found && isType(found)
            ? { is: "type", def: found }
            : this.hasSpace(unit, deeper)
              ? { is: "space", key: deeper }
              : undefined;
      } else if (state.is === "loose") {
        const found = this.bare(unit, name, within, "types");
        state =
          found && found !== "foreign"
            ? { is: "type", def: found }
            : this.namespaces.has(name)
              ? { is: "loose" }
              : undefined;
      } else return undefined;
    }
    return state?.is === "type" ? state.def : undefined;
  }

  private expanded(unit: Unit, chain: readonly string[]): string[] {
    const alias = unit.names.get(chain[0]!);
    return alias && alias !== "foreign"
      ? [...alias.space.split("."), ...chain.slice(1)]
      : [...chain];
  }

  private spaceFrom(
    unit: Unit,
    name: string,
    within: Def | undefined,
  ): State | undefined {
    const alias = unit.names.get(name);
    if (alias && alias !== "foreign") {
      if (!alias.name) return { is: "space", key: alias.space };
      const key = this.join(unit, alias.space, alias.name);
      return this.hasSpace(unit, key) ? { is: "space", key } : FOREIGN;
    }
    if (unit.family === "C")
      return this.namespaces.has(name) ? { is: "loose" } : undefined;
    const { language } = unit;
    if (language.space === "crate") {
      const place = this.crate(unit, [name], within?.space ?? unit.space);
      if (!place) return undefined;
      return {
        is: "space",
        key: place.name
          ? this.join(unit, place.space, place.name)
          : place.space,
      };
    }
    if (language.space !== "declared") return undefined;
    for (const space of [unit.space, ...unit.opened]) {
      const key = this.join(unit, space, name);
      if (this.hasSpace(unit, key)) return { is: "space", key };
    }
    return undefined;
  }

  // ---- what a value is ----

  private typeState(unit: Unit, text: string, within: Def | undefined): State {
    const chain = typeChain(text);
    if (!chain) return FOREIGN;
    const def = this.type(unit, chain, within, false, writtenTypes(text));
    if (def) return { is: "type", def };
    return chain.length === 1 && /^[A-Z]\d?$/u.test(chain[0]!)
      ? UNKNOWN
      : FOREIGN;
  }

  private variable(
    unit: Unit,
    given: Variable,
    within: Def | undefined,
  ): State {
    const type = given.type?.slice(0, 500).trim();
    if (
      type &&
      !/^(?:(?:var|auto|def|final|const|let|late|static|dynamic|mixed|this)\s*[&*]*\s*)+$/u.test(
        type,
      )
    )
      return this.typeState(unit, type, within);
    if (
      given.value === undefined ||
      this.evaluating.has(given) ||
      this.evaluating.size > 40
    )
      return UNKNOWN;
    this.evaluating.add(given);
    const counting = this.counting;
    this.counting = false;
    const state = this.value(unit, given.value);
    this.counting = counting;
    this.evaluating.delete(given);
    return state;
  }

  private value(unit: Unit, index: number): State {
    const { tokens } = unit;
    let at = index;
    while (
      tokens[at] &&
      /^(?:&|\*|new|try|await|mut|const|@)$/u.test(tokens[at]!.v)
    )
      at += 1;
    const first = tokens[at];
    if (!first) return UNKNOWN;
    if (first.t === "str" || first.t === "num" || first.v === "[")
      return FOREIGN;
    if (first.t !== "id") return UNKNOWN;
    const { state, end } = this.chain(unit, at, false);
    const next = tokens[end];
    const over =
      !next ||
      next.fresh ||
      (next.t === "op" && /^(?:[;,)}{]|\?|!)$/u.test(next.v)) ||
      (next.t === "id" && /^(?:else|catch|or)$/u.test(next.v));
    return over ? state : UNKNOWN;
  }

  private answer(def: Def): State {
    if (def.owner && this.builds(def)) return { is: "type", def: def.owner };
    const text = def.returns?.slice(0, 500).trim();
    if (!text || this.evaluating.has(def)) return UNKNOWN;
    this.evaluating.add(def);
    const counting = this.counting;
    this.counting = false;
    const state = this.typeState(def.unit, text, def);
    this.counting = counting;
    this.evaluating.delete(def);
    return state;
  }

  private after(def: Def, called: boolean): State {
    if (isType(def)) return { is: "type", def };
    if (isCallable(def))
      return called || def.unit.language.bareCalls || def.open === undefined
        ? this.answer(def)
        : UNKNOWN;
    return def.value ? this.variable(def.unit, def.value, def.parent) : UNKNOWN;
  }

  private local(
    unit: Unit,
    name: string,
    within: Def | undefined,
    index: number,
  ): State | undefined {
    for (let at = within; at; at = at.parent) {
      const found =
        isCallable(at) && nearest(this.localsOf(unit, at).get(name), index);
      if (found) return this.variable(unit, found, at);
    }
    const found = nearest(this.localsOf(unit, undefined).get(name), index);
    return found && !this.named(unit, name).some((def) => def.unit === unit)
      ? this.variable(unit, found, undefined)
      : undefined;
  }

  private localsOf(unit: Unit, def: Def | undefined): Locals {
    const holder = def ?? unit;
    if (holder.locals) return holder.locals;
    const position = def ? this.positions.get(def)! : -1;
    const top = def
      ? -2
      : unit.component
        ? this.positions.get(unit.component)!
        : -1;
    holder.locals = readLocals(
      unit,
      def,
      (at) => unit.within[at] === position || unit.within[at] === top,
    );
    return holder.locals;
  }

  /** A member of a type or of what it extends. */
  private find(
    unit: Unit,
    type: Def,
    name: string,
    args: number | undefined,
    above = false,
    called = true,
  ): Def | State | undefined {
    const seen = new Set([this.whole(type)]);
    for (const one of seen) {
      if (!above || one !== this.whole(type)) {
        const field = this.partsOf(one)
          .map(({ fields }) => fields.get(name))
          .find(Boolean);
        // `self.count` is the field although there is a method `count`.
        if (field && !called && !unit.language.bareCalls)
          return this.variable(field.unit, field, field.within);
        const same = this.membersOf(one, name).filter(
          (def) => def.key !== one.key,
        );
        if (same.length) {
          const found = this.pick(unit, same, args);
          // The one that fits may be in a library that the type extends.
          if (
            found &&
            args !== undefined &&
            unit.language.overloads &&
            isCallable(found) &&
            !takes(found, args)
          )
            return FOREIGN;
          if (
            found &&
            isCallable(found) &&
            unit.language.overloads &&
            this.rivals(found, type, args)
          ) {
            this.doubt(unit);
            return FOREIGN;
          }
          return found ?? FOREIGN;
        }
        if (field) return this.variable(field.unit, field, field.within);
      }
      for (const base of this.bases.get(one) ?? []) seen.add(this.whole(base));
    }
    return undefined;
  }

  /** Another method of that name, inherited or added, that fits as well. */
  private rivals(def: Def, type: Def, args: number | undefined): boolean {
    const written = (one: Def) =>
      (one.parameters ?? [])
        .map(({ type: text }) => (text ?? "").replace(/\s+|\w+\./gu, ""))
        .join();
    const added = this.named(def.unit, def.key).filter((one) => one.extends);
    const inherited = this.ancestors(type).flatMap((base) =>
      this.membersOf(base, def.key),
    );
    return [...added, ...inherited].some(
      (one) =>
        one !== def &&
        isCallable(one) &&
        (args === undefined || takes(one, args)) &&
        (one.extends || written(one) !== written(def)),
    );
  }

  private start(
    unit: Unit,
    index: number,
    call: Call,
    within: Def | undefined,
  ): { state: State; def?: Def } {
    const { language, tokens } = unit;
    const name = tokens[index]!.v;
    const made = tokens[index - 1]?.v === "new";
    const [own] = this.enclosing(within);
    const tied = (def: Def) => ({ state: this.after(def, call.called), def });
    if (call.macro) {
      const found = this.named(unit, name).filter((def) =>
        /^macro_rules/u.test(def.signature ?? ""),
      );
      return found.length === 1
        ? { state: UNKNOWN, def: found[0]! }
        : { state: UNKNOWN };
    }
    if (language.builtin?.test(name) && !call.called) return { state: FOREIGN };
    if (language.self?.test(name))
      return { state: own ? { is: "type", def: own } : UNKNOWN };
    if (/^Self$/u.test(name) && own) return { state: { is: "type", def: own } };
    if (language.parent?.test(name))
      return { state: own ? { is: "type", def: own, above: true } : UNKNOWN };
    if (!made) {
      const local = this.local(unit, name, within, index);
      if (local) return { state: call.called ? UNKNOWN : local };
    }
    if (/^[$@]/u.test(name) && !this.named(unit, name).length)
      return { state: UNKNOWN };
    if (language.implicit && !made)
      for (const type of this.enclosing(within)) {
        const found = this.find(
          unit,
          type,
          name,
          call.args,
          false,
          call.called,
        );
        if (found && "is" in found) return { state: found };
        if (!found) continue;
        // A method and a type of one name: without a call it is the type.
        if (isCallable(found) && !call.called) {
          const same = this.bare(
            unit,
            name,
            within,
            "types",
            undefined,
            false,
            call.generics,
          );
          if (same && same !== "foreign") return tied(same);
        }
        return tied(found);
      }
    const found = this.bare(
      unit,
      name,
      within,
      made ? "types" : "any",
      call.args,
      call.called,
      call.generics,
    );
    if (found === "foreign") return { state: FOREIGN };
    if (found) return tied(found);
    if (this.behind(unit, name))
      return { state: { is: "space", key: unit.path } };
    const space = this.spaceFrom(unit, name, within);
    if (space) return { state: space };
    const next = tokens[index + 1]?.v;
    return {
      state: next === "::" || /^\p{Lu}/u.test(name) ? FOREIGN : UNKNOWN,
    };
  }

  /** `M.open()` where the same file says `function M.open()`. */
  private behind(unit: Unit, name: string): boolean {
    return (
      unit.language.name === "Lua" &&
      unit.defs.some((def) => def.behind === name)
    );
  }

  private next(
    unit: Unit,
    state: State,
    name: string,
    call: Call,
    within: Def | undefined,
  ): { state: State; def?: Def } {
    const tied = (def: Def) => ({ state: this.after(def, call.called), def });
    if (
      PASSES_THROUGH.test(name) &&
      state.is !== "space" &&
      !(state.is === "type" && this.membersOf(state.def, name).length)
    )
      return { state };
    switch (state.is) {
      case "type": {
        const found = this.find(
          unit,
          state.def,
          name,
          call.args,
          state.above,
          call.called,
        );
        if (found) return "is" in found ? { state: found } : tied(found);
        if (name === "new") return { state: { is: "type", def: state.def } };
        const added = call.called
          ? this.named(unit, name).filter(
              (def) => def.extends && !this.hidden(unit, def),
            )
          : [];
        return added.length === 1 ? tied(added[0]!) : { state: FOREIGN };
      }
      case "space": {
        const found = this.at(unit, { space: state.key, name });
        if (found && !this.hidden(unit, found)) return tied(found);
        const deeper = this.join(unit, state.key, name);
        return {
          state: this.hasSpace(unit, deeper)
            ? { is: "space", key: deeper }
            : FOREIGN,
        };
      }
      case "loose": {
        const found = this.bare(
          unit,
          name,
          within,
          "any",
          call.args,
          call.called,
        );
        if (found && found !== "foreign") return tied(found);
        return { state: this.namespaces.has(name) ? { is: "loose" } : FOREIGN };
      }
      case "foreign":
        return { state };
      case "unknown": {
        if (!call.called && !unit.language.bareCalls) return { state };
        const all = this.named(unit, name).filter(
          (def) => def.owner && isCallable(def),
        );
        if (!all.length) return { state };
        if (
          all.length > 1 ||
          !this.sure(name) ||
          this.hidden(unit, all[0]!) ||
          (call.args !== undefined && !takes(all[0]!, call.args)) ||
          (all[0]!.unit.test && !unit.test)
        ) {
          this.doubt(unit);
          return { state };
        }
        return tied(all[0]!);
      }
    }
  }

  /** Follows `a.b(…).c` from its first name, tying each name on the way. */
  private chain(
    unit: Unit,
    index: number,
    record: boolean,
  ): { state: State; end: number } {
    const { tokens, closes, language } = unit;
    const join = language.join ?? JOIN;
    const within = unit.defs[unit.within[index]!];
    const before = tokens[index - 1];
    let state: State | undefined;
    if (before?.t === "op" && join.test(before.v)) {
      const source = tokens[index - 2];
      const value =
        source &&
        (source.t === "id" ||
          source.t === "str" ||
          /^[)\]}?!>]$/u.test(source.v)) &&
        !(before.v === "\\" && source.to !== before.at);
      state = value
        ? UNKNOWN
        : before.v === "\\"
          ? { is: "space", key: "" }
          : FOREIGN;
    } else if (before?.v === ".." || before?.v === "?..") state = UNKNOWN;
    let at = index;
    for (;;) {
      const token = tokens[at]!;
      let next = at + 1;
      if (
        tokens[next]?.v === "!" &&
        tokens[next]!.at === token.to &&
        /^[([{]$/u.test(tokens[next + 1]?.v ?? "") &&
        language.space === "crate"
      )
        next += 1;
      const generic =
        tokens[next]?.v === "::" && tokens[next + 1]?.v === "<"
          ? next + 1
          : next;
      if (tokens[generic]?.v === "<") {
        const end = angle(tokens, closes, generic);
        const follows = tokens[end + 1]?.v ?? ";";
        if (end > 0 && (/^[(){,;>[\]}]$/u.test(follows) || join.test(follows)))
          next = end + 1;
      }
      const open = tokens[next];
      const called =
        open?.v === "(" &&
        open.t === "op" &&
        closes[next]! > 0 &&
        !(language.lines && open.fresh);
      const call: Call = {
        macro:
          language.space === "crate" &&
          tokens[at + 1]?.v === "!" &&
          next > at + 1,
        called,
        args: called ? countArguments(unit, next) : undefined,
        generics: language.arities ? typeArguments(unit, at + 1) : undefined,
      };
      const found: { state: State; def?: Def } = state
        ? this.next(unit, state, token.v, call, within)
        : this.start(unit, at, call, within);
      if (record) {
        unit.quiet[at] = 1;
        if (found.def) {
          const calls = called || tokens[at - 1]?.v === "new";
          const kind =
            (isType(found.def) && calls && found.def.kind !== "enum") ||
            (isCallable(found.def) && (called || language.bareCalls))
              ? "calls"
              : "uses";
          this.edge(unit, this.from(unit, at), found.def, kind, token.line);
        }
      }
      state = found.state;
      let after = called ? closes[next]! + 1 : next;
      if (
        tokens[after]?.v === "[" &&
        !tokens[after]!.fresh &&
        closes[after]! > 0
      ) {
        state = UNKNOWN;
        after = closes[after]! + 1;
      }
      while (
        tokens[after] &&
        /^[?!]$/u.test(tokens[after]!.v) &&
        join.test(tokens[after + 1]?.v ?? "")
      )
        after += 1;
      if (
        tokens[after]?.t === "op" &&
        join.test(tokens[after]!.v) &&
        tokens[after + 1]?.t === "id" &&
        !(record && unit.quiet[after + 1])
      ) {
        at = after + 1;
        continue;
      }
      return { state, end: after };
    }
  }

  private from(unit: Unit, index: number): string {
    let def = unit.defs[unit.within[index]!];
    while (def && !def.id) {
      if (def.block && def.owner?.unit === unit)
        return def.owner.id ?? unit.path;
      def = def.parent;
    }
    return def?.id ?? unit.path;
  }

  // ---- uses ----

  private uses(unit: Unit): void {
    const { tokens, language, quiet } = unit;
    this.counting = true;
    if (language.body === "statement")
      hideCommonTables(tokens, quiet, unit.closes);
    for (let at = 0; at < tokens.length; at += 1) {
      const token = tokens[at]!;
      if (token.t !== "id" || quiet[at]) continue;
      if (language.dotted) at = this.dotted(unit, at);
      else if (language.body === "statement") at = this.sql(unit, at);
      else if (language.positions?.signs && !token.v.startsWith("$"))
        this.command(unit, at);
      else if (!this.label(unit, at)) {
        if (language.compound && /^\p{Lu}/u.test(token.v))
          this.compound(unit, at);
        else this.chain(unit, at, true);
      }
    }
    if (unit.component) this.markup(unit);
    this.counting = false;
  }

  /** `name:` before a value names it; it is not a use of that name. */
  private label(unit: Unit, at: number): boolean {
    const { tokens, language } = unit;
    const next = tokens[at + 1];
    if (next?.v !== ":" || next.t !== "op") return false;
    const before = tokens[at - 1];
    if (language.bareCalls)
      return next.at === tokens[at]!.to && before?.v !== "?";
    return (
      !before ||
      /^[{,(]$/u.test(before.v) ||
      (language.name === "GraphQL" && tokens[at]!.fresh)
    );
  }

  private compound(unit: Unit, index: number): void {
    const { tokens, quiet } = unit;
    const names = [index];
    while (
      tokens[names.at(-1)! + 1]?.v === "." &&
      /^\p{Lu}/u.test(tokens[names.at(-1)! + 2]?.v ?? "")
    )
      names.push(names.at(-1)! + 2);
    for (const at of names) quiet[at] = 1;
    const chain = this.expanded(
      unit,
      names.map((at) => tokens[at]!.v),
    );
    const found = this.named(unit, chain.join(".")).filter(isType);
    const member = names.at(-1)! + 2;
    const goes = tokens[member - 1]?.v === "." && tokens[member]?.t === "id";
    if (goes) quiet[member] = 1;
    if (found.length !== 1) return;
    this.edge(
      unit,
      this.from(unit, index),
      found[0]!,
      "uses",
      tokens[index]!.line,
    );
    if (!goes) return;
    const target = this.find(unit, found[0]!, tokens[member]!.v, undefined);
    if (target && !("is" in target))
      this.edge(
        unit,
        this.from(unit, member),
        target,
        "calls",
        tokens[member]!.line,
      );
  }

  private dotted(unit: Unit, index: number): number {
    const { tokens } = unit;
    const names = [tokens[index]!.v];
    let at = index;
    while (tokens[at + 1]?.v === "." && tokens[at + 2]?.t === "id") {
      at += 2;
      names.push(tokens[at]!.v);
    }
    for (let size = Math.min(3, names.length); size > 1; size -= 1) {
      const found = this.bySpace
        .get(this.scoped(unit, unit.space))
        ?.get(names.slice(0, size).join("."));
      if (found?.length !== 1) continue;
      this.edge(
        unit,
        this.from(unit, index),
        found[0]!,
        "uses",
        tokens[index]!.line,
      );
      break;
    }
    return at;
  }

  private sql(unit: Unit, index: number): number {
    const { tokens, language } = unit;
    let at = index;
    while (tokens[at + 1]?.v === "." && tokens[at + 2]?.t === "id") at += 2;
    if (unit.quiet[at]) return at;
    const before = tokens[index - 1];
    const placed =
      before?.t === "id" && language.positions!.before.test(before.v);
    const called = tokens[at + 1]?.v === "(";
    const all = this.named(unit, tokens[at]!.v).filter((def) =>
      def.kind === "function"
        ? called ||
          /^(?:function|procedure|call|exec|execute|perform)$/iu.test(
            before?.v ?? "",
          )
        : def.kind === "class"
          ? placed
          : !placed,
    );
    if (!all.length) return at;
    const here = all.filter((def) => def.unit === unit);
    const args =
      called && all.every(({ kind }) => kind === "function")
        ? countArguments(unit, at + 1)
        : undefined;
    const found = this.pick(unit, here.length ? here : all, args);
    if (found)
      this.edge(
        unit,
        this.from(unit, index),
        found,
        found.kind === "function" ? "calls" : "uses",
        tokens[at]!.line,
      );
    return at;
  }

  /** Shells: a name is a use only where a command can stand. */
  private command(unit: Unit, at: number): void {
    const { tokens, language } = unit;
    const token = tokens[at]!;
    const before = tokens[at - 1];
    const next = tokens[at + 1];
    const { before: words, signs } = language.positions!;
    const placed =
      !before ||
      token.fresh ||
      (before.t === "op"
        ? signs!.test(before.v)
        : before.t === "id" && words.test(before.v));
    if (!placed) return;
    if (
      next?.t === "op" &&
      next.at === token.to &&
      /^(?:[/.=:[]|\+=|::)$/u.test(next.v)
    )
      return;
    if (before && before.to === token.at && /^[/.=:-]$/u.test(before.v)) return;
    const found = this.bare(
      unit,
      token.v,
      unit.defs[unit.within[at]!],
      "any",
      undefined,
      true,
    );
    if (found && found !== "foreign" && found.kind === "function")
      this.edge(unit, this.from(unit, at), found, "calls", token.line);
  }

  /** The components that a template puts on the page. */
  private markup(unit: Unit): void {
    for (const [from, to] of unit.templates) {
      const text = unit.text
        .slice(from, to)
        .replace(/<!--[\s\S]*?-->/gu, spaces);
      for (const found of text.matchAll(/<([A-Z]\w*|[a-z]\w*(?:-\w+)+)/gu)) {
        const name = found[1]!.replace(/(?:^|-)(\w)/gu, (_, letter: string) =>
          letter.toUpperCase(),
        );
        const alias = unit.names.get(name);
        const target =
          alias === "foreign"
            ? undefined
            : alias
              ? this.at(unit, alias)
              : this.pick(
                  unit,
                  this.named(unit, name).filter(
                    (def) =>
                      def.unit.component === def &&
                      def !== unit.component &&
                      this.sure(name),
                  ),
                  undefined,
                );
        if (target)
          this.edge(
            unit,
            unit.component!.id!,
            target,
            "uses",
            unit.text.slice(0, from + found.index).split("\n").length,
          );
      }
    }
  }
}

/** SQL: `with x as (…)` gives a name to a query for one statement. */
function hideCommonTables(
  tokens: readonly Token[],
  quiet: Uint8Array,
  closes: Int32Array,
): void {
  let from = 0;
  const names = new Set<string>();
  for (let at = 0; at <= tokens.length; at += 1) {
    const token = tokens[at];
    if (token && token.v !== ";") {
      const before = tokens[at - 1]?.v.toLowerCase() ?? "";
      if (token.t !== "id" || !/^(?:with|recursive|,)$/u.test(before)) continue;
      let next = at + 1;
      if (tokens[next]?.v === "(" && closes[next]! > 0)
        next = closes[next]! + 1;
      if (tokens[next]?.v.toLowerCase() !== "as") continue;
      while (/^(?:as|not|materialized)$/iu.test(tokens[next]?.v ?? ""))
        next += 1;
      if (tokens[next]?.v === "(") names.add(token.v.toLowerCase());
      continue;
    }
    if (names.size)
      for (let one = from; one < at; one += 1)
        if (
          tokens[one]!.t === "id" &&
          names.has(tokens[one]!.v.toLowerCase()) &&
          tokens[one - 1]?.v !== "."
        )
          quiet[one] = 1;
    names.clear();
    from = at + 1;
  }
}

function nearest(
  all: ReturnType<Locals["get"]>,
  index: number,
): Variable | undefined {
  let best: NonNullable<ReturnType<Locals["get"]>>[number] | undefined;
  for (const one of all ?? []) {
    if (index < one.from || index > one.to) continue;
    const size = one.to - one.from - (best ? best.to - best.from : Infinity);
    // In one block, the last one written before the use.
    if (!best || size < 0 || (!size && one.at <= index)) best = one;
  }
  return best;
}

interface Call {
  called: boolean;
  args: number | undefined;
  /** How many types it is given: `Request` and `Request<T>` are two. */
  generics?: number | undefined;
  /** Rust: `name!(…)`, which is never a function. */
  macro?: boolean;
}

function typeArguments(unit: Unit, index: number): number {
  const { tokens, closes } = unit;
  if (tokens[index]?.v !== "<") return 0;
  const end = angle(tokens, closes, index);
  let depth = 0;
  let count = 1;
  for (let at = index; at < end; at += 1) {
    const { v } = tokens[at]!;
    if (v === "<") depth += 1;
    else if (v === ">") depth -= 1;
    else if (v === "," && depth === 1) count += 1;
    else if (closes[at]! > at) at = closes[at]!;
  }
  return end < 0 ? 0 : count;
}

/** The same, from the text of a type. */
function writtenTypes(text: string): number {
  const open = text.indexOf("<");
  if (open < 0) return 0;
  let depth = 0;
  let count = 1;
  for (const sign of text.slice(open)) {
    if (/[<([]/u.test(sign)) depth += 1;
    else if (/[>)\]]/u.test(sign)) depth -= 1;
    else if (sign === "," && depth === 1) count += 1;
  }
  return count;
}

const above = (space: string) => {
  const cut = space.lastIndexOf("::");
  return cut < 0 ? space.slice(0, space.indexOf("|") + 1) : space.slice(0, cut);
};

/** Whether a function can be called with so many values. */
function takes(def: Def, args: number): boolean {
  const { parameters } = def;
  if (!parameters) return true;
  const own = def.extends ? parameters.slice(1) : parameters;
  if (args < own.filter(({ optional, many }) => !optional && !many).length)
    return false;
  return args <= own.length || own.some(({ many }) => many);
}

/** How many values a call gives; undefined when it cannot be told. */
function countArguments(unit: Unit, open: number): number | undefined {
  const { tokens, closes, language } = unit;
  const close = closes[open]!;
  if (close < 0) return undefined;
  // A block after the call is one more value.
  if (language.lines && language.overloads && tokens[close + 1]?.v === "{")
    return undefined;
  if (close === open + 1) return 0;
  let count = 1;
  for (let at = open + 1; at < close; at += 1) {
    const { v, t } = tokens[at]!;
    if (v === "<" && angle(tokens, closes, at) > 0) return undefined;
    if (closes[at]! > at) at = closes[at]!;
    else if (v === "," && t === "op" && at + 1 < close) count += 1;
    else if (v === "..." || v === "*") return undefined;
  }
  return count;
}

/** `a::{b, c::{d, e as f}, g::*}` as the names it stands for. */
function expand(
  text: string,
  separator: string,
): Array<{ segments: string[]; alias?: string; all?: true }> {
  const found: Array<{ segments: string[]; alias?: string; all?: true }> = [];
  const split = (name: string) =>
    name
      .split(separator)
      .map((one) => one.trim())
      .filter(Boolean);
  const visit = (prefix: string[], given: string, depth: number): void => {
    const pieces: string[] = [];
    let level = 0;
    let from = 0;
    for (let at = 0; at < given.length; at += 1) {
      if (given[at] === "{") level += 1;
      else if (given[at] === "}") level -= 1;
      else if (given[at] === "," && !level) {
        pieces.push(given.slice(from, at));
        from = at + 1;
      }
    }
    pieces.push(given.slice(from));
    for (const piece of pieces) {
      const one = piece.trim();
      if (!one) continue;
      const brace = one.indexOf("{");
      if (brace >= 0) {
        if (depth < 20)
          visit(
            [...prefix, ...split(one.slice(0, brace))],
            one.slice(brace + 1, one.lastIndexOf("}")),
            depth + 1,
          );
        continue;
      }
      const renamed = /^(\S{1,400})\s+(?:as|=>)\s+(\w+)$/u.exec(one);
      const segments = [...prefix, ...split(renamed?.[1] ?? one)];
      const last = segments.at(-1);
      if (last === "*" || last === "_")
        found.push({ segments: segments.slice(0, -1), all: true });
      else
        found.push({
          segments:
            last === "self" && segments.length > 1
              ? segments.slice(0, -1)
              : segments,
          ...(renamed ? { alias: renamed[2]! } : {}),
        });
    }
  };
  visit([], text, 0);
  return found;
}

const NOT_A_TYPE =
  /^(?:return|new|else|in|is|as|not|and|or|throw|await|yield|goto|case|delete|typeof|sizeof|out|ref|when|where|select|orderby|instanceof|print|echo|rethrow|assert|emit|if|while|using)$/u;

/** The variables of a function, with what says their type, if anything does. */
function readLocals(
  unit: Unit,
  def: Def | undefined,
  mine: (at: number) => boolean,
): Locals {
  const { tokens, closes, code, language } = unit;
  const found: Locals = new Map();
  const first = def?.first ?? 0;
  const last = def?.last ?? tokens.length - 1;
  // Where one word makes and changes a variable, it lives in all the function.
  const blocks = language.assign !== "=" && language.body === "braces";
  const add = (
    at: number,
    variable: Variable = {},
    from?: number,
    to?: number,
  ) => {
    let block = blocks ? unit.outer[at]! : -1;
    while (block >= first && tokens[block]!.v !== "{")
      block = unit.outer[block]!;
    if (block < first || closes[block]! < 0) block = -1;
    const name = tokens[at]!.v;
    const one = {
      ...variable,
      at,
      from: from ?? (block < 0 ? first : block),
      to: to ?? (block < 0 ? last : closes[block]!),
    };
    const known = found.get(name);
    if (known) known.push(one);
    else found.set(name, [one]);
  };
  /** The parameters of a function without a name, up to the end of its body. */
  const closure = (open: number) => {
    const close = closes[open]!;
    let body = close + 1;
    while (
      body < Math.min(last, close + 25) &&
      !/^(?:[{;]|=>|->)$/u.test(tokens[body]!.v)
    )
      body += 1;
    if (
      /^(?:=>|->)$/u.test(tokens[body]?.v ?? "") &&
      tokens[body + 1]?.v === "{"
    )
      body += 1;
    const around = unit.outer[open]!;
    const to =
      tokens[body]?.v === "{" && closes[body]! > 0
        ? closes[body]!
        : around >= first && closes[around]! > 0
          ? closes[around]!
          : last;
    for (const { name, type, text } of readParameters(unit, open)) {
      if (name !== undefined) add(name, { type }, open, to);
      else if (/^\w+$/u.test(text))
        for (let at = open; at < close; at += 1)
          if (tokens[at]!.v === text) add(at, {}, open, to);
    }
  };
  const style = language.parameters;
  if (def) {
    for (const { name, type } of def.parameters ?? [])
      if (name !== undefined) add(name, { type }, first, last);
    if (def.receiver && def.ownerChain)
      found.set(def.receiver, [
        { type: def.ownerChain.join("."), at: first, from: first, to: last },
      ]);
    if (style === "name" && def.open !== undefined)
      for (let at = def.open + 1; at < closes[def.open]!; at += 1)
        if (tokens[at]!.t === "id" && tokens[at + 1]?.v !== ":") add(at);
  }
  const names = (from: number, to: number) => {
    for (let at = from; at <= to; at += 1)
      if (
        tokens[at]!.t === "id" &&
        !/^\p{Lu}/u.test(tokens[at]!.v) &&
        !MODIFIER.test(tokens[at]!.v)
      )
        add(at);
  };
  const lineStart = (at: number) => {
    let from = at;
    while (from > first && !tokens[from]!.fresh) from -= 1;
    return from;
  };
  let pipe = -1;
  for (let at = first; at <= last; at += 1) {
    if (!mine(at)) continue;
    const token = tokens[at]!;
    const before = tokens[at - 1];
    const next = tokens[at + 1];
    if (!next) break;
    if (language.body === "indent") {
      if (token.t === "op" && /^(?:=|<-|->)$/u.test(token.v)) {
        const from = lineStart(at);
        names(
          from === def?.first || tokens[from]!.v === def?.key ? from + 1 : from,
          at - 1,
        );
      }
      continue;
    }
    if (
      token.v === "func" &&
      next.v === "(" &&
      style === "name type" &&
      closes[at + 1]! > 0 &&
      at + 1 !== def?.open
    ) {
      closure(at + 1);
      continue;
    }
    if (token.t === "id" && language.variables?.test(token.v)) {
      let to = at + 1;
      const heads: number[] = [];
      while (
        to <= last &&
        to < at + 40 &&
        !/^(?:=|:|;|in|of|\{|=>)$/u.test(tokens[to]!.v) &&
        !(to > at + 1 && tokens[to]!.fresh && language.lines)
      ) {
        if (tokens[to]!.t === "id") heads.push(to);
        to += 1;
      }
      if (style === "name type") {
        if (heads[0] === at + 1) {
          let end = heads[0] + 1;
          while (
            end <= last &&
            tokens[end]!.v !== "=" &&
            tokens[end]!.v !== ";" &&
            !tokens[end]!.fresh
          )
            end += 1;
          add(heads[0], {
            ...(end > heads[0] + 1
              ? {
                  type: code.slice(
                    tokens[heads[0] + 1]!.at,
                    tokens[end - 1]!.to,
                  ),
                }
              : {}),
            ...(tokens[end]?.v === "=" ? { value: end + 1 } : {}),
          });
        }
        continue;
      }
      if (style === "type name") {
        // `final Store x = …` is read below, as any `Type name`.
        if (heads.length === 1 && heads[0] === at + 1)
          add(heads[0], tokens[to]?.v === "=" ? { value: to + 1 } : {});
        continue;
      }
      const plain = heads.filter(
        (one) => !/^(?:mut|ref|lazy|box|self)$/u.test(tokens[one]!.v),
      );
      if (plain.length === 1 && plain[0]! + 1 === to) {
        const typed = tokens[to]?.v === ":";
        let end = to + 1;
        if (typed)
          while (
            end <= last &&
            !/^[=;,){]$/u.test(tokens[end]!.v) &&
            !(language.lines && tokens[end]!.fresh)
          ) {
            const jump =
              tokens[end]!.v === "<"
                ? angle(tokens, closes, end)
                : closes[end]!;
            end = Math.max(jump, end) + 1;
          }
        const equal = typed ? end : to;
        add(plain[0]!, {
          ...(typed
            ? { type: code.slice(tokens[to + 1]!.at, tokens[end - 1]!.to) }
            : {}),
          ...(tokens[equal]?.v === "=" ? { value: equal + 1 } : {}),
        });
      } else
        for (const one of plain) if (!/^\p{Lu}/u.test(tokens[one]!.v)) add(one);
      continue;
    }
    if (
      token.t === "id" &&
      token.v === "for" &&
      style !== "type name" &&
      style !== "name type"
    ) {
      let to = at + 1;
      while (
        to < Math.min(last, at + 30) &&
        !/^(?:in|of|=|;|\{|<-)$/u.test(tokens[to]!.v)
      )
        to += 1;
      names(at + 1, to - 1);
      continue;
    }
    if (language.assign && token.t === "op" && token.v === language.assign) {
      const targets: number[] = [];
      let back = at - 1;
      while (
        back >= first &&
        tokens[back]!.t === "id" &&
        !JOIN.test(tokens[back - 1]?.v ?? "")
      ) {
        targets.unshift(back);
        if (tokens[back]!.fresh || tokens[back - 1]?.v !== ",") break;
        back -= 2;
      }
      const start = tokens[targets[0] ?? at]!;
      const lead = tokens[(targets[0] ?? at) - 1];
      if (
        !targets.length ||
        (language.assign === "=" &&
          !start.fresh &&
          lead &&
          !/^(?:[;{}(|]|&&|then|do|if|while|and|or)$/u.test(lead.v))
      )
        continue;
      targets.forEach((one, position) =>
        add(one, position ? {} : { value: at + 1 }),
      );
      continue;
    }
    if (
      token.t === "op" &&
      (token.v === "=>" ||
        (token.v === "->" && language.name === "Groovy") ||
        (token.v === "->" && language.compound))
    ) {
      if (
        before?.t === "id" &&
        !JOIN.test(tokens[at - 2]?.v ?? "") &&
        !/^\p{Lu}/u.test(before.v)
      )
        add(at - 1);
      else if (before?.v === ")") {
        let open = at - 2;
        while (open > first && closes[open] !== at - 1) open -= 1;
        if (closes[open] === at - 1 && !(def && open === def.open))
          closure(open);
      }
      continue;
    }
    if (
      token.v === "|" &&
      token.t === "op" &&
      (language.space === "crate" || language.body === "end")
    ) {
      if (pipe >= 0 && at - pipe < 40) {
        for (let one = pipe + 1; one < at; one += 1)
          if (
            tokens[one]!.t === "id" &&
            /^[|,(*&]$|^mut$/u.test(tokens[one - 1]!.v)
          )
            add(one);
        pipe = -1;
      } else
        pipe =
          before &&
          (/^(?:[(,={|]|=>)$/u.test(before.v) ||
            /^(?:move|do)$/u.test(before.v))
            ? at
            : -1;
      continue;
    }
    if (token.v === "in" && language.implicit && style === "name:type") {
      let back = at - 1;
      while (
        back > first &&
        (tokens[back]!.t === "id" || tokens[back]!.v === ",")
      )
        back -= 1;
      if (tokens[back]?.v === "{") names(back + 1, at - 1);
      continue;
    }
    if (style !== "type name" || token.t !== "id" || !before) continue;
    const built =
      next.v === "(" && language.name === "C++" && lineStart(at) < at;
    if (
      !built &&
      (!/^(?:[=;,):?]|in|&&|\|\|)$/u.test(next.v) ||
        (next.v === "?" && language.name !== "Dart"))
    )
      continue;
    if (language.name === "PHP" && !token.v.startsWith("$")) continue;
    let from = at - 1;
    while (from > first && /^(?:[*&?]|\*\*|&&)$/u.test(tokens[from]!.v))
      from -= 1;
    if (tokens[from]!.v === "]") {
      let open = from - 1;
      while (open > first && closes[open] !== from) open -= 1;
      from = open - 1;
    }
    if (tokens[from]?.v === ">") {
      let depth = 0;
      for (; from > first; from -= 1) {
        if (tokens[from]!.v === ">") depth += 1;
        else if (tokens[from]!.v === "<" && !(depth -= 1)) break;
      }
      from -= 1;
    }
    if (
      from < first ||
      tokens[from]?.t !== "id" ||
      NOT_A_TYPE.test(tokens[from]!.v)
    )
      continue;
    while (
      from - 2 >= first &&
      JOIN.test(tokens[from - 1]!.v) &&
      tokens[from - 2]!.t === "id"
    )
      from -= 2;
    if (
      built &&
      from > first &&
      !tokens[from]!.fresh &&
      !/^[;{}]$/u.test(tokens[from - 1]!.v)
    )
      continue;
    add(at, {
      type: code.slice(tokens[from]!.at, token.at),
      ...(next.v === "=" ? { value: at + 2 } : {}),
    });
  }
  return found;
}

interface Package {
  language: string;
  /** What others import it by. */
  name: string;
  folder: string;
}

/** Whose code is in the repository, from the files that name each package. */
function packagesOf(
  root: string,
  units: readonly { path: string; language: LanguageTable }[],
  manifests: ReadonlyMap<string, string>,
): Package[] {
  const forms: Record<string, [file: string, name: RegExp]> = {
    Go: ["go.mod", /^module\s+(\S+)/mu],
    Dart: ["pubspec.yaml", /^name:\s*["']?(\w+)/mu],
    Rust: ["Cargo.toml", /^\[package\][^[]*?^name\s*=\s*"([\w-]+)"/msu],
  };
  const found: Package[] = [];
  const files = new Set(units.map((unit) => unit.path));
  for (const [language, [file, pattern]] of Object.entries(forms)) {
    const folders = new Set<string>();
    for (const unit of units) {
      if (unit.language.name !== language) continue;
      for (
        let folder = path.posix.dirname(unit.path);
        !folders.has(folder);
        folder = path.posix.dirname(folder)
      )
        folders.add(folder);
    }
    for (const folder of folders) {
      const place = path.posix.join(folder, file);
      const real = path.join(root, place);
      const text =
        manifests.get(place) ??
        (existsSync(real) ? readFileSync(real, "utf8") : "");
      const name = pattern.exec(text)?.[1];
      if (!name) continue;
      if (language !== "Rust") found.push({ language, name, folder });
      else {
        const library =
          /^\[lib\][^[]*?^name\s*=\s*"([\w-]+)"/msu.exec(text)?.[1] ?? name;
        const source = path.posix.join(folder, "src");
        found.push({
          language,
          name: library.replaceAll("-", "_"),
          folder:
            files.has(`${source}/lib.rs`) || files.has(`${source}/main.rs`)
              ? source
              : folder,
        });
      }
    }
  }
  // The longest name first: a module may live inside another.
  return found.sort((a, b) => b.name.length - a.name.length);
}

function spaceOf(
  file: string,
  language: LanguageTable,
  files: ReadonlySet<string>,
): string {
  if (language.space === "file") return file;
  if (language.space === "folder") return path.posix.dirname(file);
  if (language.space !== "crate") return "";
  for (
    let folder = path.posix.dirname(file);
    ;
    folder = path.posix.dirname(folder)
  ) {
    const base = folder === "." ? "" : `${folder}/`;
    if (files.has(`${base}lib.rs`) || files.has(`${base}main.rs`)) {
      const inner = file
        .slice(base.length)
        .replace(/(?:^|\/)mod\.rs$|\.rs$/u, "");
      return `${folder}|${/^(?:lib|main)$/u.test(inner) ? "" : inner.replaceAll("/", "::")}`;
    }
    if (folder === ".") return `${file}|`;
  }
}

/** A header does not say which of the C languages it is for; its text does. */
function dialect(text: string): string | undefined {
  if (/^\s*@(?:interface|protocol|class|import)\b/mu.test(text))
    return "Objective-C";
  return /^\s*(?:namespace\s+\w|template\s*<|(?:public|private|protected)\s*:|class\s+\w+[^;]*$|using\s+\w)|\bstd::|\bvirtual\b/mu.test(
    text,
  )
    ? "C++"
    : undefined;
}

function fileDocumentation(scanner: Scanner): string | undefined {
  const comment = scanner.opening.find(
    ({ text }) => !NOT_OF_THE_FILE.test(text),
  );
  const [first] = scanner.tokens;
  if (!comment) return undefined;
  const own =
    !first ||
    first.line > comment.to + 1 ||
    first.t === "pre" ||
    /^(?:\/\/!|\/\*!)/u.test(comment.text) ||
    /^(?:package|import|use|using|namespace|module|library|require|require_relative|from|source|set|syntax|pragma|mod|extern|param)$/iu.test(
      first.v,
    );
  return own ? documentation(comment.text) : undefined;
}

/**
 * Any language of the table, read by its names: it has no types, so a use
 * counts only when its name can be nothing else, and the rest is a number.
 */
export function genericExtractor(): LanguageExtractor {
  const byExtension = new Map(
    LANGUAGES.flatMap((language) =>
      language.extensions.map((extension) => [extension, language] as const),
    ),
  );
  const byLanguage = new Map(
    LANGUAGES.map((language) => [language.name, language]),
  );
  /** Headers, once their text has told what they are. */
  const headers = new Map<string, string>();
  return {
    language: "Other",
    reading: "names",
    languageOf: (file) =>
      headers.get(file) ??
      byExtension.get(path.posix.extname(file))?.name ??
      "Other",
    extensions: [...byExtension.keys()],
    async extract({ root, files, manifests }): Promise<Extraction> {
      const ledger = new Ledger();
      const known = files.flatMap((file) => {
        const extension = path.posix.extname(file.path);
        let language = byExtension.get(extension);
        if (extension === ".h") {
          const name = dialect(file.text);
          if (name) {
            headers.set(file.path, name);
            language = byLanguage.get(name);
          }
        }
        return language ? [{ ...file, language }] : [];
      });
      const paths = new Set(known.map((file) => file.path));
      const units: Unit[] = [];
      for (const { path: file, text, language } of known) {
        try {
          const scanner = new Scanner(text, language);
          const doc = fileDocumentation(scanner);
          if (doc) ledger.docs.set(file, doc);
          units.push(
            readUnit(
              file,
              text,
              language,
              scanner,
              spaceOf(file, language, paths),
            ),
          );
        } catch (error) {
          ledger.gaps.push(
            `${file}: not read (${error instanceof Error ? error.message : String(error)})`,
          );
        }
      }
      new Linker(units, ledger, packagesOf(root, units, manifests)).link();
      return ledger.extraction();
    },
  };
}

function readUnit(
  file: string,
  text: string,
  language: LanguageTable,
  scanner: Scanner,
  space: string,
): Unit {
  const { tokens } = scanner;
  // Short texts stay, for the imports and names written as one.
  const strings = scanner.strings.filter(
    ([from, to]) => !/^[\w .,/:@$\\~+-]{1,400}$/u.test(text.slice(from, to)),
  );
  const without = [...scanner.comments, ...scanner.templates];
  const unit: Unit = {
    path: file,
    text,
    language,
    family: language.family ?? language.name,
    tokens,
    ...pair(tokens, language),
    within: new Int32Array(tokens.length).fill(-1),
    quiet: new Uint8Array(tokens.length),
    code: blank(text, without),
    // A directive in the middle of a declaration does not break it.
    mask: blank(text, [
      ...without,
      ...strings,
      ...tokens
        .filter(({ t }) => t === "pre")
        .map(({ at, to }): [number, number] => [at, to]),
    ]),
    defs: [],
    space,
    namespaces: new Set(),
    imports: [],
    names: new Map(),
    opened: new Set(),
    passes: new Set(),
    templates: scanner.templates,
    test: isTestPath(file) || /_(?:test|spec)\.\w+$|Tests?\.\w+$/u.test(file),
  };
  new Reader(unit).read();
  return unit;
}
