import {
  firstSentence,
  type EdgeKind,
  type Extraction,
  type LanguageExtractor,
  type SourceFile,
  type SymbolKind,
} from "./model.js";
import {
  Ledger,
  oneLine,
  pairs,
  scan,
  Unreadable,
  type Token,
} from "./scan.js";
import { readManifest } from "./technologies.js";

/* ---------------------------------------------------------------- syntax */

interface Arg {
  e: Node;
  n?: string;
  star?: boolean;
}
interface Param {
  n: string;
  t: Node | null;
  def: Node | null;
  l: number;
  star: "" | "*" | "**";
  /** It can only be given by name. */
  named: boolean;
}
interface Fn {
  name: string;
  l: number;
  end: number;
  tps: string[];
  ps: Param[];
  ret: Node | null;
  body: Node[];
  notes: Node[];
  waits: boolean;
  sig: string;
  mod: Mod;
  cls: Cls | null;
  id?: string;
  /** The names around it, for a function inside another. */
  up?: Scope;
  gives?: Type;
  busy?: boolean;
  /** Attributes its body gives to `self`. */
  sets?: Map<string, Type>;
}
interface Cls {
  name: string;
  l: number;
  end: number;
  bases: Arg[];
  body: Node[];
  notes: Node[];
  tps: string[];
  mod: Mod;
  outer: Cls | null;
  id?: string;
  up?: Scope;
  names: Map<string, Bound>;
  fns: Fn[];
  inner: Cls[];
  above?: Array<{ c: Cls; map: Map<string, Type> }>;
  /** Part of what it inherits is declared outside the repository. */
  opaque?: boolean;
  busy?: boolean;
}
type Bound =
  | { k: "fn"; f: Fn; all: Fn[] }
  | { k: "cls"; c: Cls }
  | {
      k: "value";
      l: number;
      t: Node | null;
      e: Node | null;
      id?: string;
      gives?: Type;
      busy?: boolean;
    }
  | {
      k: "import";
      from: string[];
      dots: number;
      name: string | null;
      l: number;
    };

type Node =
  | { k: "name"; n: string; l: number }
  | { k: "dot"; o: Node; n: string; l: number }
  | { k: "call"; f: Node; a: Arg[]; l: number }
  | { k: "at"; o: Node; i: Node[]; l: number }
  | { k: "str"; v: string; parts: Node[]; l: number }
  | { k: "lit"; t: string }
  | { k: "seq"; of: "tuple" | "list" | "set"; items: Node[] }
  | { k: "dict"; items: Array<[Node | null, Node]> }
  | {
      k: "each";
      of: "list" | "set" | "dict" | "Iterator";
      e: Node[];
      gens: Array<{ to: Node; from: Node; ifs: Node[]; waits: boolean }>;
    }
  | { k: "lambda"; ps: Param[]; e: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "un"; op: string; a: Node }
  | { k: "cond"; c: Node; a: Node; b: Node }
  | { k: "walrus"; n: string; e: Node }
  | { k: "star"; e: Node }
  | { k: "yield"; e: Node | null; from: boolean }
  /* statements */
  | {
      k: "set";
      to: Node[];
      t: Node | null;
      e: Node | null;
      op: string;
      l: number;
    }
  | { k: "return"; e: Node | null }
  /** `loop`: it goes on after the loop, not out of the function. */
  | { k: "leave"; parts: Node[]; loop?: boolean }
  | { k: "assert"; parts: Node[] }
  | { k: "do"; parts: Node[] }
  | { k: "if"; c: Node; a: Node[]; b: Node[] }
  | { k: "while"; c: Node; a: Node[]; b: Node[] }
  | { k: "for"; to: Node; from: Node; a: Node[]; b: Node[]; waits: boolean }
  | {
      k: "try";
      a: Node[];
      on: Array<{ t: Node | null; n: string; many: boolean; a: Node[] }>;
      b: Node[];
    }
  | {
      k: "with";
      items: Array<{ e: Node; to: Node | null }>;
      a: Node[];
      waits: boolean;
    }
  | {
      k: "match";
      s: Node;
      cases: Array<{ p: Pattern; guard: Node | null; a: Node[] }>;
    }
  | { k: "def"; f: Fn }
  | { k: "class"; c: Cls }
  | {
      k: "import";
      names: Array<[string, Bound & { k: "import" }]>;
      star: string[] | null;
      dots: number;
      l: number;
    };

type Pattern =
  | { k: "any"; n: string | null }
  | { k: "value"; e: Node }
  | { k: "of"; t: Node; ps: Pattern[]; named: Array<[string, Pattern]> }
  | { k: "many"; ps: Pattern[] }
  | { k: "or"; ps: Pattern[] }
  | { k: "as"; p: Pattern; n: string };

interface Mod {
  path: string;
  /** Its folder, and its own name as an import would say it. */
  parts: string[];
  known: boolean;
  body: Node[];
  names: Map<string, Bound>;
  stars: Array<{ from: string[]; dots: number }>;
  failures: number;
  doc?: string | undefined;
}

const RESERVED = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);
const ASSIGN = new Set(
  "= += -= *= /= //= %= **= &= |= ^= <<= >>= @=".split(" "),
);
const LEVELS: ReadonlyMap<string, number> = new Map(
  ["|", "^", "&", "<< >>", "+ -", "* / // % @"].flatMap((signs, level) =>
    signs.split(" ").map((sign) => [sign, level] as const),
  ),
);

class Parser {
  private i = 0;
  private readonly closes: Int32Array;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly text: string,
    private readonly mod: Mod,
  ) {
    this.closes = pairs(tokens);
  }

  private get tk(): Token {
    return this.tokens[this.i]!;
  }
  /** What comes now; a call, because reading moves on. */
  private sort(): Token["t"] {
    return this.tk.t;
  }
  private peek(ahead = 1): Token {
    return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)]!;
  }
  private is(v: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.v === v && (token.t === "op" || token.t === "id");
  }
  private eat(v: string): boolean {
    if (!this.is(v)) return false;
    this.i += 1;
    return true;
  }
  private fail(): never {
    throw new Unreadable(`${this.mod.path}:${this.tk.line}`);
  }
  private need(v: string): void {
    if (!this.eat(v)) this.fail();
  }
  private id(): string {
    const { t, v } = this.tk;
    if (t !== "id" || RESERVED.has(v)) this.fail();
    this.i += 1;
    return v;
  }

  module(): Node[] {
    const found: Node[] = [];
    while (this.tk.t !== "end") this.statement(found, null);
    return found;
  }

  /** What cannot be read is skipped with everything inside it. */
  private statement(into: Node[], cls: Cls | null): void {
    const start = this.i;
    try {
      this.oneStatement(into, cls);
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      this.mod.failures += 1;
      this.i = start;
      while (this.sort() !== "line" && this.sort() !== "end") this.i += 1;
      if (this.sort() === "line") this.i += 1;
      if (this.sort() !== "in") return;
      let depth = 0;
      do {
        if (this.sort() === "in") depth += 1;
        if (this.sort() === "out") depth -= 1;
        this.i += 1;
      } while (depth > 0 && this.sort() !== "end");
    }
  }

  private block(cls: Cls | null = null): Node[] {
    const found: Node[] = [];
    this.need(":");
    if (this.sort() !== "line") {
      this.simple(found);
      return found;
    }
    this.i += 1;
    if (this.sort() !== "in") this.fail();
    this.i += 1;
    while (this.sort() !== "out" && this.sort() !== "end")
      this.statement(found, cls);
    if (this.sort() === "out") this.i += 1;
    return found;
  }
  private endOf(): number {
    let at = this.i - 1;
    while (at > 0 && ["line", "in", "out"].includes(this.tokens[at]!.t))
      at -= 1;
    return this.lineOf(this.tokens[at]!.to, this.tokens[at]!);
  }
  /** A text over several lines ends below where it starts. */
  private lineOf(to: number, token: Token): number {
    if (token.t !== "str") return token.line;
    return token.line + this.text.slice(token.at, to).split("\n").length - 1;
  }

  private oneStatement(into: Node[], cls: Cls | null): void {
    const { v, t } = this.tk;
    if (t === "line" || t === "in" || t === "out") {
      this.i += 1;
      return;
    }
    if (t === "op" && v === "@") {
      into.push(this.declaration(cls));
      return;
    }
    if (t === "id") {
      const waits = v === "async";
      const word = waits ? this.peek().v : v;
      if (word === "def" || word === "class") {
        into.push(this.declaration(cls));
        return;
      }
      const found = this.compound(word, waits);
      if (found) {
        into.push(found);
        return;
      }
    }
    this.simple(into);
  }

  private compound(word: string, waits: boolean): Node | null {
    if (waits && word !== "for" && word !== "with") return null;
    const start = this.i;
    switch (word) {
      case "if":
      case "while": {
        this.i += 1;
        const c = this.named();
        const a = this.block();
        let b: Node[] = [];
        if (word === "if" && this.is("elif")) b = [this.compound2()];
        else if (this.eat("else")) b = this.block();
        return { k: word, c, a, b };
      }
      case "for": {
        this.i += waits ? 2 : 1;
        const to = this.targets();
        this.need("in");
        const from = this.items();
        const a = this.block();
        return {
          k: "for",
          to,
          from,
          a,
          b: this.eat("else") ? this.block() : [],
          waits,
        };
      }
      case "try": {
        this.i += 1;
        const a = this.block();
        const on: Array<{
          t: Node | null;
          n: string;
          many: boolean;
          a: Node[];
        }> = [];
        const b: Node[] = [];
        for (;;) {
          if (this.eat("except")) {
            const many = this.eat("*");
            const type = this.is(":") ? null : this.items();
            const n = this.eat("as") ? this.id() : "";
            on.push({ t: type, n, many, a: this.block() });
          } else if (this.eat("else") || this.eat("finally"))
            b.push(...this.block());
          else return { k: "try", a, on, b };
        }
      }
      case "with": {
        this.i += waits ? 2 : 1;
        const close = this.is("(") ? this.closes[this.i]! : -1;
        const wrapped = close >= 0 && this.tokens[close + 1]!.v === ":";
        if (wrapped) this.i += 1;
        const items: Array<{ e: Node; to: Node | null }> = [];
        do {
          if (this.is(")")) break;
          const e = this.expr();
          items.push({ e, to: this.eat("as") ? this.target() : null });
        } while (this.eat(","));
        if (wrapped) this.need(")");
        return { k: "with", items, a: this.block(), waits };
      }
      case "match": {
        // `match` is only a word of the language when a block of cases follows.
        const next = this.peek();
        if (
          next.t === "line" ||
          (next.t === "op" && !["(", "[", "{", "-", "*"].includes(next.v))
        )
          return null;
        this.i += 1;
        try {
          const s = this.items();
          if (
            this.is(":") &&
            this.peek().t === "line" &&
            this.peek(2).t === "in" &&
            this.is("case", 3)
          )
            return this.cases(s);
        } catch (error) {
          if (!(error instanceof Unreadable)) throw error;
        }
        this.i = start;
        return null;
      }
      default:
        return null;
    }
  }
  /** `elif` reads as an `if` inside the `else`. */
  private compound2(): Node {
    return this.compound("if", false)!;
  }

  private cases(s: Node): Node {
    const cases: Array<{ p: Pattern; guard: Node | null; a: Node[] }> = [];
    this.i += 3;
    while (this.eat("case")) {
      const ps: Pattern[] = [];
      do {
        if (this.is(":") || this.is("if")) break;
        ps.push(this.pattern());
      } while (this.eat(","));
      const p: Pattern = ps.length === 1 ? ps[0]! : { k: "many", ps };
      const guard = this.eat("if") ? this.named() : null;
      cases.push({ p, guard, a: this.block() });
    }
    if (this.tk.t === "out") this.i += 1;
    return { k: "match", s, cases };
  }
  private pattern(): Pattern {
    const ps = [this.closedPattern()];
    while (this.eat("|")) ps.push(this.closedPattern());
    const p: Pattern = ps.length === 1 ? ps[0]! : { k: "or", ps };
    return this.eat("as") ? { k: "as", p, n: this.id() } : p;
  }
  private closedPattern(): Pattern {
    if (this.eat("*") || this.eat("**")) return { k: "any", n: this.id() };
    if (this.is("(") || this.is("[")) {
      const close = this.is("(") ? ")" : "]";
      this.i += 1;
      const ps: Pattern[] = [];
      while (!this.is(close)) {
        ps.push(this.pattern());
        if (!this.eat(",")) break;
      }
      this.need(close);
      return ps.length === 1 && close === ")" ? ps[0]! : { k: "many", ps };
    }
    if (this.eat("{")) {
      const ps: Pattern[] = [];
      while (!this.is("}")) {
        if (this.eat("**")) ps.push({ k: "any", n: this.id() });
        else {
          this.binary(0);
          this.need(":");
          ps.push(this.pattern());
        }
        if (!this.eat(",")) break;
      }
      this.need("}");
      return { k: "many", ps };
    }
    if (this.tk.t === "id" && !RESERVED.has(this.tk.v)) {
      if (!this.is(".", 1) && !this.is("(", 1)) {
        const n = this.id();
        return { k: "any", n: n === "_" ? null : n };
      }
      let t: Node = { k: "name", l: this.tk.line, n: this.id() };
      while (this.eat("."))
        t = { k: "dot", o: t, l: this.tk.line, n: this.id() };
      if (!this.eat("(")) return { k: "value", e: t };
      const ps: Pattern[] = [];
      const named: Array<[string, Pattern]> = [];
      while (!this.is(")")) {
        if (this.tk.t === "id" && this.is("=", 1)) {
          const n = this.id();
          this.i += 1;
          named.push([n, this.pattern()]);
        } else ps.push(this.pattern());
        if (!this.eat(",")) break;
      }
      this.need(")");
      return { k: "of", t, ps, named };
    }
    return { k: "value", e: this.binary(1) };
  }

  /* declarations */

  private declaration(cls: Cls | null): Node {
    const first = this.tk;
    const notes: Node[] = [];
    while (this.eat("@")) {
      notes.push(this.named());
      if (this.tk.t !== "line") this.fail();
      this.i += 1;
    }
    const start = this.tk.at;
    const waits = this.eat("async");
    if (this.eat("def")) {
      const f: Fn = {
        name: this.id(),
        l: first.line,
        end: 0,
        tps: [],
        ps: [],
        ret: null,
        body: [],
        notes,
        waits,
        sig: "",
        mod: this.mod,
        cls,
      };
      if (this.is("[")) f.tps = this.typeParams();
      this.need("(");
      f.ps = this.params(")");
      this.need(")");
      if (this.eat("->")) f.ret = this.expr();
      f.sig = oneLine(
        this.text.slice(start, this.tk.at).replace(/#[^\n]*/gu, ""),
      );
      f.body = this.block();
      f.end = this.endOf();
      return { k: "def", f };
    }
    this.need("class");
    const c: Cls = {
      name: this.id(),
      l: first.line,
      end: 0,
      bases: [],
      body: [],
      notes,
      tps: [],
      mod: this.mod,
      outer: cls,
      names: new Map(),
      fns: [],
      inner: [],
    };
    if (this.is("[")) c.tps = this.typeParams();
    if (this.is("(")) c.bases = this.args();
    c.body = this.block(c);
    c.end = this.endOf();
    return { k: "class", c };
  }
  private typeParams(): string[] {
    const found: string[] = [];
    this.need("[");
    while (!this.is("]")) {
      if (!this.eat("*")) this.eat("**");
      found.push(this.id());
      if (this.eat(":")) this.expr();
      if (this.eat("=")) this.expr();
      if (!this.eat(",")) break;
    }
    this.need("]");
    return found;
  }
  private params(end: ")" | ":"): Param[] {
    const found: Param[] = [];
    let named = false;
    while (!this.is(end)) {
      if (this.eat("/")) {
        this.eat(",");
        continue;
      }
      const star = this.eat("**") ? "**" : this.eat("*") ? "*" : "";
      if (star === "*") {
        named = true;
        if (this.eat(",")) continue;
      }
      const l = this.tk.line;
      const n = this.id();
      const t = end === ")" && this.eat(":") ? this.starred() : null;
      const def = this.eat("=") ? this.expr() : null;
      found.push({ n, t, def, l, star, named: named && star !== "*" });
      if (!this.eat(",")) break;
    }
    return found;
  }

  private simple(into: Node[]): void {
    do {
      if (this.tk.t === "line") break;
      this.small(into);
    } while (this.eat(";"));
    if (this.tk.t !== "line") this.fail();
    this.i += 1;
  }

  private dotted(): string[] {
    const n = [this.id()];
    while (this.eat(".")) n.push(this.id());
    return n;
  }

  private small(into: Node[]): void {
    const { v, t, line: l } = this.tk;
    const ends = () => this.tk.t === "line" || this.is(";");
    if (t === "id")
      switch (v) {
        case "pass":
        case "break":
        case "continue":
          this.i += 1;
          if (v !== "pass") into.push({ k: "leave", parts: [], loop: true });
          return;
        case "global":
        case "nonlocal":
          while (!ends()) this.i += 1;
          return;
        case "return":
          this.i += 1;
          into.push({ k: "return", e: ends() ? null : this.items() });
          return;
        case "raise": {
          this.i += 1;
          const parts: Node[] = [];
          if (!ends()) parts.push(this.expr());
          if (this.eat("from")) parts.push(this.expr());
          into.push({ k: "leave", parts });
          return;
        }
        case "assert":
        case "del": {
          this.i += 1;
          const parts: Node[] = [];
          do {
            if (!ends()) parts.push(this.named());
          } while (this.eat(","));
          into.push({ k: v === "assert" ? "assert" : "do", parts });
          return;
        }
        case "import": {
          this.i += 1;
          const names: Array<[string, Bound & { k: "import" }]> = [];
          do {
            const from = this.dotted();
            const as = this.eat("as") ? this.id() : null;
            // `import a.b` gives the name `a`, and makes `a.b` reachable.
            names.push([
              as ?? from.join("."),
              { k: "import", from, dots: 0, name: null, l },
            ]);
          } while (this.eat(","));
          into.push({ k: "import", names, star: null, dots: 0, l });
          return;
        }
        case "from":
          into.push(this.fromImport(l));
          return;
        case "type":
          if (this.peek().t === "id" && (this.is("=", 2) || this.is("[", 2))) {
            this.i += 1;
            const to: Node = { k: "name", l, n: this.id() };
            if (this.is("[")) this.typeParams();
            this.need("=");
            into.push({
              k: "set",
              to: [to],
              t: { k: "name", n: "TypeAlias", l },
              e: this.expr(),
              op: "=",
              l,
            });
            return;
          }
      }
    const first = this.items();
    if (this.eat(":")) {
      const type = this.expr();
      const e = this.eat("=") ? this.items() : null;
      into.push({ k: "set", to: [first], t: type, e, op: "=", l });
      return;
    }
    const { v: op, t: sort } = this.tk;
    if (sort !== "op" || !ASSIGN.has(op)) {
      into.push({ k: "do", parts: [first] });
      return;
    }
    const all = [first];
    while (this.tk.t === "op" && ASSIGN.has(this.tk.v)) {
      this.i += 1;
      all.push(this.items());
    }
    into.push({
      k: "set",
      to: all.slice(0, -1),
      t: null,
      e: all.at(-1)!,
      op,
      l,
    });
  }

  private fromImport(l: number): Node {
    this.i += 1;
    let dots = 0;
    while (this.is(".") || this.is("...")) {
      dots += this.tk.v.length;
      this.i += 1;
    }
    const from = this.is("import") ? [] : this.dotted();
    this.need("import");
    if (this.eat("*")) return { k: "import", names: [], star: from, dots, l };
    const wrapped = this.eat("(");
    const names: Array<[string, Bound & { k: "import" }]> = [];
    do {
      if (this.is(")")) break;
      const { line } = this.tk;
      const name = this.id();
      names.push([
        this.eat("as") ? this.id() : name,
        { k: "import", from, dots, name, l: line },
      ]);
    } while (this.eat(","));
    if (wrapped) this.need(")");
    return { k: "import", names, star: null, dots, l };
  }

  /* expressions */

  private starred(): Node {
    return this.eat("*") ? { k: "star", e: this.binary(0) } : this.expr();
  }
  /** One or more expressions with commas between: several make a tuple. */
  private items(): Node {
    const first = this.eat("*")
      ? ({ k: "star", e: this.binary(0) } as Node)
      : this.named();
    if (!this.is(",")) return first;
    const items = [first];
    while (this.eat(",")) {
      const { t, v } = this.tk;
      if (
        t === "line" ||
        t === "end" ||
        (t === "op" && [")", "]", "}", ":", "=", ";"].includes(v)) ||
        (t === "id" && v === "in")
      )
        break;
      items.push(
        this.eat("*") ? { k: "star", e: this.binary(0) } : this.named(),
      );
    }
    return { k: "seq", of: "tuple", items };
  }
  private target(): Node {
    return this.eat("*") ? { k: "star", e: this.binary(0) } : this.binary(0);
  }
  private targets(): Node {
    const items = [this.target()];
    let several = false;
    while (this.eat(",")) {
      several = true;
      if (this.is("in")) break;
      items.push(this.target());
    }
    return several ? { k: "seq", of: "tuple", items } : items[0]!;
  }
  private named(): Node {
    if (this.tk.t === "id" && this.is(":=", 1)) {
      const n = this.id();
      this.i += 1;
      return { k: "walrus", n, e: this.expr() };
    }
    return this.expr();
  }

  expr(): Node {
    if (this.eat("lambda")) {
      const ps = this.params(":");
      this.need(":");
      return { k: "lambda", ps, e: this.expr() };
    }
    if (this.eat("yield")) {
      const from = this.eat("from");
      const { t, v } = this.tk;
      const empty = t === "line" || (t === "op" && [")", "]", "="].includes(v));
      return { k: "yield", from, e: empty ? null : this.items() };
    }
    const a = this.logic("or");
    if (!this.eat("if")) return a;
    const c = this.logic("or");
    this.need("else");
    return { k: "cond", c, a, b: this.expr() };
  }
  private logic(op: "or" | "and"): Node {
    const next = () => (op === "or" ? this.logic("and") : this.not());
    let a = next();
    while (this.eat(op)) a = { k: "bin", op, a, b: next() };
    return a;
  }
  private not(): Node {
    if (this.eat("not")) return { k: "un", op: "not", a: this.not() };
    let a = this.binary(0);
    for (;;) {
      const { v, t } = this.tk;
      let op = "";
      if (t === "op" && ["<", ">", "<=", ">=", "==", "!="].includes(v)) op = v;
      else if (this.is("in") || this.is("is")) op = v;
      else if (this.is("not") && this.is("in", 1)) op = "in";
      if (!op) return a;
      this.i += this.is("not") ? 2 : 1;
      if (op === "is") this.eat("not");
      a = { k: "bin", op, a, b: this.binary(0) };
    }
  }
  private binary(level: number): Node {
    let a = this.unary();
    for (;;) {
      const { v, t } = this.tk;
      const own = t === "op" ? LEVELS.get(v) : undefined;
      if (own === undefined || own < level) return a;
      this.i += 1;
      a = { k: "bin", op: v, a, b: this.binary(own + 1) };
    }
  }
  private unary(): Node {
    const { v, t } = this.tk;
    if (t === "op" && ["-", "+", "~"].includes(v)) {
      this.i += 1;
      return { k: "un", op: v, a: this.unary() };
    }
    const waits = this.is("await") && this.peek().t !== "line";
    if (waits) this.i += 1;
    let a = this.postfix(this.atom());
    if (waits) a = { k: "un", op: "await", a };
    return this.eat("**") ? { k: "bin", op: "**", a, b: this.unary() } : a;
  }

  private postfix(given: Node): Node {
    let e = given;
    for (;;) {
      if (this.is("(")) {
        const { line } = this.tk;
        e = { k: "call", f: e, l: "l" in e ? e.l : line, a: this.args() };
      } else if (this.is("[")) {
        const { line: l } = this.tk;
        this.i += 1;
        const i: Node[] = [];
        while (!this.is("]")) {
          i.push(this.slice());
          if (!this.eat(",")) break;
        }
        this.need("]");
        e = { k: "at", o: e, i, l };
      } else if (this.eat(".")) {
        const { line: l, t } = this.tk;
        if (t !== "id") this.fail();
        e = { k: "dot", o: e, n: this.tk.v, l };
        this.i += 1;
      } else return e;
    }
  }
  private slice(): Node {
    const parts: Node[] = [];
    let cut = false;
    while (!this.is("]") && !this.is(",")) {
      if (this.eat(":")) cut = true;
      else
        parts.push(
          this.eat("*") ? { k: "star", e: this.binary(0) } : this.named(),
        );
    }
    return cut || parts.length !== 1
      ? {
          k: "call",
          f: { k: "name", n: "slice", l: this.tk.line },
          a: parts.map((e) => ({ e })),
          l: this.tk.line,
        }
      : parts[0]!;
  }
  private args(): Arg[] {
    const found: Arg[] = [];
    this.need("(");
    while (!this.is(")")) {
      if (this.eat("*") || this.eat("**"))
        found.push({ e: this.expr(), star: true });
      else if (this.tk.t === "id" && this.is("=", 1)) {
        const n = this.tk.v;
        this.i += 2;
        found.push({ n, e: this.expr() });
      } else {
        const e = this.named();
        const gens = this.gens();
        found.push({
          e: gens ? { k: "each", of: "Iterator", e: [e], gens } : e,
        });
      }
      if (!this.eat(",")) break;
    }
    this.need(")");
    return found;
  }
  private gens(): Array<{
    to: Node;
    from: Node;
    ifs: Node[];
    waits: boolean;
  }> | null {
    const found: Array<{ to: Node; from: Node; ifs: Node[]; waits: boolean }> =
      [];
    while (this.is("for") || (this.is("async") && this.is("for", 1))) {
      const waits = this.eat("async");
      this.i += 1;
      const to = this.targets();
      this.need("in");
      const from = this.logic("or");
      const ifs: Node[] = [];
      while (this.eat("if"))
        ifs.push(
          this.tk.t === "id" && this.is(":=", 1)
            ? this.named()
            : this.logic("or"),
        );
      found.push({ to, from, ifs, waits });
    }
    return found.length ? found : null;
  }

  private atom(): Node {
    const { v, t, line: l } = this.tk;
    if (t === "num") {
      this.i += 1;
      return {
        k: "lit",
        t: /^0x/iu.test(v) || !/[.ej]/iu.test(v) ? "int" : "float",
      };
    }
    if (t === "str") return this.string();
    if (t === "id") {
      if (v === "None" || v === "True" || v === "False") {
        this.i += 1;
        return { k: "lit", t: v === "None" ? "None" : "bool" };
      }
      return { k: "name", n: this.id(), l };
    }
    if (v === "...") {
      this.i += 1;
      return { k: "lit", t: "..." };
    }
    if (v === "(") {
      this.i += 1;
      if (this.eat(")")) return { k: "seq", of: "tuple", items: [] };
      const first = this.eat("*")
        ? ({ k: "star", e: this.binary(0) } as Node)
        : this.named();
      const gens = this.gens();
      if (gens) {
        this.need(")");
        return { k: "each", of: "Iterator", e: [first], gens };
      }
      const items = [first];
      let several = false;
      while (this.eat(",")) {
        several = true;
        if (this.is(")")) break;
        items.push(
          this.eat("*") ? { k: "star", e: this.binary(0) } : this.named(),
        );
      }
      this.need(")");
      return several ? { k: "seq", of: "tuple", items } : first;
    }
    if (v === "[") {
      this.i += 1;
      const items = this.until("]");
      const gens = items.length === 1 ? this.gens() : null;
      this.need("]");
      return gens
        ? { k: "each", of: "list", e: items, gens }
        : { k: "seq", of: "list", items };
    }
    if (v === "{") return this.braces();
    return this.fail();
  }
  private until(end: string): Node[] {
    const items: Node[] = [];
    while (!this.is(end)) {
      items.push(
        this.eat("*") ? { k: "star", e: this.binary(0) } : this.named(),
      );
      if (!this.eat(",")) break;
    }
    return items;
  }
  private braces(): Node {
    this.i += 1;
    const items: Array<[Node | null, Node]> = [];
    while (!this.is("}")) {
      if (this.eat("**")) items.push([null, this.binary(0)]);
      else {
        const key = this.eat("*")
          ? ({ k: "star", e: this.binary(0) } as Node)
          : this.named();
        if (!this.eat(":")) {
          const gens = this.gens();
          const rest = this.eat(",") ? this.until("}") : [];
          this.need("}");
          return gens
            ? { k: "each", of: "set", e: [key], gens }
            : { k: "seq", of: "set", items: [key, ...rest] };
        }
        const value = this.expr();
        const gens = this.gens();
        if (gens) {
          this.need("}");
          return { k: "each", of: "dict", e: [key, value], gens };
        }
        items.push([key, value]);
      }
      if (!this.eat(",")) break;
    }
    this.need("}");
    return { k: "dict", items };
  }
  private string(): Node {
    const { line: l } = this.tk;
    const parts: Node[] = [];
    let v = "";
    while (this.tk.t === "str") {
      v += this.tk.v;
      for (const tokens of this.tk.parts ?? []) {
        try {
          parts.push(new Parser(tokens, this.text, this.mod).items());
        } catch (error) {
          if (!(error instanceof Unreadable)) throw error;
          this.mod.failures += 1;
        }
      }
      this.i += 1;
    }
    return { k: "str", v, parts, l };
  }
}

/** The names that a list of statements declares, whatever `if` they are in. */
function collect(
  body: readonly Node[],
  names: Map<string, Bound>,
  mod: Mod,
  cls: Cls | null,
): void {
  const value = (to: Node, t: Node | null, e: Node | null, l: number) => {
    if (to.k === "seq") for (const one of to.items) value(one, null, null, l);
    if (to.k !== "name") return;
    const known = names.get(to.n);
    if (!known) names.set(to.n, { k: "value", l: to.l, t, e });
    else if (known.k === "value") {
      known.t ??= t;
      if (!known.e || (known.e.k === "lit" && known.e.t === "None"))
        known.e = e ?? known.e;
    }
  };
  for (const node of body)
    switch (node.k) {
      case "def": {
        const { f } = node;
        const known = names.get(f.name);
        if (known?.k === "fn") {
          known.all.push(f);
          // The body that runs is the one after the overloads.
          if (marked(known.f, "overload")) known.f = f;
        } else names.set(f.name, { k: "fn", f, all: [f] });
        cls?.fns.push(f);
        break;
      }
      case "class":
        if (names.get(node.c.name)?.k !== "cls")
          names.set(node.c.name, { k: "cls", c: node.c });
        cls?.inner.push(node.c);
        collect(node.c.body, node.c.names, mod, node.c);
        break;
      case "import":
        if (node.star && !cls)
          mod.stars.push({ from: node.star, dots: node.dots });
        for (const [name, bound] of node.names)
          if (!names.has(name)) names.set(name, bound);
        break;
      case "set":
        for (const to of node.to)
          value(to, node.t, node.op === "=" ? node.e : null, node.l);
        break;
      case "if":
      case "while":
        collect(node.a, names, mod, cls);
        collect(node.b, names, mod, cls);
        break;
      case "for":
        value(node.to, null, null, 0);
        collect(node.a, names, mod, cls);
        break;
      case "try":
        collect(node.a, names, mod, cls);
        for (const { a } of node.on) collect(a, names, mod, cls);
        collect(node.b, names, mod, cls);
        break;
      case "with":
        for (const { to } of node.items) if (to) value(to, null, null, 0);
        collect(node.a, names, mod, cls);
        break;
      default:
    }
}

const lastName = (node: Node): string =>
  node.k === "name" || node.k === "dot"
    ? node.n
    : node.k === "call"
      ? lastName(node.f)
      : "";
const marked = (one: { notes: Node[] }, ...names: string[]): boolean =>
  one.notes.some((note) => names.includes(lastName(note)));
const isProperty = (f: Fn): boolean =>
  marked(
    f,
    "property",
    "cached_property",
    "setter",
    "deleter",
    "computed_field",
    "hybrid_property",
  );

function parse({ path, text }: SourceFile, known = false): Mod {
  const parts = path.replace(/\.pyi?$/u, "").split("/");
  if (parts.at(-1) === "__init__") parts.pop();
  const mod: Mod = {
    path,
    parts,
    known,
    body: [],
    names: new Map(),
    stars: [],
    failures: 0,
  };
  const { tokens } = scan(text, "python");
  mod.body = new Parser(tokens, text, mod).module();
  mod.doc = docOf(mod.body);
  collect(mod.body, mod.names, mod, null);
  return mod;
}
function docOf(body: readonly Node[]): string | undefined {
  const [first] = body;
  const said =
    first?.k === "do" && first.parts[0]?.k === "str" ? first.parts[0].v : "";
  return said ? firstSentence(said) : undefined;
}

/* ------------------------------------------------- the platform, in brief */

/** What the usual containers and helpers give back, in Python itself. */
const BUILTINS = `
class object: ...
class int: ...
class float: ...
class bool: ...
class bytes:
  def decode(self, *a) -> str: ...
class Iterator[T]:
  def __iter__(self) -> Iterator[T]: ...
  def __next__(self) -> T: ...
class Iterable[T]:
  def __iter__(self) -> Iterator[T]: ...
class AsyncIterator[T]:
  def __anext__(self) -> T: ...
class Awaitable[T]: ...
class ContextManager[T]:
  def __enter__(self) -> T: ...
  def __aenter__(self) -> Awaitable[T]: ...
class str:
  def __iter__(self) -> Iterator[str]: ...
  def strip(self, *a) -> str: ...
  def lstrip(self, *a) -> str: ...
  def rstrip(self, *a) -> str: ...
  def lower(self) -> str: ...
  def upper(self) -> str: ...
  def casefold(self) -> str: ...
  def replace(self, *a) -> str: ...
  def removeprefix(self, a) -> str: ...
  def removesuffix(self, a) -> str: ...
  def format(self, *a, **b) -> str: ...
  def join(self, a) -> str: ...
  def split(self, *a) -> list[str]: ...
  def splitlines(self, *a) -> list[str]: ...
  def partition(self, a) -> tuple[str, str, str]: ...
  def encode(self, *a) -> bytes: ...
  def startswith(self, *a) -> bool: ...
  def endswith(self, *a) -> bool: ...
class Sequence[T](Iterable[T]):
  def __getitem__(self, i) -> T: ...
class list[T](Sequence[T]):
  def pop(self, *a) -> T: ...
  def copy(self) -> list[T]: ...
  def append(self, x: T) -> None: ...
class deque[T](list[T]):
  def popleft(self) -> T: ...
class tuple[T](Sequence[T]): ...
class set[T](Iterable[T]):
  def pop(self) -> T: ...
  def copy(self) -> set[T]: ...
  def union(self, *a) -> set[T]: ...
class Mapping[K, V](Iterable[K]):
  def __getitem__(self, i) -> V: ...
  def get(self, k, *a) -> V: ...
  def pop(self, k, *a) -> V: ...
  def setdefault(self, k, v) -> V: ...
  def keys(self) -> Iterable[K]: ...
  def values(self) -> Iterable[V]: ...
  def items(self) -> Iterable[tuple[K, V]]: ...
  def copy(self) -> dict[K, V]: ...
class dict[K, V](Mapping[K, V]): ...
def sorted[T](a: Iterable[T], *, key: Callable[[T], object] = None, reverse=False) -> list[T]: ...
def reversed[T](a: Iterable[T]) -> Iterator[T]: ...
def enumerate[T](a: Iterable[T], start=0) -> Iterator[tuple[int, T]]: ...
def next[T](a: Iterator[T], *d) -> T: ...
def iter[T](a: Iterable[T]) -> Iterator[T]: ...
def filter[T](f: Callable[[T], object], a: Iterable[T]) -> Iterator[T]: ...
def map[T, R](f: Callable[[T], R], a: Iterable[T]) -> Iterator[R]: ...
def zip[A, B](a: Iterable[A], b: Iterable[B] = None, *c, strict=False) -> Iterator[tuple[A, B]]: ...
def max[T](a: Iterable[T], *b, key: Callable[[T], object] = None, default=None) -> T: ...
def min[T](a: Iterable[T], *b, key: Callable[[T], object] = None, default=None) -> T: ...
def len(a) -> int: ...
def sum(a, *b) -> int: ...
def repr(a) -> str: ...
def range(*a) -> list[int]: ...
def isinstance(a, b) -> bool: ...
def hasattr(a, b) -> bool: ...
def any(a) -> bool: ...
def all(a) -> bool: ...
def print(*a, **b) -> None: ...
`;
/** Other names of what is above. */
const SAME: Readonly<Record<string, string>> = {
  List: "list",
  Dict: "dict",
  Set: "set",
  Tuple: "tuple",
  FrozenSet: "set",
  frozenset: "set",
  Deque: "deque",
  MutableSequence: "list",
  Collection: "Iterable",
  Reversible: "Iterable",
  MutableMapping: "dict",
  OrderedDict: "dict",
  defaultdict: "dict",
  DefaultDict: "dict",
  AbstractSet: "set",
  Generator: "Iterator",
  AsyncGenerator: "AsyncIterator",
  AsyncIterable: "AsyncIterator",
  AbstractContextManager: "ContextManager",
  AsyncContextManager: "ContextManager",
  AbstractAsyncContextManager: "ContextManager",
  Task: "Awaitable",
  Future: "Awaitable",
  Text: "str",
};
const STANDARD = new Set(
  "__future__ abc argparse array ast asyncio atexit base64 bisect builtins bz2 calendar cgi codecs collections colorsys concurrent configparser contextlib contextvars copy copyreg csv ctypes curses dataclasses datetime decimal difflib dis email encodings ensurepip enum errno faulthandler filecmp fileinput fnmatch fractions ftplib functools gc getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap msvcrt multiprocessing netrc numbers operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib posixpath pprint profile pstats pty pwd py_compile pydoc queue quopri random re readline reprlib resource runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string stringprep struct subprocess symtable sys sysconfig syslog tarfile telnetlib tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo".split(
    " ",
  ),
);
/** Libraries whose import does not say the name they are installed by. */
const INSTALLED: Readonly<Record<string, string>> = {
  PIL: "pillow",
  yaml: "pyyaml",
  bs4: "beautifulsoup4",
  cv2: "opencv-python",
  sklearn: "scikit-learn",
  dotenv: "python-dotenv",
  jwt: "pyjwt",
  docx: "python-docx",
  pptx: "python-pptx",
};

/* -------------------------------------------------------------- resolver */

type Type =
  /** A value of a class. */
  | { k: "of"; c: Cls; a: Type[] }
  /** The class itself. */
  | { k: "class"; c: Cls; a: Type[] }
  | { k: "fn"; f: Fn; bound: Type | null }
  | { k: "calls"; ps: Type[]; r: Type }
  | { k: "mod"; m: Mod }
  /** A package without a file of its own, or a part of an outside one. */
  | { k: "path"; at: string[]; from: Mod }
  | { k: "any"; of: Type[] }
  /** A type parameter, and what bounds it. */
  | { k: "var"; n: string; up?: Type }
  | { k: "none" }
  | { k: "outside" }
  | { k: "unknown" };

const UNKNOWN: Type = { k: "unknown" };
const OUTSIDE: Type = { k: "outside" };
const NONE: Type = { k: "none" };

interface Scope {
  up: Scope | null;
  /** Names, and what is known of a path such as "self.store". */
  vars: Map<string, Type>;
  /** Names with a written type, which a value does not change. */
  fixed: Set<string>;
  /** Type parameters declared here. */
  tps?: readonly string[];
  fn?: Fn;
  cls?: Cls;
  /** Functions and classes made inside a function. */
  own?: Map<string, Bound>;
  got?: { returns: Type[]; yields: Type[] };
}
/** What a name stands for, and the symbol or the class it counts for. */
interface Seen {
  t: Type;
  id?: string | undefined;
  owner?: Cls | undefined;
}

const parts = (t: Type): readonly Type[] =>
  t.k === "any" ? t.of : t.k === "none" ? [] : [t];
function union(types: readonly Type[]): Type {
  const found: Type[] = [];
  for (const one of types.flatMap(parts)) {
    if (one.k === "unknown") return UNKNOWN;
    const same = found.findIndex(
      (other) =>
        other === one ||
        (other.k === one.k &&
          ((other.k === "of" && other.c === (one as typeof other).c) ||
            (other.k === "class" && other.c === (one as typeof other).c) ||
            other.k === "outside" ||
            other.k === "calls")),
    );
    const held = found[same];
    if (same < 0) found.push(one);
    // Of an empty list and a filled one, the filled one says what it holds.
    else if (
      held?.k === "of" &&
      one.k === "of" &&
      held.a.some(({ k }) => k === "unknown")
    )
      found[same] = one;
  }
  return found.length === 0
    ? NONE
    : found.length === 1
      ? found[0]!
      : { k: "any", of: found };
}

function subst(t: Type, map: ReadonlyMap<string, Type>): Type {
  if (!map.size) return t;
  switch (t.k) {
    case "var":
      return map.get(t.n) ?? t;
    case "of":
    case "class":
      return t.a.length ? { ...t, a: t.a.map((one) => subst(one, map)) } : t;
    case "any":
      return union(t.of.map((one) => subst(one, map)));
    case "calls":
      return {
        k: "calls",
        ps: t.ps.map((one) => subst(one, map)),
        r: subst(t.r, map),
      };
    default:
      return t;
  }
}
/** A type parameter that nothing filled says nothing. */
function closed(t: Type): Type {
  switch (t.k) {
    case "var":
      return t.up ?? UNKNOWN;
    case "of":
      return t.a.length ? { ...t, a: t.a.map(closed) } : t;
    case "any":
      return union(t.of.map(closed));
    default:
      return t;
  }
}

const pathOf = (node: Node): string | null =>
  node.k === "name"
    ? node.n
    : node.k === "dot"
      ? ((base) => base && `${base}.${node.n}`)(pathOf(node.o))
      : null;

const leaves = (body: readonly Node[]): boolean => {
  const last = body.at(-1);
  return (
    last?.k === "return" ||
    last?.k === "leave" ||
    (last?.k === "if" && last.b.length > 0 && leaves(last.a) && leaves(last.b))
  );
};

function yields(body: readonly Node[]): boolean {
  let found = false;
  const visit = (value: unknown): void => {
    if (found || !value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    const node = value as { k?: string };
    if (node.k === "yield") found = true;
    else if (node.k !== "def" && node.k !== "class" && node.k !== "lambda")
      Object.values(node).forEach(visit);
  };
  visit(body);
  return found;
}

class Resolver {
  private readonly byName = new Map<string, Mod[]>();
  private readonly packages = new Set<string>();
  private readonly builtins: Mod;
  private readonly files = new Map<string, Mod>();
  private mod!: Mod;
  private from = "";
  private sites: Cls[] = [];
  private quiet = 0;
  /** What is known where each open loop is left by a `break`. */
  private readonly leaving: Array<Array<Map<string, Type>>> = [];
  private readonly ours = new Set<string>();
  private readonly fulfilled = new Set<string>();
  all = 0;
  open = 0;

  constructor(
    private readonly mods: readonly Mod[],
    private readonly ledger: Ledger,
    private readonly installed: ReadonlyMap<string, string>,
  ) {
    this.builtins = parse({ path: "builtins", text: BUILTINS }, true);
    for (const mod of mods) {
      this.files.set(mod.path, mod);
      if (mod.path.endsWith("__init__.py"))
        this.packages.add(mod.parts.join("/"));
      mod.parts.forEach((_, at) => {
        const name = mod.parts.slice(at).join(".");
        const known = this.byName.get(name);
        if (known) known.push(mod);
        else this.byName.set(name, [mod]);
      });
    }
    for (const mod of mods) {
      if (mod.doc) ledger.docs.set(mod.path, mod.doc);
      this.declare(mod.body, null, mod);
    }
  }

  run(): void {
    for (const mod of this.mods) {
      this.mod = mod;
      this.from = mod.path;
      this.sites = [];
      this.walk(mod.body, { up: null, vars: new Map(), fixed: new Set() });
    }
  }

  /* symbols */

  private declare(body: readonly Node[], owner: Cls | null, mod: Mod): void {
    for (const node of body)
      switch (node.k) {
        case "def":
          this.declareFn(node.f, owner);
          break;
        case "class":
          this.declareCls(node.c, owner);
          break;
        case "set":
          if (!owner && node.op === "=")
            for (const to of node.to) {
              const bound = to.k === "name" ? mod.names.get(to.n) : undefined;
              if (
                to.k !== "name" ||
                bound?.k !== "value" ||
                bound.id ||
                to.n === "__all__"
              )
                continue;
              const made = node.e?.k === "call" ? lastName(node.e.f) : "";
              const isType =
                (node.t && lastName(node.t) === "TypeAlias") ||
                made === "NewType";
              bound.id = this.note(
                to.n,
                isType ? "type" : "const",
                mod,
                null,
                node.l,
                node.l,
              );
            }
          break;
        case "if":
          this.declare(node.a, owner, mod);
          this.declare(node.b, owner, mod);
          break;
        case "try":
          this.declare(node.a, owner, mod);
          for (const { a } of node.on) this.declare(a, owner, mod);
          this.declare(node.b, owner, mod);
          break;
        case "with":
        case "for":
          this.declare(node.a, owner, mod);
          break;
        default:
      }
  }
  private note(
    name: string,
    kind: SymbolKind,
    mod: Mod,
    owner: Cls | null,
    line: number,
    end: number,
    signature?: string,
    doc?: string,
  ): string {
    this.ours.add(name);
    return this.ledger.declare({
      file: mod.path,
      owner: owner?.id,
      name,
      kind,
      line,
      end,
      exported: !name.startsWith("_") || /^__\w+__$/u.test(name),
      signature,
      doc,
    });
  }
  private declareFn(f: Fn, owner: Cls | null): void {
    if (f.id) return;
    const empty = f.body.every(
      (node) =>
        node.k === "do" &&
        (node.parts[0]?.k === "str" ||
          (node.parts[0]?.k === "lit" && node.parts[0].t === "...")),
    );
    const contract =
      owner &&
      (marked(f, "abstractmethod") || (this.isProtocol(owner) && empty));
    f.id = this.note(
      f.name,
      contract ? "contract" : owner ? "method" : "function",
      f.mod,
      owner,
      f.l,
      f.end,
      f.sig,
      docOf(f.body),
    );
  }
  private declareCls(c: Cls, owner: Cls | null): void {
    if (c.id) return;
    const isEnum = c.bases.some(({ e }) =>
      /^(?:Str|Int)?(?:Enum|Flag)$/u.test(lastName(e)),
    );
    c.id = this.note(
      c.name,
      this.isProtocol(c) ? "interface" : isEnum ? "enum" : "class",
      c.mod,
      owner,
      c.l,
      c.end,
      undefined,
      docOf(c.body),
    );
    this.declare(c.body, c, c.mod);
  }
  private isProtocol(c: Cls): boolean {
    return c.bases.some(
      ({ e }) => lastName(e.k === "at" ? e.o : e) === "Protocol",
    );
  }

  /* edges */

  private edge(to: string | undefined, kind: EdgeKind, line: number): void {
    if (to && !this.quiet) this.ledger.edge(this.from, to, kind, line);
  }
  private tie(seen: Seen, kind: EdgeKind, line: number): void {
    if (seen.id) this.edge(seen.id, kind, line);
    else if (seen.owner && !this.sites.includes(seen.owner))
      this.edge(seen.owner.id, "uses", line);
  }
  private count(open: boolean): void {
    if (this.quiet) return;
    this.all += 1;
    if (open) this.open += 1;
  }

  /** Works something out as another module would, without noting it down. */
  private aside<T>(mod: Mod, work: () => T): T {
    const { mod: before, sites } = this;
    this.mod = mod;
    this.quiet += 1;
    try {
      return work();
    } finally {
      this.mod = before;
      this.sites = sites;
      this.quiet -= 1;
    }
  }

  /* modules */

  private find(from: readonly string[], dots: number, mod: Mod): Mod | null {
    const folder = mod.path.split("/").slice(0, -1);
    if (dots) {
      const base = [...folder.slice(0, folder.length - dots + 1), ...from].join(
        "/",
      );
      return (
        this.files.get(`${base}.py`) ??
        this.files.get(`${base}/__init__.py`) ??
        null
      );
    }
    if (STANDARD.has(from[0]!)) return null;
    const near = (root: string[]) =>
      root.every((part, i) => folder[i] === part);
    const found = (this.byName.get(from.join(".")) ?? [])
      .map((one) => ({
        one,
        root: one.parts.slice(0, one.parts.length - from.length),
      }))
      // A folder that is itself a package is never where imports start.
      .filter(({ root }) => !this.packages.has(root.join("/")))
      .filter(
        ({ root }) =>
          near(root) ||
          from.length > 1 ||
          ["src", "lib", "python"].includes(root.at(-1) ?? ""),
      )
      .sort(
        (a, b) =>
          Number(near(b.root)) - Number(near(a.root)) ||
          b.root.length - a.root.length,
      );
    const [first, second] = found;
    if (!first) return null;
    const alike = second && !near(first.root) && !near(second.root);
    return alike ? null : first.one;
  }

  private moduleName(mod: Mod, name: string, depth = 0): Seen | null {
    const bound = mod.names.get(name);
    if (bound) return this.standing(bound, mod, depth);
    if (depth < 12)
      for (const { from, dots } of mod.stars) {
        const other = this.find(from, dots, mod);
        const found =
          other &&
          !name.startsWith("_") &&
          this.moduleName(other, name, depth + 1);
        if (found) return found;
      }
    // `import a.b` is kept whole: `a` leads to it one step at a time.
    for (const key of mod.names.keys())
      if (key.startsWith(`${name}.`))
        return { t: this.packagePath([name], mod) };
    if (mod.path.endsWith("__init__.py")) {
      const inner = this.find([name], 1, mod);
      if (inner) return { t: { k: "mod", m: inner } };
    }
    return null;
  }
  private packagePath(at: string[], from: Mod): Type {
    const m = this.find(at, 0, from);
    return m ? { k: "mod", m } : { k: "path", at, from };
  }
  private standing(bound: Bound, mod: Mod, depth = 0): Seen {
    switch (bound.k) {
      case "fn":
        return { t: { k: "fn", f: bound.f, bound: null }, id: bound.f.id };
      case "cls":
        return { t: { k: "class", c: bound.c, a: [] }, id: bound.c.id };
      case "value":
        return { t: this.valueOf(bound, mod), id: bound.id };
      case "import": {
        if (depth > 12) return { t: UNKNOWN };
        const m = this.find(bound.from, bound.dots, mod);
        if (bound.name === null) return { t: m ? { k: "mod", m } : OUTSIDE };
        if (m) {
          const found = this.moduleName(m, bound.name, depth + 1);
          if (found) return found;
        }
        const inner = this.find([...bound.from, bound.name], bound.dots, mod);
        if (inner) return { t: { k: "mod", m: inner } };
        return { t: m ? UNKNOWN : this.known(bound.name) };
      }
    }
  }
  /** `Sequence` from typing, or `deque` from collections: described above. */
  private known(name: string): Type {
    const bound = this.builtins.names.get(SAME[name] ?? name);
    return bound?.k === "cls" ? { k: "class", c: bound.c, a: [] } : OUTSIDE;
  }
  private valueOf(bound: Bound & { k: "value" }, mod: Mod): Type {
    if (bound.gives) return bound.gives;
    if (bound.busy) return UNKNOWN;
    bound.busy = true;
    bound.gives = this.aside(mod, () => {
      const sc: Scope = { up: null, vars: new Map(), fixed: new Set() };
      if (bound.t && !["TypeAlias", "Final"].includes(lastName(bound.t)))
        return this.typed(bound.t, sc);
      return bound.e ? this.ev(bound.e, sc) : UNKNOWN;
    });
    bound.busy = false;
    return bound.gives;
  }

  /* classes */

  private builtin(name: string, ...a: Type[]): Type {
    const bound = this.builtins.names.get(name);
    return bound?.k === "cls" ? { k: "of", c: bound.c, a } : UNKNOWN;
  }
  private scopeOf(c: Cls): Scope {
    return { up: c.up ?? null, vars: new Map(), fixed: new Set(), tps: c.tps };
  }
  /** Where the header of a function is read. */
  private around(f: Fn): Scope {
    const up = f.up ?? (f.cls ? this.scopeOf(f.cls) : null);
    return { up, vars: new Map(), fixed: new Set(), tps: f.tps };
  }
  private bases(c: Cls): Array<{ c: Cls; map: Map<string, Type> }> {
    if (c.above) return c.above;
    if (c.busy) return [];
    c.busy = true;
    const found: Array<{ c: Cls; map: Map<string, Type> }> = [];
    this.aside(c.mod, () => {
      for (const { e, n } of c.bases) {
        if (n) continue;
        const name = lastName(e.k === "at" ? e.o : e);
        const args =
          e.k === "at"
            ? e.i.map((one) => this.typed(one, this.scopeOf(c)))
            : [];
        const vars = args.flatMap((one) => (one.k === "var" ? [one.n] : []));
        for (const one of vars) if (!c.tps.includes(one)) c.tps.push(one);
        if (["Generic", "Protocol", "object", "ABC"].includes(name)) continue;
        const t = this.ev(e.k === "at" ? e.o : e, this.scopeOf(c));
        if (t.k !== "class") {
          c.opaque = true;
          continue;
        }
        this.bases(t.c);
        found.push({
          c: t.c,
          map: new Map(t.c.tps.map((one, i) => [one, args[i] ?? UNKNOWN])),
        });
        if (t.c.opaque || t.c.mod.known) c.opaque = true;
      }
    });
    c.busy = false;
    c.above = found;
    return found;
  }
  private mapOf(c: Cls, a: readonly Type[]): Map<string, Type> {
    this.bases(c);
    return new Map(c.tps.map((one, i) => [one, a[i] ?? UNKNOWN]));
  }

  /** A member of a class or of what it inherits, with the type it has there. */
  private member(
    c: Cls,
    a: readonly Type[],
    name: string,
    self: Type,
    depth = 0,
  ): Seen | null {
    const map = this.mapOf(c, a);
    const bound = c.names.get(name);
    if (bound?.k === "fn") {
      if (isProperty(bound.f))
        return {
          t: self.k === "class" ? UNKNOWN : subst(this.gives(bound.f), map),
          id: bound.f.id,
        };
      const on =
        marked(bound.f, "staticmethod") ||
        (self.k === "class" && !marked(bound.f, "classmethod"))
          ? null
          : self;
      return { t: { k: "fn", f: bound.f, bound: on }, id: bound.f.id };
    }
    if (bound?.k === "cls")
      return { t: { k: "class", c: bound.c, a: [] }, id: bound.c.id };
    if (bound?.k === "value") {
      if (
        c.bases.some(({ e }) => /(?:Enum|Flag)$/u.test(lastName(e))) &&
        !bound.t
      )
        return { t: { k: "of", c, a: [] }, owner: c };
      return { t: subst(this.valueIn(bound, c), map), owner: c };
    }
    const set = this.attribute(c, name);
    if (depth < 12)
      for (const base of this.bases(c)) {
        const found = this.member(
          base.c,
          [...base.map.values()].map((one) => subst(one, map)),
          name,
          self,
          depth + 1,
        );
        // What a base already holds is of the base, even if it is set again here.
        if (found)
          return set && !["none", "unknown"].includes(set.k)
            ? { ...found, t: subst(set, map) }
            : found;
      }
    return set ? { t: subst(set, map), owner: c } : null;
  }
  private valueIn(bound: Bound & { k: "value" }, c: Cls): Type {
    if (bound.gives) return bound.gives;
    if (bound.busy) return UNKNOWN;
    bound.busy = true;
    bound.gives = this.aside(c.mod, () => {
      const sc = this.scopeOf(c);
      return bound.t
        ? this.typed(bound.t, sc)
        : bound.e
          ? this.ev(bound.e, sc)
          : UNKNOWN;
    });
    bound.busy = false;
    return bound.gives;
  }
  /** What the methods give to `self.name`: `__init__` before the others. */
  private attribute(c: Cls, name: string): Type | null {
    const makers = [...c.fns].sort(
      (a, b) => Number(b.name === "__init__") - Number(a.name === "__init__"),
    );
    let vague: Type | null = null;
    for (const f of makers) {
      const found = this.setsOf(f).get(name);
      if (found && found.k !== "unknown" && found.k !== "none") return found;
      vague ??= found ?? null;
    }
    return vague;
  }
  private setsOf(f: Fn): Map<string, Type> {
    if (f.sets) return f.sets;
    f.sets = new Map();
    if (!mentionsSelf(f)) return f.sets;
    this.aside(f.mod, () => {
      this.walk(f.body, this.fnScope(f));
    });
    return f.sets;
  }

  /* functions */

  private fnScope(f: Fn): Scope {
    const inside = this.around(f);
    const sc: Scope = {
      up: inside,
      vars: new Map(),
      fixed: new Set(),
      fn: f,
      got: { returns: [], yields: [] },
    };
    f.ps.forEach((p, i) => {
      let t = p.t ? this.typed(p.t, inside) : UNKNOWN;
      if (i === 0 && f.cls && !p.t && !marked(f, "staticmethod")) {
        const isClass =
          marked(f, "classmethod", "validator", "field_validator") ||
          f.name === "__new__" ||
          f.name === "__init_subclass__";
        this.bases(f.cls);
        t = {
          k: isClass ? "class" : "of",
          c: f.cls,
          a: f.cls.tps.map((n): Type => ({ k: "var", n })),
        };
      } else if (!p.t && p.def && p.def.k !== "lit")
        t = this.aside(f.mod, () => this.ev(p.def!, inside));
      if (!p.t && t.k === "unknown") t = this.fixture(f, p)?.t ?? t;
      if (p.t) sc.fixed.add(p.n);
      if (p.star === "*") t = this.builtin("tuple", t);
      if (p.star === "**") t = this.builtin("dict", this.builtin("str"), t);
      sc.vars.set(p.n, t);
    });
    return sc;
  }
  /** What a call gives back, already awaited or taken from a `with`. */
  private gives(f: Fn): Type {
    if (f.gives) return f.gives;
    if (f.busy) return UNKNOWN;
    f.busy = true;
    const cut = this.aside(f.mod, (): Type => {
      if (f.ret) return this.typed(f.ret, this.around(f));
      if (f.mod.known) return UNKNOWN;
      const sc = this.fnScope(f);
      this.walk(f.body, sc);
      const { returns, yields: given } = sc.got!;
      if (yields(f.body))
        return this.builtin(
          f.waits ? "AsyncIterator" : "Iterator",
          union(given),
        );
      return union(returns);
    });
    f.busy = false;
    let found = cut;
    if (marked(f, "contextmanager", "asynccontextmanager"))
      found = this.builtin(
        "ContextManager",
        cut.k === "of" ? (cut.a[0] ?? UNKNOWN) : UNKNOWN,
      );
    else if (f.waits && !yields(f.body)) found = this.builtin("Awaitable", cut);
    f.gives = found;
    return found;
  }
  /** pytest gives a test what the fixture named like its parameter returns. */
  private fixture(f: Fn, p: Param): Seen | null {
    if (!/^test|^setup/u.test(f.name) && !marked(f, "fixture")) return null;
    const isFixture = (mod: Mod | undefined): Seen | null => {
      const bound = mod?.names.get(p.n);
      if (bound?.k !== "fn" || !marked(bound.f, "fixture") || bound.f === f)
        return null;
      const t = this.gives(bound.f);
      const iterates =
        t.k === "of" &&
        ["Iterator", "AsyncIterator"].includes(t.c.name) &&
        t.c.mod.known;
      return {
        t: iterates
          ? (t.a[0] ?? UNKNOWN)
          : t.k === "of" && t.c.name === "Awaitable"
            ? (t.a[0] ?? UNKNOWN)
            : t,
        id: bound.f.id,
      };
    };
    const own = f.cls?.names.get(p.n);
    if (own?.k === "fn" && marked(own.f, "fixture"))
      return { t: this.gives(own.f), id: own.f.id };
    const folder = f.mod.path.split("/").slice(0, -1);
    let found = isFixture(f.mod);
    for (let depth = folder.length; depth >= 0 && !found; depth -= 1)
      found = isFixture(
        this.files.get([...folder.slice(0, depth), "conftest.py"].join("/")),
      );
    return found;
  }

  /* written types */

  private typed(node: Node, sc: Scope): Type {
    switch (node.k) {
      case "lit":
        return node.t === "None" ? NONE : UNKNOWN;
      case "str": {
        // A type in quotes is read like any other, on the line it is on.
        const { tokens } = scan(node.v, "python");
        for (const token of tokens) token.line = node.l;
        try {
          return this.typed(new Parser(tokens, node.v, this.mod).expr(), sc);
        } catch (error) {
          if (!(error instanceof Unreadable)) throw error;
          return UNKNOWN;
        }
      }
      case "bin":
        return union([this.typed(node.a, sc), this.typed(node.b, sc)]);
      case "at": {
        const name = lastName(node.o);
        if (name === "Literal") {
          this.ev(node.o, sc);
          return UNKNOWN;
        }
        if (name === "Annotated") {
          this.ev(node.o, sc);
          node.i.slice(1).forEach((one) => this.ev(one, sc));
          return this.typed(node.i[0]!, sc);
        }
        const base = this.ev(node.o, sc);
        if (name === "Callable") {
          const [ps, r] = node.i;
          if (ps && ps.k !== "seq") this.typed(ps, sc);
          return {
            k: "calls",
            ps:
              ps?.k === "seq" ? ps.items.map((one) => this.typed(one, sc)) : [],
            r: r ? this.typed(r, sc) : UNKNOWN,
          };
        }
        const a = node.i
          .filter((one) => one.k !== "lit" || one.t !== "...")
          .map((one) => this.typed(one, sc));
        if (
          [
            "Optional",
            "Final",
            "ClassVar",
            "Required",
            "NotRequired",
            "ReadOnly",
          ].includes(name)
        )
          return a[0] ?? UNKNOWN;
        if (name === "Union") return union(a);
        if (name === "type" || name === "Type") {
          const [of] = a;
          return of?.k === "of" ? { k: "class", c: of.c, a: of.a } : UNKNOWN;
        }
        if (name === "Coroutine")
          return this.builtin("Awaitable", a[2] ?? UNKNOWN);
        return base.k === "class"
          ? { k: "of", c: base.c, a }
          : base.k === "outside"
            ? OUTSIDE
            : UNKNOWN;
      }
      case "name":
      case "dot": {
        if (node.n === "Self") {
          for (let at: Scope | null = sc; at; at = at.up) {
            const c = at.cls ?? at.fn?.cls;
            if (c) return { k: "of", c, a: [] };
          }
          return UNKNOWN;
        }
        if (node.k === "name")
          for (let at: Scope | null = sc; at; at = at.up)
            if (at.tps?.includes(node.n)) {
              this.tie(this.see(node, sc), "uses", node.l);
              return { k: "var", n: node.n };
            }
        const seen = this.see(node, sc);
        this.tie(seen, "uses", node.l);
        const { t } = seen;
        if (t.k === "class") return { k: "of", c: t.c, a: t.a };
        // `Name = Union[A, B]` stands for what it was given.
        if (t.k === "unknown" || t.k === "outside" || t.k === "none") {
          const alias = this.aliasOf(node, sc);
          if (alias) return alias;
        }
        return t.k === "var"
          ? t
          : t.k === "any"
            ? union(
                t.of.map((one) =>
                  one.k === "class"
                    ? { k: "of" as const, c: one.c, a: one.a }
                    : one,
                ),
              )
            : t.k === "outside"
              ? OUTSIDE
              : UNKNOWN;
      }
      default:
        this.ev(node, sc);
        return UNKNOWN;
    }
  }
  private aliasOf(node: Node, sc: Scope): Type | null {
    if (node.k !== "name") return null;
    for (let at: Scope | null = sc; at; at = at.up)
      if (at.vars.has(node.n) && at.fn) return null;
    let { mod } = this;
    let bound = mod.names.get(node.n);
    for (
      let hops = 0;
      bound?.k === "import" && bound.name && hops < 8;
      hops += 1
    ) {
      const next = this.find(bound.from, bound.dots, mod);
      if (!next) return null;
      bound = next.names.get(bound.name);
      mod = next;
    }
    if (bound?.k !== "value" || !bound.e) return null;
    const { e } = bound;
    if (e.k === "call" && lastName(e.f) === "TypeVar") {
      const limit = e.a.find(({ n }) => n === "bound");
      if (!limit || bound.busy) return { k: "var", n: node.n };
      bound.busy = true;
      const up = this.aside(mod, () =>
        this.typed(limit.e, { up: null, vars: new Map(), fixed: new Set() }),
      );
      bound.busy = false;
      return { k: "var", n: node.n, up };
    }
    if (e.k === "call" && lastName(e.f) === "NewType" && e.a[1])
      return this.aside(mod, () =>
        this.typed(e.a[1]!.e, { up: null, vars: new Map(), fixed: new Set() }),
      );
    if (e.k !== "at" && !(e.k === "bin" && e.op === "|")) return null;
    if (bound.busy) return UNKNOWN;
    bound.busy = true;
    const found = this.aside(mod, () =>
      this.typed(e, { up: null, vars: new Map(), fixed: new Set() }),
    );
    bound.busy = false;
    return found;
  }

  /* values */

  private see(node: Node, sc: Scope): Seen {
    if (node.k === "name") return this.seeName(node.n, sc);
    if (node.k !== "dot") return { t: this.ev(node, sc) };
    const before = this.see(node.o, sc);
    if (node.o.k === "name" || node.o.k === "dot")
      this.tie(before, "uses", node.o.l);
    const found = this.read(before.t, node.n);
    const path = pathOf(node);
    if (path)
      for (let at: Scope | null = sc; at; at = at.up) {
        const shown = at.vars.get(path);
        if (shown) return { ...found, t: shown };
        if (at.fn) break;
      }
    return found;
  }
  private seeName(name: string, sc: Scope): Seen {
    let inside = true;
    for (let at: Scope | null = sc; at; at = at.up) {
      const own = at.own?.get(name);
      if (own) return this.standing(own, this.mod);
      // The names of a class body are not seen from its methods.
      if (!at.cls || inside) {
        const t = at.vars.get(name);
        if (t)
          return at.up || at.fn
            ? { t }
            : { t, id: this.moduleName(this.mod, name)?.id };
        if (at.cls) {
          const bound = at.cls.names.get(name);
          if (bound)
            return bound.k === "value"
              ? { t: this.valueIn(bound, at.cls) }
              : this.standing(bound, this.mod);
        }
      }
      if (at.fn) inside = false;
    }
    const found = this.moduleName(this.mod, name);
    if (found) return found;
    const bound = this.builtins.names.get(name);
    if (bound && name[0] === name[0]!.toLowerCase())
      return this.standing(bound, this.builtins);
    return {
      t: this.mod.stars.length || !this.ours.has(name) ? OUTSIDE : UNKNOWN,
    };
  }
  private read(on: Type, name: string): Seen {
    if (on.k === "var") return on.up ? this.read(on.up, name) : { t: UNKNOWN };
    if (on.k === "any") {
      const all = on.of.map((one) => this.read(one, name));
      const t = union(all.map((one) => one.t));
      const [first] = all;
      // Each class it may be counts; the first is told here, the rest below.
      return {
        t,
        ...(first?.id ? { id: first.id } : {}),
        ...(first?.owner ? { owner: first.owner } : {}),
      };
    }
    if (on.k === "of" || on.k === "class") {
      const found = this.member(on.c, on.a, name, on);
      if (found) return found;
      this.bases(on.c);
      if (
        on.k === "class" &&
        on.c.opaque &&
        [
          "model_validate",
          "model_validate_json",
          "model_construct",
          "parse_obj",
        ].includes(name)
      )
        return { t: { k: "calls", ps: [], r: { k: "of", c: on.c, a: on.a } } };
      if (on.k === "of" && on.c.opaque && name === "model_copy")
        return { t: { k: "calls", ps: [], r: on } };
      return {
        t:
          on.c.opaque || on.c.mod.known || !this.ours.has(name)
            ? OUTSIDE
            : UNKNOWN,
      };
    }
    if (on.k === "mod") {
      const found = this.moduleName(on.m, name);
      if (found) return found;
      const inner = on.m.path.endsWith("__init__.py")
        ? this.find([name], 1, on.m)
        : null;
      return { t: inner ? { k: "mod", m: inner } : UNKNOWN };
    }
    if (on.k === "path") {
      const at = [...on.at, name];
      const known = [...on.from.names.keys()].some(
        (key) => key === at.join(".") || key.startsWith(`${at.join(".")}.`),
      );
      const t = known ? this.packagePath(at, on.from) : OUTSIDE;
      return { t };
    }
    if (on.k === "outside" && /^[A-Z]/u.test(name))
      return { t: this.known(name) };
    return {
      t:
        on.k === "outside" || on.k === "none"
          ? OUTSIDE
          : on.k === "calls" || on.k === "fn"
            ? OUTSIDE
            : UNKNOWN,
    };
  }

  private unify(
    to: Type,
    given: Type,
    map: Map<string, Type>,
    depth = 0,
  ): void {
    if (depth > 6 || given.k === "unknown" || given.k === "none") return;
    if (to.k === "var") {
      const known = map.get(to.n);
      map.set(to.n, known ? union([known, given]) : given);
      return;
    }
    if (to.k === "any") {
      for (const one of to.of) this.unify(one, given, map, depth + 1);
      return;
    }
    if (to.k === "calls") {
      const r =
        given.k === "calls"
          ? given.r
          : given.k === "fn"
            ? this.gives(given.f)
            : given.k === "class"
              ? ({ k: "of", c: given.c, a: given.a } as Type)
              : null;
      if (r) this.unify(to.r, r, map, depth + 1);
      return;
    }
    if (to.k === "class" && given.k === "class") {
      to.a.forEach(
        (one, i) => given.a[i] && this.unify(one, given.a[i], map, depth + 1),
      );
      return;
    }
    if (to.k !== "of" || given.k !== "of") return;
    if (
      ["Iterable", "Sequence", "Iterator"].includes(to.c.name) &&
      to.c.mod.known
    ) {
      this.unify(to.a[0] ?? UNKNOWN, this.elementOf(given), map, depth + 1);
      return;
    }
    const view = this.asSuper(given, to.c);
    view?.forEach(
      (one, i) => to.a[i] && this.unify(to.a[i], one, map, depth + 1),
    );
  }
  private asSuper(
    t: Type & { k: "of" },
    target: Cls,
    depth = 0,
  ): Type[] | null {
    if (t.c === target) return t.a;
    if (depth > 12) return null;
    const map = this.mapOf(t.c, t.a);
    for (const base of this.bases(t.c)) {
      const a = [...base.map.values()].map((one) => subst(one, map));
      const found = this.asSuper({ k: "of", c: base.c, a }, target, depth + 1);
      if (found) return found;
    }
    return null;
  }

  /** The methods whose result is being worked out to walk a value. */
  private readonly walked = new Set<Fn>();
  private elementOf(t: Type, waits = false): Type {
    if (t.k === "any")
      return union(t.of.map((one) => this.elementOf(one, waits)));
    if (
      t.k === "class" &&
      t.c.bases.some(({ e }) => /Enum$/u.test(lastName(e)))
    )
      return { k: "of", c: t.c, a: [] };
    if (t.k !== "of") return t.k === "outside" ? OUTSIDE : UNKNOWN;
    if (t.c.mod.known && t.c.name === "tuple") return union(t.a);
    if (
      t.c.mod.known &&
      t.a.length &&
      ["Iterator", "AsyncIterator", "Iterable"].includes(t.c.name)
    )
      return t.a[0]!;
    const steps = waits ? ["__aiter__", "__anext__"] : ["__iter__", "__next__"];
    for (const step of steps) {
      const found = this.member(t.c, t.a, step, t);
      if (found?.t.k !== "fn" || this.walked.has(found.t.f)) continue;
      // What it gives may depend on what its own value is made of.
      this.walked.add(found.t.f);
      const gives = this.result(found.t.f, t);
      this.walked.delete(found.t.f);
      if (step.endsWith("next__")) return this.awaited(gives);
      if (gives.k === "of" && gives.c !== t.c)
        return this.elementOf(gives, waits);
    }
    return UNKNOWN;
  }
  private awaited(t: Type): Type {
    if (t.k === "any") return union(t.of.map((one) => this.awaited(one)));
    if (t.k === "of" && t.c.mod.known)
      return t.c.name === "Awaitable" ? (t.a[0] ?? UNKNOWN) : t;
    return t.k === "of" ? t : t.k === "outside" ? OUTSIDE : UNKNOWN;
  }
  /** What a method gives when called on this value. */
  private result(
    f: Fn,
    on: Type | null,
    extra: ReadonlyMap<string, Type> = new Map(),
  ): Type {
    let t = this.gives(f);
    if (on && (on.k === "of" || on.k === "class")) {
      const owner = f.cls;
      if (owner) {
        const view = this.asSuper({ k: "of", c: on.c, a: on.a }, owner);
        if (view) t = subst(t, this.mapOf(owner, view));
        // `return self` in a base gives the class it was called on.
        if (
          t.k === "of" &&
          t.c === owner &&
          on.c !== owner &&
          (!f.ret || lastName(f.ret) === "Self")
        )
          t = { k: "of", c: on.c, a: on.a };
      }
    }
    const [first] = f.ps;
    if (on && first?.t) {
      const map = new Map(extra);
      this.unify(
        this.aside(f.mod, () => this.typed(first.t!, this.around(f))),
        on,
        map,
      );
      return subst(t, map);
    }
    return subst(t, extra);
  }

  private call(node: Node & { k: "call" }, sc: Scope): Type {
    const { f, a: args, l: line } = node;
    if (f.k === "name" && f.n === "super" && !args.length) {
      const c = this.selfOf(sc);
      const above = c ? this.bases(c) : [];
      const [first] = above;
      if (c && first && above.length === 1)
        return { k: "of", c: first.c, a: [...first.map.values()] };
      if (c && above.length)
        return {
          k: "any",
          of: above.map((base): Type => ({
            k: "of",
            c: base.c,
            a: [...base.map.values()],
          })),
        };
      return OUTSIDE;
    }
    const seen = this.see(f, sc);
    if (f.k === "name" || f.k === "dot") this.tie(seen, "calls", f.l);
    if (f.k === "dot") this.others(f, sc, "calls");
    const { t } = seen;
    const last = f.k === "name" || f.k === "dot" ? f.n : "";
    if (t.k === "outside" && last === "cast" && args[1]) {
      this.count(false);
      this.ev(args[1].e, sc);
      return this.typed(args[0]!.e, sc);
    }
    if (
      t.k === "outside" &&
      ["replace", "deepcopy", "copy"].includes(last) &&
      args[0]
    ) {
      const types = args.map(({ e }) => this.ev(e, sc));
      this.count(false);
      return types[0]!.k === "of" ? types[0]! : UNKNOWN;
    }
    if (t.k === "outside" && last === "field") {
      this.count(false);
      const made = args
        .map(({ n, e }) => [n, this.ev(e, sc)] as const)
        .find(([n]) => n === "default_factory");
      return made?.[1].k === "class"
        ? { k: "of", c: made[1].c, a: made[1].a }
        : UNKNOWN;
    }
    if (t.k === "outside" && last === "Depends" && args[0]) {
      this.count(false);
      const of = this.ev(args[0].e, sc);
      return of.k === "fn"
        ? this.awaited(this.result(of.f, null))
        : of.k === "class"
          ? { k: "of", c: of.c, a: of.a }
          : UNKNOWN;
    }
    if (f.k === "dot" && ["append", "add"].includes(last) && args[0])
      this.fill(f.o, args[0].e, sc);
    return this.apply(t, args, sc, line, last);
  }
  /** An empty list or set holds what is first put in it. */
  private fill(to: Node, value: Node, sc: Scope): void {
    const path = pathOf(to);
    if (!path) return;
    for (let at: Scope | null = sc; at; at = at.up) {
      const held = at.vars.get(path);
      if (held?.k === "of" && held.c.mod.known && held.a[0]?.k === "unknown") {
        const of = this.quietly(() => this.ev(value, sc));
        if (of.k === "unknown") return;
        const filled: Type = { ...held, a: [of] };
        at.vars.set(path, filled);
        if (
          to.k === "dot" &&
          at.fn?.cls &&
          to.o.k === "name" &&
          to.o.n === at.fn.ps[0]?.n
        )
          at.fn.sets?.set(to.n, filled);
        return;
      }
      if (held || at.fn) return;
    }
  }
  private apply(
    t: Type,
    args: readonly Arg[],
    sc: Scope,
    line: number,
    name: string,
  ): Type {
    switch (t.k) {
      case "fn": {
        this.count(false);
        const skip = t.bound ? 1 : 0;
        const map = this.give(t.f, args, skip, sc, t.bound);
        return closed(this.result(t.f, t.bound, map));
      }
      case "class": {
        this.count(false);
        const init = this.member(t.c, t.a, "__init__", {
          k: "of",
          c: t.c,
          a: t.a,
        });
        const map = new Map<string, Type>();
        if (init?.t.k === "fn" && !init.t.f.mod.known) {
          for (const [n, one] of this.give(init.t.f, args, 1, sc, null))
            map.set(n, one);
        } else {
          const types = args.map((arg) => {
            const field = arg.n ? t.c.names.get(arg.n) : undefined;
            const to =
              field?.k === "value" && field.t ? this.valueIn(field, t.c) : null;
            const given = this.ev(arg.e, sc);
            if (to) this.meet(to, given);
            return given;
          });
          const [first] = types;
          if (t.c.mod.known && first && !t.a.length)
            return this.builtinMade(t.c, first);
        }
        if (t.a.length || !t.c.tps.length) return { k: "of", c: t.c, a: t.a };
        return {
          k: "of",
          c: t.c,
          a: t.c.tps.map((n) => map.get(n) ?? UNKNOWN),
        };
      }
      case "calls":
        this.count(false);
        args.forEach(({ e }) => this.ev(e, sc));
        return t.r;
      case "of": {
        const found = this.member(t.c, t.a, "__call__", t);
        if (found?.t.k === "fn") {
          this.tie(found, "calls", line);
          return this.apply(found.t, args, sc, line, name);
        }
        break;
      }
      case "any": {
        const known = t.of.filter((one) => one.k === "fn" || one.k === "class");
        if (known.length) {
          const [first, ...rest] = known;
          const all = [this.apply(first!, args, sc, line, name)];
          this.quiet += 1;
          for (const one of rest)
            all.push(this.apply(one, args, sc, line, name));
          this.quiet -= 1;
          return union(all);
        }
        break;
      }
      default:
    }
    this.count(t.k === "unknown" && (!name || this.ours.has(name)));
    const types = args.map(({ e }) => this.ev(e, sc));
    return t.k === "outside" && !types.some((one) => this.carries(one))
      ? OUTSIDE
      : UNKNOWN;
  }
  /** `list(x)`, `dict(x)`, `tuple(x)`: a copy holds what the original held. */
  private builtinMade(c: Cls, first: Type): Type {
    if (c.name === "dict" && first.k === "of")
      return this.asSuper(
        first,
        (this.builtin("Mapping") as Type & { k: "of" }).c,
      )
        ? { ...first, c }
        : { k: "of", c, a: [] };
    return { k: "of", c, a: c.tps.length === 1 ? [this.elementOf(first)] : [] };
  }
  private carries(t: Type, depth = 0): boolean {
    if (depth > 4) return true;
    if (t.k === "of" || t.k === "class")
      return !t.c.mod.known || t.a.some((one) => this.carries(one, depth + 1));
    if (t.k === "any") return t.of.some((one) => this.carries(one, depth + 1));
    return t.k === "fn" || t.k === "unknown" || t.k === "calls";
  }

  /** Hands the arguments over, and learns what the type parameters are. */
  private give(
    f: Fn,
    args: readonly Arg[],
    skip: number,
    sc: Scope,
    on: Type | null,
  ): Map<string, Type> {
    const map = new Map<string, Type>();
    const ps = f.ps.slice(skip);
    const up = this.around(f);
    const types = ps.map((p) =>
      p.t ? this.aside(f.mod, () => this.typed(p.t!, up)) : UNKNOWN,
    );
    const own =
      on && (on.k === "of" || on.k === "class") && f.cls
        ? this.asSuper({ k: "of", c: on.c, a: on.a }, f.cls)
        : null;
    const inner = own ? this.mapOf(f.cls!, own) : map;
    let next = 0;
    const later: Array<[Node & { k: "lambda" }, Type]> = [];
    for (const { n, e, star } of args) {
      let at = -1;
      if (n) at = ps.findIndex((p) => p.n === n);
      else if (!star) {
        while (next < ps.length && (ps[next]!.named || ps[next]!.star === "**"))
          next += 1;
        at = next < ps.length ? next : -1;
        if (at >= 0 && ps[at]!.star !== "*") next += 1;
      }
      const to = at >= 0 ? subst(types[at]!, own ? inner : new Map()) : UNKNOWN;
      if (e.k === "lambda") later.push([e, to]);
      else {
        const given = this.ev(e, sc);
        this.meet(to, given);
        this.unify(to, given, map);
      }
    }
    for (const [e, to] of later) {
      const wanted = subst(to, map);
      const made = this.lambda(e, sc, wanted.k === "calls" ? wanted.ps : []);
      this.unify(to, made, map);
    }
    return map;
  }
  /**
   * Python asks for a Protocol without naming who fulfils it. Handing over a
   * value that has all its members is where the code says so.
   */
  private meet(to: Type, given: Type): void {
    if (this.quiet) return;
    for (const want of parts(to))
      for (const value of parts(given)) {
        if (
          want.k !== "of" ||
          value.k !== "of" ||
          want.c === value.c ||
          value.c.mod.known
        )
          continue;
        if (!this.isProtocol(want.c) || !want.c.id || !value.c.id) continue;
        const key = `${value.c.id}\0${want.c.id}`;
        if (this.fulfilled.has(key) || this.asSuper(value, want.c)) continue;
        this.fulfilled.add(key);
        const pairsOf = want.c.fns.map(
          (f) => [f, this.member(value.c, value.a, f.name, value)] as const,
        );
        if (!pairsOf.length || pairsOf.some(([, own]) => !own)) continue;
        this.ledger.edge(value.c.id, want.c.id, "implements", value.c.l);
        for (const [f, own] of pairsOf) {
          const line = own!.id && this.ledger.symbols.get(own!.id)?.line;
          if (own!.id && f.id && line)
            this.ledger.edge(own!.id, f.id, "implements", line);
        }
      }
  }

  private selfOf(sc: Scope): Cls | null {
    for (let at: Scope | null = sc; at; at = at.up)
      if (at.fn?.cls) return at.fn.cls;
    return null;
  }

  private lambda(
    node: Node & { k: "lambda" },
    sc: Scope,
    ps: readonly Type[],
  ): Type {
    const inside: Scope = { up: sc, vars: new Map(), fixed: new Set() };
    node.ps.forEach((p, i) => {
      if (p.def) this.ev(p.def, sc);
      inside.vars.set(
        p.n,
        p.def ? this.quietly(() => this.ev(p.def!, sc)) : (ps[i] ?? UNKNOWN),
      );
    });
    return { k: "calls", ps: [...ps], r: this.ev(node.e, inside) };
  }
  private quietly<T>(work: () => T): T {
    this.quiet += 1;
    try {
      return work();
    } finally {
      this.quiet -= 1;
    }
  }

  /** The other classes a value may be: the call goes to each of them. */
  private others(node: Node & { k: "dot" }, sc: Scope, kind: EdgeKind): void {
    if (this.quiet) return;
    const on = this.quietly(() => this.ev(node.o, sc));
    if (on.k === "any")
      for (const one of on.of.slice(1))
        this.tie(this.read(one, node.n), kind, node.l);
  }

  private ev(node: Node, sc: Scope): Type {
    switch (node.k) {
      case "name":
      case "dot": {
        const seen = this.see(node, sc);
        this.tie(seen, "uses", node.l);
        if (node.k === "dot") this.others(node, sc, "uses");
        return seen.t;
      }
      case "lit":
        return node.t === "None"
          ? NONE
          : node.t === "..."
            ? UNKNOWN
            : this.builtin(node.t);
      case "str":
        for (const part of node.parts) this.ev(part, sc);
        return this.builtin("str");
      case "call":
        return this.call(node, sc);
      case "at": {
        const on = this.ev(node.o, sc);
        if (on.k === "class") {
          const a = node.i.map((one) => this.typed(one, sc));
          return { ...on, a };
        }
        for (const one of node.i) this.ev(one, sc);
        const [i] = node.i;
        const cut = i?.k === "call" && i.f.k === "name" && i.f.n === "slice";
        if (cut && on.k === "of" && on.c.mod.known) return on;
        if (on.k === "of" && on.c.mod.known && on.c.name === "tuple")
          return union(on.a);
        if (on.k === "of") {
          const found = this.member(on.c, on.a, "__getitem__", on);
          if (found?.t.k === "fn") return closed(this.result(found.t.f, on));
        }
        return on.k === "outside" ? OUTSIDE : UNKNOWN;
      }
      case "seq": {
        const types = node.items.map((one) =>
          one.k === "star"
            ? this.elementOf(this.ev(one.e, sc))
            : this.ev(one, sc),
        );
        if (node.of === "tuple") return this.builtin("tuple", ...types);
        return this.builtin(node.of, types.length ? union(types) : UNKNOWN);
      }
      case "dict": {
        const keys: Type[] = [];
        const values: Type[] = [];
        for (const [key, value] of node.items) {
          const t = key ? this.ev(key, sc) : null;
          const of = this.ev(value, sc);
          if (t) {
            keys.push(t);
            values.push(of);
          } else if (of.k === "of") {
            keys.push(of.a[0] ?? UNKNOWN);
            values.push(of.a[1] ?? UNKNOWN);
          }
        }
        return this.builtin(
          "dict",
          ...(keys.length ? [union(keys), union(values)] : [UNKNOWN, UNKNOWN]),
        );
      }
      case "each": {
        const inside: Scope = { up: sc, vars: new Map(), fixed: new Set() };
        for (const { to, from, ifs, waits } of node.gens) {
          this.assign(to, this.elementOf(this.ev(from, inside), waits), inside);
          for (const one of ifs) {
            this.ev(one, inside);
            this.show(one, true, inside);
          }
        }
        return this.builtin(
          node.of,
          ...node.e.map((one) => this.ev(one, inside)),
        );
      }
      case "lambda":
        return this.lambda(node, sc, []);
      case "bin": {
        const a = this.ev(node.a, sc);
        if (node.op === "and" || node.op === "or") {
          const inside: Scope = { up: sc, vars: new Map(), fixed: new Set() };
          this.show(node.a, node.op === "and", inside, sc);
          const b = this.ev(node.b, inside);
          return node.op === "and" ? b : union([a, b]);
        }
        const b = this.ev(node.b, sc);
        if (["<", ">", "<=", ">=", "==", "!=", "in", "is"].includes(node.op))
          return this.builtin("bool");
        if (a.k === "class" && node.op === "|") return union([a, b]);
        if (a.k === "of" && !a.c.mod.known) {
          const name = {
            "/": "__truediv__",
            "+": "__add__",
            "-": "__sub__",
            "*": "__mul__",
          }[node.op];
          const own = name && this.member(a.c, a.a, name, a);
          return own && own.t.k === "fn" ? this.result(own.t.f, a) : UNKNOWN;
        }
        if (a.k === "of" && ["+", "*", "|", "&", "-", "%"].includes(node.op))
          return a;
        return a.k === "outside" ? OUTSIDE : UNKNOWN;
      }
      case "un": {
        const t = this.ev(node.a, sc);
        if (node.op === "await") return this.awaited(t);
        return node.op === "not" ? this.builtin("bool") : t;
      }
      case "cond": {
        this.ev(node.c, sc);
        const yes: Scope = { up: sc, vars: new Map(), fixed: new Set() };
        const no: Scope = { up: sc, vars: new Map(), fixed: new Set() };
        this.show(node.c, true, yes, sc);
        this.show(node.c, false, no, sc);
        return union([this.ev(node.a, yes), this.ev(node.b, no)]);
      }
      case "walrus": {
        const t = this.ev(node.e, sc);
        let at = sc;
        while (at.up && !at.fn && !at.cls) at = at.up;
        at.vars.set(node.n, t);
        return t;
      }
      case "star":
        return this.elementOf(this.ev(node.e, sc));
      case "yield": {
        const t = node.e ? this.ev(node.e, sc) : NONE;
        for (let at: Scope | null = sc; at; at = at.up)
          if (at.got) {
            at.got.yields.push(node.from ? this.elementOf(t) : t);
            break;
          }
        const ret = this.enclosing(sc)?.ret;
        const whole =
          ret &&
          this.quietly(() => this.typed(ret, this.around(this.enclosing(sc)!)));
        // Generator[given, sent, returned]: a yield is worth what is sent.
        return whole?.k === "of" && whole.a.length > 1 ? whole.a[1]! : UNKNOWN;
      }
      default:
        this.walk([node], sc);
        return UNKNOWN;
    }
  }

  /** Notes down in `into` what a check that held, or did not, has shown. */
  private show(node: Node, held: boolean, into: Scope, sc: Scope = into): void {
    if (node.k === "un" && node.op === "not") {
      this.show(node.a, !held, into, sc);
      return;
    }
    if (node.k === "bin" && node.op === (held ? "and" : "or")) {
      this.show(node.a, held, into, sc);
      this.show(node.b, held, into, sc);
      return;
    }
    if (node.k !== "call" || node.f.k !== "name" || node.f.n !== "isinstance")
      return;
    const path = node.a[0] && pathOf(node.a[0].e);
    const of = node.a[1]?.e;
    if (!path || !of) return;
    const types = this.quietly(() =>
      (of.k === "seq" ? of.items : [of]).map((one) => this.typed(one, sc)),
    );
    const now = this.quietly(() => this.ev(node.a[0]!.e, sc));
    const same = (one: Type) =>
      one.k === "of" &&
      types.some(
        (other) =>
          other.k === "of" &&
          (one.c === other.c || Boolean(this.asSuper(one, other.c))),
      );
    if (held) {
      const kept = parts(now).filter(same);
      into.vars.set(path, kept.length ? union(kept) : union(types));
    } else if (now.k === "any")
      into.vars.set(path, union(now.of.filter((one) => !same(one))));
  }

  /* statements */

  private assign(to: Node, t: Type, sc: Scope): void {
    switch (to.k) {
      case "name": {
        for (const key of sc.vars.keys())
          if (key.startsWith(`${to.n}.`)) sc.vars.delete(key);
        if (!sc.fixed.has(to.n)) sc.vars.set(to.n, t);
        else if (t.k === "of" && !t.c.mod.known) {
          // A written type holds, but until the next value this one is more exact.
          const fixed = sc.vars.get(to.n);
          if (fixed?.k === "any") sc.vars.set(to.n, t);
        }
        return;
      }
      case "dot": {
        const on = this.see(to.o, sc);
        if (to.o.k === "name" || to.o.k === "dot") this.tie(on, "uses", to.o.l);
        const path = pathOf(to);
        const fn = this.enclosing(sc);
        const own = fn?.cls && to.o.k === "name" && to.o.n === fn.ps[0]?.n;
        if (own) {
          const known = fn.sets?.get(to.n);
          if (fn.sets && (!known || known.k === "none")) fn.sets.set(to.n, t);
        }
        // Finding the type of `self.x` leads here: it must not ask for itself.
        if (!own || !this.quiet) {
          const seen = this.read(on.t, to.n);
          this.tie(seen, "uses", to.l);
          if (!own && seen.t.k === "of") this.meet(seen.t, t);
        }
        if (path && t.k !== "unknown" && t.k !== "none") sc.vars.set(path, t);
        else if (path) sc.vars.delete(path);
        return;
      }
      case "seq": {
        const tuple =
          t.k === "of" &&
          t.c.mod.known &&
          t.c.name === "tuple" &&
          t.a.length === to.items.length
            ? t.a
            : null;
        to.items.forEach((one, i) =>
          this.assign(one, tuple?.[i] ?? this.elementOf(t), sc),
        );
        return;
      }
      case "star":
        this.assign(to.e, this.builtin("list", t), sc);
        return;
      default:
        this.ev(to, sc);
    }
  }
  private enclosing(sc: Scope): Fn | null {
    for (let at: Scope | null = sc; at; at = at.up) if (at.fn) return at.fn;
    return null;
  }

  /** Runs each way through on its own names, and keeps what they agree on. */
  private ways(
    sc: Scope,
    runs: ReadonlyArray<() => boolean>,
    loop = false,
  ): void {
    const before = new Map(sc.vars);
    const after: Array<Map<string, Type>> = [];
    if (loop) this.leaving.push(after);
    for (const run of runs) {
      sc.vars.clear();
      for (const [name, t] of before) sc.vars.set(name, t);
      if (!run()) after.push(new Map(sc.vars));
    }
    if (loop) this.leaving.pop();
    if (!after.length) after.push(before);
    sc.vars.clear();
    const names = new Set(after.flatMap((one) => [...one.keys()]));
    for (const name of names) {
      const types = after.flatMap((one) => one.get(name) ?? []);
      if (name.includes(".") && types.length < after.length) continue;
      sc.vars.set(name, union(types));
    }
  }

  private walk(body: readonly Node[], sc: Scope): void {
    for (const node of body) this.step(node, sc);
  }
  private step(node: Node, sc: Scope): void {
    switch (node.k) {
      case "do":
        for (const part of node.parts) this.ev(part, sc);
        return;
      case "assert":
        for (const part of node.parts) this.ev(part, sc);
        if (node.parts[0]) this.show(node.parts[0], true, sc);
        return;
      case "leave":
        for (const part of node.parts) this.ev(part, sc);
        if (node.loop) this.leaving.at(-1)?.push(new Map(sc.vars));
        return;
      case "return": {
        const t = node.e ? this.ev(node.e, sc) : NONE;
        for (let at: Scope | null = sc; at; at = at.up)
          if (at.got) {
            at.got.returns.push(t);
            break;
          }
        const fn = this.enclosing(sc);
        if (fn?.ret && !this.quiet) this.meet(this.awaited(this.gives(fn)), t);
        return;
      }
      case "set":
        this.set(node, sc);
        return;
      case "if":
        this.ev(node.c, sc);
        this.ways(sc, [
          () => {
            this.show(node.c, true, sc);
            this.walk(node.a, sc);
            return leaves(node.a);
          },
          () => {
            this.show(node.c, false, sc);
            this.walk(node.b, sc);
            return leaves(node.b);
          },
        ]);
        return;
      case "while":
        this.ev(node.c, sc);
        this.ways(
          sc,
          [
            () => {
              this.show(node.c, true, sc);
              this.walk(node.a, sc);
              return leaves(node.a);
            },
            () => false,
          ],
          true,
        );
        this.walk(node.b, sc);
        return;
      case "for": {
        const of = this.elementOf(this.ev(node.from, sc), node.waits);
        this.assign(node.to, of, sc);
        this.ways(
          sc,
          [
            () => {
              this.walk(node.a, sc);
              return leaves(node.a);
            },
            () => false,
          ],
          true,
        );
        this.walk(node.b, sc);
        return;
      }
      case "try":
        this.ways(sc, [
          () => {
            this.walk(node.a, sc);
            return leaves(node.a);
          },
          ...node.on.map(({ t, n, many, a }) => () => {
            const types = t
              ? (t.k === "seq" ? t.items : [t]).map((one) =>
                  this.typed(one, sc),
                )
              : [];
            if (n)
              sc.vars.set(n, many || !types.length ? OUTSIDE : union(types));
            this.walk(a, sc);
            return leaves(a);
          }),
        ]);
        this.walk(node.b, sc);
        return;
      case "with":
        for (const { e, to } of node.items) {
          const on = this.ev(e, sc);
          if (to) this.assign(to, this.entered(on, node.waits), sc);
        }
        this.walk(node.a, sc);
        return;
      case "match": {
        const t = this.ev(node.s, sc);
        const path = pathOf(node.s);
        this.ways(sc, [
          ...node.cases.map(({ p, guard, a }) => () => {
            const shown = this.fit(p, t, sc);
            if (path && shown) sc.vars.set(path, shown);
            if (guard) {
              this.ev(guard, sc);
              this.show(guard, true, sc);
            }
            this.walk(a, sc);
            return leaves(a);
          }),
          () => false,
        ]);
        return;
      }
      case "def":
        this.defined(node.f, sc);
        return;
      case "class":
        this.made(node.c, sc);
        return;
      case "import":
        this.imported(node, sc);
        return;
      default:
        this.ev(node, sc);
    }
  }
  private set(node: Node & { k: "set" }, sc: Scope): void {
    const [to] = node.to;
    // A constant of the module is where its own value is read from.
    const bound =
      !sc.up && !sc.fn && to?.k === "name"
        ? this.mod.names.get(to.n)
        : undefined;
    const id = bound?.k === "value" ? bound.id : undefined;
    const { from } = this;
    if (id && !this.quiet) this.from = id;
    let t: Type | null = null;
    if (node.t) {
      const written = this.typed(node.t, sc);
      if (!["TypeAlias", "Final", "ClassVar"].includes(lastName(node.t)))
        t = written;
    }
    if (node.e) {
      const value = this.ev(node.e, sc);
      if (t) this.meet(t, value);
      else t = value;
    }
    this.from = from;
    if (node.op !== "=") {
      for (const one of node.to) this.ev(one, sc);
      return;
    }
    if (node.e === null && to?.k !== "name" && to?.k !== "dot") return;
    for (const one of node.to) {
      this.assign(one, t ?? UNKNOWN, sc);
      if (node.t && one.k === "name") {
        sc.vars.set(one.n, t ?? UNKNOWN);
        sc.fixed.add(one.n);
      }
    }
  }
  private entered(on: Type, waits: boolean): Type {
    if (on.k === "any")
      return union(on.of.map((one) => this.entered(one, waits)));
    if (on.k !== "of") return on.k === "outside" ? OUTSIDE : UNKNOWN;
    const found = this.member(
      on.c,
      on.a,
      waits ? "__aenter__" : "__enter__",
      on,
    );
    if (found?.t.k !== "fn") return on.c.opaque ? OUTSIDE : UNKNOWN;
    return closed(
      waits
        ? this.awaited(this.result(found.t.f, on))
        : this.result(found.t.f, on),
    );
  }
  /** Gives names to what a pattern takes apart; tells what the value is. */
  private fit(p: Pattern, t: Type, sc: Scope): Type | null {
    switch (p.k) {
      case "any":
        if (p.n) sc.vars.set(p.n, t);
        return null;
      case "value":
        this.ev(p.e, sc);
        return null;
      case "as": {
        const shown = this.fit(p.p, t, sc);
        sc.vars.set(p.n, shown ?? t);
        return shown;
      }
      case "or": {
        const all = p.ps.map((one) => this.fit(one, t, sc));
        return all.every((one) => one) ? union(all as Type[]) : null;
      }
      case "many":
        p.ps.forEach((one, i) => {
          const tuple =
            t.k === "of" && t.c.name === "tuple" && t.a.length === p.ps.length
              ? t.a[i]
              : undefined;
          this.fit(one, tuple ?? UNKNOWN, sc);
        });
        return null;
      case "of": {
        const of = this.typed(p.t, sc);
        for (const one of p.ps) this.fit(one, UNKNOWN, sc);
        for (const [n, one] of p.named) this.fit(one, this.read(of, n).t, sc);
        return of;
      }
    }
  }

  private defined(f: Fn, sc: Scope): void {
    if (!f.cls && (sc.fn ?? sc.up)) {
      f.up = sc;
      (sc.own ??= new Map()).set(f.name, { k: "fn", f, all: [f] });
      if (!this.quiet) this.declareFn(f, null);
    }
    // While types are being worked out, only what is asked for is read.
    if (this.quiet) return;
    const { from } = this;
    this.from = f.id ?? from;
    // `@name.setter` is part of declaring the property, not a use of it.
    for (const note of f.notes)
      if (!(note.k === "dot" && note.o.k === "name" && note.o.n === f.name))
        this.ev(note, sc);
    for (const p of f.ps) {
      if (p.t) this.typed(p.t, sc);
      if (p.def) this.ev(p.def, sc);
      if (!p.t) {
        const given = this.fixture(f, p);
        if (given) this.tie(given, "uses", p.l);
      }
    }
    if (f.ret) this.typed(f.ret, sc);
    if (f.cls) this.setsOf(f);
    const inside = this.quietly(() => this.fnScope(f));
    this.walk(f.body, inside);
    this.from = from;
  }

  private made(c: Cls, sc: Scope): void {
    const local = !c.outer && Boolean(sc.fn ?? sc.up);
    if (local) {
      c.up = sc;
      if (!c.names.size) collect(c.body, c.names, c.mod, c);
      (sc.own ??= new Map()).set(c.name, { k: "cls", c });
      if (!this.quiet) this.declareCls(c, null);
    }
    if (this.quiet) return;
    const { from } = this;
    this.from = c.id ?? from;
    for (const note of c.notes) this.ev(note, sc);
    for (const { e, n } of c.bases) {
      if (n) {
        this.ev(e, sc);
        continue;
      }
      const base = e.k === "at" ? e.o : e;
      if (e.k === "at") for (const one of e.i) this.typed(one, sc);
      const seen = this.see(base, sc);
      if (seen.t.k !== "class")
        this.tie(seen, "uses", "l" in base ? base.l : c.l);
      else
        this.edge(
          seen.id ?? seen.t.c.id,
          this.isProtocol(seen.t.c) && !this.isProtocol(c)
            ? "implements"
            : "extends",
          "l" in base ? base.l : c.l,
        );
    }
    this.sites.push(c);
    const inside: Scope = {
      up: c.up ?? (sc.cls ? sc : null),
      vars: new Map(),
      fixed: new Set(),
      cls: c,
    };
    this.walk(c.body, inside);
    this.sites.pop();
    this.from = from;
    for (const f of c.fns) {
      if (!f.id || (f.name.startsWith("__") && f.name !== "__call__")) continue;
      for (const base of this.bases(c)) {
        const above = this.member(base.c, [], f.name, {
          k: "of",
          c: base.c,
          a: [],
        });
        if (above?.id && above.id !== f.id) {
          this.ledger.edge(f.id, above.id, "implements", f.l);
          break;
        }
      }
    }
  }

  private imported(node: Node & { k: "import" }, sc: Scope): void {
    if (sc.fn ?? sc.up)
      for (const [name, bound] of node.names) {
        const simple = name.split(".")[0]!;
        if (simple === name) (sc.own ??= new Map()).set(name, bound);
        else sc.vars.set(simple, this.packagePath([simple], this.mod));
      }
    if (this.quiet) return;
    const reach = (m: Mod | null, line: number) => {
      if (m && m !== this.mod)
        this.ledger.edge(this.mod.path, m.path, "imports", line);
      return Boolean(m);
    };
    const outside = (from: readonly string[]) => {
      const [top] = from;
      if (!top) return;
      this.ledger.library(
        this.mod.path,
        STANDARD.has(top) ? "python" : this.installedAs(top),
      );
    };
    if (
      node.star &&
      !reach(this.find(node.star, node.dots, this.mod), node.l) &&
      !node.dots
    )
      outside(node.star);
    for (const [, { from, dots, name, l }] of node.names) {
      const inner =
        name === null ? null : this.find([...from, name], dots, this.mod);
      const m = this.find(from, dots, this.mod);
      // `from pkg import part` reaches the part; the package only passes it on.
      const own = m && name !== null && m.names.has(name);
      const found = inner && !own ? reach(inner, l) : reach(m, l);
      if (!found && !dots) outside(from);
    }
  }
  private installedAs(top: string): string {
    const name = INSTALLED[top] ?? top;
    return this.installed.get(name.toLowerCase().replaceAll("_", "-")) ?? name;
  }
}

/** Whether a method gives anything to its first parameter. */
function mentionsSelf(f: Fn): boolean {
  const self = f.ps[0]?.n;
  if (!self) return false;
  const visit = (body: readonly Node[]): boolean =>
    body.some((node) => {
      switch (node.k) {
        case "set":
          return node.to.some(function own(to): boolean {
            if (to.k === "seq") return to.items.some(own);
            return to.k === "dot" && to.o.k === "name" && to.o.n === self;
          });
        case "if":
        case "while":
        case "for":
          return visit(node.a) || visit(node.b);
        case "try":
          return (
            visit(node.a) || visit(node.b) || node.on.some(({ a }) => visit(a))
          );
        case "with":
          return visit(node.a) || node.items.some(({ to }) => to?.k === "dot");
        case "match":
          return node.cases.some(({ a }) => visit(a));
        default:
          return false;
      }
    });
  return visit(f.body);
}

/**
 * Python by its own annotations, by what is assigned and by what is imported.
 * A use is tied when the type of what it is called on is known; what stays
 * open is counted, never guessed from its name.
 */
export const pythonExtractor = (): LanguageExtractor => ({
  language: "Python",
  reading: "types",
  extensions: [".py"],
  async extract({ files, manifests }): Promise<Extraction> {
    const ledger = new Ledger();
    const installed = new Map<string, string>();
    for (const [file, text] of manifests)
      if (/\.(?:toml|txt)$/u.test(file))
        for (const { name } of readManifest(file, text).uses)
          installed.set(name.toLowerCase().replaceAll("_", "-"), name);
    const mods = files.map((file) => parse(file));
    const resolver = new Resolver(mods, ledger, installed);
    resolver.run();
    for (const mod of mods)
      if (mod.failures)
        ledger.gaps.push(
          `${mod.path}: ${mod.failures} parts could not be read`,
        );
    if (resolver.open)
      ledger.gaps.push(
        `Python: ${resolver.open} of ${resolver.all} calls could not be tied to a declaration`,
      );
    return ledger.extraction();
  },
});
