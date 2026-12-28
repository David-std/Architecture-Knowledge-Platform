import type {
  EdgeKind,
  Extraction,
  MapEdge,
  MapSymbol,
  SymbolKind,
} from "./model.js";

export type TokenType =
  | "id"
  | "num"
  | "str"
  | "char"
  | "op"
  /** Python only: end of a statement, one level in, one level out. */
  | "line"
  | "in"
  | "out"
  | "end";

export interface Token {
  t: TokenType;
  v: string;
  at: number;
  to: number;
  line: number;
  /** It is the first of its line. */
  fresh: boolean;
  /** The documentation comment right before it. */
  doc?: string;
  /** The expressions inside a string template. */
  parts?: Token[][];
}

const WORD = /[\p{ID_Start}_$][\p{ID_Continue}$]*/uy;
/** The fraction of "1." may be empty; "1..2" and "1.name" have none. */
const NUMBER =
  /0[xX][\da-fA-F_]*(?:\.[\da-fA-F_]*)?[pP][+-]?\d+[fFdD]?|\d[\d_]*\.(?:[eE][+-]?\d+[fFdDjJ]?|(?![\p{ID_Start}_.\d]))|0[xX][\da-fA-F_]+[lLuU]*|0[oO][0-7_]+|0[bB][01_]+[lLuU]*|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?[fFdDlLuUjJ]*/uy;
// ">" always comes alone: "List<List<X>>" closes two lists, it does not shift.
const JVM_OPERATOR =
  /\.\.\.|\.\.<|===|!==|<<=|->|::|\+\+|--|&&|\|\||==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<|\?\.|\?:|!!|\.\.|[\s\S]/uy;
const PYTHON_OPERATOR =
  /\*\*=|\/\/=|<<=|>>=|\.\.\.|->|:=|\*\*|\/\/|<<|>>|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|@=|[\s\S]/uy;

const read = (pattern: RegExp, text: string, at: number): string | null => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? null;
};

const isDigit = (code: number) => code >= 48 && code <= 57;

/** Walks a text once; a template inside a string goes through the same walk. */
class Scanner {
  at = 0;
  line = 1;
  /** What stands before the first declaration, for the comment of the file. */
  opening: { text: string; to: number } | null = null;

  constructor(
    readonly text: string,
    readonly language: "java" | "kotlin" | "python",
  ) {
    if (text.charCodeAt(0) === 0xfeff) this.at = 1;
    if (text.startsWith("#!", this.at)) this.skipLine();
  }

  private skipLine(): void {
    const end = this.text.indexOf("\n", this.at);
    this.at = end < 0 ? this.text.length : end;
  }

  private count(from: number, to: number): void {
    for (
      let next = this.text.indexOf("\n", from);
      next >= 0 && next < to;
      next = this.text.indexOf("\n", next + 1)
    )
      this.line += 1;
  }

  /** The tokens up to the end, or to the "}" that closes a template. */
  jvm(nested: boolean): Token[] {
    const { text } = this;
    const tokens: Token[] = [];
    let depth = 0;
    let fresh = true;
    let doc: string | undefined;
    const push = (t: TokenType, v: string, from: number, line: number) => {
      const token: Token = { t, v, at: from, to: this.at, line, fresh };
      if (doc) token.doc = doc;
      doc = undefined;
      fresh = false;
      tokens.push(token);
      return token;
    };
    while (this.at < text.length) {
      const from = this.at;
      const { line } = this;
      const code = text.charCodeAt(from);
      if (code === 10) {
        this.line += 1;
        this.at += 1;
        fresh = true;
        continue;
      }
      if (code <= 32 || code === 0xa0) {
        this.at += 1;
        continue;
      }
      if (code === 47 && text[from + 1] === "/") {
        this.skipLine();
        if (!nested && !tokens.length && !this.opening)
          this.opening = { text: text.slice(from, this.at), to: this.at };
        continue;
      }
      if (code === 47 && text[from + 1] === "*") {
        this.at = this.commentEnd(from);
        this.count(from, this.at);
        const said = text.slice(from, this.at);
        if (said.startsWith("/**") && said.length > 5) doc = said;
        if (!nested && !tokens.length && !this.opening)
          this.opening = { text: said, to: this.at };
        continue;
      }
      if (code === 34) {
        const parts = this.jvmString();
        const token = push("str", "", from, line);
        if (parts.length) token.parts = parts;
        continue;
      }
      if (code === 39) {
        this.at += 1;
        while (this.at < text.length && text[this.at] !== "'") {
          if (text[this.at] === "\n") break;
          this.at += text[this.at] === "\\" ? 2 : 1;
        }
        this.at += 1;
        push("char", "", from, line);
        continue;
      }
      if (
        isDigit(code) ||
        (code === 46 &&
          isDigit(text.charCodeAt(from + 1)) &&
          text[from - 1] !== ".")
      ) {
        const value = read(NUMBER, text, from) ?? text[from]!;
        this.at += value.length;
        push("num", value, from, line);
        continue;
      }
      if (code === 96) {
        const end = text.indexOf("`", from + 1);
        this.at = end < 0 ? text.length : end + 1;
        push("id", text.slice(from + 1, this.at - 1), from, line);
        continue;
      }
      const word = read(WORD, text, from);
      if (word) {
        this.at += word.length;
        push("id", word, from, line);
        continue;
      }
      if (nested && code === 125 && depth === 0) break;
      const sign = read(JVM_OPERATOR, text, from)!;
      this.at += sign.length;
      if (sign === "{") depth += 1;
      else if (sign === "}") depth -= 1;
      push("op", sign, from, line);
    }
    push("end", "", this.at, this.line).fresh = true;
    return tokens;
  }

  private commentEnd(from: number): number {
    const { text } = this;
    if (this.language === "java") {
      const end = text.indexOf("*/", from + 2);
      return end < 0 ? text.length : end + 2;
    }
    let depth = 0;
    for (let at = from; at < text.length; at += 1) {
      if (text[at] === "/" && text[at + 1] === "*") {
        depth += 1;
        at += 1;
      } else if (text[at] === "*" && text[at + 1] === "/") {
        depth -= 1;
        at += 1;
        if (!depth) return at + 1;
      }
    }
    return text.length;
  }

  private jvmString(): Token[][] {
    const { text } = this;
    const kotlin = this.language === "kotlin";
    const block = text.startsWith('"""', this.at);
    const parts: Token[][] = [];
    this.at += block ? 3 : 1;
    while (this.at < text.length) {
      const sign = text[this.at]!;
      if (sign === "\n") {
        // A plain string never crosses a line: the text is broken here.
        if (!block) return parts;
        this.line += 1;
        this.at += 1;
      } else if (sign === "\\" && !(kotlin && block)) {
        // In a text block it may join two lines.
        if (block && text[this.at + 1] === "\n") this.line += 1;
        this.at += 2;
      } else if (block && text.startsWith('"""', this.at)) {
        this.at += 3;
        while (text[this.at] === '"') this.at += 1;
        return parts;
      } else if (!block && sign === '"') {
        this.at += 1;
        return parts;
      } else if (kotlin && sign === "$" && text[this.at + 1] === "{") {
        this.at += 2;
        parts.push(this.jvm(true));
        this.at += 1;
      } else if (kotlin && sign === "$") {
        const word = read(WORD, text, this.at + 1)?.split("$")[0];
        const from = this.at + 1;
        this.at = from + (word?.length ?? 0);
        if (word) {
          const { line } = this;
          parts.push([
            { t: "id", v: word, at: from, to: this.at, line, fresh: false },
            { t: "end", v: "", at: this.at, to: this.at, line, fresh: true },
          ]);
        }
      } else this.at += 1;
    }
    return parts;
  }

  /** The tokens of a module, or of one expression inside an f-string. */
  python(nested: boolean): Token[] {
    const { text } = this;
    const tokens: Token[] = [];
    const levels = [0];
    let depth = 0;
    let fresh = !nested;
    const push = (t: TokenType, v: string, from: number, line: number) => {
      const token: Token = { t, v, at: from, to: this.at, line, fresh };
      fresh = false;
      tokens.push(token);
      return token;
    };
    while (this.at < text.length) {
      if (fresh && depth === 0 && !nested) {
        let width = 0;
        for (; this.at < text.length; this.at += 1) {
          const sign = text[this.at];
          if (sign === " ") width += 1;
          else if (sign === "\t") width += 8 - (width % 8);
          else if (sign === "\f") width = 0;
          else break;
        }
        const next = text[this.at];
        if (next === "#") {
          this.skipLine();
          continue;
        }
        if (next === "\n" || next === "\r") {
          if (next === "\n") this.line += 1;
          this.at += 1;
          continue;
        }
        if (next === undefined) break;
        if (width > levels.at(-1)!) {
          levels.push(width);
          push("in", "", this.at, this.line);
        }
        while (width < levels.at(-1)!) {
          levels.pop();
          push("out", "", this.at, this.line);
        }
        fresh = false;
      }
      const from = this.at;
      const { line } = this;
      const code = text.charCodeAt(from);
      if (code === 10) {
        if (depth === 0 && !nested) {
          if (tokens.length && tokens.at(-1)!.t !== "line")
            push("line", "", from, line);
          fresh = true;
        }
        this.at += 1;
        this.line += 1;
        continue;
      }
      if (code <= 32) {
        this.at += 1;
        continue;
      }
      if (code === 35) {
        this.skipLine();
        continue;
      }
      if (code === 92) {
        const end = text.indexOf("\n", from);
        this.at = end < 0 ? text.length : end + 1;
        this.line += 1;
        continue;
      }
      if (code === 34 || code === 39) {
        this.pythonString("", from, line, push);
        continue;
      }
      if (
        isDigit(code) ||
        (code === 46 && isDigit(text.charCodeAt(from + 1)))
      ) {
        const value = read(NUMBER, text, from) ?? text[from]!;
        this.at += value.length;
        // "1." and "1_000j": what is left of a number says nothing.
        if (text[this.at] === "." && !value.includes(".")) this.at += 1;
        push("num", value, from, line);
        continue;
      }
      const word = read(WORD, text, from);
      if (word) {
        this.at += word.length;
        const quote = text[this.at];
        if ((quote === '"' || quote === "'") && /^[a-z]{1,2}$/iu.test(word))
          this.pythonString(word.toLowerCase(), from, line, push);
        else push("id", word, from, line);
        continue;
      }
      if (nested && depth === 0) {
        if (code === 125 || code === 58) break;
        if (code === 33 && text[from + 1] !== "=") break;
      }
      const sign = read(PYTHON_OPERATOR, text, from)!;
      this.at += sign.length;
      if ("([{".includes(sign)) depth += 1;
      else if (")]}".includes(sign)) depth = Math.max(0, depth - 1);
      push("op", sign, from, line);
    }
    if (!nested) {
      if (tokens.length && tokens.at(-1)!.t !== "line")
        push("line", "", this.at, this.line);
      while (levels.pop()) push("out", "", this.at, this.line);
    }
    push("end", "", this.at, this.line);
    return tokens;
  }

  private pythonString(
    prefix: string,
    from: number,
    line: number,
    push: (t: TokenType, v: string, from: number, line: number) => Token,
  ): void {
    const { text } = this;
    const quote = text[this.at]!;
    const block = text.startsWith(quote.repeat(3), this.at);
    const close = block ? quote.repeat(3) : quote;
    const template = /[ft]/u.test(prefix);
    const parts: Token[][] = [];
    this.at += close.length;
    const start = this.at;
    let end = -1;
    // Depth of format specifications, whose text may hold more expressions.
    let formats = 0;
    while (this.at < text.length) {
      const sign = text[this.at]!;
      if (text.startsWith(close, this.at)) {
        end = this.at;
        this.at += close.length;
        break;
      }
      if (sign === "\n") {
        if (!block) break;
        this.line += 1;
        this.at += 1;
      } else if (sign === "\\") {
        // The new line of Windows is two characters, and the "{" of an
        // expression keeps its meaning.
        const next = text.startsWith("\r\n", this.at + 1)
          ? "\r\n"
          : (text[this.at + 1] ?? "");
        if (next.endsWith("\n")) this.line += 1;
        this.at += template && next === "{" ? 1 : 1 + next.length;
      } else if (
        template &&
        sign === "{" &&
        text[this.at + 1] === "{" &&
        !formats
      )
        this.at += 2;
      else if (template && sign === "{") {
        this.at += 1;
        parts.push(this.python(true));
        if (text[this.at] === "!")
          while (/[!\w]/u.test(text[this.at] ?? "")) this.at += 1;
        if (text[this.at] === ":") formats += 1;
        this.at += 1;
      } else if (formats && sign === "}") {
        formats -= 1;
        this.at += 1;
      } else this.at += 1;
    }
    const token = push(
      "str",
      template || prefix.includes("b")
        ? ""
        : text.slice(start, end < 0 ? this.at : end),
      from,
      line,
    );
    if (parts.length) token.parts = parts;
  }
}

export function scan(
  text: string,
  language: "java" | "kotlin" | "python",
): { tokens: Token[]; opening: { text: string; to: number } | null } {
  const scanner = new Scanner(text, language);
  const tokens =
    language === "python" ? scanner.python(false) : scanner.jvm(false);
  return { tokens, opening: scanner.opening };
}

/** For every bracket, the position of the one that closes it; -1 if none. */
export function pairs(tokens: readonly Token[]): Int32Array {
  const closes = new Int32Array(tokens.length).fill(-1);
  const open: number[] = [];
  tokens.forEach(({ t, v }, index) => {
    if (t !== "op") return;
    if (v === "(" || v === "[" || v === "{") open.push(index);
    else if (v === ")" || v === "]" || v === "}") {
      const start = open.pop();
      if (start !== undefined) closes[start] = index;
    }
  });
  return closes;
}

/** The parser found something it cannot read; the caller skips over it. */
export class Unreadable extends Error {}

/** A declaration on one line, without comments, and not longer than useful. */
export function oneLine(text: string): string {
  const line = text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

export interface Declaration {
  file: string;
  /** The symbol it is a member of. */
  owner?: string | undefined;
  name: string;
  kind: SymbolKind;
  line: number;
  end: number;
  exported: boolean;
  signature?: string | undefined;
  doc?: string | undefined;
}

/** What a reader gathers: symbols with unique ids and edges without repeats. */
export class Ledger {
  readonly symbols = new Map<string, Omit<MapSymbol, "rank" | "hash">>();
  private readonly edges = new Map<string, MapEdge>();
  private readonly outside = new Map<string, Set<string>>();
  readonly docs = new Map<string, string>();
  readonly gaps: string[] = [];

  declare(given: Declaration): string {
    const owner = given.owner ? this.symbols.get(given.owner) : undefined;
    const name = owner ? `${owner.name}.${given.name}` : given.name;
    let id = `${given.file}#${name}`;
    if (this.symbols.has(id)) id += `@${given.line}`;
    while (this.symbols.has(id)) id += "'";
    this.symbols.set(id, {
      id,
      file: given.file,
      name,
      kind: given.kind,
      line: given.line,
      end: given.end,
      exported: given.exported,
      ...(given.signature ? { signature: given.signature } : {}),
      ...(given.doc ? { doc: given.doc } : {}),
      ...(owner ? { owner: owner.id } : {}),
    });
    return id;
  }

  edge(from: string, to: string, kind: EdgeKind, line: number): void {
    if (from === to) return;
    const key = `${from}\0${to}\0${kind}`;
    const known = this.edges.get(key);
    if (!known) this.edges.set(key, { from, to, kind, lines: [line] });
    else if (!known.lines.includes(line)) known.lines.push(line);
  }

  library(file: string, name: string): void {
    const known = this.outside.get(file);
    if (known) known.add(name);
    else this.outside.set(file, new Set([name]));
  }

  extraction(): Extraction {
    for (const { lines } of this.edges.values())
      lines.sort((left, right) => left - right);
    return {
      symbols: [...this.symbols.values()],
      edges: [...this.edges.values()],
      libraries: new Map(
        [...this.outside].map(([file, names]) => [file, [...names].sort()]),
      ),
      docs: this.docs,
      gaps: this.gaps,
    };
  }
}
