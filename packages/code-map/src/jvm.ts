import {
  firstSentence,
  type EdgeKind,
  type Extraction,
  type LanguageExtractor,
  type SourceFile,
} from "./model.js";
import {
  Ledger,
  oneLine,
  pairs,
  scan,
  Unreadable,
  type Token,
} from "./scan.js";

/* ---------------------------------------------------------------- syntax */

interface TypeRef {
  /** Its name by parts: Map.Entry is ["Map", "Entry"]. */
  n: string[];
  a: TypeRef[];
  l: number;
  /** The line of each part, when the name goes over several. */
  ls?: number[];
  /** Dimensions of an array. */
  dims?: number;
  /** The other bounds of an intersection. */
  also?: TypeRef[];
  fn?: { recv: TypeRef | null; ps: TypeRef[]; r: TypeRef };
}
interface TypeParam {
  n: string;
  up: TypeRef | null;
  owned?: Var;
}
interface Param {
  n: string;
  t: TypeRef | null;
  l: number;
  def?: Node;
  many?: boolean;
  notes: Note[];
  /** Kotlin: it is also a property of the class. */
  prop?: boolean;
}
interface Note {
  t: TypeRef;
  a: Arg[];
}
interface Arg {
  e: Node;
  n?: string;
}
interface Pattern {
  t: TypeRef | null;
  n?: string;
  subs?: Pattern[];
}
interface Case {
  pats: Pattern[];
  labels: Node[];
  guard?: Node;
  body: Node;
}

type Node =
  | { k: "name"; n: string; l: number; ta?: TypeRef[] }
  | { k: "dot"; o: Node; n: string; l: number; ta?: TypeRef[] }
  | { k: "call"; f: Node; a: Arg[]; l: number }
  | { k: "new"; t: TypeRef; a: Arg[]; body?: Decl; outer?: Node; l: number }
  /** `split` holds, by position, the names that take one argument apart. */
  | {
      k: "lambda";
      ps: Param[];
      split?: Map<number, Param[]>;
      body: Node;
      it: boolean;
      l: number;
    }
  | { k: "ref"; o: Node | null; t?: TypeRef; n: string; l: number }
  | { k: "lit"; t: string }
  | { k: "str"; parts: Node[] }
  | { k: "bin"; op: string; a: Node; b: Node; l: number }
  | { k: "un"; op: string; a: Node; l: number }
  | { k: "cond"; c: Node; a: Node; b: Node | null }
  | { k: "is"; o: Node; p: Pattern; not: boolean }
  | { k: "cast"; t: TypeRef; o: Node }
  | { k: "index"; o: Node; i: Node[]; l: number }
  | { k: "switch"; s: Node | null; cases: Case[]; l: number }
  | { k: "array"; t: TypeRef | null; items: Node[] }
  | { k: "this"; label?: string }
  | { k: "super"; label?: string }
  | { k: "classlit"; o: Node | null; t?: TypeRef; l: number }
  | { k: "assign"; op: string; a: Node; b: Node; l: number }
  | { k: "object"; d: Decl }
  | { k: "fun"; f: Fun }
  /** `flat`: its names belong to the block around it. */
  | { k: "block"; s: Node[]; flat?: boolean }
  | {
      k: "try";
      res: Node[];
      body: Node;
      catches: Array<{ p: Param; body: Node }>;
      last: Node | null;
    }
  | { k: "jump"; how: string; e: Node | null; label?: string }
  | { k: "var"; ps: Param[]; init: Node | null; by?: boolean; split: boolean }
  | { k: "each"; ps: Param[]; split: boolean; of: Node; body: Node }
  | { k: "loop"; parts: Node[]; body: Node }
  | { k: "type"; d: Decl }
  | { k: "note"; a: Note };

interface Member {
  name: string;
  l: number;
  end: number;
  mods: ReadonlySet<string>;
  notes: Note[];
  doc?: string;
  sig?: string;
  owner: Decl | null;
  unit: Unit;
  id?: string;
}
interface Fun extends Member {
  k: "fun";
  tps: TypeParam[];
  ps: Param[];
  ret: TypeRef | null;
  recv: TypeRef | null;
  body: Node | null;
  /** Types and values its header names besides the ones above. */
  throws?: TypeRef[];
  extra?: Node;
  /** Kotlin: `= expression`, from which its type may be read. */
  short?: boolean;
  ctor?: boolean;
  /** Not written: made by the compiler or a library from this field. */
  from?: Field;
  gives?: Type;
  /** The types of its parameters and of its receiver, once worked out. */
  takes?: Type[];
  on?: Type;
  scope?: Scope;
  busy?: boolean;
}
interface Field extends Member {
  k: "field";
  t: TypeRef | null;
  init: Node | null;
  /** Its value comes from what `by` names. */
  by?: boolean;
  recv: TypeRef | null;
  tps: TypeParam[];
  get: Node | null;
  set: Node | null;
  gives?: Type;
  busy?: boolean;
}
interface Decl extends Member {
  k: "decl";
  form: "class" | "interface" | "enum" | "record" | "object" | "alias";
  tps: TypeParam[];
  supers: Array<{
    t: TypeRef;
    a: Arg[] | null;
    role: "extends" | "implements" | null;
    by?: Node;
  }>;
  /** The primary constructor or the components of a record. */
  ps: Param[] | null;
  funs: Fun[];
  fields: Field[];
  types: Decl[];
  inits: Node[];
  entries: string[];
  companion?: Decl;
  /** A typealias stands for this. */
  target?: TypeRef;
  bases?: Cls[];
  /** Part of what it inherits is declared outside the repository. */
  opaque?: boolean;
  busy?: boolean;
  byName?: Map<string, Fun[]>;
  fieldsByName?: Map<string, Field>;
  /** The one method a lambda stands for. */
  sam?: Fun | null;
  /** Where the names of its header are looked up. */
  scope?: Scope;
  type?: Cls;
}
interface Import {
  n: string[];
  star: boolean;
  fixed: boolean;
  alias?: string;
  l: number;
}
interface Unit {
  path: string;
  pkg: string;
  kotlin: boolean;
  /** One of the descriptions of the platform below, not code of the repository. */
  known: boolean;
  /** Kotlin: the class that holds its functions when Java calls them. */
  holder: string;
  imports: Import[];
  types: Decl[];
  funs: Fun[];
  fields: Field[];
  inits: Node[];
  names: Map<string, Decl | Ext | null>;
  failures: number;
  /** What the comment at its top says. */
  said?: string;
}

const NONE: ReadonlySet<string> = new Set();
const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const JAVA_MODIFIERS = words(
  "public protected private static final abstract native synchronized transient volatile strictfp default sealed",
);
const JAVA_RESERVED = words(
  "return new else case throw instanceof if for while do switch try catch finally break continue assert import package class interface enum extends implements throws this super null true false public private protected static final abstract synchronized",
);
const PRIMITIVES = words("int long double float boolean byte short char void");
const KOTLIN_MODIFIERS = words(
  "public private internal protected open abstract final sealed data inner enum annotation value inline infix operator tailrec suspend external const lateinit override expect actual vararg noinline crossinline reified companion",
);
const KOTLIN_RESERVED = words(
  "as break class continue do else false for fun if in interface is null object return super this throw true try typealias val var when while",
);
const ASSIGN = words("= += -= *= /= %= &= |= ^= <<= >>=");

const levels = (list: string): ReadonlyMap<string, number> =>
  new Map(
    list
      .split(" ; ")
      .flatMap((signs, level) =>
        signs.split(" ").map((sign) => [sign, level] as const),
      ),
  );
const JAVA_LEVELS = levels(
  "|| ; && ; | ; ^ ; & ; == != ; < > <= >= instanceof ; << >> ; + - ; * / %",
);
const KOTLIN_LEVELS = levels(
  "|| ; && ; == != === !== ; < > <= >= ; in is !in !is ; ?: ; infix ; .. ..< ; + - ; * / % ; as",
);

abstract class Parser {
  protected i = 0;
  protected readonly closes: Int32Array;

  constructor(
    protected readonly tokens: readonly Token[],
    protected readonly text: string,
    readonly unit: Unit,
  ) {
    this.closes = pairs(tokens);
  }

  protected get tk(): Token {
    return this.tokens[this.i]!;
  }
  protected peek(ahead = 1): Token {
    return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)]!;
  }
  protected is(v: string, ahead = 0): boolean {
    const token = ahead ? this.peek(ahead) : this.tk;
    return token.v === v && (token.t === "op" || token.t === "id");
  }
  protected eat(v: string): boolean {
    if (!this.is(v)) return false;
    this.i += 1;
    return true;
  }
  protected need(v: string): void {
    if (!this.eat(v)) this.fail();
  }
  protected fail(): never {
    throw new Unreadable(`${this.unit.path}:${this.tk.line}`);
  }
  protected id(): string {
    if (this.tk.t !== "id") this.fail();
    const { v } = this.tk;
    this.i += 1;
    return v;
  }
  /** Adds a part to a name that may continue on the next line. */
  protected part(ref: TypeRef): void {
    const { line } = this.tk;
    if (line !== ref.l) {
      ref.ls ??= ref.n.map(() => ref.l);
      ref.ls[ref.n.length] = line;
    }
    ref.n.push(this.id());
  }
  protected get done(): boolean {
    return this.tk.t === "end";
  }
  protected lastLine(): number {
    return this.tokens[Math.max(0, this.i - 1)]!.line;
  }
  protected glued(ahead = 0): boolean {
    return this.peek(ahead - 1).to === this.peek(ahead).at;
  }

  /** Reads one piece; what cannot be read is skipped, never guessed. */
  protected guard(read: () => void): void {
    const start = this.i;
    try {
      read();
      if (this.i === start) this.fail();
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      this.unit.failures += 1;
      this.i = start;
      do {
        if (this.done) return;
        const close = this.closes[this.i]!;
        const ended = this.is(";") || (close >= 0 && this.is("{"));
        this.i = close >= 0 ? close + 1 : this.i + 1;
        if (ended) return;
      } while (!this.is("}") && !(this.unit.kotlin && this.tk.fresh));
    }
  }

  protected member(
    name: string,
    first: number,
    mods: ReadonlySet<string>,
    notes: Note[],
    owner: Decl | null,
  ): Member {
    const { doc, line } = this.tokens[first]!;
    const said = doc && firstSentence(doc);
    return {
      name,
      l: line,
      end: line,
      mods,
      notes,
      ...(said ? { doc: said } : {}),
      owner,
      unit: this.unit,
    };
  }
  protected signature(first: number, last: number): string {
    return oneLine(
      this.text.slice(this.tokens[first]!.at, this.tokens[last]!.at),
    );
  }
  protected decl(form: Decl["form"], base: Member): Decl {
    return {
      ...base,
      k: "decl",
      form,
      tps: [],
      supers: [],
      ps: null,
      funs: [],
      fields: [],
      types: [],
      inits: [],
      entries: [],
    };
  }
  protected fun(base: Member, tps: TypeParam[], ret: TypeRef | null): Fun {
    return { ...base, k: "fun", tps, ps: [], ret, recv: null, body: null };
  }
  protected field(base: Member, t: TypeRef | null): Field {
    return {
      ...base,
      k: "field",
      t,
      init: null,
      recv: null,
      tps: [],
      get: null,
      set: null,
    };
  }
}

const plain = (n: string, l: number): TypeRef => ({ n: [n], a: [], l });

class JavaParser extends Parser {
  file(): void {
    const { unit } = this;
    // It says what a module needs and gives, and declares nothing.
    if (/(?:^|\/)module-info\.java$/u.test(unit.path)) return;
    while (!this.done) {
      if (this.eat(";")) continue;
      this.guard(() => {
        if (this.is("import")) return this.import();
        const first = this.i;
        const { mods, notes, start } = this.modifiers();
        if (this.is("package") && !mods.size) {
          this.i += 1;
          unit.pkg = this.dotted().join(".");
          this.need(";");
        } else this.item(null, first, start, mods, notes);
      });
    }
  }

  private dotted(): string[] {
    const n = [this.id()];
    while (this.is(".") && this.peek().t === "id") {
      this.i += 1;
      n.push(this.id());
    }
    return n;
  }

  private import(): void {
    const { line } = this.tk;
    this.need("import");
    if (this.is("module") && this.peek().t === "id") this.i += 1;
    const fixed = this.eat("static");
    const n = this.dotted();
    const star = this.eat(".") && this.eat("*");
    this.need(";");
    this.unit.imports.push({ n, star, fixed, l: line });
  }

  private modifiers(): { mods: Set<string>; notes: Note[]; start: number } {
    const mods = new Set<string>();
    const notes: Note[] = [];
    let start = -1;
    for (;;) {
      if (this.is("@") && !this.is("interface", 1)) {
        notes.push(this.note());
        continue;
      }
      if (this.is("non") && this.is("-", 1) && this.is("sealed", 2)) {
        if (start < 0) start = this.i;
        this.i += 3;
        continue;
      }
      const { v, t } = this.tk;
      if (t !== "id" || !JAVA_MODIFIERS.has(v)) break;
      if (v === "sealed" && this.peek().t !== "id") break;
      if (start < 0) start = this.i;
      mods.add(v);
      this.i += 1;
    }
    return { mods, notes, start: start < 0 ? this.i : start };
  }

  private note(): Note {
    this.need("@");
    const { line } = this.tk;
    const t: TypeRef = { n: this.dotted(), a: [], l: line };
    const a: Arg[] = [];
    if (this.eat("(")) {
      while (!this.is(")")) {
        if (this.tk.t === "id" && this.is("=", 1)) {
          const n = this.id();
          this.i += 1;
          a.push({ n, e: this.noteValue() });
        } else a.push({ e: this.noteValue() });
        if (!this.eat(",")) break;
      }
      this.need(")");
    }
    return { t, a };
  }
  private noteValue(): Node {
    if (this.is("@")) return { k: "note", a: this.note() };
    if (this.is("{")) return this.arrayItems(null, () => this.noteValue());
    return this.expr();
  }
  private arrayItems(t: TypeRef | null, item: () => Node): Node {
    const items: Node[] = [];
    this.need("{");
    while (!this.is("}")) {
      items.push(item());
      if (!this.eat(",")) break;
    }
    this.need("}");
    return { k: "array", t, items };
  }
  private readonly arrayItem = (): Node =>
    this.is("{") ? this.arrayItems(null, this.arrayItem) : this.expr();

  /* types */

  private maybeType(): TypeRef | null {
    while (this.is("@") && !this.is("interface", 1)) this.note();
    const { line } = this.tk;
    if (this.eat("?")) {
      if (this.eat("extends") || this.eat("super")) return this.maybeType();
      return plain("?", line);
    }
    if (this.tk.t !== "id" || JAVA_RESERVED.has(this.tk.v)) return null;
    const ref: TypeRef = { n: [this.id()], a: [], l: line };
    for (;;) {
      if (this.is("<")) {
        const a = this.maybeTypeArgs();
        if (!a) return null;
        ref.a = a;
      }
      if (!this.is(".")) break;
      const next = this.is("@", 1) ? 3 : 1;
      const token = this.peek(next);
      if (token.t !== "id" || JAVA_RESERVED.has(token.v)) break;
      this.i += next;
      this.part(ref);
    }
    return this.dims(ref);
  }
  private maybeTypeArgs(): TypeRef[] | null {
    const a: TypeRef[] = [];
    this.i += 1;
    if (this.eat(">")) return a;
    for (;;) {
      const one = this.maybeType();
      if (!one) return null;
      while (this.eat("&")) {
        const other = this.maybeType();
        if (!other) return null;
        (one.also ??= []).push(other);
      }
      a.push(one);
      if (this.eat(",")) continue;
      return this.eat(">") ? a : null;
    }
  }
  private type(): TypeRef {
    return this.maybeType() ?? this.fail();
  }
  /** `int[] a[]`: brackets after the name belong to the type as well. */
  private dims(type: TypeRef): TypeRef {
    let extra = 0;
    for (;;) {
      // Each dimension may have notes of its own: `String @Nullable []`.
      const start = this.i;
      while (this.is("@") && !this.is("interface", 1)) this.note();
      if (!this.is("[") || !this.is("]", 1)) {
        this.i = start;
        break;
      }
      this.i += 2;
      extra += 1;
    }
    return extra ? { ...type, dims: (type.dims ?? 0) + extra } : type;
  }
  private typeParams(): TypeParam[] {
    const found: TypeParam[] = [];
    if (!this.eat("<")) return found;
    while (!this.is(">")) {
      while (this.is("@")) this.note();
      const n = this.id();
      let up: TypeRef | null = null;
      if (this.eat("extends")) {
        up = this.type();
        while (this.eat("&")) (up.also ??= []).push(this.type());
      }
      found.push({ n, up });
      if (!this.eat(",")) break;
    }
    this.need(">");
    return found;
  }

  /* declarations */

  private typeForm(): Decl["form"] | null {
    if (this.is("class")) return "class";
    if (this.is("interface")) return "interface";
    if (this.is("enum") && this.peek().t === "id") return "enum";
    if (this.is("@") && this.is("interface", 1)) {
      this.i += 1;
      return "interface";
    }
    if (
      this.is("record") &&
      this.peek().t === "id" &&
      (this.is("(", 2) || this.is("<", 2))
    )
      return "record";
    return null;
  }

  private item(
    owner: Decl | null,
    first: number,
    start: number,
    mods: Set<string>,
    notes: Note[],
  ): void {
    const inside = owner ?? this.unit;
    const form = this.typeForm();
    if (form) {
      inside.types.push(this.typeDecl(form, owner, first, start, mods, notes));
      return;
    }
    if (this.is("{")) {
      inside.inits.push(this.block());
      return;
    }
    const tps = this.typeParams();
    while (this.is("@")) notes.push(this.note());
    const compact = owner?.ps && this.is("{", 1) ? owner.ps : null;
    if (owner && this.is(owner.name) && (this.is("(", 1) || compact)) {
      this.i += 1;
      const base = this.member("constructor", first, mods, notes, owner);
      const fun = this.fun(base, tps, null);
      fun.ctor = true;
      fun.ps = compact ?? this.params();
      this.rest(fun, start);
      inside.funs.push(fun);
      return;
    }
    const type = this.type();
    if (this.is("(", 1)) {
      const fun = this.fun(
        this.member(this.id(), first, mods, notes, owner),
        tps,
        type,
      );
      fun.ps = this.params();
      fun.ret = this.dims(type);
      this.rest(fun, start);
      inside.funs.push(fun);
      return;
    }
    do {
      const field = this.field(
        this.member(this.id(), first, mods, notes, owner),
        type,
      );
      field.t = this.dims(type);
      if (this.eat("=")) field.init = this.arrayItem();
      field.end = this.lastLine();
      inside.fields.push(field);
    } while (this.eat(","));
    this.need(";");
  }

  private rest(fun: Fun, start: number): void {
    if (this.eat("throws")) {
      fun.throws = [];
      do fun.throws.push(this.type());
      while (this.eat(","));
    }
    fun.sig = this.signature(start, this.i);
    if (this.eat("default")) fun.extra = this.noteValue();
    if (this.is("{")) fun.body = this.block();
    else this.need(";");
    fun.end = this.lastLine();
  }

  private params(): Param[] {
    const found: Param[] = [];
    this.need("(");
    while (!this.is(")")) {
      const { notes } = this.modifiers();
      const t = this.type();
      while (this.is("@")) notes.push(this.note());
      const many = this.eat("...");
      const l = this.tk.line;
      if (this.eat("this")) {
        this.eat(",");
        continue;
      }
      const n = this.id();
      found.push({ n, t: this.dims(t), l, notes, ...(many ? { many } : {}) });
      if (!this.eat(",")) break;
    }
    this.need(")");
    return found;
  }

  private typeDecl(
    form: Decl["form"],
    owner: Decl | null,
    first: number,
    start: number,
    mods: Set<string>,
    notes: Note[],
  ): Decl {
    this.i += 1;
    const decl = this.decl(
      form,
      this.member(this.id(), first, mods, notes, owner),
    );
    decl.tps = this.typeParams();
    if (form === "record") decl.ps = this.params();
    for (const role of ["extends", "implements"] as const)
      if (this.eat(role))
        do decl.supers.push({ t: this.type(), a: null, role });
        while (this.eat(","));
    if (this.eat("permits"))
      do this.type();
      while (this.eat(","));
    if (form === "record") decl.sig = this.signature(start, this.i);
    this.body(decl);
    decl.end = this.lastLine();
    return decl;
  }

  private body(decl: Decl): void {
    this.need("{");
    if (decl.form === "enum") {
      while (this.tk.t === "id" || this.is("@")) {
        while (this.is("@")) decl.inits.push({ k: "note", a: this.note() });
        const { line: l } = this.tk;
        decl.entries.push(this.id());
        if (this.is("("))
          decl.inits.push({
            k: "call",
            f: { k: "super", label: "entry" },
            a: this.args(),
            l,
          });
        if (this.is("{"))
          decl.inits.push({
            k: "object",
            d: this.anonymous(plain(decl.name, l), decl),
          });
        if (!this.eat(",")) break;
      }
      if (!this.eat(";") && !this.is("}")) this.fail();
    }
    while (!this.is("}") && !this.done) {
      if (this.eat(";")) continue;
      this.guard(() => {
        const first = this.i;
        const { mods, notes, start } = this.modifiers();
        this.item(decl, first, start, mods, notes);
      });
    }
    this.need("}");
  }

  private anonymous(t: TypeRef, owner: Decl | null): Decl {
    const decl = this.decl("class", this.member("", this.i, NONE, [], owner));
    decl.supers.push({ t, a: null, role: null });
    this.body(decl);
    decl.end = this.lastLine();
    return decl;
  }

  /* statements */

  private block(): Node {
    const s: Node[] = [];
    this.need("{");
    while (!this.is("}") && !this.done) {
      if (this.eat(";")) continue;
      this.guard(() => s.push(this.statement()));
    }
    this.need("}");
    return { k: "block", s };
  }

  private paren(): Node {
    this.need("(");
    const e = this.expr();
    this.need(")");
    return e;
  }

  private localVars(): Node | null {
    const start = this.i;
    const { mods, notes } = this.modifiers();
    const type = this.maybeType();
    if (
      type &&
      this.tk.t === "id" &&
      !JAVA_RESERVED.has(this.tk.v) &&
      ["=", ";", ",", ":", "["].some((sign) => this.is(sign, 1))
    ) {
      const s: Node[] = [];
      do {
        const l = this.tk.line;
        const n = this.id();
        const t = this.dims(type);
        const init = this.eat("=") ? this.arrayItem() : null;
        s.push({ k: "var", ps: [{ n, t, l, notes }], init, split: false });
      } while (this.eat(","));
      return s.length === 1 ? s[0]! : { k: "block", s, flat: true };
    }
    if (mods.size) this.fail();
    this.i = start;
    return null;
  }

  private statement(): Node {
    const { v, t } = this.tk;
    if (t === "op" && v === "{") return this.block();
    if (t === "op" && v === ";") {
      this.i += 1;
      return { k: "block", s: [] };
    }
    if (t === "id") {
      const special = this.keyword(v);
      if (special) return special;
      if (this.is(":", 1)) {
        this.i += 2;
        return this.statement();
      }
    }
    if (t === "id" || this.is("@")) {
      const first = this.i;
      const { mods, notes, start } = this.modifiers();
      const form = this.typeForm();
      if (form)
        return {
          k: "type",
          d: this.typeDecl(form, null, first, start, mods, notes),
        };
      this.i = first;
      const vars = this.localVars();
      if (vars) {
        this.need(";");
        return vars;
      }
    }
    const e = this.expr();
    this.need(";");
    return e;
  }

  private keyword(v: string): Node | null {
    switch (v) {
      case "if": {
        this.i += 1;
        const c = this.paren();
        const a = this.statement();
        return {
          k: "cond",
          c,
          a,
          b: this.eat("else") ? this.statement() : null,
        };
      }
      case "while":
        this.i += 1;
        return { k: "loop", parts: [this.paren()], body: this.statement() };
      case "do": {
        this.i += 1;
        const body = this.statement();
        this.need("while");
        const c = this.paren();
        this.eat(";");
        return { k: "loop", parts: [c], body };
      }
      case "for":
        return this.forLoop();
      case "try":
        return this.tryBlock();
      case "synchronized":
        this.i += 1;
        return { k: "loop", parts: [this.paren()], body: this.block() };
      case "return":
      case "throw": {
        this.i += 1;
        const e = this.is(";") ? null : this.expr();
        this.need(";");
        return { k: "jump", how: v, e };
      }
      case "break":
      case "continue":
        this.i += 1;
        if (this.tk.t === "id") this.i += 1;
        this.need(";");
        return { k: "jump", how: v, e: null };
      case "yield": {
        if (["=", ".", "++", "--", "["].some((sign) => this.is(sign, 1)))
          return null;
        this.i += 1;
        const e = this.expr();
        this.need(";");
        return { k: "jump", how: v, e };
      }
      case "assert": {
        this.i += 1;
        const s = [this.expr()];
        if (this.eat(":")) s.push(this.expr());
        this.need(";");
        return { k: "block", s };
      }
      case "switch": {
        const e = this.expr();
        this.eat(";");
        return e;
      }
      default:
        return null;
    }
  }

  private forLoop(): Node {
    this.need("for");
    this.need("(");
    const parts: Node[] = [];
    if (!this.is(";")) {
      const vars = this.localVars();
      if (vars?.k === "var" && this.eat(":")) {
        const of = this.expr();
        this.need(")");
        return {
          k: "each",
          ps: vars.ps,
          split: false,
          of,
          body: this.statement(),
        };
      }
      if (vars) parts.push(vars);
      else
        do parts.push(this.expr());
        while (this.eat(","));
    }
    this.need(";");
    if (!this.is(";")) parts.push(this.expr());
    this.need(";");
    if (!this.is(")"))
      do parts.push(this.expr());
      while (this.eat(","));
    this.need(")");
    return { k: "loop", parts, body: this.statement() };
  }

  private tryBlock(): Node {
    this.need("try");
    const res: Node[] = [];
    if (this.eat("(")) {
      while (!this.is(")")) {
        res.push(this.localVars() ?? this.expr());
        if (!this.eat(";")) break;
      }
      this.need(")");
    }
    const body = this.block();
    const catches: Array<{ p: Param; body: Node }> = [];
    while (this.eat("catch")) {
      this.need("(");
      const { notes } = this.modifiers();
      const t = this.type();
      while (this.eat("|")) (t.also ??= []).push(this.type());
      const l = this.tk.line;
      const n = this.id();
      this.need(")");
      catches.push({ p: { n, t, l, notes }, body: this.block() });
    }
    return {
      k: "try",
      res,
      body,
      catches,
      last: this.eat("finally") ? this.block() : null,
    };
  }

  /* expressions */

  private args(): Arg[] {
    const a: Arg[] = [];
    this.need("(");
    while (!this.is(")")) {
      a.push({ e: this.expr() });
      if (!this.eat(",")) break;
    }
    this.need(")");
    return a;
  }

  private lambda(): Node | null {
    const l = this.tk.line;
    let ps: Param[] = [];
    if (this.tk.t === "id" && this.is("->", 1))
      ps = [{ n: this.id(), t: null, l, notes: [] }];
    else if (this.is("(")) {
      const close = this.closes[this.i]!;
      const after = this.tokens[close + 1];
      if (close < 0 || after?.v !== "->" || after.t !== "op") return null;
      if (this.peek().t === "id" && (this.is(",", 2) || this.is(")", 2))) {
        this.i += 1;
        do ps.push({ n: this.id(), t: null, l, notes: [] });
        while (this.eat(","));
        this.need(")");
      } else ps = this.params();
      for (const p of ps)
        if (p.t?.n[0] === "var" && p.t.n.length === 1) p.t = null;
    } else return null;
    this.need("->");
    const body = this.is("{") ? this.block() : this.expr();
    return { k: "lambda", ps, body, it: false, l };
  }

  expr(): Node {
    const lambda = this.lambda();
    if (lambda) return lambda;
    const a = this.ternary();
    const { line: l } = this.tk;
    let op = this.tk.t === "op" ? this.tk.v : "";
    let width = 1;
    if (op === ">") {
      while (this.is(">", width)) width += 1;
      if (this.is(">=", width)) op = ">>=";
      width += 1;
    }
    if (!ASSIGN.has(op)) return a;
    this.i += width;
    return { k: "assign", op, a, b: this.arrayItem(), l };
  }

  private ternary(): Node {
    const c = this.binary(0);
    if (!this.eat("?")) return c;
    // Between the two signs anything fits: `found == null ? found = make() : found`.
    const a = this.expr();
    this.need(":");
    return { k: "cond", c, a, b: this.lambda() ?? this.ternary() };
  }

  private operator(): { op: string; width: number } | null {
    const { v, t } = this.tk;
    if (t === "id") return v === "instanceof" ? { op: v, width: 1 } : null;
    if (t !== "op") return null;
    if (v !== ">") return JAVA_LEVELS.has(v) ? { op: v, width: 1 } : null;
    let width = 1;
    while (this.is(">", width) && this.glued(width)) width += 1;
    if (this.is(">=", width) && this.glued(width)) return null;
    return { op: width > 1 ? ">>" : ">", width };
  }

  private binary(level: number): Node {
    let a = this.unary();
    for (;;) {
      const found = this.operator();
      if (!found) return a;
      const own = JAVA_LEVELS.get(found.op)!;
      if (own < level) return a;
      const { line: l } = this.tk;
      this.i += found.width;
      a =
        found.op === "instanceof"
          ? { k: "is", o: a, p: this.pattern(), not: false }
          : { k: "bin", op: found.op, a, b: this.binary(own + 1), l };
    }
  }

  private pattern(): Pattern {
    this.modifiers();
    const t = this.type();
    if (this.is("(")) {
      const subs: Pattern[] = [];
      this.i += 1;
      while (!this.is(")")) {
        subs.push(this.pattern());
        if (!this.eat(",")) break;
      }
      this.need(")");
      return { t, subs };
    }
    const named =
      this.tk.t === "id" && !JAVA_RESERVED.has(this.tk.v) && !this.is("when");
    const free = t.n.length === 1 && t.n[0] === "var";
    return { t: free ? null : t, ...(named ? { n: this.id() } : {}) };
  }

  private unary(): Node {
    const { v, t, line: l } = this.tk;
    if (t === "op" && ["!", "-", "+", "~", "++", "--"].includes(v)) {
      this.i += 1;
      return { k: "un", op: v, a: this.unary(), l };
    }
    if (t === "op" && v === "(") {
      const start = this.i;
      const close = this.closes[start]!;
      this.i += 1;
      const type = this.maybeType();
      if (type) {
        while (this.is("&") && this.peek().t === "id") {
          this.i += 1;
          const other = this.maybeType();
          if (!other) break;
          (type.also ??= []).push(other);
        }
        if (this.i === close) {
          this.i += 1;
          const next = this.tk;
          if (
            (PRIMITIVES.has(type.n[0]!) && !type.dims) ||
            ["str", "char", "num"].includes(next.t) ||
            (next.t === "id" && next.v !== "instanceof") ||
            (next.t === "op" && ["(", "!", "~"].includes(next.v))
          )
            return { k: "cast", t: type, o: this.lambda() ?? this.unary() };
        }
      }
      this.i = start;
    }
    return this.postfix(this.primary());
  }

  private primary(): Node {
    const { v, t, line: l } = this.tk;
    if (t === "num") {
      this.i += 1;
      const hex = /^0x/iu.test(v);
      const type = /l$/iu.test(v)
        ? "long"
        : (!hex || /p/iu.test(v)) && /f$/iu.test(v)
          ? "float"
          : (hex ? /p/iu : /[.ed]/iu).test(v)
            ? "double"
            : "int";
      return { k: "lit", t: type };
    }
    if (t === "str" || t === "char") {
      this.i += 1;
      return { k: "lit", t: t === "str" ? "String" : "char" };
    }
    if (t === "op") return this.paren();
    switch (v) {
      case "true":
      case "false":
        this.i += 1;
        return { k: "lit", t: "boolean" };
      case "null":
        this.i += 1;
        return { k: "lit", t: "null" };
      case "this":
      case "super":
        this.i += 1;
        return { k: v };
      case "new":
        return this.creation();
      case "switch":
        return this.switch();
    }
    // Types that stand where a value could: int[]::new, List<String>::new, Foo[].class
    let ahead = 1;
    while (this.is(".", ahead) && this.peek(ahead + 1).t === "id") ahead += 2;
    if (
      PRIMITIVES.has(v) ||
      this.is("<", ahead) ||
      (this.is("[", ahead) && this.is("]", ahead + 1))
    ) {
      const start = this.i;
      const type = this.maybeType();
      if (type && this.eat("::"))
        return { k: "ref", o: null, t: type, n: this.id(), l };
      if (type && this.is(".") && this.is("class", 1)) {
        this.i += 2;
        return { k: "classlit", o: null, t: type, l };
      }
      this.i = start;
    }
    if (JAVA_RESERVED.has(v)) this.fail();
    this.i += 1;
    return { k: "name", n: v, l };
  }

  private postfix(given: Node): Node {
    let e = given;
    for (;;) {
      const { line } = this.tk;
      if (this.is("(") && ["name", "dot", "this", "super"].includes(e.k))
        e = { k: "call", f: e, a: this.args(), l: "l" in e ? e.l : line };
      else if (this.eat("[")) {
        const i = this.expr();
        this.need("]");
        e = { k: "index", o: e, i: [i], l: line };
      } else if (this.eat("++") || this.eat("--")) continue;
      else if (this.eat("::")) {
        if (this.is("<")) this.maybeTypeArgs();
        const { line: l } = this.tk;
        e = { k: "ref", o: e, n: this.id(), l };
      } else if (this.eat(".")) {
        const ta = this.is("<") ? this.maybeTypeArgs() : null;
        const { line: l } = this.tk;
        if (this.eat("class")) e = { k: "classlit", o: e, l };
        else if (this.is("this") || this.is("super")) {
          const label = e.k === "name" || e.k === "dot" ? e.n : "";
          e = { k: this.is("this") ? "this" : "super", label };
          this.i += 1;
        } else if (this.is("new")) {
          const made = this.creation();
          e = made.k === "new" ? { ...made, outer: e } : made;
        } else e = { k: "dot", o: e, n: this.id(), l, ...(ta ? { ta } : {}) };
      } else return e;
    }
  }

  private creation(): Node {
    this.need("new");
    const { line: l } = this.tk;
    while (this.is("@")) this.note();
    const ref: TypeRef = { n: [this.id()], a: [], l };
    const more = () => {
      while (this.eat(".")) this.part(ref);
    };
    more();
    let diamond = false;
    while (this.is("<")) {
      diamond = this.is(">", 1);
      ref.a = this.maybeTypeArgs() ?? this.fail();
      more();
    }
    if (this.is("[")) {
      const items: Node[] = [];
      let dims = 0;
      while (this.eat("[")) {
        if (!this.is("]"))
          items.push({ k: "un", op: "size", a: this.expr(), l });
        this.need("]");
        dims += 1;
      }
      ref.dims = dims;
      return this.is("{")
        ? this.arrayItems(ref, this.arrayItem)
        : { k: "array", t: ref, items };
    }
    const a = this.args();
    if (diamond) ref.a = [plain("<>", l)];
    const body = this.is("{") ? this.anonymous(ref, null) : null;
    return { k: "new", t: ref, a, l, ...(body ? { body } : {}) };
  }

  private switch(): Node {
    const { line: l } = this.tk;
    this.need("switch");
    const s = this.paren();
    const cases: Case[] = [];
    this.need("{");
    while (!this.is("}") && !this.done) {
      const one: Case = { pats: [], labels: [], body: { k: "block", s: [] } };
      if (!this.eat("default")) {
        this.need("case");
        do {
          if (this.eat("default")) continue;
          const start = this.i;
          const type = this.tk.t === "id" ? this.maybeType() : null;
          const typed =
            type && ((this.tk.t === "id" && !this.is("when")) || this.is("("));
          this.i = start;
          if (typed) one.pats.push(this.pattern());
          else one.labels.push(this.ternary());
        } while (this.eat(","));
        if (this.eat("when")) one.guard = this.ternary();
      }
      if (this.eat("->")) {
        if (this.is("{")) one.body = this.block();
        else if (this.is("throw")) one.body = this.statement();
        else {
          one.body = { k: "jump", how: "yield", e: this.expr() };
          this.need(";");
        }
      } else {
        this.need(":");
        const body: Node[] = [];
        while (
          !["case", "default", "}"].some((end) => this.is(end)) &&
          !this.done
        ) {
          if (this.eat(";")) continue;
          this.guard(() => body.push(this.statement()));
        }
        one.body = { k: "block", s: body, flat: true };
      }
      cases.push(one);
    }
    this.need("}");
    return { k: "switch", s, cases, l };
  }
}

interface Opened {
  mods: Set<string>;
  notes: Note[];
  first: number;
  start: number;
}

class KotlinParser extends Parser {
  /** Inside parentheses a line break does not end an expression. */
  private loose = false;
  /** After `by` in a class header a "{" opens the class, not a lambda. */
  private bare = false;

  file(): void {
    const { unit } = this;
    while (!this.done) {
      if (this.eat(";")) continue;
      this.guard(() => {
        if (this.is("@") && this.is("file", 1) && this.is(":", 2)) {
          const [note] = this.notes();
          const named = note?.a[0]?.e;
          if (
            note?.t.n.at(-1) === "JvmName" &&
            named?.k === "lit" &&
            named.t.startsWith("=")
          )
            unit.holder = named.t.slice(1);
        } else if (this.is("package") && this.peek().t === "id") {
          this.i += 1;
          unit.pkg = this.dotted().join(".");
        } else if (this.is("import") && this.peek().t === "id") this.import();
        else if (this.declares()) this.item(null, unit);
        else unit.inits.push(this.statement());
      });
    }
  }

  private dotted(): string[] {
    const n = [this.id()];
    while (this.is(".") && this.peek().t === "id") {
      this.i += 1;
      n.push(this.id());
    }
    return n;
  }

  private import(): void {
    const { line } = this.tk;
    this.i += 1;
    const n = this.dotted();
    const star = this.eat(".") && this.eat("*");
    const alias =
      this.is("as") && !this.tk.fresh && (this.i += 1) ? this.id() : null;
    this.unit.imports.push({
      n,
      star,
      fixed: false,
      l: line,
      ...(alias ? { alias } : {}),
    });
  }

  /** Reads what is inside brackets under other rules, and restores them. */
  private within<T>(loose: boolean, read: () => T): T {
    const { loose: before, bare } = this;
    this.loose = loose;
    this.bare = false;
    try {
      return read();
    } finally {
      this.loose = before;
      this.bare = bare;
    }
  }

  private notes(): Note[] {
    const found: Note[] = [];
    while (this.is("@")) {
      this.i += 1;
      if (this.tk.t === "id" && this.is(":", 1)) this.i += 2;
      const many = this.eat("[");
      do {
        const { line } = this.tk;
        const t: TypeRef = { n: this.dotted(), a: [], l: line };
        if (this.is("<")) t.a = this.maybeTypeArgs() ?? [];
        const a = this.is("(") && this.glued() ? this.args() : [];
        found.push({ t, a });
      } while (many && !this.is("]"));
      if (many) this.need("]");
    }
    return found;
  }

  private opened(): Opened {
    const first = this.i;
    const mods = new Set<string>();
    const notes: Note[] = [];
    let start = -1;
    for (;;) {
      if (this.is("@")) {
        notes.push(...this.notes());
        continue;
      }
      const { v, t } = this.tk;
      const next = this.peek();
      if (t !== "id" || !KOTLIN_MODIFIERS.has(v)) break;
      if (next.t !== "id" && next.v !== "@" && !(v === "companion")) break;
      if (start < 0) start = this.i;
      mods.add(v);
      this.i += 1;
    }
    return { mods, notes, first, start: start < 0 ? this.i : start };
  }

  /** Whether a declaration starts here, without reading it. */
  private declares(): boolean {
    let at = this.i;
    const token = (ahead = 0) =>
      this.tokens[Math.min(at + ahead, this.tokens.length - 1)]!;
    for (;;) {
      const { v, t } = token();
      if (t === "op" && v === "@") {
        at += 1;
        if (token(1).v === ":") at += 2;
        if (token().v === "[") {
          at = this.closes[at]! + 1;
          if (!at) return false;
          continue;
        }
        at += 1;
        while (token().v === "." && token(1).t === "id") at += 2;
        if (token().v === "(") {
          at = this.closes[at]! + 1;
          if (!at) return false;
        }
        continue;
      }
      if (t !== "id") return false;
      const next = token(1);
      switch (v) {
        case "class":
        case "interface":
        case "typealias":
          return next.t === "id";
        case "val":
        case "var":
          return true;
        case "fun":
          // `fun(x) {}` is a value, unless a name follows its receiver.
          return (
            next.v !== "(" || token(this.closes[at + 1]! - at + 1).v === "."
          );
        case "object":
          return next.t === "id" || token(-1).v === "companion";
        case "companion":
          return next.v === "object";
        case "init":
          return next.v === "{";
        case "constructor":
          return next.v === "(";
      }
      if (!KOTLIN_MODIFIERS.has(v)) return false;
      if (next.t !== "id" && next.v !== "@") return false;
      at += 1;
    }
  }

  /* types */

  /** `stop`: it is the receiver of a declaration, whose name comes last. */
  private maybeType(stop = false): TypeRef | null {
    if (this.is("@")) this.notes();
    const { line } = this.tk;
    if (this.is("suspend") && (this.peek().t === "id" || this.is("(", 1)))
      this.i += 1;
    let ref: TypeRef;
    if (this.is("(")) {
      const close = this.closes[this.i]!;
      if (close < 0) return null;
      if (this.tokens[close + 1]!.v === "->")
        return this.functionType(null, line);
      this.i += 1;
      const inner = this.maybeType();
      if (!inner || !this.eat(")")) return null;
      ref = inner;
    } else {
      if (this.tk.t !== "id" || KOTLIN_RESERVED.has(this.tk.v)) return null;
      ref = { n: [this.id()], a: [], l: line };
      for (;;) {
        if (this.is("<") && !this.tk.fresh) {
          const a = this.maybeTypeArgs();
          if (!a) return null;
          ref.a = a;
        }
        if (!this.is(".") || this.peek().t !== "id") break;
        if (stop && ![".", "<", "?", "?."].includes(this.peek(2).v)) return ref;
        this.i += 1;
        this.part(ref);
      }
    }
    while (this.is("?") && !this.tk.fresh) this.i += 1;
    if (this.is(".") && this.is("(", 1)) {
      const close = this.closes[this.i + 1]!;
      if (close >= 0 && this.tokens[close + 1]!.v === "->") {
        this.i += 1;
        return this.functionType(ref, line);
      }
    }
    if (this.is("&") && this.peek().t === "id") {
      this.i += 1;
      this.maybeType();
    }
    return ref;
  }
  private functionType(recv: TypeRef | null, l: number): TypeRef | null {
    const ps: TypeRef[] = [];
    this.i += 1;
    while (!this.is(")")) {
      if (this.is("@")) this.notes();
      if (this.tk.t === "id" && this.is(":", 1)) this.i += 2;
      const one = this.maybeType();
      if (!one) return null;
      ps.push(one);
      if (!this.eat(",")) break;
    }
    if (!this.eat(")") || !this.eat("->")) return null;
    const r = this.maybeType();
    return r && { n: ["->"], a: [], l, fn: { recv, ps, r } };
  }
  private maybeTypeArgs(): TypeRef[] | null {
    const a: TypeRef[] = [];
    this.i += 1;
    for (;;) {
      const { line } = this.tk;
      if (this.eat("*")) a.push(plain("?", line));
      else {
        if ((this.is("in") || this.is("out")) && this.peek().t === "id")
          this.i += 1;
        const one = this.maybeType();
        if (!one) return null;
        a.push(one);
      }
      if (this.eat(",") && !this.is(">")) continue;
      return this.eat(">") ? a : null;
    }
  }
  private type(): TypeRef {
    return this.maybeType() ?? this.fail();
  }
  private typeParams(): TypeParam[] {
    const found: TypeParam[] = [];
    if (!this.eat("<")) return found;
    while (!this.is(">")) {
      this.notes();
      while (
        ["in", "out", "reified"].some((v) => this.is(v)) &&
        this.peek().t === "id"
      )
        this.i += 1;
      const n = this.id();
      found.push({ n, up: this.eat(":") ? this.type() : null });
      if (!this.eat(",")) break;
    }
    this.need(">");
    return found;
  }
  private where(tps: TypeParam[]): void {
    if (!this.is("where") || this.peek().t !== "id") return;
    this.i += 1;
    do {
      const n = this.id();
      this.need(":");
      const up = this.type();
      const param = tps.find((one) => one.n === n);
      if (param?.up) (param.up.also ??= []).push(up);
      else if (param) param.up = up;
    } while (this.eat(","));
  }

  /* declarations */

  private item(owner: Decl | null, inside: Decl | Unit): void {
    const opened = this.opened();
    const { mods, notes, first, start } = opened;
    if (this.is("init") && owner) {
      this.i += 1;
      inside.inits.push(this.block());
      return;
    }
    if (this.is("constructor") && owner) {
      this.i += 1;
      const fun = this.fun(
        this.member("constructor", first, mods, notes, owner),
        [],
        null,
      );
      fun.ctor = true;
      fun.ps = this.params();
      fun.sig = this.signature(start, this.i);
      if (this.eat(":")) {
        const { line: l } = this.tk;
        this.i += 1;
        fun.extra = {
          k: "call",
          f: { k: "super", label: "entry" },
          a: this.args(),
          l,
        };
      }
      if (this.is("{")) fun.body = this.block();
      fun.end = this.lastLine();
      inside.funs.push(fun);
      return;
    }
    if (this.is("fun") && !this.is("interface", 1)) {
      inside.funs.push(this.function(opened, owner));
      return;
    }
    if (this.is("val") || this.is("var")) {
      this.property(opened, owner, inside);
      return;
    }
    const decl = this.typeDecl(opened, owner);
    if (mods.has("companion") && owner) owner.companion = decl;
    else inside.types.push(decl);
  }

  private function(
    { mods, notes, first, start }: Opened,
    owner: Decl | null,
  ): Fun {
    this.need("fun");
    const tps = this.typeParams();
    let recv: TypeRef | null = null;
    if (!(this.tk.t === "id" && this.is("(", 1))) {
      recv = this.maybeType(true) ?? this.fail();
      // `String?.name` comes as one sign.
      if (!this.eat(".") && !this.eat("?.")) this.fail();
    }
    const fun = this.fun(
      this.member(this.id(), first, mods, notes, owner),
      tps,
      null,
    );
    fun.recv = recv;
    fun.ps = this.params();
    if (this.eat(":")) fun.ret = this.type();
    this.where(tps);
    fun.sig = this.signature(start, this.i);
    if (this.eat("=")) {
      fun.short = true;
      fun.body = this.expr();
    } else if (this.is("{")) fun.body = this.block();
    fun.end = this.lastLine();
    return fun;
  }

  private property(
    opened: Opened,
    owner: Decl | null,
    inside: Decl | Unit,
  ): void {
    const { mods, notes, first, start } = opened;
    this.i += 1;
    const tps = this.typeParams();
    if (this.is("(")) {
      inside.inits.push(this.split());
      return;
    }
    let recv: TypeRef | null = null;
    if (this.is("(") || [".", "<", "?", "?."].includes(this.peek().v)) {
      recv = this.maybeType(true);
      if (!this.eat(".") && !this.eat("?.")) this.fail();
    }
    const field = this.field(
      this.member(this.id(), first, mods, notes, owner),
      null,
    );
    field.recv = recv;
    field.tps = tps;
    if (this.eat(":")) field.t = this.type();
    this.where(tps);
    field.sig = this.signature(start, this.i);
    if (this.eat("=")) field.init = this.expr();
    else if (this.eat("by")) {
      field.by = true;
      field.init = this.expr();
    }
    for (;;) {
      const back = this.i;
      this.eat(";");
      const { mods: own } = this.opened();
      const name = this.tk.v;
      if ((name === "get" || name === "set") && (this.is("(", 1) || own.size)) {
        this.i += 1;
        const ps = this.is("(") ? this.params() : [];
        if (this.eat(":")) this.type();
        let body: Node | null = null;
        if (this.eat("=")) body = this.expr();
        else if (this.is("{")) body = this.block();
        if (name === "get") field.get = body;
        else if (body)
          field.set = {
            k: "lambda",
            ps: ps.map((p) => ({ ...p, t: p.t ?? field.t })),
            body,
            it: false,
            l: this.tk.line,
          };
        continue;
      }
      this.i = back;
      break;
    }
    field.end = this.lastLine();
    inside.fields.push(field);
  }

  private split(): Node {
    const ps = this.names();
    const by = this.eat("by");
    if (!by) this.need("=");
    return { k: "var", ps, init: this.expr(), by, split: true };
  }

  /** `(a, b: B)`: the names that take one value apart. */
  private names(): Param[] {
    const ps: Param[] = [];
    this.need("(");
    while (!this.is(")")) {
      this.notes();
      if (this.is("val") || this.is("var")) this.i += 1;
      const l = this.tk.line;
      const n = this.id();
      ps.push({ n, l, t: this.eat(":") ? this.type() : null, notes: [] });
      if (!this.eat(",")) break;
    }
    this.need(")");
    return ps;
  }

  private params(): Param[] {
    const found: Param[] = [];
    this.need("(");
    this.within(true, () => {
      while (!this.is(")")) {
        const { mods, notes } = this.opened();
        const prop = this.is("val") || this.is("var");
        if (prop) this.i += 1;
        const l = this.tk.line;
        const n = this.id();
        const t = this.eat(":") ? this.type() : null;
        const one: Param = { n, t, l, notes };
        if (this.eat("=")) one.def = this.expr();
        if (mods.has("vararg")) one.many = true;
        if (prop) one.prop = true;
        found.push(one);
        if (!this.eat(",")) break;
      }
    });
    this.need(")");
    return found;
  }

  private typeDecl(
    { mods, notes, first, start }: Opened,
    owner: Decl | null,
  ): Decl {
    if (this.is("fun")) this.i += 1;
    const said = this.id();
    let form: Decl["form"] = "class";
    if (said === "interface") form = "interface";
    else if (said === "object") form = "object";
    else if (said === "typealias") form = "alias";
    else if (said !== "class") this.fail();
    else if (mods.has("enum")) form = "enum";
    else if (mods.has("annotation")) form = "interface";
    const named = this.tk.t === "id" && !(form === "object" && this.tk.fresh);
    const name = named ? this.id() : "Companion";
    const decl = this.decl(form, this.member(name, first, mods, notes, owner));
    decl.tps = this.typeParams();
    if (form === "alias") {
      this.need("=");
      decl.target = this.type();
      decl.sig = this.signature(start, this.i);
      decl.end = this.lastLine();
      return decl;
    }
    const back = this.i;
    this.opened();
    if (!this.eat("constructor")) this.i = back;
    if (this.is("(")) decl.ps = this.params();
    if (this.eat(":")) this.supers(decl);
    this.where(decl.tps);
    if (decl.ps) decl.sig = this.signature(start, this.i);
    if (this.is("{")) this.body(decl);
    decl.end = this.lastLine();
    return decl;
  }

  private supers(decl: Decl): void {
    do {
      this.notes();
      const t = this.type();
      const a = this.is("(") ? this.args() : null;
      const one: Decl["supers"][number] = { t, a, role: null };
      if (this.eat("by")) {
        this.bare = true;
        one.by = this.expr();
        this.bare = false;
      }
      decl.supers.push(one);
    } while (this.eat(","));
  }

  private body(decl: Decl): void {
    this.need("{");
    this.within(false, () => {
      if (decl.form === "enum")
        while ((this.tk.t === "id" && !this.declares()) || this.is("@")) {
          this.notes();
          const { line: l } = this.tk;
          decl.entries.push(this.id());
          if (this.is("("))
            decl.inits.push({
              k: "call",
              f: { k: "super", label: "entry" },
              a: this.args(),
              l,
            });
          if (this.is("{")) {
            const one = this.decl(
              "class",
              this.member("", this.i, NONE, [], decl),
            );
            one.supers.push({ t: plain(decl.name, l), a: null, role: null });
            this.body(one);
            one.end = this.lastLine();
            decl.inits.push({ k: "object", d: one });
          }
          if (!this.eat(",")) break;
        }
      while (!this.is("}") && !this.done) {
        if (this.eat(";")) continue;
        this.guard(() =>
          this.declares() ? this.item(decl, decl) : this.fail(),
        );
      }
    });
    this.need("}");
  }

  /* statements */

  private block(): Node {
    this.need("{");
    return this.statements();
  }
  private statements(): Node {
    const s: Node[] = [];
    this.within(false, () => {
      while (!this.is("}") && !this.done) {
        if (this.eat(";")) continue;
        this.guard(() => s.push(this.statement()));
      }
    });
    this.need("}");
    return { k: "block", s };
  }

  private statement(): Node {
    if (this.declares()) return this.localItem();
    if (this.is("@")) this.notes();
    if (
      this.tk.t === "id" &&
      this.is("@", 1) &&
      this.glued(1) &&
      !this.is("return") &&
      !this.is("this") &&
      !this.is("super") &&
      !this.is("break") &&
      !this.is("continue")
    )
      this.i += 2;
    if (this.is("for") && this.is("(", 1)) {
      this.i += 2;
      this.notes();
      const split = this.is("(");
      const l = this.tk.line;
      const ps = split
        ? this.names()
        : [
            {
              n: this.id(),
              l,
              t: this.eat(":") ? this.type() : null,
              notes: [],
            },
          ];
      this.need("in");
      const of = this.within(true, () => this.expr());
      this.need(")");
      return { k: "each", ps, split, of, body: this.branch() };
    }
    if (this.is("while") && this.is("(", 1)) {
      this.i += 1;
      return { k: "loop", parts: [this.paren()], body: this.branch() };
    }
    if (this.is("do") && this.is("{", 1)) {
      this.i += 1;
      const body = this.block();
      this.need("while");
      return { k: "loop", parts: [this.paren()], body };
    }
    const a = this.expr();
    const { v: op, t, line: l } = this.tk;
    if (t !== "op" || !ASSIGN.has(op)) return a;
    this.i += 1;
    return { k: "assign", op, a, b: this.expr(), l };
  }

  private localItem(): Node {
    const holder: Pick<Decl, "types" | "funs" | "fields" | "inits"> = {
      types: [],
      funs: [],
      fields: [],
      inits: [],
    };
    this.item(null, holder as Decl);
    const [d] = holder.types;
    if (d) return { k: "type", d };
    const [f] = holder.funs;
    if (f) return { k: "fun", f };
    const [field] = holder.fields;
    if (!field) return holder.inits[0] ?? this.fail();
    return {
      k: "var",
      ps: [{ n: field.name, t: field.t, l: field.l, notes: field.notes }],
      init: field.init,
      by: field.by ?? false,
      split: false,
    };
  }

  private paren(): Node {
    this.need("(");
    const e = this.within(true, () => this.expr());
    this.need(")");
    return e;
  }
  /** The body of an `if` or a loop: a block or one statement. */
  private branch(): Node {
    if (this.is("{")) return this.block();
    if (this.eat(";")) return { k: "block", s: [] };
    return this.statement();
  }

  /* expressions */

  private args(): Arg[] {
    const a: Arg[] = [];
    this.need("(");
    this.within(true, () => {
      while (!this.is(")")) {
        this.eat("*");
        if (this.tk.t === "id" && this.is("=", 1)) {
          const n = this.id();
          this.i += 1;
          this.eat("*");
          a.push({ n, e: this.expr() });
        } else a.push({ e: this.expr() });
        if (!this.eat(",")) break;
      }
    });
    this.need(")");
    return a;
  }

  expr(): Node {
    return this.binary(0);
  }

  private operator(): string | null {
    const { v, t, fresh } = this.tk;
    const broken = fresh && !this.loose;
    if (t === "op") {
      if (
        v === "!" &&
        !broken &&
        this.glued(1) &&
        (this.is("in", 1) || this.is("is", 1))
      )
        return `!${this.peek().v}`;
      if (!KOTLIN_LEVELS.has(v)) return null;
      return broken && !["&&", "||", "?:"].includes(v) ? null : v;
    }
    if (t === "id" && v === "as") return v;
    if (t !== "id" || broken) return null;
    if (v === "in" || v === "is") return v;
    if (KOTLIN_RESERVED.has(v)) return null;
    const next = this.peek();
    const operand =
      next.t === "id"
        ? !["in", "is", "as", "else"].includes(next.v)
        : next.t === "op"
          ? ["(", "{", "-", "!", "::"].includes(next.v)
          : next.t !== "end";
    return operand ? "infix" : null;
  }

  private binary(level: number): Node {
    let a = this.unary();
    for (;;) {
      const op = this.operator();
      if (!op) return a;
      const own = KOTLIN_LEVELS.get(op)!;
      if (own < level) return a;
      const { line: l, v } = this.tk;
      this.i += op.startsWith("!i") ? 2 : 1;
      if (op === "infix") {
        const b = this.binary(own + 1);
        a = { k: "call", f: { k: "dot", o: a, n: v, l }, a: [{ e: b }], l };
      } else if (op === "as") {
        if (this.is("?") && this.glued()) this.i += 1;
        a = { k: "cast", t: this.type(), o: a };
      } else if (op === "is" || op === "!is")
        a = { k: "is", o: a, p: { t: this.type() }, not: op === "!is" };
      else a = { k: "bin", op, a, b: this.binary(own + 1), l };
    }
  }

  private unary(): Node {
    const { v, t, line: l } = this.tk;
    if (t === "op" && ["!", "-", "+", "++", "--", "!!"].includes(v)) {
      this.i += 1;
      return { k: "un", op: v, a: this.unary(), l };
    }
    if (t === "op" && v === "@") {
      this.notes();
      return this.unary();
    }
    return this.postfix(this.primary());
  }

  private jump(how: string): Node {
    this.i += 1;
    let label: string | undefined;
    if (this.is("@") && this.glued()) {
      this.i += 1;
      label = this.id();
    }
    const { t, v, fresh } = this.tk;
    const empty =
      how === "break" ||
      how === "continue" ||
      fresh ||
      t === "end" ||
      (t === "op" && [")", "}", "]", ",", ";", "?:"].includes(v)) ||
      (t === "id" && v === "else");
    return {
      k: "jump",
      how,
      e: empty ? null : this.expr(),
      ...(label ? { label } : {}),
    };
  }

  private label(): { label?: string } {
    if (!this.is("@") || !this.glued() || this.peek().t !== "id") return {};
    this.i += 1;
    return { label: this.id() };
  }

  private primary(): Node {
    const { v, t, line: l } = this.tk;
    if (t === "num") {
      this.i += 1;
      const hex = /^0x/iu.test(v);
      const type = /l$/iu.test(v)
        ? "long"
        : !hex && /f$/iu.test(v)
          ? "float"
          : !hex && /[.e]/iu.test(v)
            ? "double"
            : "int";
      return { k: "lit", t: type };
    }
    if (t === "char") {
      this.i += 1;
      return { k: "lit", t: "char" };
    }
    if (t === "str") {
      const { parts, at, to } = this.tk;
      this.i += 1;
      if (!parts) {
        const value = this.text.slice(at + 1, to - 1);
        return { k: "lit", t: /^\w+$/u.test(value) ? `=${value}` : "String" };
      }
      const read: Node[] = [];
      for (const tokens of parts) {
        const inner = new KotlinParser(tokens, this.text, this.unit);
        inner.loose = true;
        try {
          read.push(inner.expr());
        } catch (error) {
          if (!(error instanceof Unreadable)) throw error;
          this.unit.failures += 1;
        }
      }
      return { k: "str", parts: read };
    }
    if (t === "op") {
      if (v === "(") return this.paren();
      if (v === "{") return this.lambda();
      if (v === "::") {
        this.i += 1;
        return { k: "ref", o: null, l, n: this.id() };
      }
      if (v === "[") {
        this.i += 1;
        const items: Node[] = [];
        this.within(true, () => {
          while (!this.is("]")) {
            items.push(this.expr());
            if (!this.eat(",")) break;
          }
        });
        this.need("]");
        return { k: "array", t: null, items };
      }
      this.fail();
    }
    switch (v) {
      case "true":
      case "false":
        this.i += 1;
        return { k: "lit", t: "boolean" };
      case "null":
        this.i += 1;
        return { k: "lit", t: "null" };
      case "this":
        this.i += 1;
        return { k: "this", ...this.label() };
      case "super":
        this.i += 1;
        if (this.is("<")) this.maybeTypeArgs();
        return { k: "super", ...this.label() };
      case "return":
      case "throw":
      case "break":
      case "continue":
        return this.jump(v);
      case "if": {
        this.i += 1;
        const c = this.paren();
        const a = this.is("else")
          ? { k: "block" as const, s: [] }
          : this.branch();
        const back = this.i;
        this.eat(";");
        // Inside a `when` the next "else ->" is a case of its own.
        if (!this.is("->", 1) && this.eat("else"))
          return { k: "cond", c, a, b: this.branch() };
        this.i = back;
        return { k: "cond", c, a, b: null };
      }
      case "when":
        return this.when();
      case "try": {
        this.i += 1;
        const body = this.block();
        const catches: Array<{ p: Param; body: Node }> = [];
        while (this.eat("catch"))
          catches.push({
            p: this.params()[0] ?? this.fail(),
            body: this.block(),
          });
        return {
          k: "try",
          res: [],
          body,
          catches,
          last: this.eat("finally") ? this.block() : null,
        };
      }
      case "object": {
        const d = this.decl("class", this.member("", this.i, NONE, [], null));
        this.i += 1;
        if (this.eat(":")) this.supers(d);
        this.body(d);
        d.end = this.lastLine();
        return { k: "object", d };
      }
      case "fun": {
        this.i += 1;
        const ps = this.params();
        if (this.eat(":")) this.type();
        const body = this.eat("=") ? this.expr() : this.block();
        return { k: "lambda", ps, body, it: false, l };
      }
    }
    if (KOTLIN_RESERVED.has(v)) this.fail();
    if (this.is("@", 1) && this.is("{", 2) && this.glued(1)) {
      this.i += 2;
      return this.lambda();
    }
    this.i += 1;
    const ta = this.callTypes();
    return { k: "name", n: v, l, ...(ta ? { ta } : {}) };
  }

  /** `<A, B>` when it belongs to a call and not to a comparison. */
  private callTypes(): TypeRef[] | null {
    if (!this.is("<") || this.tk.fresh) return null;
    const start = this.i;
    const ta = this.maybeTypeArgs();
    if (
      ta &&
      ["(", "{", "::", ".", "?."].some((sign) => this.is(sign)) &&
      !this.tk.fresh
    )
      return ta;
    this.i = start;
    return null;
  }

  private lambda(): Node {
    const { line: l } = this.tk;
    this.need("{");
    const start = this.i;
    const ps = this.lambdaParams();
    if (!ps) this.i = start;
    return {
      k: "lambda",
      ps: ps?.ps ?? [],
      ...(ps?.split.size ? { split: ps.split } : {}),
      it: !ps,
      body: this.statements(),
      l,
    };
  }
  private lambdaParams(): { ps: Param[]; split: Map<number, Param[]> } | null {
    const ps: Param[] = [];
    const split = new Map<number, Param[]>();
    if (this.eat("->")) return { ps, split };
    for (;;) {
      const l = this.tk.line;
      if (this.is("(")) {
        const close = this.closes[this.i]!;
        const after = this.tokens[close + 1]?.v;
        if (after !== "," && after !== "->" && after !== ":") return null;
        for (let at = this.i + 1; at < close; at += 1)
          if (this.closes[at]! >= 0 && this.tokens[at]!.v === "{") return null;
        split.set(ps.length, this.names());
        ps.push({ n: "", t: this.eat(":") ? this.type() : null, l, notes: [] });
      } else {
        if (this.tk.t !== "id" || KOTLIN_RESERVED.has(this.tk.v)) return null;
        const n = this.id();
        let t: TypeRef | null = null;
        if (this.eat(":")) {
          t = this.maybeType();
          if (!t) return null;
        }
        ps.push({ n, t, l, notes: [] });
      }
      if (this.eat("->")) return { ps, split };
      if (!this.eat(",")) return null;
    }
  }

  private postfix(given: Node): Node {
    let e = given;
    for (;;) {
      const { line: l, fresh } = this.tk;
      const same = !fresh || this.loose;
      if (this.is(".") || this.is("?.")) {
        this.i += 1;
        const { line } = this.tk;
        if (this.is("(")) {
          const f = this.paren();
          e = this.called(f, this.is("(") ? this.args() : [], line);
          continue;
        }
        const n = this.id();
        const ta = this.callTypes();
        e = { k: "dot", o: e, n, l: line, ...(ta ? { ta } : {}) };
      } else if (this.is("(") && !fresh) e = this.called(e, this.args(), l);
      else if (
        // `foo { }`, or `foo here@{ }` with a label to leave it by.
        (this.is("{") ||
          (this.tk.t === "id" &&
            this.is("@", 1) &&
            this.glued(1) &&
            this.is("{", 2))) &&
        !fresh &&
        !this.bare &&
        ["name", "dot", "call"].includes(e.k)
      ) {
        e = this.called(e, [], l);
      } else if (this.is("[") && !fresh) {
        this.i += 1;
        const i: Node[] = [];
        this.within(true, () => {
          do i.push(this.expr());
          while (this.eat(","));
        });
        this.need("]");
        e = { k: "index", o: e, i, l };
      } else if (this.is("!!") && same) this.i += 1;
      else if ((this.is("++") || this.is("--")) && !fresh) this.i += 1;
      else if ((this.is("::") || (this.is("?") && this.is("::", 1))) && same) {
        this.eat("?");
        this.i += 1;
        const { line } = this.tk;
        const n = this.id();
        e =
          n === "class"
            ? { k: "classlit", o: e, l: line }
            : { k: "ref", o: e, n, l: line };
      } else return e;
    }
  }
  /** A call with the lambda that may follow it: `foo(a) { }`. */
  private called(f: Node, a: Arg[], line: number): Node {
    const labelled =
      this.tk.t === "id" &&
      this.is("@", 1) &&
      this.is("{", 2) &&
      !this.tk.fresh;
    if (labelled) this.i += 2;
    if (this.is("{") && !this.tk.fresh && !this.bare)
      a.push({ e: this.lambda(), n: "{}" });
    return { k: "call", f, a, l: "l" in f && f.k !== "call" ? f.l : line };
  }

  private when(): Node {
    const { line: l } = this.tk;
    this.i += 1;
    let s: Node | null = null;
    if (this.eat("(")) {
      s = this.within(true, () =>
        this.declares() ? this.localItem() : this.expr(),
      );
      this.need(")");
    }
    const cases: Case[] = [];
    this.need("{");
    this.within(false, () => {
      while (!this.is("}") && !this.done) {
        if (this.eat(";")) continue;
        const one: Case = { pats: [], labels: [], body: { k: "block", s: [] } };
        if (!this.eat("else"))
          do {
            if (this.is("->")) break;
            const not = this.is("!") && (this.is("is", 1) || this.is("in", 1));
            if (not) this.i += 1;
            if (s && this.eat("is")) {
              const t = this.type();
              if (not)
                one.labels.push({ k: "cast", t, o: { k: "lit", t: "null" } });
              else one.pats.push({ t });
            } else {
              if (s && this.is("in")) this.i += 1;
              one.labels.push(this.within(true, () => this.expr()));
            }
          } while (this.eat(","));
        if (this.eat("if")) one.guard = this.expr();
        this.need("->");
        one.body = this.branch();
        cases.push(one);
      }
    });
    this.need("}");
    return { k: "switch", s, cases, l };
  }
}

function parse({ path, text }: SourceFile, known = false): Unit {
  const kotlin = /\.kts?$/u.test(path);
  const { tokens, opening } = scan(text, kotlin ? "kotlin" : "java");
  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.\w+$/u, "");
  const unit: Unit = {
    path,
    pkg: "",
    kotlin,
    known,
    holder: `${base.charAt(0).toUpperCase()}${base.slice(1)}Kt`,
    imports: [],
    types: [],
    funs: [],
    fields: [],
    inits: [],
    names: new Map(),
    failures: 0,
  };
  const first = tokens[0]!;
  // What a licence says is not what the file is for.
  if (
    opening &&
    !/copyright|licen[sc]e|\(c\)/iu.test(opening.text) &&
    (["package", "import"].includes(first.v) ||
      /\n\s*\n/u.test(text.slice(opening.to, first.at)))
  ) {
    const said = firstSentence(opening.text);
    if (said) unit.said = said;
  }
  new (kotlin ? KotlinParser : JavaParser)(tokens, text, unit).file();
  return unit;
}

/* ------------------------------------------------- the platform, in brief */

/**
 * What the calls of the usual libraries give back, written in the languages
 * themselves: without it the element of a list or the value of an Optional
 * would lose its type half way through a chain. They are never symbols.
 */
const JAVA_KNOWN: Readonly<Record<string, string>> = {
  "java.lang": `
class Object { String toString(); boolean equals(Object o); int hashCode(); Class<?> getClass(); }
interface CharSequence { int length(); }
final class String implements CharSequence, Comparable<String> {
  static String format(String f, Object... a); static String join(CharSequence d, Object... a); static String valueOf(Object o);
  String trim(); String strip(); String toLowerCase(); String toLowerCase(Locale l); String toUpperCase(); String toUpperCase(Locale l);
  String substring(int a); String substring(int a, int b); String replace(CharSequence a, CharSequence b); String replaceAll(String a, String b);
  String formatted(Object... a); String repeat(int n); String concat(String s); String[] split(String s); String[] split(String s, int n);
  boolean isBlank(); boolean isEmpty(); boolean contains(CharSequence s); boolean startsWith(String s); boolean endsWith(String s);
  boolean equalsIgnoreCase(String s); int indexOf(String s); Stream<String> lines(); IntStream chars(); byte[] getBytes(); byte[] getBytes(Object c); }
final class Integer extends Number { static Integer valueOf(Object o); static int parseInt(String s); }
final class Long extends Number { static Long valueOf(Object o); static long parseLong(String s); }
final class Double extends Number { static Double valueOf(Object o); static double parseDouble(String s); }
final class Float extends Number {} final class Short extends Number {} final class Byte extends Number {}
final class Boolean { static boolean parseBoolean(String s); static Boolean valueOf(Object o); }
final class Character {} final class Void {}
class Number { int intValue(); long longValue(); double doubleValue(); }
interface Comparable<T> { int compareTo(T o); }
interface Iterable<T> { Iterator<T> iterator(); default void forEach(Consumer<? super T> a); }
interface Runnable { void run(); }
interface AutoCloseable { void close(); }
final class Class<T> { T cast(Object o); String getName(); String getSimpleName(); }
class Enum<E> implements Comparable<E> { String name(); int ordinal(); Class<E> getDeclaringClass(); }
class ThreadLocal<T> { T get(); void set(T t); static <S> ThreadLocal<S> withInitial(Supplier<S> s); }
class Throwable { String getMessage(); Throwable getCause(); }
class Exception extends Throwable {} class RuntimeException extends Exception {}
class IllegalArgumentException extends RuntimeException {} class IllegalStateException extends RuntimeException {}`,
  "java.util.function": `
interface Function<T, R> { R apply(T t); default <V> Function<T, V> andThen(Function<R, V> f); static <T> Function<T, T> identity(); }
interface BiFunction<T, U, R> { R apply(T t, U u); }
interface Supplier<T> { T get(); } interface Consumer<T> { void accept(T t); } interface BiConsumer<T, U> { void accept(T t, U u); }
interface Predicate<T> { boolean test(T t); default Predicate<T> negate(); default Predicate<T> and(Predicate<T> p); default Predicate<T> or(Predicate<T> p); static <T> Predicate<T> not(Predicate<T> p); }
interface BiPredicate<T, U> { boolean test(T t, U u); }
interface UnaryOperator<T> { T apply(T t); static <T> UnaryOperator<T> identity(); } interface BinaryOperator<T> { T apply(T a, T b); }
interface ToIntFunction<T> { int applyAsInt(T t); } interface ToLongFunction<T> { long applyAsLong(T t); } interface ToDoubleFunction<T> { double applyAsDouble(T t); }
interface IntFunction<R> { R apply(int i); } interface IntPredicate { boolean test(int i); } interface IntUnaryOperator { int applyAsInt(int i); }
interface IntConsumer { void accept(int i); } interface BooleanSupplier { boolean getAsBoolean(); } interface IntSupplier { int getAsInt(); } interface LongSupplier { long getAsLong(); }`,
  "java.util": `
final class Optional<T> { static <T> Optional<T> of(T t); static <T> Optional<T> ofNullable(T t); static <T> Optional<T> empty();
  T get(); T orElse(T t); T orElseGet(Supplier<? extends T> s); T orElseThrow(); <X> T orElseThrow(Supplier<? extends X> s);
  boolean isPresent(); boolean isEmpty(); void ifPresent(Consumer<? super T> c); void ifPresentOrElse(Consumer<? super T> c, Runnable r);
  <U> Optional<U> map(Function<? super T, ? extends U> f); <U> Optional<U> flatMap(Function<? super T, Optional<U>> f);
  Optional<T> filter(Predicate<? super T> p); Optional<T> or(Supplier<Optional<T>> s); Stream<T> stream(); }
interface Iterator<T> { boolean hasNext(); T next(); default void remove(); }
interface Collection<E> extends Iterable<E> { int size(); boolean isEmpty(); boolean contains(Object o); boolean add(E e); boolean remove(Object o);
  boolean addAll(Collection<? extends E> c); boolean removeIf(Predicate<? super E> p); Stream<E> stream(); Stream<E> parallelStream(); void clear();
  Object[] toArray(); <T> T[] toArray(T[] a); <T> T[] toArray(IntFunction<T[]> f); boolean containsAll(Collection<?> c); }
interface List<E> extends Collection<E> { static <E> List<E> of(E... e); static <E> List<E> copyOf(Collection<? extends E> c);
  E get(int i); E set(int i, E e); void add(int i, E e); boolean add(E e); E getFirst(); E getLast(); E removeFirst(); E removeLast(); E remove(int i); int indexOf(Object o);
  List<E> subList(int a, int b); void sort(Comparator<? super E> c); List<E> reversed(); void replaceAll(UnaryOperator<E> f); }
class ArrayList<E> implements List<E> { ArrayList(); ArrayList(int n); ArrayList(Collection<? extends E> c); }
class LinkedList<E> implements List<E>, Deque<E> { LinkedList(); LinkedList(Collection<? extends E> c); }
interface Set<E> extends Collection<E> { static <E> Set<E> of(E... e); static <E> Set<E> copyOf(Collection<? extends E> c); }
class HashSet<E> implements Set<E> { HashSet(); HashSet(int n); HashSet(Collection<? extends E> c); }
class LinkedHashSet<E> implements Set<E> { LinkedHashSet(); LinkedHashSet(int n); LinkedHashSet(Collection<? extends E> c); }
class TreeSet<E> implements Set<E> { TreeSet(); TreeSet(Comparator<? super E> x); TreeSet(Collection<? extends E> c); E first(); E last(); }
class EnumSet<E> implements Set<E> { static <E> EnumSet<E> of(E... e); static <E> EnumSet<E> allOf(Class<E> c); static <E> EnumSet<E> noneOf(Class<E> c); }
interface Queue<E> extends Collection<E> { E poll(); E peek(); boolean offer(E e); E remove(); E element(); }
interface Deque<E> extends Queue<E> { E pop(); void push(E e); E pollFirst(); E pollLast(); E peekFirst(); E peekLast(); void addFirst(E e); void addLast(E e); E getFirst(); E getLast(); }
class ArrayDeque<E> implements Deque<E> { ArrayDeque(); ArrayDeque(int n); ArrayDeque(Collection<? extends E> c); }
class PriorityQueue<E> implements Queue<E> { PriorityQueue(); PriorityQueue(Comparator<? super E> c); }
interface Map<K, V> { static <K, V> Map<K, V> of(); static <K, V> Map<K, V> of(K k, V v); static <K, V> Map<K, V> of(K k, V v, K a, V b);
  static <K, V> Map<K, V> of(K k, V v, K a, V b, K c, V d); static <K, V> Map<K, V> of(K k, V v, K a, V b, K c, V d, Object... more);
  static <K, V> Map<K, V> copyOf(Map<K, V> m); static <K, V> Map.Entry<K, V> entry(K k, V v); static <K, V> Map<K, V> ofEntries(Map.Entry<K, V>... e);
  V get(Object k); V put(K k, V v); V getOrDefault(Object k, V v); V remove(Object k); boolean containsKey(Object k); boolean containsValue(Object v); V putIfAbsent(K k, V v);
  void putAll(Map<? extends K, ? extends V> m); int size(); boolean isEmpty(); void clear(); Set<K> keySet(); Collection<V> values(); Set<Map.Entry<K, V>> entrySet();
  V computeIfAbsent(K k, Function<? super K, ? extends V> f); V computeIfPresent(K k, BiFunction<? super K, ? super V, ? extends V> f); V compute(K k, BiFunction<? super K, ? super V, ? extends V> f);
  V merge(K k, V v, BiFunction<? super V, ? super V, ? extends V> f); void forEach(BiConsumer<? super K, ? super V> c); void replaceAll(BiFunction<? super K, ? super V, ? extends V> f);
  interface Entry<K, V> { K getKey(); V getValue(); V setValue(V v); static <K, V> Comparator<Map.Entry<K, V>> comparingByKey(); static <K, V> Comparator<Map.Entry<K, V>> comparingByValue(); } }
class HashMap<K, V> implements Map<K, V> { HashMap(); HashMap(int n); HashMap(Map<? extends K, ? extends V> m); }
class LinkedHashMap<K, V> implements Map<K, V> { LinkedHashMap(); LinkedHashMap(int n); LinkedHashMap(Map<? extends K, ? extends V> m); }
class TreeMap<K, V> implements Map<K, V> { TreeMap(); TreeMap(Comparator<? super K> c); TreeMap(Map<? extends K, ? extends V> m); Map.Entry<K, V> firstEntry(); Map.Entry<K, V> lastEntry(); Map.Entry<K, V> floorEntry(K k); K firstKey(); K lastKey(); }
class EnumMap<K, V> implements Map<K, V> { EnumMap(Class<K> c); EnumMap(Map<K, V> m); }
interface Comparator<T> { int compare(T a, T b); default Comparator<T> reversed(); default Comparator<T> thenComparing(Function<? super T, ?> f); default Comparator<T> thenComparing(Function<? super T, ?> f, Comparator<?> c);
  default Comparator<T> thenComparing(Comparator<? super T> c); default Comparator<T> thenComparingInt(ToIntFunction<? super T> f); default Comparator<T> thenComparingLong(ToLongFunction<? super T> f);
  static <T> Comparator<T> comparing(Function<? super T, ?> f); static <T, U> Comparator<T> comparing(Function<? super T, ? extends U> f, Comparator<? super U> c);
  static <T> Comparator<T> comparingInt(ToIntFunction<? super T> f); static <T> Comparator<T> comparingLong(ToLongFunction<? super T> f); static <T> Comparator<T> comparingDouble(ToDoubleFunction<? super T> f);
  static <T> Comparator<T> naturalOrder(); static <T> Comparator<T> reverseOrder(); static <T> Comparator<T> nullsLast(Comparator<? super T> c); static <T> Comparator<T> nullsFirst(Comparator<? super T> c); }
class Arrays { static <T> List<T> asList(T... t); static <T> Stream<T> stream(T[] t); static <T> T[] copyOf(T[] t, int n); static String toString(Object o); }
class Collections { static <T> List<T> emptyList(); static <T> Set<T> emptySet(); static <K, V> Map<K, V> emptyMap(); static <T> List<T> unmodifiableList(List<? extends T> l);
  static <T> Set<T> unmodifiableSet(Set<? extends T> l); static <K, V> Map<K, V> unmodifiableMap(Map<K, V> m); static <T> Collection<T> unmodifiableCollection(Collection<T> c);
  static <T> List<T> singletonList(T t); static <T> Set<T> singleton(T t); static <T> List<T> synchronizedList(List<T> l); static <T> List<T> nCopies(int n, T t); static <T> T max(Collection<T> c); static <T> T min(Collection<T> c); }
class Objects { static <T> T requireNonNull(T t); static <T> T requireNonNull(T t, String s); static <T> T requireNonNull(T t, Supplier<String> s); static <T> T requireNonNullElse(T t, T u); static <T> T requireNonNullElseGet(T t, Supplier<T> u);
  static boolean equals(Object a, Object b); static int hash(Object... a); static boolean isNull(Object o); static boolean nonNull(Object o); static String toString(Object o); static String toString(Object o, String s); }
final class UUID implements Comparable<UUID> { static UUID randomUUID(); static UUID fromString(String s); }
class ServiceLoader<S> implements Iterable<S> { static <S> ServiceLoader<S> load(Class<S> c); }`,
  "java.util.stream": `
interface BaseStream<T> { Iterator<T> iterator(); void close(); }
interface Stream<T> extends BaseStream<T> { static <T> Stream<T> of(T... t); static <T> Stream<T> empty(); static <T> Stream<T> concat(Stream<? extends T> a, Stream<? extends T> b);
  static <T> Stream<T> ofNullable(T t); static <T> Stream<T> generate(Supplier<T> s); static <T> Stream<T> iterate(T t, UnaryOperator<T> f); static <T> Stream<T> iterate(T t, Predicate<T> p, UnaryOperator<T> f);
  Stream<T> filter(Predicate<? super T> p); <R> Stream<R> map(Function<? super T, ? extends R> f); <R> Stream<R> flatMap(Function<? super T, Stream<R>> f); <R> Stream<R> mapMulti(BiConsumer<T, Consumer<R>> c);
  IntStream mapToInt(ToIntFunction<? super T> f); LongStream mapToLong(ToLongFunction<? super T> f); DoubleStream mapToDouble(ToDoubleFunction<? super T> f);
  Stream<T> sorted(); Stream<T> sorted(Comparator<? super T> c); Stream<T> distinct(); Stream<T> limit(long n); Stream<T> skip(long n); Stream<T> peek(Consumer<? super T> c); Stream<T> parallel(); Stream<T> sequential();
  Stream<T> takeWhile(Predicate<? super T> p); Stream<T> dropWhile(Predicate<? super T> p); void forEach(Consumer<? super T> c); void forEachOrdered(Consumer<? super T> c);
  <R, A> R collect(Collector<? super T, A, R> c); <R> R collect(Supplier<R> s, BiConsumer<R, ? super T> a, BiConsumer<R, R> b); List<T> toList(); Object[] toArray(); <A> A[] toArray(IntFunction<A[]> f);
  Optional<T> findFirst(); Optional<T> findAny(); Optional<T> min(Comparator<? super T> c); Optional<T> max(Comparator<? super T> c); T reduce(T t, BinaryOperator<T> f); Optional<T> reduce(BinaryOperator<T> f);
  <U> U reduce(U u, BiFunction<U, ? super T, U> f, BinaryOperator<U> g); boolean anyMatch(Predicate<? super T> p); boolean allMatch(Predicate<? super T> p); boolean noneMatch(Predicate<? super T> p); long count(); }
interface IntStream { static IntStream range(int a, int b); static IntStream rangeClosed(int a, int b); <U> Stream<U> mapToObj(IntFunction<? extends U> f); Stream<Integer> boxed(); int sum(); IntStream map(IntUnaryOperator f); IntStream filter(IntPredicate p); void forEach(IntConsumer c); boolean allMatch(IntPredicate p); boolean anyMatch(IntPredicate p); long count(); }
interface LongStream { long sum(); Stream<Long> boxed(); } interface DoubleStream { double sum(); Stream<Double> boxed(); }
interface Collector<T, A, R> {}
class Collectors { static <T> Collector<T, ?, List<T>> toList(); static <T> Collector<T, ?, Set<T>> toSet(); static <T> Collector<T, ?, List<T>> toUnmodifiableList(); static <T> Collector<T, ?, Set<T>> toUnmodifiableSet();
  static <T, C> Collector<T, ?, C> toCollection(Supplier<C> s); static <T, K, V> Collector<T, ?, Map<K, V>> toMap(Function<? super T, ? extends K> k, Function<? super T, ? extends V> v);
  static <T, K, V> Collector<T, ?, Map<K, V>> toMap(Function<? super T, ? extends K> k, Function<? super T, ? extends V> v, BinaryOperator<V> m); static <T, K, V, M> Collector<T, ?, M> toMap(Function<? super T, ? extends K> k, Function<? super T, ? extends V> v, BinaryOperator<V> m, Supplier<M> s);
  static <T, K, V> Collector<T, ?, Map<K, V>> toUnmodifiableMap(Function<? super T, ? extends K> k, Function<? super T, ? extends V> v);
  static <T, K> Collector<T, ?, Map<K, List<T>>> groupingBy(Function<? super T, ? extends K> k); static <T, K, D> Collector<T, ?, Map<K, D>> groupingBy(Function<? super T, ? extends K> k, Collector<? super T, ?, D> d);
  static <T, K, D, M> Collector<T, ?, M> groupingBy(Function<? super T, ? extends K> k, Supplier<M> m, Collector<? super T, ?, D> d); static <T> Collector<T, ?, Map<Boolean, List<T>>> partitioningBy(Predicate<? super T> p);
  static <T, U, R> Collector<T, ?, R> mapping(Function<? super T, ? extends U> f, Collector<? super U, ?, R> d); static <T> Collector<T, ?, Long> counting(); static Collector<CharSequence, ?, String> joining(CharSequence... s);
  static <T> Collector<T, ?, Integer> summingInt(ToIntFunction<? super T> f); static <T> Collector<T, ?, Long> summingLong(ToLongFunction<? super T> f); static <T, R, S> Collector<T, ?, S> collectingAndThen(Collector<T, ?, R> c, Function<R, S> f);
  static <T> Collector<T, ?, Optional<T>> maxBy(Comparator<? super T> c); static <T> Collector<T, ?, Optional<T>> minBy(Comparator<? super T> c); static <T, U> Collector<T, ?, U> reducing(U u, Function<? super T, ? extends U> f, BinaryOperator<U> o); }`,
  "java.util.concurrent": `
interface Callable<V> { V call(); } interface Future<V> { V get(); V get(long n, TimeUnit u); V join(); boolean cancel(boolean b); }
interface Executor { void execute(Runnable r); }
interface ExecutorService extends Executor { <T> Future<T> submit(Callable<T> c); <T> List<Future<T>> invokeAll(Collection<? extends Callable<T>> c); <T> T invokeAny(Collection<? extends Callable<T>> c); void shutdown(); void close(); }
interface ScheduledExecutorService extends ExecutorService {}
class CompletableFuture<T> implements Future<T> { static <U> CompletableFuture<U> supplyAsync(Supplier<U> s); static <U> CompletableFuture<U> supplyAsync(Supplier<U> s, Executor e); static <U> CompletableFuture<U> completedFuture(U u);
  static CompletableFuture<Void> runAsync(Runnable r); static CompletableFuture<Void> runAsync(Runnable r, Executor e); <U> CompletableFuture<U> thenApply(Function<? super T, ? extends U> f); <U> CompletableFuture<U> thenCompose(Function<? super T, CompletableFuture<U>> f);
  CompletableFuture<Void> thenAccept(Consumer<? super T> c); CompletableFuture<T> exceptionally(Function<Throwable, ? extends T> f); <U> CompletableFuture<U> handle(BiFunction<? super T, Throwable, ? extends U> f); boolean complete(T t); }
interface ConcurrentMap<K, V> extends Map<K, V> {} class ConcurrentHashMap<K, V> implements ConcurrentMap<K, V> { ConcurrentHashMap(); ConcurrentHashMap(int n); ConcurrentHashMap(Map<K, V> m); static <T> Set<T> newKeySet(); }
class CopyOnWriteArrayList<E> implements List<E> { CopyOnWriteArrayList(); CopyOnWriteArrayList(Collection<? extends E> c); } class ConcurrentLinkedQueue<E> implements Queue<E> {} class ConcurrentLinkedDeque<E> implements Deque<E> {}
interface BlockingQueue<E> extends Queue<E> { E take(); void put(E e); } class LinkedBlockingQueue<E> implements BlockingQueue<E> {}
class Executors { static ExecutorService newFixedThreadPool(int n); static ExecutorService newSingleThreadExecutor(); static ExecutorService newVirtualThreadPerTaskExecutor(); static ExecutorService newCachedThreadPool(); static ScheduledExecutorService newSingleThreadScheduledExecutor(); static ScheduledExecutorService newScheduledThreadPool(int n); }`,
  "java.util.concurrent.atomic": `
class AtomicReference<V> { AtomicReference(); AtomicReference(V v); V get(); void set(V v); V getAndSet(V v); V updateAndGet(UnaryOperator<V> f); V getAndUpdate(UnaryOperator<V> f); boolean compareAndSet(V a, V b); }`,
  "org.springframework.http": `
class HttpEntity<T> { T getBody(); }
class ResponseEntity<T> extends HttpEntity<T> { ResponseEntity(T t, HttpStatusCode s); static <T> ResponseEntity<T> ok(T t); static BodyBuilder ok(); static BodyBuilder status(Object s); static BodyBuilder created(URI u); static BodyBuilder badRequest(); static BodyBuilder accepted(); static HeadersBuilder notFound(); static HeadersBuilder noContent(); static <T> ResponseEntity<T> of(Optional<T> t); HttpStatusCode getStatusCode();
  interface HeadersBuilder { HeadersBuilder header(String n, String... v); <T> ResponseEntity<T> build(); }
  interface BodyBuilder { BodyBuilder header(String n, String... v); BodyBuilder contentType(MediaType m); BodyBuilder headers(Object h); BodyBuilder cacheControl(Object h); BodyBuilder contentLength(long n); BodyBuilder eTag(String s); BodyBuilder location(URI u); <T> ResponseEntity<T> body(T t); <T> ResponseEntity<T> build(); } }`,
  "org.springframework.data.repository": `
interface Repository<T, I> {}
interface CrudRepository<T, I> extends Repository<T, I> { <S extends T> S save(S s); <S extends T> List<S> saveAll(Iterable<S> s); Optional<T> findById(I i); boolean existsById(I i); List<T> findAll(); List<T> findAllById(Iterable<I> i); long count(); void deleteById(I i); void delete(T t); void deleteAll(); void deleteAll(Iterable<? extends T> t); void deleteAllById(Iterable<? extends I> i); }
interface ListCrudRepository<T, I> extends CrudRepository<T, I> {} interface PagingAndSortingRepository<T, I> extends Repository<T, I> {}`,
  "org.springframework.data.jpa.repository": `
interface JpaRepository<T, I> extends org.springframework.data.repository.CrudRepository<T, I> { <S extends T> S saveAndFlush(S s); <S extends T> List<S> saveAllAndFlush(Iterable<S> s); T getReferenceById(I i); void flush(); org.springframework.data.domain.Page<T> findAll(org.springframework.data.domain.Pageable p); List<T> findAll(org.springframework.data.domain.Sort s); void deleteAllInBatch(); }
interface JpaSpecificationExecutor<T> { List<T> findAll(org.springframework.data.jpa.domain.Specification<T> s); org.springframework.data.domain.Page<T> findAll(org.springframework.data.jpa.domain.Specification<T> s, org.springframework.data.domain.Pageable p); Optional<T> findOne(org.springframework.data.jpa.domain.Specification<T> s); }`,
  "org.springframework.data.domain": `
interface Slice<T> extends Iterable<T> { List<T> getContent(); Stream<T> stream(); boolean hasNext(); boolean isEmpty(); } interface Page<T> extends Slice<T> { <U> Page<U> map(Function<? super T, ? extends U> f); long getTotalElements(); int getTotalPages(); }
class PageImpl<T> implements Page<T> { PageImpl(List<T> l); PageImpl(List<T> l, Pageable p, long n); }`,
  "org.springframework.beans.factory": `
interface ObjectProvider<T> extends Iterable<T> { T getIfAvailable(); T getIfAvailable(Supplier<T> s); T getObject(); T getIfUnique(); void ifAvailable(Consumer<T> c); Stream<T> stream(); Stream<T> orderedStream(); }`,
  "org.springframework.jdbc.core": `
interface RowMapper<T> { T mapRow(ResultSet r, int n); }
class JdbcTemplate { <T> List<T> query(String s, RowMapper<T> m, Object... a); <T> T queryForObject(String s, RowMapper<T> m, Object... a); <T> T queryForObject(String s, Class<T> c, Object... a); <T> List<T> queryForList(String s, Class<T> c, Object... a); int update(String s, Object... a); }`,
  "org.springframework.transaction.support": `
interface TransactionCallback<T> { T doInTransaction(TransactionStatus s); } class TransactionTemplate { <T> T execute(TransactionCallback<T> c); void executeWithoutResult(Consumer<TransactionStatus> c); }`,
  "org.mockito": `
class Mockito extends ArgumentMatchers { static <T> T mock(Class<T> c); static <T> T mock(Class<T> c, Object o); static <T> T mock(T... t); static <T> T spy(T t); static <T> T verify(T t); static <T> T verify(T t, Object m); static <T> org.mockito.stubbing.OngoingStubbing<T> when(T t);
  static org.mockito.stubbing.Stubber doReturn(Object... o); static org.mockito.stubbing.Stubber doThrow(Object... o); static org.mockito.stubbing.Stubber doNothing(); static org.mockito.stubbing.Stubber doAnswer(Object o); static Object times(int n); static Object never(); static InOrder inOrder(Object... o); }
class BDDMockito extends Mockito { static <T> org.mockito.stubbing.OngoingStubbing<T> given(T t); }
class ArgumentMatchers { static <T> T any(); static <T> T any(Class<T> c); static <T> T eq(T t); static <T> T argThat(ArgumentMatcher<T> m); static <T> T isA(Class<T> c); static String anyString(); static int anyInt(); static long anyLong(); static boolean anyBoolean(); static <T> List<T> anyList(); }
interface ArgumentMatcher<T> { boolean matches(T t); } interface InOrder { <T> T verify(T t); <T> T verify(T t, Object m); }
class ArgumentCaptor<T> { static <S> ArgumentCaptor<S> forClass(Class<S> c); T capture(); T getValue(); List<T> getAllValues(); }`,
  "org.mockito.stubbing": `
interface OngoingStubbing<T> { OngoingStubbing<T> thenReturn(T t); OngoingStubbing<T> thenReturn(T t, T... u); OngoingStubbing<T> thenThrow(Object... o); OngoingStubbing<T> thenAnswer(Object a); OngoingStubbing<T> willReturn(T t); OngoingStubbing<T> willThrow(Object... o); }
interface Stubber { <T> T when(T t); Stubber doReturn(Object... o); Stubber doThrow(Object... o); }`,
  "org.junit.jupiter.api.function": `interface Executable { void execute(); } interface ThrowingSupplier<T> { T get(); }`,
  "org.junit.jupiter.api": `
class Assertions { static <T> T assertThrows(Class<T> c, org.junit.jupiter.api.function.Executable e); static <T> T assertThrows(Class<T> c, org.junit.jupiter.api.function.Executable e, String s); static <T> T assertInstanceOf(Class<T> c, Object o); static <T> T assertDoesNotThrow(org.junit.jupiter.api.function.ThrowingSupplier<T> e); }`,
  "org.junit": `class Assert { static <T> T assertThrows(Class<T> c, org.junit.function.ThrowingRunnable e); static <T> T assertThrows(String s, Class<T> c, org.junit.function.ThrowingRunnable e); }`,
  "org.junit.function": `interface ThrowingRunnable { void run(); }`,
  "org.slf4j": `interface Logger {} class LoggerFactory { static Logger getLogger(Object o); }`,
  "javax.inject": `interface Provider<T> { T get(); }`,
  "jakarta.inject": `interface Provider<T> { T get(); }`,
  dagger: `interface Lazy<T> { T get(); }`,
  retrofit2: `
final class Response<T> { T body(); boolean isSuccessful(); int code(); static <T> Response<T> success(T t); static <T> Response<T> success(int n, T t); static <T> Response<T> error(int n, Object o); }
interface Call<T> { Response<T> execute(); } class Retrofit { <T> T create(Class<T> c); }`,
  "com.fasterxml.jackson.databind": `class ObjectMapper { <T> T readValue(Object o, Class<T> c); <T> T treeToValue(Object o, Class<T> c); <T> T convertValue(Object o, Class<T> c); String writeValueAsString(Object o); byte[] writeValueAsBytes(Object o); }`,
  "com.google.gson": `class Gson { <T> T fromJson(String s, Class<T> c); String toJson(Object o); }`,
};
const JAVA_PACKAGES =
  "java.util java.util.function java.util.stream java.util.concurrent";

const KOTLIN_KNOWN: Readonly<Record<string, string>> = {
  kotlin: `
typealias String = java.lang.String
typealias Int = java.lang.Integer
typealias Long = java.lang.Long
typealias Double = java.lang.Double
typealias Float = java.lang.Float
typealias Short = java.lang.Short
typealias Byte = java.lang.Byte
typealias Boolean = java.lang.Boolean
typealias Char = java.lang.Character
typealias Any = java.lang.Object
typealias Number = java.lang.Number
typealias CharSequence = java.lang.CharSequence
typealias Comparable<T> = java.lang.Comparable<T>
typealias Enum<T> = java.lang.Enum<T>
typealias Throwable = java.lang.Throwable
typealias Exception = java.lang.Exception
typealias RuntimeException = java.lang.RuntimeException
typealias IllegalArgumentException = java.lang.IllegalArgumentException
typealias IllegalStateException = java.lang.IllegalStateException
object Unit
class Array<T>(val size: Int) { operator fun get(i: Int): T }
data class Pair<A, B>(val first: A, val second: B)
data class Triple<A, B, C>(val first: A, val second: B, val third: C)
interface Lazy<T> { val value: T }
class Result<T> { val isSuccess: Boolean; val isFailure: Boolean; fun getOrNull(): T; fun exceptionOrNull(): Throwable
  companion object { fun <T> success(value: T): Result<T>; fun <T> failure(e: Throwable): Result<T> } }
fun <T> Result<T>.getOrThrow(): T
fun <R, T> Result<T>.getOrElse(f: (Throwable) -> R): R
fun <T> Result<T>.getOrDefault(v: T): T
fun <R, T> Result<T>.fold(onSuccess: (T) -> R, onFailure: (Throwable) -> R): R
fun <R, T> Result<T>.map(f: (T) -> R): Result<R>
fun <T> Result<T>.onSuccess(f: (T) -> Unit): Result<T>
fun <T> Result<T>.onFailure(f: (Throwable) -> Unit): Result<T>
fun <R> runCatching(f: () -> R): Result<R>
fun <T, R> T.runCatching(f: T.() -> R): Result<R>
fun <T, R> T.let(f: (T) -> R): R
fun <T> T.also(f: (T) -> Unit): T
fun <T> T.apply(f: T.() -> Unit): T
fun <T, R> T.run(f: T.() -> R): R
fun <R> run(f: () -> R): R
fun <T, R> with(receiver: T, f: T.() -> R): R
fun <T> T.takeIf(f: (T) -> Boolean): T
fun <T> T.takeUnless(f: (T) -> Boolean): T
fun repeat(times: Int, f: (Int) -> Unit)
fun <T> lazy(f: () -> T): Lazy<T>
fun <T> lazy(mode: Any, f: () -> T): Lazy<T>
fun require(value: Boolean)
fun require(value: Boolean, message: () -> Any)
fun check(value: Boolean)
fun check(value: Boolean, message: () -> Any)
fun <T> requireNotNull(value: T): T
fun <T> requireNotNull(value: T, message: () -> Any): T
fun <T> checkNotNull(value: T): T
fun <T> checkNotNull(value: T, message: () -> Any): T
fun error(message: Any): Nothing
fun <T> arrayOf(vararg t: T): Array<T>
fun <A, B> A.to(that: B): Pair<A, B>
fun Any.toString(): String`,
  "kotlin.reflect": `interface KClass<T> { val simpleName: String }`,
  "kotlin.jvm": `val <T> kotlin.reflect.KClass<T>.java: java.lang.Class<T>`,
  "kotlin.ranges": `
class IntRange : Iterable<Int> { val first: Int; val last: Int }
class LongRange : Iterable<Long> { val first: Long; val last: Long }
fun Int.until(to: Int): IntRange
fun Int.downTo(to: Int): IntRange
fun IntRange.step(n: Int): IntRange
fun <T> T.coerceAtLeast(v: T): T
fun <T> T.coerceAtMost(v: T): T
fun <T> T.coerceIn(a: T, b: T): T`,
  "kotlin.text": `
fun CharSequence.trim(): String
fun CharSequence.isBlank(): Boolean
fun CharSequence.isNotBlank(): Boolean
fun CharSequence.isNotEmpty(): Boolean
fun CharSequence.isNullOrBlank(): Boolean
fun CharSequence.isNullOrEmpty(): Boolean
fun String.orEmpty(): String
fun String.ifBlank(f: () -> String): String
fun String.ifEmpty(f: () -> String): String
fun String.uppercase(): String
fun String.lowercase(): String
fun CharSequence.split(vararg d: String): List<String>
fun CharSequence.lines(): List<String>
fun CharSequence.lineSequence(): kotlin.sequences.Sequence<String>
fun String.toInt(): Int
fun String.toIntOrNull(): Int
fun String.toLong(): Long
fun String.toLongOrNull(): Long
fun String.toDouble(): Double
fun String.toDoubleOrNull(): Double
fun String.trimIndent(): String
fun String.removePrefix(p: String): String
fun String.removeSuffix(p: String): String
fun String.replace(a: String, b: String): String
fun String.substringAfter(p: String): String
fun String.substringBefore(p: String): String
fun String.substringAfterLast(p: String): String
fun String.substringBeforeLast(p: String): String
fun CharSequence.take(n: Int): String
fun CharSequence.drop(n: Int): String
fun CharSequence.filter(f: (Char) -> Boolean): String
fun CharSequence.all(f: (Char) -> Boolean): Boolean
fun CharSequence.any(f: (Char) -> Boolean): Boolean`,
  "kotlin.collections": `
typealias Iterable<T> = java.lang.Iterable<T>
typealias Iterator<T> = java.util.Iterator<T>
typealias Collection<T> = java.util.Collection<T>
typealias MutableCollection<T> = java.util.Collection<T>
typealias List<T> = java.util.List<T>
typealias MutableList<T> = java.util.List<T>
typealias ArrayList<T> = java.util.ArrayList<T>
typealias Set<T> = java.util.Set<T>
typealias MutableSet<T> = java.util.Set<T>
typealias HashSet<T> = java.util.HashSet<T>
typealias LinkedHashSet<T> = java.util.LinkedHashSet<T>
typealias Map<K, V> = java.util.Map<K, V>
typealias MutableMap<K, V> = java.util.Map<K, V>
typealias HashMap<K, V> = java.util.HashMap<K, V>
typealias LinkedHashMap<K, V> = java.util.LinkedHashMap<K, V>
class ArrayDeque<T> : java.util.List<T> { fun removeFirstOrNull(): T; fun removeLastOrNull(): T }
data class IndexedValue<T>(val index: Int, val value: T)
interface Grouping<T, K>
val <K, V> Map.Entry<K, V>.key: K
val <K, V> Map.Entry<K, V>.value: V
val <K, V> Map<K, V>.keys: Set<K>
val <K, V> Map<K, V>.values: Collection<V>
val <K, V> Map<K, V>.entries: Set<java.util.Map.Entry<K, V>>
val <T> Collection<T>.size: Int
val <T> List<T>.lastIndex: Int
val <T> Collection<T>.indices: kotlin.ranges.IntRange
fun <T> listOf(vararg t: T): List<T>
fun <T> listOfNotNull(vararg t: T): List<T>
fun <T> mutableListOf(vararg t: T): MutableList<T>
fun <T> arrayListOf(vararg t: T): ArrayList<T>
fun <T> emptyList(): List<T>
fun <T> setOf(vararg t: T): Set<T>
fun <T> mutableSetOf(vararg t: T): MutableSet<T>
fun <T> linkedSetOf(vararg t: T): MutableSet<T>
fun <T> emptySet(): Set<T>
fun <K, V> mapOf(vararg p: Pair<K, V>): Map<K, V>
fun <K, V> mutableMapOf(vararg p: Pair<K, V>): MutableMap<K, V>
fun <K, V> linkedMapOf(vararg p: Pair<K, V>): MutableMap<K, V>
fun <K, V> emptyMap(): Map<K, V>
fun <T> buildList(f: MutableList<T>.() -> Unit): List<T>
fun <T> buildSet(f: MutableSet<T>.() -> Unit): Set<T>
fun <K, V> buildMap(f: MutableMap<K, V>.() -> Unit): Map<K, V>
fun <T> List(n: Int, f: (Int) -> T): List<T>
fun <T> MutableList(n: Int, f: (Int) -> T): MutableList<T>
fun <T> Array<T>.toList(): List<T>
fun <T, R> Array<T>.map(f: (T) -> R): List<R>
fun <T> Array<T>.first(f: (T) -> Boolean): T
fun <T> Array<T>.firstOrNull(f: (T) -> Boolean): T
fun <T> Array<T>.forEach(f: (T) -> Unit)
fun <T> Array<T>.filter(f: (T) -> Boolean): List<T>
fun <T> Array<T>.any(f: (T) -> Boolean): Boolean
@each fun <T> S<T>.filter(f: (T) -> Boolean): S<T>
@each fun <T> S<T>.filterNot(f: (T) -> Boolean): S<T>
@each fun <T> S<T>.filterNotNull(): S<T>
@each fun <R> S<*>.filterIsInstance(): S<R>
@each fun <T> S<T>.filterIndexed(f: (Int, T) -> Boolean): S<T>
@each fun <T, R> S<T>.map(f: (T) -> R): S<R>
@each fun <T, R> S<T>.mapNotNull(f: (T) -> R): S<R>
@each fun <T, R> S<T>.mapIndexed(f: (Int, T) -> R): S<R>
@each fun <T, R> S<T>.flatMap(f: (T) -> Iterable<R>): S<R>
@each fun <T> S<S<T>>.flatten(): S<T>
@each fun <T> S<T>.onEach(f: (T) -> Unit): S<T>
@each fun <T> S<T>.sortedBy(f: (T) -> Any): S<T>
@each fun <T> S<T>.sortedByDescending(f: (T) -> Any): S<T>
@each fun <T> S<T>.sortedWith(c: java.util.Comparator<T>): S<T>
@each fun <T> S<T>.sorted(): S<T>
@each fun <T> S<T>.sortedDescending(): S<T>
@each fun <T> S<T>.reversed(): S<T>
@each fun <T> S<T>.distinct(): S<T>
@each fun <T> S<T>.distinctBy(f: (T) -> Any): S<T>
@each fun <T> S<T>.take(n: Int): S<T>
@each fun <T> S<T>.takeLast(n: Int): S<T>
@each fun <T> S<T>.takeWhile(f: (T) -> Boolean): S<T>
@each fun <T> S<T>.drop(n: Int): S<T>
@each fun <T> S<T>.dropLast(n: Int): S<T>
@each fun <T> S<T>.dropWhile(f: (T) -> Boolean): S<T>
@each fun <T> S<T>.plus(o: Any): S<T>
@each fun <T> S<T>.minus(o: Any): S<T>
@each fun <T> S<T>.chunked(n: Int): S<List<T>>
@each fun <T> S<T>.windowed(n: Int): S<List<T>>
@each fun <T> S<T>.withIndex(): S<IndexedValue<T>>
@each fun <T, R> S<T>.zip(o: Iterable<R>): S<Pair<T, R>>
@each fun <T> S<T>.zipWithNext(): S<Pair<T, T>>
@each fun <T> S<T>.toList(): List<T>
@each fun <T> S<T>.toMutableList(): MutableList<T>
@each fun <T> S<T>.toSet(): Set<T>
@each fun <T> S<T>.toMutableSet(): MutableSet<T>
@each fun <T> S<T>.asSequence(): kotlin.sequences.Sequence<T>
@each fun <T> S<T>.asIterable(): Iterable<T>
@each fun <T> S<T>.forEach(f: (T) -> Unit)
@each fun <T> S<T>.forEachIndexed(f: (Int, T) -> Unit)
@each fun <T> S<T>.first(): T
@each fun <T> S<T>.first(f: (T) -> Boolean): T
@each fun <T> S<T>.firstOrNull(): T
@each fun <T> S<T>.firstOrNull(f: (T) -> Boolean): T
@each fun <T, R> S<T>.firstNotNullOfOrNull(f: (T) -> R): R
@each fun <T> S<T>.last(): T
@each fun <T> S<T>.last(f: (T) -> Boolean): T
@each fun <T> S<T>.lastOrNull(): T
@each fun <T> S<T>.lastOrNull(f: (T) -> Boolean): T
@each fun <T> S<T>.single(): T
@each fun <T> S<T>.single(f: (T) -> Boolean): T
@each fun <T> S<T>.singleOrNull(): T
@each fun <T> S<T>.singleOrNull(f: (T) -> Boolean): T
@each fun <T> S<T>.find(f: (T) -> Boolean): T
@each fun <T> S<T>.elementAt(n: Int): T
@each fun <T> S<T>.any(): Boolean
@each fun <T> S<T>.any(f: (T) -> Boolean): Boolean
@each fun <T> S<T>.all(f: (T) -> Boolean): Boolean
@each fun <T> S<T>.none(): Boolean
@each fun <T> S<T>.none(f: (T) -> Boolean): Boolean
@each fun <T> S<T>.count(): Int
@each fun <T> S<T>.count(f: (T) -> Boolean): Int
@each fun <T> S<T>.contains(o: T): Boolean
@each fun <T> S<T>.sumOf(f: (T) -> Int): Int
@each fun <T> S<T>.maxOf(f: (T) -> Int): Int
@each fun <T> S<T>.minOf(f: (T) -> Int): Int
@each fun <T> S<T>.maxOrNull(): T
@each fun <T> S<T>.minOrNull(): T
@each fun <T> S<T>.maxBy(f: (T) -> Any): T
@each fun <T> S<T>.minBy(f: (T) -> Any): T
@each fun <T> S<T>.maxByOrNull(f: (T) -> Any): T
@each fun <T> S<T>.minByOrNull(f: (T) -> Any): T
@each fun <T> S<T>.maxWithOrNull(c: java.util.Comparator<T>): T
@each fun <T> S<T>.minWithOrNull(c: java.util.Comparator<T>): T
@each fun <T> S<T>.joinToString(s: Any = "", p: Any = "", q: Any = "", limit: Int = 1, truncated: Any = "", transform: (T) -> Any = null): String
@each fun <T, K> S<T>.groupBy(f: (T) -> K): Map<K, List<T>>
@each fun <T, K, V> S<T>.groupBy(f: (T) -> K, g: (T) -> V): Map<K, List<V>>
@each fun <T, K> S<T>.associateBy(f: (T) -> K): Map<K, T>
@each fun <T, K, V> S<T>.associateBy(f: (T) -> K, g: (T) -> V): Map<K, V>
@each fun <T, V> S<T>.associateWith(f: (T) -> V): Map<T, V>
@each fun <T, K, V> S<T>.associate(f: (T) -> Pair<K, V>): Map<K, V>
@each fun <K, V> S<Pair<K, V>>.toMap(): Map<K, V>
@each fun <T> S<T>.partition(f: (T) -> Boolean): Pair<List<T>, List<T>>
@each fun <T, R> S<T>.fold(r: R, f: (R, T) -> R): R
@each fun <T> S<T>.reduce(f: (T, T) -> T): T
@each fun <T, C> S<T>.mapTo(c: C, f: (T) -> Any): C
@each fun <T, C> S<T>.filterTo(c: C, f: (T) -> Boolean): C
fun <T> Collection<T>.isNotEmpty(): Boolean
fun <T> Collection<T>.isNullOrEmpty(): Boolean
fun <T> Collection<T>.ifEmpty(f: () -> Collection<T>): Collection<T>
fun <T> List<T>.orEmpty(): List<T>
fun <T> Set<T>.orEmpty(): Set<T>
fun <K, V> Map<K, V>.orEmpty(): Map<K, V>
fun <T> List<T>.getOrNull(i: Int): T
fun <T> List<T>.getOrElse(i: Int, f: (Int) -> T): T
fun <T> List<T>.indexOfFirst(f: (T) -> Boolean): Int
fun <T> List<T>.asReversed(): List<T>
fun <T> List<T>.removeAll(f: (T) -> Boolean): Boolean
fun <T> List<T>.sortBy(f: (T) -> Any)
fun <T> List<T>.slice(r: Any): List<T>
fun <K, V> Map<K, V>.getValue(k: K): V
fun <K, V> Map<K, V>.getOrElse(k: K, f: () -> V): V
fun <K, V> Map<K, V>.getOrPut(k: K, f: () -> V): V
fun <K, V, R> Map<K, V>.map(f: (Map.Entry<K, V>) -> R): List<R>
fun <K, V, R> Map<K, V>.mapNotNull(f: (Map.Entry<K, V>) -> R): List<R>
fun <K, V, R> Map<K, V>.mapValues(f: (Map.Entry<K, V>) -> R): Map<K, R>
fun <K, V, R> Map<K, V>.mapKeys(f: (Map.Entry<K, V>) -> R): Map<R, V>
fun <K, V> Map<K, V>.filter(f: (Map.Entry<K, V>) -> Boolean): Map<K, V>
fun <K, V> Map<K, V>.filterKeys(f: (K) -> Boolean): Map<K, V>
fun <K, V> Map<K, V>.filterValues(f: (V) -> Boolean): Map<K, V>
fun <K, V> Map<K, V>.forEach(f: (Map.Entry<K, V>) -> Unit)
fun <K, V> Map<K, V>.any(f: (Map.Entry<K, V>) -> Boolean): Boolean
fun <K, V> Map<K, V>.toMutableMap(): MutableMap<K, V>
fun <K, V> Map<K, V>.toMap(): Map<K, V>
fun <K, V> Map<K, V>.plus(o: Any): Map<K, V>
fun <K, V> Map<K, V>.minus(o: Any): Map<K, V>
fun <K, V> Map<K, V>.isNotEmpty(): Boolean
fun <K, V> Map<K, V>.component1(): K`,
  "kotlin.sequences": `
interface Sequence<T> { operator fun iterator(): Iterator<T> }
fun <T> sequenceOf(vararg t: T): Sequence<T>
fun <T> generateSequence(t: T, f: (T) -> T): Sequence<T>`,
  "kotlin.comparisons": `
fun <T> compareBy(vararg f: (T) -> Any): java.util.Comparator<T>
fun <T> compareByDescending(f: (T) -> Any): java.util.Comparator<T>
fun <T> java.util.Comparator<T>.thenBy(f: (T) -> Any): java.util.Comparator<T>
fun <T> java.util.Comparator<T>.thenByDescending(f: (T) -> Any): java.util.Comparator<T>
fun <T> maxOf(a: T, b: T): T
fun <T> minOf(a: T, b: T): T`,
  "kotlin.io": `fun <T, R> T.use(f: (T) -> R): R`,
  "kotlinx.coroutines": `
interface CoroutineScope
interface Job
interface Deferred<T> : Job { fun await(): T }
class CompletableDeferred<T> : Deferred<T> { fun complete(t: T): Boolean }
fun CoroutineScope.launch(context: Any = null, start: Any = null, block: CoroutineScope.() -> Unit): Job
fun <T> CoroutineScope.async(context: Any = null, start: Any = null, block: CoroutineScope.() -> T): Deferred<T>
fun <T> CompletableDeferred(): CompletableDeferred<T>
fun <T> withContext(context: Any, block: CoroutineScope.() -> T): T
fun <T> withTimeout(ms: Long, block: CoroutineScope.() -> T): T
fun <T> withTimeoutOrNull(ms: Long, block: CoroutineScope.() -> T): T
fun <T> runBlocking(context: Any = null, block: CoroutineScope.() -> T): T
fun <T> coroutineScope(block: CoroutineScope.() -> T): T
fun <T> supervisorScope(block: CoroutineScope.() -> T): T
fun <T> java.util.Collection<Deferred<T>>.awaitAll(): List<T>`,
  "kotlinx.coroutines.test": `
class TestScope : kotlinx.coroutines.CoroutineScope { val backgroundScope: kotlinx.coroutines.CoroutineScope }
fun runTest(context: Any = null, timeout: Any = null, block: TestScope.() -> Unit)`,
  "kotlinx.coroutines.flow": `
interface Flow<T> { fun collect(f: (T) -> Unit) }
interface FlowCollector<T> { fun emit(t: T) }
interface SharedFlow<T> : Flow<T>
interface MutableSharedFlow<T> : SharedFlow<T>, FlowCollector<T> { fun tryEmit(t: T): Boolean }
interface StateFlow<T> : SharedFlow<T> { val value: T }
interface MutableStateFlow<T> : StateFlow<T>, MutableSharedFlow<T> { var value: T; fun compareAndSet(a: T, b: T): Boolean }
fun <T> MutableStateFlow(value: T): MutableStateFlow<T>
fun <T> MutableSharedFlow(replay: Int = 0, extra: Int = 0, overflow: Any = null): MutableSharedFlow<T>
fun <T> MutableStateFlow<T>.update(f: (T) -> T)
fun <T> MutableStateFlow<T>.updateAndGet(f: (T) -> T): T
fun <T> MutableStateFlow<T>.getAndUpdate(f: (T) -> T): T
fun <T> MutableStateFlow<T>.asStateFlow(): StateFlow<T>
fun <T> MutableSharedFlow<T>.asSharedFlow(): SharedFlow<T>
fun <T> flow(f: FlowCollector<T>.() -> Unit): Flow<T>
fun <T> flowOf(vararg t: T): Flow<T>
fun <T> emptyFlow(): Flow<T>
fun <T, R> Flow<T>.map(f: (T) -> R): Flow<R>
fun <T, R> Flow<T>.mapNotNull(f: (T) -> R): Flow<R>
fun <T, R> Flow<T>.mapLatest(f: (T) -> R): Flow<R>
fun <T, R> Flow<T>.flatMapLatest(f: (T) -> Flow<R>): Flow<R>
fun <T> Flow<T>.filter(f: (T) -> Boolean): Flow<T>
fun <T> Flow<T>.filterNotNull(): Flow<T>
fun <T> Flow<T>.distinctUntilChanged(): Flow<T>
fun <T> Flow<T>.onEach(f: (T) -> Unit): Flow<T>
fun <T> Flow<T>.onStart(f: FlowCollector<T>.() -> Unit): Flow<T>
fun <T> Flow<T>.catch(f: FlowCollector<T>.(Throwable) -> Unit): Flow<T>
fun <T> Flow<T>.debounce(ms: Long): Flow<T>
fun <T> Flow<T>.take(n: Int): Flow<T>
fun <T> Flow<T>.drop(n: Int): Flow<T>
fun <T> Flow<T>.flowOn(c: Any): Flow<T>
fun <T> Flow<T>.launchIn(s: Any): kotlinx.coroutines.Job
fun <T> Flow<T>.collectLatest(f: (T) -> Unit)
fun <T> Flow<T>.stateIn(scope: Any, started: Any, initial: T): StateFlow<T>
fun <T> Flow<T>.first(): T
fun <T> Flow<T>.first(f: (T) -> Boolean): T
fun <T> Flow<T>.firstOrNull(): T
fun <T> Flow<T>.toList(): List<T>
fun <A, B, R> combine(a: Flow<A>, b: Flow<B>, f: (A, B) -> R): Flow<R>
fun <A, B, C, R> combine(a: Flow<A>, b: Flow<B>, c: Flow<C>, f: (A, B, C) -> R): Flow<R>`,
  "androidx.compose.runtime": `
interface State<T> { val value: T }
interface MutableState<T> : State<T> { var value: T }
fun <T> mutableStateOf(value: T): MutableState<T>
fun mutableIntStateOf(value: Int): MutableState<Int>
fun <T> derivedStateOf(f: () -> T): State<T>
fun <T> mutableStateListOf(vararg t: T): MutableList<T>
fun <T> rememberUpdatedState(value: T): State<T>
fun <T> remember(vararg k: Any, f: () -> T): T
fun <T> kotlinx.coroutines.flow.StateFlow<T>.collectAsState(context: Any = null): State<T>
fun <T> kotlinx.coroutines.flow.Flow<T>.collectAsState(initial: T, context: Any = null): State<T>
fun rememberCoroutineScope(): kotlinx.coroutines.CoroutineScope
fun LaunchedEffect(vararg k: Any, f: kotlinx.coroutines.CoroutineScope.() -> Unit)`,
  "androidx.compose.runtime.saveable": `fun <T> rememberSaveable(vararg k: Any, f: () -> T): T`,
  "androidx.lifecycle.compose": `fun <T> kotlinx.coroutines.flow.StateFlow<T>.collectAsStateWithLifecycle(): androidx.compose.runtime.State<T>`,
  "androidx.lifecycle": `
class ViewModel
val ViewModel.viewModelScope: kotlinx.coroutines.CoroutineScope`,
  "androidx.lifecycle.viewmodel.compose": `fun <T> viewModel(owner: Any = null, key: String = "", factory: Any = null, extras: Any = null, initializer: Any = null): T`,
  "androidx.hilt.navigation.compose": `fun <T> hiltViewModel(owner: Any = null, key: String = ""): T`,
  "androidx.activity": `fun <T> ComponentActivity.viewModels(extras: Any = null, factory: Any = null): Lazy<T>`,
  "androidx.compose.foundation.lazy": `
interface LazyListScope { fun item(key: Any = null, type: Any = null, content: () -> Unit) }
fun <T> LazyListScope.items(items: List<T>, key: (T) -> Any = null, type: (T) -> Any = null, content: Any.(T) -> Unit)
fun <T> LazyListScope.itemsIndexed(items: List<T>, key: (Int, T) -> Any = null, type: (Int, T) -> Any = null, content: Any.(Int, T) -> Unit)
fun LazyColumn(modifier: Any = null, state: Any = null, contentPadding: Any = null, reverseLayout: Boolean = false, verticalArrangement: Any = null, horizontalAlignment: Any = null, flingBehavior: Any = null, userScrollEnabled: Boolean = true, content: LazyListScope.() -> Unit)
fun LazyRow(modifier: Any = null, state: Any = null, contentPadding: Any = null, reverseLayout: Boolean = false, horizontalArrangement: Any = null, verticalAlignment: Any = null, flingBehavior: Any = null, userScrollEnabled: Boolean = true, content: LazyListScope.() -> Unit)`,
};
const KOTLIN_DEFAULTS = [
  "kotlin",
  "kotlin.collections",
  "kotlin.sequences",
  "kotlin.text",
  "kotlin.ranges",
  "kotlin.comparisons",
  "kotlin.io",
  "kotlin.jvm",
  "java.lang",
];

/** The descriptions above, read by the same parsers as any other source. */
function platform(kotlin: boolean): Unit[] {
  const units = Object.entries(JAVA_KNOWN).map(([pkg, text]) =>
    parse(
      {
        path: `${pkg}.java`,
        text: `package ${pkg}; ${JAVA_PACKAGES.split(" ")
          .map((name) => `import ${name}.*;`)
          .join(" ")} ${text}`,
      },
      true,
    ),
  );
  if (!kotlin) return units;
  for (const [pkg, text] of Object.entries(KOTLIN_KNOWN)) {
    // `@each` holds for what is read eagerly and for sequences alike.
    const each = text.replace(/^@each (.*)$/gmu, (_, line: string) =>
      [
        line
          .replace(/ S</u, " Iterable<")
          .replace(/Iterable<S</u, "Iterable<Iterable<")
          .replace(/: S</u, ": List<"),
        line.replace(/\bS</gu, "kotlin.sequences.Sequence<"),
      ].join("\n"),
    );
    units.push(
      parse({ path: `${pkg}.kt`, text: `package ${pkg}\n${each}` }, true),
    );
  }
  return units;
}

/* ----------------------------------------------------------------- types */

interface Cls {
  k: "c";
  d: Decl;
  a: Type[];
}
/** A type parameter; one that is not `fixed` is still being worked out. */
interface Var {
  k: "v";
  n: string;
  fixed: boolean;
  to?: Type;
  up?: () => Type;
}
interface Fnt {
  k: "f";
  recv: Type | null;
  ps: Type[];
  r: Type;
}
/** From outside the repository; with an empty name when only that is known. */
interface Ext {
  k: "x";
  n: string;
  a: Type[];
}
interface Arr {
  k: "a";
  of: Type;
}
type Type = Cls | Var | Fnt | Ext | Arr;

const UNKNOWN: Ext = { k: "x", n: "?", a: [] };
const OUTSIDE: Ext = { k: "x", n: "", a: [] };
const NOTHING: Ext = { k: "x", n: "nothing", a: [] };
const NULL: Ext = { k: "x", n: "null", a: [] };
const VOID: Ext = { k: "x", n: "void", a: [] };

interface Scope {
  up: Scope | null;
  vars?: Map<string, Type>;
  /** Kotlin: what a check has shown of a name or a path such as "a.b". */
  narrow?: Map<string, Type>;
  tv?: Map<string, Var>;
  types?: Map<string, Decl>;
  funs?: Map<string, Fun[]>;
  self?: Cls;
  decl?: Decl;
  /** Kotlin: a receiver that needs no name. */
  recv?: Type;
  ret?: { want: Type | null; got: Type[]; lambda: boolean };
  gives?: Type[];
}

interface Candidate {
  f: Fun;
  at: Cls | null;
  /** The value an extension is called on. */
  on?: Type;
}
/** What stands before a dot. */
interface Seen {
  t: Type;
  decl?: Decl;
  pkg?: string[];
}
interface Package {
  types: Map<string, Decl[]>;
  funs: Map<string, Fun[]>;
  fields: Map<string, Field[]>;
}

const BOX: Readonly<Record<string, string>> = {
  int: "Integer",
  long: "Long",
  double: "Double",
  float: "Float",
  boolean: "Boolean",
  byte: "Byte",
  short: "Short",
  char: "Character",
};
const OPERATORS: Readonly<Record<string, string>> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "div",
  "%": "rem",
  "..": "rangeTo",
  "..<": "rangeUntil",
  in: "contains",
  "!in": "contains",
  "<": "compareTo",
  ">": "compareTo",
  "<=": "compareTo",
  ">=": "compareTo",
};
const WIDTH = [
  "Byte",
  "Short",
  "Character",
  "Integer",
  "Long",
  "Float",
  "Double",
];

const put = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const known = map.get(key);
  if (known) known.push(value);
  else map.set(key, [value]);
};

const prune = (t: Type): Type => {
  let found = t;
  while (found.k === "v" && found.to) found = found.to;
  return found;
};
const unknown = (t: Type): boolean => prune(t) === UNKNOWN;

function subst(t: Type, map: ReadonlyMap<Var, Type>): Type {
  if (!map.size) return t;
  const found = prune(t);
  switch (found.k) {
    case "v":
      return map.get(found) ?? found;
    case "c":
    case "x":
      return found.a.length
        ? { ...found, a: found.a.map((one) => subst(one, map)) }
        : found;
    case "a":
      return { k: "a", of: subst(found.of, map) };
    case "f":
      return {
        k: "f",
        recv: found.recv && subst(found.recv, map),
        ps: found.ps.map((one) => subst(one, map)),
        r: subst(found.r, map),
      };
  }
}

/** The type with nothing left to work out: what is still open is unknown. */
function settle(t: Type, depth = 0): Type {
  const found = prune(t);
  if (depth > 8) return UNKNOWN;
  switch (found.k) {
    case "v":
      return found.fixed
        ? found
        : found.up
          ? settle(found.up(), depth + 1)
          : UNKNOWN;
    case "c":
    case "x":
      return found.a.length
        ? { ...found, a: found.a.map((one) => settle(one, depth + 1)) }
        : found;
    case "a":
      return { k: "a", of: settle(found.of, depth + 1) };
    case "f":
      return {
        k: "f",
        recv: found.recv && settle(found.recv, depth + 1),
        ps: found.ps.map((one) => settle(one, depth + 1)),
        r: settle(found.r, depth + 1),
      };
  }
}

function occurs(v: Var, t: Type, depth = 0): boolean {
  const found = prune(t);
  if (found === v || depth > 8) return true;
  if (found.k === "c" || found.k === "x")
    return found.a.some((one) => occurs(v, one, depth + 1));
  if (found.k === "a") return occurs(v, found.of, depth + 1);
  if (found.k === "f")
    return [...found.ps, found.r, ...(found.recv ? [found.recv] : [])].some(
      (one) => occurs(v, one, depth + 1),
    );
  return false;
}

const isAbstract = (fun: Fun): boolean =>
  !fun.body &&
  !fun.from &&
  !fun.ctor &&
  (fun.mods.has("abstract") ||
    (fun.owner?.form === "interface" &&
      !["default", "static", "private"].some((mod) => fun.mods.has(mod))));

const isStatic = (member: Member): boolean =>
  member.mods.has("static") || member.owner?.form === "object";

/** The last part of a type's name: enough to tell two overloads apart. */
const shape = (ref: TypeRef | null): string =>
  !ref ? "?" : ref.fn ? "->" : `${ref.n.at(-1)}${"[]".repeat(ref.dims ?? 0)}`;

/** A use of this folder's own code before one of the same name elsewhere. */
function nearest<T extends { unit: Unit }>(
  found: readonly T[],
  unit: Unit,
): T | null {
  if (found.length < 2) return found[0] ?? null;
  const near = (other: string) => {
    let shared = 0;
    while (shared < other.length && other[shared] === unit.path[shared])
      shared += 1;
    return other.slice(0, shared).split("/").length;
  };
  const ranked = found
    .map((one) => ({ one, near: near(one.unit.path) }))
    .sort((left, right) => right.near - left.near);
  return ranked[0]!.near > ranked[1]!.near ? ranked[0]!.one : null;
}

const pathOf = (node: Node): string | null =>
  node.k === "name"
    ? node.n
    : node.k === "this"
      ? "this"
      : node.k === "dot"
        ? ((base) => base && `${base}.${node.n}`)(pathOf(node.o))
        : null;

/** Whether what follows the statement is only reached when it did not run. */
function leaves(node: Node): boolean {
  if (node.k === "jump") return node.how !== "yield";
  if (node.k === "block") return node.s.length > 0 && leaves(node.s.at(-1)!);
  if (node.k === "cond")
    return Boolean(node.b) && leaves(node.a) && leaves(node.b!);
  return node.k === "call" && node.f.k === "name" && node.f.n === "error";
}

/** A lambda, or a call around one: it needs to know what is expected of it. */
function waits(node: Node): boolean {
  switch (node.k) {
    case "lambda":
    case "ref":
      return true;
    case "call":
      return (
        node.a.some(({ e }) => waits(e)) ||
        (node.f.k === "dot" && waits(node.f.o))
      );
    case "new":
      return node.t.a[0]?.n[0] === "<>";
    case "cond":
      return waits(node.a) || Boolean(node.b && waits(node.b));
    default:
      return false;
  }
}

/** What a library is called: its first words, or three for the big vendors. */
function libraryOf(name: string): string {
  const parts = name.split(".").filter((part) => /^[a-z]/u.test(part));
  if (["java", "javax", "kotlin"].includes(parts[0]!))
    return parts[0] === "kotlin" ? "kotlin" : "java";
  const wide = [
    "google",
    "apache",
    "fasterxml",
    "github",
    "amazonaws",
    "squareup",
  ];
  return parts.slice(0, wide.includes(parts[1]!) ? 3 : 2).join(".");
}

/* -------------------------------------------------------------- resolver */

class Resolver {
  private readonly packages = new Map<string, Package>();
  private readonly holders = new Map<string, Unit>();
  private readonly builtins = new Map<string, Type>();
  private readonly visible = new Map<Unit, Map<string, Fun[][]>>();
  private readonly notImported = new Set<Import>();
  /** Where the reading is: every edge starts at `from`. */
  private unit!: Unit;
  private from = "";
  private sites: Decl[] = [];
  /** Above zero, types are being worked out and nothing is noted down. */
  private quiet = 0;
  readonly calls = new Map<string, { all: number; open: number }>();
  /** Every name the repository declares: no other can hide a use of its own. */
  private readonly ours = new Set<string>();

  constructor(
    private readonly units: readonly Unit[],
    private readonly ledger: Ledger,
  ) {
    for (const unit of units) {
      const own = this.package(unit.pkg);
      for (const decl of unit.types) put(own.types, decl.name, decl);
      for (const fun of unit.funs) put(own.funs, fun.name, fun);
      for (const field of unit.fields) put(own.fields, field.name, field);
      if (unit.kotlin && (unit.funs.length || unit.fields.length))
        this.holders.set(`${unit.pkg}.${unit.holder}`, unit);
    }
    for (const unit of units) if (!unit.known) this.declareUnit(unit);
  }

  run(): void {
    for (const unit of this.units)
      if (!unit.known) {
        this.unit = unit;
        this.from = unit.path;
        this.sites = [];
        this.imports(unit);
        const scope: Scope = { up: null };
        for (const decl of unit.types) this.walkDecl(decl);
        for (const fun of unit.funs) this.walkFun(fun);
        for (const field of unit.fields) this.walkField(field, null);
        for (const node of unit.inits) this.ev(node, scope);
      }
  }

  private package(name: string): Package {
    let found = this.packages.get(name);
    if (!found) {
      found = { types: new Map(), funs: new Map(), fields: new Map() };
      this.packages.set(name, found);
    }
    return found;
  }

  /* symbols */

  private declareUnit(unit: Unit): void {
    if (unit.said) this.ledger.docs.set(unit.path, unit.said);
    for (const decl of unit.types) this.declareDecl(decl, null);
    for (const fun of unit.funs) this.declareFun(fun, null);
    for (const field of unit.fields) this.declareField(field, null);
  }

  private open(member: Member): boolean {
    if (member.unit.kotlin)
      return !member.mods.has("private") && !member.mods.has("protected");
    return (
      member.mods.has("public") ||
      (member.owner?.form === "interface" && !member.mods.has("private"))
    );
  }
  private note(
    member: Member,
    owner: Decl | null,
    kind: Parameters<Ledger["declare"]>[0]["kind"],
  ): void {
    this.ours.add(member.name);
    member.id = this.ledger.declare({
      file: member.unit.path,
      owner: owner?.id,
      name: member.name,
      kind,
      line: member.l,
      end: member.end,
      exported: this.open(member),
      signature: member.sig,
      doc: member.doc,
    });
  }
  private declareDecl(decl: Decl, owner: Decl | null): void {
    if (decl.name && !decl.id) {
      const kind =
        decl.form === "enum" || decl.form === "interface"
          ? decl.form
          : decl.form === "alias"
            ? "type"
            : "class";
      this.note(decl, owner, kind);
    }
    const inside = decl.name ? decl : null;
    for (const field of decl.fields) this.declareField(field, inside);
    for (const fun of decl.funs) this.declareFun(fun, inside);
    for (const inner of decl.types) this.declareDecl(inner, inside);
    if (decl.companion) {
      // Its members are used as members of the class around it.
      if (decl.id) decl.companion.id = decl.id;
      this.declareDecl(decl.companion, null);
    }
  }
  private declareFun(fun: Fun, owner: Decl | null): void {
    this.note(
      fun,
      this.holderOf(fun, owner),
      isAbstract(fun) ? "contract" : fun.owner ? "method" : "function",
    );
  }
  private holderOf(member: Member, owner: Decl | null): Decl | null {
    return owner ?? (member.owner?.id ? member.owner : null);
  }
  private declareField(field: Field, owner: Decl | null): void {
    const computed = Boolean(field.get ?? field.recv);
    let kind: "const" | "method" | "function" | null = null;
    if (!field.unit.kotlin)
      kind =
        field.owner?.form === "interface" ||
        (isStatic(field) && field.mods.has("final"))
          ? "const"
          : null;
    else if (computed) kind = field.owner ? "method" : "function";
    else if (!field.owner || field.owner.form === "object") kind = "const";
    if (kind) this.note(field, this.holderOf(field, owner), kind);
  }

  /* edges */

  private edge(to: string | undefined, kind: EdgeKind, line: number): void {
    if (to && !this.quiet) this.ledger.edge(this.from, to, kind, line);
  }
  /** Data without a symbol of its own counts as a use of the class it is in. */
  private touch(owner: Decl | null, line: number): void {
    if (owner?.id && !this.sites.some((site) => site.id === owner.id))
      this.edge(owner.id, "uses", line);
  }
  private tieField(field: Field, line: number): void {
    if (field.id) this.edge(field.id, "uses", line);
    else this.touch(field.owner, line);
  }
  private tieFun(fun: Fun, kind: EdgeKind, line: number): void {
    if (fun.from) this.tieField(fun.from, line);
    else this.edge(fun.id, kind, line);
  }

  private imports(unit: Unit): void {
    const reach = (one: Import, path: string) => {
      if (path !== unit.path) this.edge(path, "imports", one.l);
    };
    for (const one of unit.imports) {
      const { n, star, fixed } = one;
      const owner = fixed && !star ? n.slice(0, -1) : n;
      const own = star && !fixed ? this.packages.get(n.join(".")) : null;
      if (
        own &&
        [...own.types.values(), ...own.funs.values()].some(
          ([any]) => !any!.unit.known,
        )
      ) {
        // Which files it reaches is known once their names are used.
        this.notImported.add(one);
        continue;
      }
      const decl =
        this.named(owner, unit) ??
        (star ? null : this.named(n.slice(0, -1), unit));
      if (decl && !decl.unit.known) {
        reach(one, decl.unit.path);
        continue;
      }
      const holder = this.holders.get(owner.join("."));
      if (holder && !holder.known) {
        reach(one, holder.path);
        continue;
      }
      const last = n.at(-1)!;
      const from = this.packages.get(n.slice(0, -1).join("."));
      const found = [
        ...(from?.funs.get(last) ?? []),
        ...(from?.fields.get(last) ?? []),
      ].filter((member) => !member.unit.known);
      if (found.length && !star)
        for (const member of found) reach(one, member.unit.path);
      else if (n.length > 1)
        this.ledger.library(unit.path, libraryOf(n.join(".")));
    }
  }
  private byStar(one: Import, unit: Unit): void {
    if (
      this.notImported.has(one) &&
      unit.path !== this.unit.path &&
      !unit.known &&
      !this.quiet
    )
      this.ledger.edge(this.unit.path, unit.path, "imports", one.l);
  }

  /* names of types */

  private inPackage(pkg: string, name: string, unit: Unit): Decl | null {
    const found = this.packages.get(pkg)?.types.get(name);
    if (!found) return null;
    const open = found.filter(
      (decl) =>
        decl.unit === unit || !decl.unit.kotlin || !decl.mods.has("private"),
    );
    return open.find((decl) => decl.unit === unit) ?? nearest(open, unit);
  }

  /** The type of a full name: the longest package, then types inside it. */
  private named(n: readonly string[], unit: Unit): Decl | null {
    for (let cut = n.length - 1; cut >= 0; cut -= 1) {
      let decl = this.inPackage(n.slice(0, cut).join("."), n[cut]!, unit);
      if (!decl || (cut === 0 && decl.unit.pkg)) continue;
      for (const part of n.slice(cut + 1))
        decl = decl && this.nested(decl, part);
      if (decl) return decl;
    }
    return null;
  }

  private nested(decl: Decl, name: string): Decl | null {
    const own =
      decl.types.find((one) => one.name === name) ??
      decl.companion?.types.find((one) => one.name === name);
    if (own) return own;
    for (const base of this.bases(decl)) {
      const found = this.nested(base.d, name);
      if (found) return found;
    }
    return null;
  }

  private topType(name: string): Decl | Ext | null {
    const { unit } = this;
    const known = unit.names.get(name);
    if (known !== undefined) {
      if (known?.k === "decl" && this.notImported.size)
        this.starred(name, known);
      return known;
    }
    const found = this.findTop(name, unit);
    unit.names.set(name, found);
    return found;
  }
  private starred(name: string, decl: Decl): void {
    if (decl.unit.pkg === this.unit.pkg) return;
    for (const one of this.unit.imports)
      if (one.star && one.n.join(".") === decl.unit.pkg && decl.name === name)
        this.byStar(one, decl.unit);
  }
  private findTop(name: string, unit: Unit): Decl | Ext | null {
    for (const one of unit.imports) {
      if (one.star || (one.alias ?? one.n.at(-1)) !== name) continue;
      const decl = this.named(one.n, unit);
      if (decl) return decl;
      // A function or a constant may share its name with a type.
      if (
        /^[A-Z]/u.test(one.n.at(-1)!) &&
        !this.packages
          .get(one.n.slice(0, -1).join("."))
          ?.funs.has(one.n.at(-1)!)
      )
        return { k: "x", n: one.n.join("."), a: [] };
    }
    const own = this.inPackage(unit.pkg, name, unit);
    if (own) return own;
    for (const one of unit.imports)
      if (one.star) {
        const decl =
          this.inPackage(one.n.join("."), name, unit) ??
          ((inside) => inside && this.nested(inside, name))(
            this.named(one.n, unit),
          );
        if (decl) {
          this.byStar(one, decl.unit);
          return decl;
        }
      }
    for (const pkg of unit.kotlin ? KOTLIN_DEFAULTS : ["java.lang"]) {
      const decl = this.inPackage(pkg, name, unit);
      if (decl) return decl;
    }
    return null;
  }

  private lookupType(name: string, sc: Scope | null): Var | Decl | Ext | null {
    for (let at = sc; at; at = at.up) {
      const found = at.tv?.get(name) ?? at.types?.get(name);
      if (found) return found;
      if (at.decl) {
        if (at.decl.name === name && !at.decl.unit.known) return at.decl;
        const inner = this.nested(at.decl, name);
        if (inner) return inner;
      }
    }
    return this.topType(name);
  }

  private builtin(name: string): Type {
    let found = this.builtins.get(name);
    if (!found) {
      const cut = name.lastIndexOf(".");
      const decl = this.packages
        .get(name.slice(0, cut))
        ?.types.get(name.slice(cut + 1))?.[0];
      found = decl ? { k: "c", d: decl, a: [] } : { k: "x", n: name, a: [] };
      this.builtins.set(name, found);
    }
    return found;
  }
  private generic(name: string, ...a: Type[]): Type {
    const base = this.builtin(name);
    return base.k === "c" ? { ...base, a } : base;
  }

  /** The type a reference stands for; its parts are noted as uses. */
  private type(ref: TypeRef, sc: Scope | null, kind: EdgeKind = "uses"): Type {
    const base = this.typeOnce(ref, sc, kind);
    for (const other of ref.also ?? []) this.type(other, sc);
    let found = base;
    for (let dims = ref.dims ?? 0; dims > 0; dims -= 1)
      found = { k: "a", of: found };
    return found;
  }
  private typeOnce(ref: TypeRef, sc: Scope | null, kind: EdgeKind): Type {
    if (ref.fn)
      return {
        k: "f",
        recv: ref.fn.recv && this.type(ref.fn.recv, sc),
        ps: ref.fn.ps.map((one) => this.type(one, sc)),
        r: this.type(ref.fn.r, sc),
      };
    const [head] = ref.n as [string];
    const single = ref.n.length === 1;
    if (single && head === "?") return UNKNOWN;
    if (single && BOX[head] && !this.unit.kotlin)
      return this.builtin(`java.lang.${BOX[head]}`);
    if (single && head === "void") return VOID;
    const a =
      ref.a[0]?.n[0] === "<>" ? [] : ref.a.map((one) => this.type(one, sc));
    let found: Decl | Var | Ext | null = this.lookupType(head, sc);
    let at = 1;
    if (!found && !single) {
      for (let cut = 1; cut < ref.n.length && !found; cut += 1) {
        found = this.inPackage(
          ref.n.slice(0, cut).join("."),
          ref.n[cut]!,
          this.unit,
        );
        at = cut + 1;
      }
    }
    if (!found) return { k: "x", n: ref.n.join("."), a };
    if (found.k === "v") return found;
    for (; at < ref.n.length; at += 1) {
      if (found.k !== "decl") return { k: "x", n: ref.n.join("."), a };
      this.edge(found.id, "uses", ref.ls?.[at - 1] ?? ref.l);
      const inner: Decl | null = this.nested(found, ref.n[at]!);
      if (!inner) return { k: "x", n: ref.n.join("."), a };
      found = inner;
    }
    if (found.k === "x") return { ...found, a };
    this.edge(found.id, kind, ref.ls?.[ref.n.length - 1] ?? ref.l);
    return this.aliased(found, a);
  }
  private aliased(decl: Decl, a: Type[]): Type {
    if (decl.form !== "alias") return { k: "c", d: decl, a };
    if (decl.busy) return UNKNOWN;
    decl.busy = true;
    const tv = this.typeVars(decl.tps, null);
    const target = this.aside(decl.unit, () =>
      this.type(decl.target!, { up: null, tv }),
    );
    decl.busy = false;
    return subst(
      target,
      new Map([...tv.values()].map((one, i) => [one, a[i] ?? UNKNOWN])),
    );
  }

  /** Works something out as another file would, without noting it down. */
  private aside<T>(unit: Unit, work: () => T): T {
    const { unit: before } = this;
    this.unit = unit;
    this.quiet += 1;
    try {
      return work();
    } finally {
      this.unit = before;
      this.quiet -= 1;
    }
  }

  private typeVars(
    tps: readonly TypeParam[],
    up: Scope | null,
  ): Map<string, Var> {
    const tv = new Map<string, Var>();
    const { unit } = this;
    for (const one of tps) {
      if (!one.owned) {
        const { up: bound } = one;
        const owned: Var = { k: "v", n: one.n, fixed: true };
        if (bound) {
          let known: Type | null = null;
          owned.up = () => {
            if (known) return known;
            known = UNKNOWN;
            known = this.aside(unit, () => this.type(bound, { up, tv }));
            return known;
          };
        }
        one.owned = owned;
      }
      tv.set(one.n, one.owned);
    }
    return tv;
  }

  /** What may be used of a value: of a type parameter, what bounds it. */
  private solid(t: Type): Type {
    let found = prune(t);
    for (let depth = 0; found.k === "v" && depth < 5; depth += 1)
      found = prune(
        found.up?.() ??
          (found.fixed ? this.builtin("java.lang.Object") : UNKNOWN),
      );
    return found;
  }

  /* classes */

  private outer(decl: Decl): Scope | null {
    return decl.scope ?? (decl.owner ? this.scopeOf(decl.owner) : null);
  }
  private selfType(decl: Decl): Cls {
    if (!decl.type) {
      const unit = this.unit;
      this.unit = decl.unit;
      const tv = this.typeVars(decl.tps, this.outer(decl));
      this.unit = unit;
      decl.type = { k: "c", d: decl, a: [...tv.values()] };
    }
    return decl.type;
  }
  private readonly scopes = new Map<Decl, Scope>();
  private scopeOf(decl: Decl): Scope {
    let found = this.scopes.get(decl);
    if (!found) {
      const self = this.selfType(decl);
      const tv = new Map(self.a.map((one) => [(one as Var).n, one as Var]));
      found = { up: this.outer(decl), self, decl, tv };
      this.scopes.set(decl, found);
    }
    return found;
  }

  private bases(decl: Decl): readonly Cls[] {
    if (decl.bases) return decl.bases;
    if (decl.busy) return [];
    decl.busy = true;
    const found: Cls[] = [];
    const { a } = this.selfType(decl);
    const sc: Scope = {
      up: this.outer(decl),
      tv: new Map(a.map((one) => [(one as Var).n, one as Var])),
    };
    this.aside(decl.unit, () => {
      for (const { t } of decl.supers) {
        const base = prune(this.type(t, sc));
        if (base.k === "c" && base.d !== decl) found.push(base);
        else decl.opaque = true;
      }
    });
    if (decl.form === "enum") {
      const base = this.generic("java.lang.Enum", this.selfType(decl));
      if (base.k === "c") found.push(base);
    }
    decl.busy = false;
    decl.bases = found;
    if (found.some((base) => this.isOpaque(base.d))) decl.opaque = true;
    return found;
  }
  /** Part of it is written elsewhere, so what is missing proves nothing. */
  private isOpaque(decl: Decl): boolean {
    if (decl.unit.known) return !decl.mods.has("final");
    this.bases(decl);
    return Boolean(decl.opaque);
  }

  private viewOf(base: Cls, of: Cls): Cls {
    const own = this.selfType(of.d).a as Var[];
    if (!own.length) return base;
    return subst(
      base,
      new Map(own.map((one, i) => [one, of.a[i] ?? UNKNOWN])),
    ) as Cls;
  }
  private asSuper(t: Cls, target: Decl, depth = 0): Cls | null {
    if (t.d === target) return t;
    if (depth > 20) return null;
    for (const base of this.bases(t.d)) {
      const found = this.asSuper(this.viewOf(base, t), target, depth + 1);
      if (found) return found;
    }
    return null;
  }

  private lombok(member: Member, ...names: string[]): boolean {
    return member.notes.some(({ t }) => {
      const name = t.n.at(-1)!;
      if (!names.includes(name)) return false;
      if (t.n[0] === "lombok") return true;
      return member.unit.imports.some(
        ({ n, star }) => n[0] === "lombok" && (star || n.at(-1) === name),
      );
    });
  }

  private funsOf(decl: Decl): Map<string, Fun[]> {
    if (decl.byName) return decl.byName;
    const found = new Map<string, Fun[]>();
    decl.byName = found;
    for (const fun of decl.funs) if (!fun.ctor) put(found, fun.name, fun);
    const make = (
      name: string,
      from: Field,
      ps: Param[],
      ret: TypeRef | null,
    ) => {
      if (found.get(name)?.some((fun) => fun.ps.length === ps.length)) return;
      put(found, name, {
        name,
        l: from.l,
        end: from.l,
        mods: from.mods,
        notes: [],
        owner: decl,
        unit: decl.unit,
        k: "fun",
        tps: [],
        ps,
        ret,
        recv: null,
        body: null,
        from,
      });
    };
    if (decl.form === "record")
      for (const field of this.fieldsOf(decl).values())
        if (!isStatic(field)) make(field.name, field, [], field.t);
    if (!decl.unit.kotlin && decl.fields.length) {
      const all = this.lombok(decl, "Data", "Value");
      const reads = all || this.lombok(decl, "Getter");
      const writes = this.lombok(decl, "Data", "Setter");
      for (const field of decl.fields) {
        if (isStatic(field)) continue;
        const flag = field.t?.n[0] === "boolean" && !field.t.dims;
        const plainName = flag
          ? field.name.replace(/^is(?=[A-Z])/u, "")
          : field.name;
        const title = plainName.charAt(0).toUpperCase() + plainName.slice(1);
        if (reads || this.lombok(field, "Getter"))
          make(`${flag ? "is" : "get"}${title}`, field, [], field.t);
        if (writes || this.lombok(field, "Setter"))
          make(
            `set${title}`,
            field,
            [{ n: field.name, t: field.t, l: field.l, notes: [] }],
            null,
          );
      }
      if (this.lombok(decl, "Builder", "SuperBuilder"))
        this.builder(decl, found);
    }
    return found;
  }
  /** The builder that Lombok writes: each step gives it back, the last the class. */
  private builder(decl: Decl, found: Map<string, Fun[]>): void {
    const [field] = decl.fields;
    if (!field) return;
    const own = plain(decl.name, decl.l);
    const made: Decl = {
      ...decl,
      name: `${decl.name}Builder`,
      supers: [],
      funs: [],
      fields: [],
      types: [],
      inits: [],
      notes: [],
      tps: [],
      owner: decl,
    };
    for (const key of [
      "id",
      "byName",
      "fieldsByName",
      "bases",
      "type",
      "sam",
    ] as const)
      delete made[key];
    const step = (name: string, ps: Param[], ret: TypeRef): Fun => ({
      name,
      l: decl.l,
      end: decl.l,
      mods: NONE,
      notes: [],
      owner: made,
      unit: decl.unit,
      k: "fun",
      tps: [],
      ps,
      ret,
      recv: null,
      body: null,
      from: { ...field, owner: decl },
    });
    const self = plain(made.name, decl.l);
    made.funs = [
      ...decl.fields.map((one) =>
        step(one.name, [{ n: one.name, t: one.t, l: one.l, notes: [] }], self),
      ),
      step("build", [], own),
    ];
    this.scopes.set(made, {
      up: this.scopeOf(decl),
      decl: made,
      self: { k: "c", d: made, a: [] },
      types: new Map([[made.name, made]]),
    });
    if (!found.has("builder")) {
      const start = step("builder", [], self);
      start.scope = this.scopeOf(made);
      put(found, "builder", start);
    }
  }

  private fieldsOf(decl: Decl): Map<string, Field> {
    if (decl.fieldsByName) return decl.fieldsByName;
    const found = new Map<string, Field>();
    decl.fieldsByName = found;
    const make = (
      name: string,
      l: number,
      t: TypeRef | null,
      notes: Note[],
    ): Field => ({
      name,
      l,
      end: l,
      mods: NONE,
      notes,
      owner: decl,
      unit: decl.unit,
      k: "field",
      t,
      init: null,
      recv: null,
      tps: [],
      get: null,
      set: null,
    });
    for (const field of decl.fields)
      if (!field.recv) found.set(field.name, field);
    for (const p of decl.ps ?? [])
      if ((p.prop || decl.form === "record") && !found.has(p.n))
        found.set(
          p.n,
          make(p.n, p.l, p.many && p.t ? { ...p.t, dims: 1 } : p.t, p.notes),
        );
    for (const name of decl.entries) {
      const entry = make(name, decl.l, null, []);
      entry.gives = this.selfType(decl);
      found.set(name, entry);
    }
    return found;
  }

  private findField(
    t: Cls,
    name: string,
    depth = 0,
  ): { f: Field; at: Cls } | null {
    const own = this.fieldsOf(t.d).get(name);
    if (own) return { f: own, at: t };
    if (depth > 20) return null;
    for (const base of this.bases(t.d)) {
      const found = this.findField(this.viewOf(base, t), name, depth + 1);
      if (found) return found;
    }
    return null;
  }

  /** All the methods of a name, its own first and without what they replace. */
  private findFuns(t: Cls, name: string): Candidate[] {
    const found: Candidate[] = [];
    const seen = new Set<Decl>();
    const visit = (at: Cls): void => {
      if (seen.has(at.d)) return;
      seen.add(at.d);
      for (const f of this.funsOf(at.d).get(name) ?? []) {
        if (f.recv) continue;
        if (!found.some((other) => this.replaces(other.f, f)))
          found.push({ f, at });
      }
      for (const base of this.bases(at.d)) visit(this.viewOf(base, at));
    };
    visit(t);
    if (!found.length && t.d.name !== "Object") {
      const root = this.builtin("java.lang.Object");
      if (root.k === "c") visit(root);
    }
    return found;
  }
  private replaces(own: Fun, other: Fun): boolean {
    if (own.ps.length !== other.ps.length) return false;
    const free = new Set(
      [...other.tps, ...(other.owner?.tps ?? [])].map(({ n }) => n),
    );
    return own.ps.every((p, i) => {
      const [mine, theirs] = [shape(p.t), shape(other.ps[i]!.t)];
      return mine === theirs || free.has(theirs) || mine === "?";
    });
  }

  private samOf(decl: Decl): Fun | null {
    if (decl.sam !== undefined) return decl.sam;
    decl.sam = null;
    if (decl.form !== "interface") return null;
    const found: Fun[] = [];
    const seen = new Set<Decl>();
    const visit = (at: Decl) => {
      if (seen.has(at)) return;
      seen.add(at);
      for (const fun of at.funs)
        if (
          isAbstract(fun) &&
          !["equals", "hashCode", "toString"].includes(fun.name) &&
          !found.some(
            (other) => other.name === fun.name && this.replaces(other, fun),
          )
        )
          found.push(fun);
      for (const base of this.bases(at)) visit(base.d);
    };
    visit(decl);
    decl.sam = found.length === 1 ? found[0]! : null;
    return decl.sam;
  }
  /** A type as the function it can be called as. */
  private asFunction(t: Type): Fnt | null {
    const found = this.solid(t);
    if (found.k === "f") return found;
    if (found.k !== "c") return null;
    const sam = this.samOf(found.d);
    if (!sam) return null;
    const at = this.asSuper(found, sam.owner!);
    if (!at) return null;
    const map = this.mapOf(at);
    return {
      k: "f",
      recv: null,
      ps: this.takes(sam).map((one) => subst(one, map)),
      r: subst(this.gives(sam), map),
    };
  }

  /* types of members */

  private mapOf(at: Cls | null): Map<Var, Type> {
    if (!at) return new Map();
    const own = this.selfType(at.d).a as Var[];
    return new Map(own.map((one, i) => [one, at.a[i] ?? UNKNOWN]));
  }
  private funScope(fun: Fun): Scope {
    const up = fun.scope ?? (fun.owner ? this.scopeOf(fun.owner) : null);
    const { unit } = this;
    this.unit = fun.unit;
    const tv = this.typeVars(fun.tps, up);
    this.unit = unit;
    const scope: Scope = { up, tv };
    if (fun.recv) scope.recv = this.receiver(fun, scope);
    return scope;
  }
  private receiver(member: Fun | Field, scope: Scope): Type {
    if (member.k === "fun" && member.on) return member.on;
    const on = this.aside(member.unit, () => this.type(member.recv!, scope));
    if (member.k === "fun") member.on = on;
    return on;
  }
  private takes(fun: Fun): Type[] {
    if (!fun.takes) {
      fun.takes = fun.ps.map(() => UNKNOWN);
      const up = fun.scope ?? (fun.owner ? this.scopeOf(fun.owner) : null);
      fun.takes = this.aside(fun.unit, () => {
        const scope: Scope = { up, tv: this.typeVars(fun.tps, up) };
        return fun.ps.map((p) => (p.t ? this.type(p.t, scope) : UNKNOWN));
      });
    }
    return fun.takes;
  }
  private gives(fun: Fun): Type {
    if (fun.gives) return fun.gives;
    if (fun.busy) return UNKNOWN;
    fun.busy = true;
    fun.gives = this.aside(fun.unit, () => {
      if (fun.ctor) return this.selfType(fun.owner!);
      if (fun.ret) return this.type(fun.ret, this.funScope(fun));
      if (fun.from && !fun.ps.length) return this.valueOf(fun.from);
      if (!fun.short || !fun.body) return VOID;
      const { sites } = this;
      this.sites = [];
      const found = settle(this.ev(fun.body, this.bodyScope(fun, null)));
      this.sites = sites;
      return found;
    });
    fun.busy = false;
    return fun.gives;
  }
  private bodyScope(fun: Fun, want: Type | null): Scope {
    const scope = this.funScope(fun);
    const types = this.takes(fun);
    scope.vars = new Map(
      fun.ps.map((p, i) => [
        p.n,
        p.many ? { k: "a", of: types[i]! } : types[i]!,
      ]),
    );
    scope.ret = { want, got: [], lambda: false };
    return scope;
  }
  private valueOf(field: Field): Type {
    if (field.gives) return field.gives;
    if (field.busy) return UNKNOWN;
    field.busy = true;
    field.gives = this.aside(field.unit, () => {
      const up = field.owner ? this.scopeOf(field.owner) : null;
      const scope: Scope = { up, tv: this.typeVars(field.tps, up) };
      if (field.recv) scope.recv = this.receiver(field, scope);
      if (field.t) return this.type(field.t, scope);
      const from = field.init ?? field.get;
      if (!from) return UNKNOWN;
      if (from === field.get && from.k === "block")
        scope.ret = { want: null, got: [], lambda: false };
      const value = this.ev(from, scope);
      if (scope.ret) return settle(scope.ret.got[0] ?? UNKNOWN);
      return settle(field.by ? this.delegated(value) : value);
    });
    field.busy = false;
    return field.gives;
  }
  /** `by`: the value inside a Lazy or a State, or what its getValue gives. */
  private delegated(t: Type): Type {
    const found = this.solid(t);
    if (found.k !== "c") return UNKNOWN;
    const held = this.findField(found, "value");
    if (held) return subst(this.valueOf(held.f), this.mapOf(held.at));
    const [got] = this.findFuns(found, "getValue");
    if (got) return subst(this.gives(got.f), this.mapOf(got.at));
    return UNKNOWN;
  }

  /* how types relate */

  /** null: nothing says it is, nothing says it is not. */
  private isSub(given: Type, to: Type): boolean | null {
    const [a, b] = [prune(given), prune(to)];
    if (a === b) return true;
    if (
      a === UNKNOWN ||
      b === UNKNOWN ||
      a === NULL ||
      a === OUTSIDE ||
      b === OUTSIDE
    )
      return null;
    if (b.k === "c" && b.d.name === "Object" && b.d.unit.known)
      return a.k !== "x" || a.n !== "void";
    if (b.k === "v") {
      const bound = b.up?.();
      if (!bound) return null;
      return this.isSub(a, bound) === false ? false : null;
    }
    if (a.k === "v") return a.fixed ? this.isSub(this.solid(a), b) : null;
    if (a.k === "a")
      return b.k === "a" ? this.isSub(a.of, b.of) : b.k === "x" ? null : false;
    if (b.k === "a") return a.k === "x" ? null : false;
    if (a.k === "f" || b.k === "f") {
      if (a.k === "x" || b.k === "x") return null;
      const [left, right] = [this.asFunction(a), this.asFunction(b)];
      if (!left || !right)
        return a.k === "f" &&
          b.k === "c" &&
          this.isOpaque(b.d) &&
          b.d.form === "interface"
          ? null
          : false;
      const count = (one: Fnt) => one.ps.length + (one.recv ? 1 : 0);
      return count(left) === count(right);
    }
    if (a.k === "c" && b.k === "c") {
      if (this.asSuper(a, b.d)) return true;
      const [from, into] = [WIDTH.indexOf(a.d.name), WIDTH.indexOf(b.d.name)];
      if (from >= 0 && into >= 0) return a.d.unit.known && from < into;
      return this.isOpaque(a.d) && b.d.unit.known ? null : false;
    }
    if (a.k === "x" && b.k === "x") return a.n === b.n ? true : null;
    // A class of the repository is not the base of one written outside it.
    if (a.k === "x") return b.k === "c" && !b.d.unit.known ? false : null;
    return a.k === "c" && this.isOpaque(a.d) ? null : false;
  }

  private join(left: Type, right: Type): Type {
    const [a, b] = [prune(left), prune(right)];
    if (a === NOTHING || a === NULL) return b;
    if (b === NOTHING || b === NULL || a === b) return a;
    if (this.isSub(b, a) && !(a.k === "c" && a.d.name === "Object")) return a;
    if (this.isSub(a, b) && !(b.k === "c" && b.d.name === "Object")) return b;
    if (a.k !== "c" || b.k !== "c") return UNKNOWN;
    const line: Cls[] = [a];
    for (let i = 0; i < line.length && i < 40; i += 1) {
      const one = line[i]!;
      const shared = one.d.name === "Object" ? null : this.asSuper(b, one.d);
      if (shared && i) return shared;
      line.push(...this.bases(one.d).map((base) => this.viewOf(base, one)));
    }
    return UNKNOWN;
  }

  /** Makes the open parts of `to` what `given` shows them to be. */
  private unify(to: Type, given: Type, depth = 0): void {
    if (depth > 8) return;
    if (to.k === "v" && !to.fixed && to.to) {
      // Several values for one parameter: it is what they have in common.
      let last = to;
      while (last.to?.k === "v" && !last.to.fixed) last = last.to;
      const [held, more] = [prune(last), prune(given)];
      if (held.k === "c" && more.k === "c" && !this.isSub(more, held)) {
        last.to = this.join(held, more);
        return;
      }
    }
    const [a, b] = [prune(to), prune(given)];
    if (a === b || b === UNKNOWN || b === NULL || b === NOTHING) return;
    if (a.k === "v" && !a.fixed) {
      if (!occurs(a, b)) a.to = b;
      return;
    }
    if (b.k === "v" && !b.fixed) {
      if (a !== UNKNOWN && !occurs(b, a)) b.to = a;
      return;
    }
    if (a.k === "a" && b.k === "a") return this.unify(a.of, b.of, depth + 1);
    if (a.k === "f" || b.k === "f") {
      const [left, right] = [this.asFunction(a), this.asFunction(b)];
      if (!left || !right) return;
      const parts = (one: Fnt) => (one.recv ? [one.recv, ...one.ps] : one.ps);
      const theirs = parts(right);
      parts(left).forEach(
        (one, i) => theirs[i] && this.unify(one, theirs[i], depth + 1),
      );
      this.unify(left.r, right.r, depth + 1);
      return;
    }
    if (a.k === "c" && b.k === "c") {
      const view = this.asSuper(b, a.d);
      if (view)
        a.a.forEach(
          (one, i) => view.a[i] && this.unify(one, view.a[i], depth + 1),
        );
      else {
        const up = this.asSuper(a, b.d);
        up?.a.forEach((one, i) => b.a[i] && this.unify(one, b.a[i], depth + 1));
      }
    } else if (a.k === "x" && b.k === "x" && a.n === b.n)
      a.a.forEach((one, i) => b.a[i] && this.unify(one, b.a[i], depth + 1));
  }

  /* calls */

  /** For each argument, the parameter it goes to; null when it does not fit. */
  private place(fun: Fun, args: readonly Arg[]): number[] | null {
    const { ps } = fun;
    const filled = new Set<number>();
    const found: number[] = [];
    let next = 0;
    for (const { n } of args) {
      let at: number;
      if (n === "{}") at = ps.length - 1;
      else if (n) at = ps.findIndex((p) => p.n === n);
      else at = next;
      if (at < 0 || at >= ps.length) return null;
      if (filled.has(at) && !ps[at]!.many) return null;
      filled.add(at);
      if (!n) next = ps[at]!.many ? at : at + 1;
      else if (n !== "{}") next = Math.max(next, at + 1);
      found.push(at);
    }
    for (let i = 0; i < ps.length; i += 1)
      if (!filled.has(i) && !ps[i]!.many && !ps[i]!.def) return null;
    return found;
  }

  private choose(
    given: readonly Candidate[],
    args: readonly Arg[],
    known: Map<Node, Type>,
    sc: Scope,
  ): Candidate | null {
    let fits = given.filter(({ f }) => this.place(f, args));
    if (fits.length < 2) return fits[0] ?? null;
    for (const { e } of args)
      if (!waits(e) && !known.has(e)) known.set(e, this.ev(e, sc));
    const guess = (e: Node): Type => {
      const type = known.get(e);
      if (type) return type;
      if (e.k !== "lambda") return UNKNOWN;
      return { k: "f", recv: null, ps: e.ps.map(() => UNKNOWN), r: UNKNOWN };
    };
    const scored = fits.flatMap((one) => {
      const places = this.place(one.f, args)!;
      const types = this.takes(one.f);
      let score = 0;
      for (const [i, { e }] of args.entries()) {
        const [a, b] = [guess(e), types[places[i]!]!];
        const { many } = one.f.ps[places[i]!]!;
        let sub = this.isSub(a, b);
        if (e.k === "lambda" && e.it && b.k === "f")
          sub = b.ps.length < 2 ? true : false;
        // An array may be handed over whole to `T...`.
        if (sub === false && many && prune(a).k === "a")
          sub = this.isSub((prune(a) as Arr).of, b);
        if (sub === false) return [];
        const [left, right] = [prune(a), prune(b)];
        const same = left.k === "c" && right.k === "c" && left.d === right.d;
        const top = right.k === "c" && right.d.name === "Object";
        score += same ? 4 : sub && !top ? 3 : top ? 1 : 2;
        if (many) score -= 1.5;
      }
      if (one.f.ps.length > args.length) score -= 0.5;
      return [{ one, score }];
    });
    const best = Math.max(...scored.map(({ score }) => score));
    fits = scored.filter(({ score }) => score === best).map(({ one }) => one);
    if (fits.length < 2) return fits[0] ?? null;
    // Of two that fit, the one that asks for more.
    const narrow = fits.filter(({ f }) =>
      fits.every(
        (other) =>
          other.f === f ||
          (other.f.ps.length === f.ps.length &&
            this.takes(f).every(
              (one, i) => this.isSub(one, this.takes(other.f)[i]!) === true,
            )),
      ),
    );
    if (narrow.length === 1) return narrow[0]!;
    const [first] = fits as [Candidate];
    const alike = fits.every(
      ({ f }) =>
        f.ps.length === first.f.ps.length &&
        f.ps.every((p, i) => shape(p.t) === shape(first.f.ps[i]!.t)),
    );
    if (!alike) return null;
    const near = nearest(
      fits.map(({ f }) => f),
      this.unit,
    );
    return fits.find(({ f }) => f === near) ?? null;
  }

  private evArgs(
    args: readonly Arg[],
    sc: Scope,
    known?: Map<Node, Type>,
  ): Type[] {
    return args.map(({ e }) => known?.get(e) ?? this.ev(e, sc));
  }

  /** Chooses among the candidates, notes the call and gives its type. */
  private call(
    given: readonly Candidate[],
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
    line: number,
    kind: EdgeKind | null = "calls",
  ): Type {
    const known = new Map<Node, Type>();
    const chosen = this.choose(given, args, known, sc);
    if (!chosen) {
      this.evArgs(args, sc, known);
      if (kind && given.some(({ f }) => !f.unit.known)) this.count(true);
      else if (kind) this.count(false);
      return UNKNOWN;
    }
    const { f, at, on } = chosen;
    if (kind) {
      this.count(false);
      this.tieFun(f, kind, line);
    }
    const map = this.mapOf(at);
    const fresh = (tps: readonly TypeParam[]) =>
      tps.map((one) => {
        const open: Var = { k: "v", n: one.n, fixed: false };
        const bound = one.owned?.up;
        if (one.owned) map.set(one.owned, open);
        if (bound) open.up = () => subst(bound(), map);
        return open;
      });
    const types = this.takes(f);
    const open =
      f.ctor && at && !at.a.length ? fresh(f.owner!.tps) : fresh(f.tps);
    ta?.forEach((ref, i) => {
      const type = this.type(ref, sc);
      if (open[i]) this.unify(open[i], type);
    });
    if (on && f.recv)
      this.unify(subst(this.receiver(f, this.funScope(f)), map), on);
    const gives = f.ctor
      ? { k: "c" as const, d: f.owner!, a: at?.a.length ? at.a : open }
      : subst(this.gives(f), map);
    if (want && open.length && gives.k !== "v") this.unify(gives, want);
    const places = this.place(f, args)!;
    const later: number[] = [];
    args.forEach(({ e }, i) => {
      if (waits(e) && !known.has(e)) later.push(i);
      else {
        const to = subst(types[places[i]!]!, map);
        const type = known.get(e) ?? this.ev(e, sc, to);
        this.unify(
          prune(type).k === "a" && f.ps[places[i]!]!.many && prune(to).k !== "a"
            ? { k: "a", of: to }
            : to,
          type,
        );
      }
    });
    for (const i of later) {
      const to = subst(types[places[i]!]!, map);
      this.unify(to, this.ev(args[i]!.e, sc, to));
    }
    if (
      want &&
      open.length &&
      gives.k === "v" &&
      !prune(gives).k.startsWith("c")
    )
      this.unify(gives, want);
    return prune(gives);
  }

  private count(open: boolean): void {
    if (this.quiet) return;
    const language = this.unit.kotlin ? "Kotlin" : "Java";
    const known = this.calls.get(language) ?? { all: 0, open: 0 };
    known.all += 1;
    if (open) known.open += 1;
    this.calls.set(language, known);
  }

  /** A call to code outside: only what it was given can come back from it. */
  private abroad(
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    on: Type = OUTSIDE,
  ): Type {
    this.count(false);
    const types = [
      ...(ta ?? []).map((ref) => this.type(ref, sc)),
      ...this.evArgs(args, sc),
      on,
    ];
    return types.some((one) => this.carries(one)) ? UNKNOWN : OUTSIDE;
  }
  private carries(t: Type, depth = 0): boolean {
    const found = prune(t);
    if (found === UNKNOWN || depth > 4) return true;
    if (found.k === "c")
      return (
        !found.d.unit.known ||
        found.a.some((one) => this.carries(one, depth + 1))
      );
    if (found.k === "x")
      return found.a.some((one) => this.carries(one, depth + 1));
    if (found.k === "a") return this.carries(found.of, depth + 1);
    if (found.k === "f") return this.carries(found.r, depth + 1);
    return found.k === "v" && !found.fixed;
  }

  /** A call whose target could not be found out: a gap if it may be ours. */
  private lost(
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    name?: string,
  ): Type {
    this.count(!name || this.ours.has(name));
    for (const ref of ta ?? []) this.type(ref, sc);
    this.evArgs(args, sc);
    return UNKNOWN;
  }

  private construct(
    decl: Decl,
    a: Type[],
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
  ): Type {
    if (decl.form === "alias") {
      const target = this.aliased(decl, a);
      if (target.k === "c")
        return this.construct(target.d, target.a, args, ta, sc, want);
      return this.abroad(args, ta, sc);
    }
    const at: Cls = { k: "c", d: decl, a };
    const given: Candidate[] = decl.funs
      .filter(({ ctor }) => ctor)
      .map((f) => ({ f, at }));
    if (
      decl.ps &&
      (decl.unit.kotlin ||
        !given.some(({ f }) => f.ps.length === decl.ps!.length))
    ) {
      const f: Fun = {
        name: "constructor",
        l: decl.l,
        end: decl.l,
        mods: decl.mods,
        notes: [],
        owner: decl,
        unit: decl.unit,
        k: "fun",
        tps: [],
        ps: decl.ps,
        ret: null,
        recv: null,
        body: null,
        ctor: true,
      };
      given.push({ f, at });
    }
    this.count(false);
    if (given.length) {
      const made = this.call(
        given,
        args,
        a.length ? undefined : ta,
        sc,
        want,
        0,
        null,
      );
      if (made !== UNKNOWN) return made;
    } else {
      const sam = decl.form === "interface" && args.length === 1;
      for (const { e } of args) this.ev(e, sc, sam ? at : null);
    }
    const types = a.length ? a : (ta ?? []).map((ref) => this.type(ref, sc));
    if (types.length || !decl.tps.length) return { ...at, a: types };
    const made: Cls = {
      ...at,
      a: decl.tps.map(({ n }): Var => ({ k: "v", n, fixed: false })),
    };
    if (want) this.unify(made, want);
    return made;
  }

  /** The functions of a name that a Kotlin file sees, from near to far. */
  private seen(name: string): Fun[][] {
    const { unit } = this;
    let cache = this.visible.get(unit);
    if (!cache) this.visible.set(unit, (cache = new Map()));
    const known = cache.get(name);
    if (known) return known;
    const from = (pkg: string, own = name) =>
      (this.packages.get(pkg)?.funs.get(own) ?? []).filter(
        (fun) => fun.unit === unit || !fun.mods.has("private"),
      );
    const imported: Fun[] = [];
    const starred: Fun[] = [];
    for (const one of unit.imports) {
      const last = one.n.at(-1)!;
      if (one.star) {
        const found = from(one.n.join("."));
        for (const fun of found) this.byStar(one, fun.unit);
        starred.push(...found);
      } else if ((one.alias ?? last) === name) {
        const pkg = one.n.slice(0, -1);
        imported.push(...from(pkg.join("."), last));
        const owner = this.named(pkg, unit);
        const holder = owner?.form === "object" ? owner : owner?.companion;
        if (holder) imported.push(...(this.funsOf(holder).get(last) ?? []));
      }
    }
    const found = [
      imported,
      from(unit.pkg),
      starred,
      KOTLIN_DEFAULTS.flatMap((pkg) => from(pkg)),
    ].filter((level) => level.length);
    cache.set(name, found);
    return found;
  }

  /** The extensions of a name that this value may take, nearest first. */
  private extensions(name: string, on: Type, sc: Scope): Candidate[] {
    if (!this.unit.kotlin || unknown(on)) return [];
    const levels: Fun[][] = [];
    for (let at: Scope | null = sc; at; at = at.up) {
      const local = at.funs?.get(name);
      if (local) levels.push(local);
      if (at.decl) {
        const own = [
          ...(this.funsOf(at.decl).get(name) ?? []),
          ...(at.decl.companion
            ? (this.funsOf(at.decl.companion).get(name) ?? [])
            : []),
        ];
        if (own.length) levels.push(own);
      }
    }
    levels.push(...this.seen(name));
    for (const level of levels) {
      const fits = level.flatMap((f) => {
        if (!f.recv) return [];
        const type = this.receiver(f, this.funScope(f));
        const sub = this.isSub(on, type);
        return sub === false
          ? []
          : [{ f, sub, type, one: { f, at: null, on } }];
      });
      const sure = fits.filter(({ sub }) => sub);
      const best = sure.length ? sure : fits;
      if (!best.length) continue;
      // An extension of List is preferred to one of Iterable or of any type.
      const near = best.filter(({ type }) =>
        best.every(
          (other) =>
            other.type === type ||
            this.isSub(other.type, type) !== true ||
            this.isSub(type, other.type) === true,
        ),
      );
      return (near.length ? near : best).map(({ one }) => one);
    }
    return [];
  }

  private fits(given: readonly Candidate[], args: readonly Arg[]): boolean {
    return given.some(({ f }) => this.place(f, args));
  }

  /** Calls a value: a function type, or an object with `invoke`. */
  private invoke(
    value: Type,
    args: readonly Arg[],
    sc: Scope,
    want: Type | null,
    line: number,
  ): Type {
    const t = this.solid(value);
    if (t.k === "f") {
      this.count(false);
      const ps = t.recv && args.length > t.ps.length ? [t.recv, ...t.ps] : t.ps;
      args.forEach(({ e }, i) => {
        const to = ps[i];
        const type = this.ev(e, sc, to ?? null);
        if (to) this.unify(to, type);
      });
      return t.r;
    }
    if (t.k === "x" && t !== UNKNOWN)
      return this.abroad(args, undefined, sc, t);
    if (t.k !== "c") return this.lost(args, undefined, sc);
    return this.callOn(t, "invoke", args, undefined, sc, want, line);
  }

  private callOn(
    value: Type,
    name: string,
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
    line: number,
  ): Type {
    const t = this.solid(value);
    if (t === UNKNOWN) return this.lost(args, ta, sc, name);
    if (t.k === "c") {
      const own = this.findFuns(t, name);
      if (own.length && (!this.unit.kotlin || this.fits(own, args)))
        return this.call(own, args, ta, sc, want, line);
      if (this.unit.kotlin) {
        const held = this.findField(t, name);
        if (held && name !== "invoke") {
          this.tieField(held.f, line);
          return this.invoke(
            subst(this.valueOf(held.f), this.mapOf(held.at)),
            args,
            sc,
            want,
            line,
          );
        }
      }
      const data = this.generated(t, name, args, sc, line);
      if (data) return data;
    }
    if (t.k === "f" && (name === "invoke" || !this.unit.kotlin))
      return this.invoke(t, args, sc, want, line);
    const added = this.extensions(name, value, sc);
    if (this.fits(added, args))
      return this.call(added, args, ta, sc, want, line);
    if (t.k === "a" && name === "clone") return this.abroad(args, ta, sc) && t;
    if (t.k === "c" && !this.isOpaque(t.d) && !t.d.unit.known)
      return this.lost(args, ta, sc, name);
    return this.abroad(args, ta, sc, t);
  }

  /** Members that the compiler writes: of data classes, enums and accessors. */
  private generated(
    t: Cls,
    name: string,
    args: readonly Arg[],
    sc: Scope,
    line: number,
  ): Type | null {
    const done = (type: Type, field?: Field) => {
      this.count(false);
      this.evArgs(args, sc);
      if (field) this.tieField(field, line);
      return type;
    };
    if (!t.d.unit.kotlin) return null;
    if (t.d.mods.has("data") && t.d.ps) {
      if (name === "copy") {
        this.touch(t.d, line);
        const fields = this.fieldsOf(t.d);
        const map = this.mapOf(t);
        this.count(false);
        for (const { n, e } of args) {
          const field = n ? fields.get(n) : undefined;
          this.ev(e, sc, field ? subst(this.valueOf(field), map) : null);
        }
        return t;
      }
      const part = /^component(\d+)$/u.exec(name);
      if (part) return done(this.component(t, Number(part[1]) - 1, line));
    }
    // Java reads and writes a Kotlin property through its accessors.
    const access = /^(get|is|set)([A-Z].*)$/u.exec(name);
    if (access && !this.unit.kotlin) {
      const plainName =
        access[2]!.charAt(0).toLowerCase() + access[2]!.slice(1);
      const held = this.findField(t, access[1] === "is" ? name : plainName);
      if (held)
        return done(
          access[1] === "set"
            ? VOID
            : subst(this.valueOf(held.f), this.mapOf(held.at)),
          held.f,
        );
    }
    return null;
  }

  private callStatic(
    decl: Decl,
    name: string,
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
    line: number,
  ): Type {
    const self = this.selfType(decl);
    if (decl.form === "alias") {
      const target = this.aliased(decl, []);
      return target.k === "c"
        ? this.callStatic(target.d, name, args, ta, sc, want, line)
        : this.abroad(args, ta, sc, target);
    }
    if (
      decl.form === "enum" &&
      ["values", "valueOf"].includes(name) &&
      !this.funsOf(decl).has(name)
    ) {
      this.count(false);
      this.evArgs(args, sc);
      return name === "values" ? { k: "a", of: self } : self;
    }
    if (decl.unit.kotlin && decl.form !== "object") {
      const inner = this.nested(decl, name);
      if (inner && !decl.companion?.funs.some((fun) => fun.name === name)) {
        this.edge(inner.id, "calls", line);
        return this.construct(inner, [], args, ta, sc, want);
      }
      const { companion } = decl;
      if (companion)
        return this.callOn(
          this.selfType(companion),
          name,
          args,
          ta,
          sc,
          want,
          line,
        );
      const added = this.extensions(name, self, sc);
      return added.length
        ? this.lost(args, ta, sc, name)
        : this.abroad(args, ta, sc);
    }
    const inner = this.unit.kotlin ? this.nested(decl, name) : null;
    if (inner) {
      this.edge(inner.id, "calls", line);
      return this.construct(inner, [], args, ta, sc, want);
    }
    const own = this.findFuns({ ...self, a: self.a.map(() => UNKNOWN) }, name);
    if (own.length) return this.call(own, args, ta, sc, want, line);
    return this.isOpaque(decl)
      ? this.abroad(args, ta, sc)
      : this.lost(args, ta, sc, name);
  }

  /** A call without a dot. */
  private callName(
    name: string,
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
    line: number,
  ): Type {
    const { kotlin } = this.unit;
    let opaque = false;
    for (let at: Scope | null = sc; at; at = at.up) {
      if (kotlin) {
        const value = at.vars?.get(name);
        if (value)
          return this.invoke(
            at.narrow?.get(name) ?? value,
            args,
            sc,
            want,
            line,
          );
        const local = (at.funs?.get(name) ?? [])
          .filter(({ recv }) => !recv)
          .map((f) => ({ f, at: null }));
        if (local.length) return this.call(local, args, ta, sc, want, line);
        if (at.recv) {
          const on = this.solid(at.recv);
          if (on.k === "c") {
            const own = this.findFuns(on, name);
            if (this.fits(own, args))
              return this.call(own, args, ta, sc, want, line);
            const held = this.findField(on, name);
            if (held) {
              this.tieField(held.f, line);
              return this.invoke(
                subst(this.valueOf(held.f), this.mapOf(held.at)),
                args,
                sc,
                want,
                line,
              );
            }
            if (on.d.mods.has("data") && name === "copy")
              return this.callOn(on, name, args, ta, sc, want, line);
          }
          if (
            this.fits(this.extensions(name, at.recv, sc), args) &&
            !this.nearerThanReceiver(name, args)
          )
            return this.call(
              this.extensions(name, at.recv, sc),
              args,
              ta,
              sc,
              want,
              line,
            );
        }
      }
      if (!at.self) continue;
      const { d } = at.self;
      const own = this.findFuns(at.self, name);
      if (own.length && (!kotlin || this.fits(own, args)))
        return this.call(own, args, ta, sc, want, line);
      if (kotlin) {
        const held = this.findField(at.self, name);
        if (held) {
          this.tieField(held.f, line);
          return this.invoke(
            subst(this.valueOf(held.f), this.mapOf(held.at)),
            args,
            sc,
            want,
            line,
          );
        }
        if (d.companion) {
          const shared = this.findFuns(this.selfType(d.companion), name);
          if (this.fits(shared, args))
            return this.call(shared, args, ta, sc, want, line);
        }
        if (d.mods.has("data") && name === "copy")
          return this.callOn(at.self, name, args, ta, sc, want, line);
        const added = this.extensions(name, at.self, sc);
        if (this.fits(added, args) && !this.nearerThanReceiver(name, args))
          return this.call(added, args, ta, sc, want, line);
      }
      if (this.isOpaque(d)) opaque = true;
    }
    if (!kotlin)
      return this.callImported(name, args, ta, sc, want, line, opaque);
    const levels = this.seen(name).map((level) =>
      level.filter(({ recv }) => !recv).map((f) => ({ f, at: null })),
    );
    for (const level of levels)
      if (this.fits(level, args))
        return this.call(level, args, ta, sc, want, line);
    const type = this.lookupType(name, sc);
    if (type?.k === "decl") {
      this.edge(type.id, "calls", line);
      return this.construct(type, [], args, ta, sc, want);
    }
    if (type?.k === "x") {
      const made = this.abroad(args, ta, sc);
      return made === UNKNOWN
        ? { ...type, a: (ta ?? []).map((ref) => this.type(ref, sc)) }
        : type;
    }
    const field = this.outerField(name);
    if (field) {
      this.tieField(field, line);
      return this.invoke(this.valueOf(field), args, sc, want, line);
    }
    const outside = this.unit.imports.some(
      (one) => one.star || (one.alias ?? one.n.at(-1)) === name,
    );
    if (levels.some((level) => level.length))
      return this.lost(args, ta, sc, name);
    return outside || opaque
      ? this.abroad(args, ta, sc)
      : this.lost(args, ta, sc, name);
  }
  /** Kotlin: a function that takes no receiver and was named in an import. */
  private nearerThanReceiver(name: string, args: readonly Arg[]): boolean {
    return this.seen(name)
      .slice(0, 1)
      .some(
        (level) =>
          this.fits(
            level.filter(({ recv }) => !recv).map((f) => ({ f, at: null })),
            args,
          ) && !level.some(({ recv }) => recv),
      );
  }

  private callImported(
    name: string,
    args: readonly Arg[],
    ta: readonly TypeRef[] | undefined,
    sc: Scope,
    want: Type | null,
    line: number,
    opaque: boolean,
  ): Type {
    const own = this.unit.funs
      .filter((fun) => fun.name === name)
      .map((f) => ({ f, at: null }));
    if (own.length) return this.call(own, args, ta, sc, want, line);
    let outside = opaque;
    for (const exact of [true, false])
      for (const one of this.unit.imports) {
        if (
          !one.fixed ||
          one.star === exact ||
          (exact && one.n.at(-1) !== name)
        )
          continue;
        const from = exact ? one.n.slice(0, -1) : one.n;
        const decl = this.named(from, this.unit);
        if (!decl) {
          const holder = this.holders.get(from.join("."));
          const found = holder?.funs.filter((fun) => fun.name === name) ?? [];
          if (found.length)
            return this.call(
              found.map((f) => ({ f, at: null })),
              args,
              ta,
              sc,
              want,
              line,
            );
          outside = true;
          continue;
        }
        const found = this.findFuns({ ...this.selfType(decl), a: [] }, name);
        if (found.length) return this.call(found, args, ta, sc, want, line);
        if (decl.unit.known) outside = true;
      }
    return outside ? this.abroad(args, ta, sc) : this.lost(args, ta, sc, name);
  }

  /* values */

  private outerField(name: string): Field | null {
    const { unit } = this;
    const own = unit.fields.find((field) => field.name === name && !field.recv);
    if (own) return own;
    const from = (pkg: string, last = name) =>
      nearest(
        (this.packages.get(pkg)?.fields.get(last) ?? []).filter(
          (field) => !field.recv && !field.mods.has("private"),
        ),
        unit,
      );
    const member = (owner: Decl | null, last: string): Field | null => {
      if (!owner) return null;
      const held =
        this.findField(this.selfType(owner), last) ??
        (owner.companion &&
          this.findField(this.selfType(owner.companion), last));
      return held ? held.f : null;
    };
    for (const one of unit.imports) {
      if (one.star || (one.alias ?? one.n.at(-1)) !== name) continue;
      const [pkg, last] = [one.n.slice(0, -1), one.n.at(-1)!];
      const found =
        from(pkg.join("."), last) ?? member(this.named(pkg, unit), last);
      if (found) return found;
    }
    if (unit.kotlin) {
      const near = from(unit.pkg);
      if (near) return near;
    }
    for (const one of unit.imports) {
      if (!one.star || (!unit.kotlin && !one.fixed)) continue;
      const found =
        from(one.n.join(".")) ?? member(this.named(one.n, unit), name);
      if (found) {
        this.byStar(one, found.unit);
        return found;
      }
    }
    return null;
  }

  private narrowed(node: Node, sc: Scope): Type | null {
    if (!this.unit.kotlin) return null;
    const path = pathOf(node);
    if (!path) return null;
    const [root] = path.split(".") as [string];
    for (let at: Scope | null = sc; at; at = at.up) {
      const found = at.narrow?.get(path);
      if (found) return found;
      if (at.vars?.has(root)) return null;
    }
    return null;
  }

  private seeName(node: Node & { k: "name" }, sc: Scope): Seen {
    const { n: name, l: line } = node;
    const shown = this.narrowed(node, sc);
    for (let at: Scope | null = sc; at; at = at.up) {
      const value = at.vars?.get(name);
      if (value) return { t: shown ?? value };
      for (const one of [at.recv, at.self]) {
        if (!one) continue;
        const on = this.solid(one);
        if (on.k !== "c") continue;
        const held =
          this.findField(on, name) ??
          (one === at.self && on.d.companion
            ? this.findField(this.selfType(on.d.companion), name)
            : null);
        if (held) {
          this.tieField(held.f, line);
          return {
            t: shown ?? subst(this.valueOf(held.f), this.mapOf(held.at)),
          };
        }
        if (this.unit.kotlin) {
          const read = this.property(on, name, sc, line);
          if (read) return { t: read };
        }
        if (
          name === "log" &&
          !on.d.unit.kotlin &&
          this.lombok(on.d, "Slf4j", "Log4j2", "CommonsLog", "Log")
        )
          return { t: this.builtin("org.slf4j.Logger") };
      }
    }
    const field = this.outerField(name);
    if (field) {
      this.tieField(field, line);
      return { t: shown ?? this.valueOf(field) };
    }
    const type = this.lookupType(name, sc);
    if (type?.k === "decl") return this.standing(type, line);
    if (type) return { t: type.k === "x" ? type : UNKNOWN };
    if (
      this.unit.imports.some(
        (one) => !one.star && (one.alias ?? one.n.at(-1)) === name,
      )
    )
      return { t: OUTSIDE };
    return { t: UNKNOWN, pkg: [name] };
  }
  /** A type named where a value could be: itself, its object or companion. */
  private standing(decl: Decl, line: number): Seen {
    this.edge(decl.id, "uses", line);
    if (decl.form === "object") return { t: this.selfType(decl), decl };
    if (decl.companion) return { t: this.selfType(decl.companion), decl };
    return { t: UNKNOWN, decl };
  }

  /** Kotlin: a property that is an extension or a Java accessor. */
  private property(
    on: Type,
    name: string,
    sc: Scope,
    line: number,
  ): Type | null {
    const t = this.solid(on);
    if (t.k === "c" && !t.d.unit.kotlin) {
      const title = name.charAt(0).toUpperCase() + name.slice(1);
      for (const read of [`get${title}`, name]) {
        const own = this.findFuns(t, read).find(({ f }) => !f.ps.length);
        if (
          own &&
          (read !== name || /^is[A-Z]/u.test(name) || t.d.form === "record")
        ) {
          this.tieFun(own.f, "uses", line);
          return subst(this.gives(own.f), this.mapOf(own.at));
        }
      }
    }
    const { unit } = this;
    const pick = (fields: readonly Field[]): Type | null => {
      for (const field of fields) {
        if (!field.recv || field.name !== name) continue;
        const up = field.owner ? this.scopeOf(field.owner) : null;
        const tv = this.typeVars(field.tps, up);
        const type = this.receiver(field, { up, tv });
        if (this.isSub(on, type) === false) continue;
        const map = new Map(
          [...tv.values()].map((one): [Var, Type] => [
            one,
            { k: "v", n: one.n, fixed: false },
          ]),
        );
        this.unify(subst(type, map), on);
        this.tieField(field, line);
        return prune(subst(this.valueOf(field), map));
      }
      return null;
    };
    for (let at: Scope | null = sc; at; at = at.up)
      if (at.decl) {
        const found = pick([
          ...at.decl.fields,
          ...(at.decl.companion?.fields ?? []),
        ]);
        if (found) return found;
      }
    const from = (pkg: string) =>
      (this.packages.get(pkg)?.fields.get(name) ?? []).filter(
        (field) => field.unit === unit || !field.mods.has("private"),
      );
    for (const one of unit.imports)
      if (!one.star && one.n.at(-1) === name) {
        const found = pick(from(one.n.slice(0, -1).join(".")));
        if (found) return found;
      }
    for (const pkg of [
      unit.pkg,
      ...unit.imports.filter(({ star }) => star).map(({ n }) => n.join(".")),
      ...KOTLIN_DEFAULTS,
    ]) {
      const found = pick(from(pkg));
      if (found) return found;
    }
    return null;
  }

  /** What stands before a dot, or a value named by a path. */
  private see(node: Node, sc: Scope): Seen {
    if (node.k === "name") return this.seeName(node, sc);
    if (node.k !== "dot") return { t: this.ev(node, sc) };
    const { n: name, l: line } = node;
    const before = this.see(node.o, sc);
    const shown = this.narrowed(node, sc);
    if (before.pkg) {
      const pkg = [...before.pkg, name];
      const decl = this.inPackage(before.pkg.join("."), name, this.unit);
      if (decl) return this.standing(decl, line);
      const [field] =
        this.packages.get(before.pkg.join("."))?.fields.get(name) ?? [];
      if (field && before.pkg.length > 1) {
        this.tieField(field, line);
        return { t: this.valueOf(field) };
      }
      return /^[A-Z]/u.test(name) && /^[a-z]/u.test(before.pkg[0]!)
        ? { t: { k: "x", n: pkg.join("."), a: [] } }
        : { t: UNKNOWN, pkg };
    }
    if (before.decl) {
      const decl =
        before.decl.form === "alias"
          ? ((t) => (t.k === "c" ? t.d : null))(this.aliased(before.decl, []))
          : before.decl;
      if (!decl) return { t: OUTSIDE };
      const held =
        this.findField(this.selfType(decl), name) ??
        (decl.companion && this.findField(this.selfType(decl.companion), name));
      if (held) {
        this.tieField(held.f, line);
        return { t: shown ?? this.valueOf(held.f) };
      }
      const inner = this.nested(decl, name);
      if (inner) return this.standing(inner, line);
      if (name === "Companion" && decl.companion)
        return { t: this.selfType(decl.companion) };
      if (name === "INSTANCE" && decl.form === "object")
        return { t: this.selfType(decl) };
      if (name === "entries" && decl.form === "enum")
        return { t: this.generic("java.util.List", this.selfType(decl)) };
      if (this.unit.kotlin && before.t !== UNKNOWN) {
        const read = this.property(before.t, name, sc, line);
        if (read) return { t: shown ?? read };
      }
      return { t: this.isOpaque(decl) ? OUTSIDE : UNKNOWN };
    }
    return { t: shown ?? this.read(before.t, name, sc, line) };
  }

  /** A property of a value. */
  private read(value: Type, name: string, sc: Scope, line: number): Type {
    const t = this.solid(value);
    if (t === UNKNOWN) return UNKNOWN;
    if (t.k === "a" && ["length", "size"].includes(name))
      return this.builtin("java.lang.Integer");
    if (t.k === "c") {
      const held = this.findField(t, name);
      if (held) {
        this.tieField(held.f, line);
        return subst(this.valueOf(held.f), this.mapOf(held.at));
      }
    }
    if (this.unit.kotlin) {
      const read = this.property(value, name, sc, line);
      if (read) return read;
    }
    if (t.k === "c")
      return this.isOpaque(t.d) && !this.carries(t) ? OUTSIDE : UNKNOWN;
    return t.k === "x" && !this.carries(t) ? OUTSIDE : UNKNOWN;
  }

  private elementOf(value: Type): Type {
    const t = this.solid(value);
    if (t.k === "a") return t.of;
    if (t.k !== "c")
      return t === UNKNOWN || this.carries(t) ? UNKNOWN : OUTSIDE;
    if (t.d.unit.known && t.d.name === "Array") return t.a[0] ?? UNKNOWN;
    for (const name of ["java.lang.Iterable", "kotlin.sequences.Sequence"]) {
      const base = this.builtin(name);
      const view = base.k === "c" ? this.asSuper(t, base.d) : null;
      if (view) return view.a[0] ?? UNKNOWN;
    }
    const map = this.builtin("java.util.Map");
    const view = map.k === "c" ? this.asSuper(t, map.d) : null;
    if (view && map.k === "c") {
      const entry = this.nested(map.d, "Entry");
      if (entry) return { k: "c", d: entry, a: view.a };
    }
    return UNKNOWN;
  }
  private component(value: Type, i: number, line: number): Type {
    const t = this.solid(value);
    if (t.k !== "c") return UNKNOWN;
    if (t.d.name === "Entry" && t.d.unit.known) return t.a[i] ?? UNKNOWN;
    const p = t.d.unit.kotlin && t.d.mods.has("data") ? t.d.ps?.[i] : undefined;
    const field = p && this.fieldsOf(t.d).get(p.n);
    if (field) {
      this.tieField(field, line);
      return subst(this.valueOf(field), this.mapOf(t));
    }
    const [own] = this.findFuns(t, `component${i + 1}`);
    if (own) {
      this.tieFun(own.f, "calls", line);
      return subst(this.gives(own.f), this.mapOf(own.at));
    }
    return this.asSuper(t, (this.builtin("java.util.List") as Cls).d)
      ? this.elementOf(t)
      : UNKNOWN;
  }

  /* what a check shows */

  private shows(node: Node, held: boolean, sc: Scope): Array<[string, Type]> {
    if (!this.unit.kotlin) return [];
    if (node.k === "un" && node.op === "!")
      return this.shows(node.a, !held, sc);
    if (node.k === "is") {
      const path = node.not !== held ? pathOf(node.o) : null;
      return path && node.p.t
        ? [
            [
              path,
              this.aside(this.unit, () =>
                this.checked(node.p.t!, this.ev(node.o, sc), sc),
              ),
            ],
          ]
        : [];
    }
    if (node.k === "bin" && node.op === (held ? "&&" : "||"))
      return [...this.shows(node.a, held, sc), ...this.shows(node.b, held, sc)];
    return [];
  }
  /** `is Foo` may leave out the arguments of the type. */
  private checked(ref: TypeRef, value: Type, sc: Scope): Type {
    const t = this.type(ref, sc);
    const on = this.solid(value);
    if (t.k !== "c" || t.a.length || !t.d.tps.length || on.k !== "c") return t;
    const made: Cls = {
      ...t,
      a: t.d.tps.map(({ n }): Var => ({ k: "v", n, fixed: false })),
    };
    const view = this.asSuper(made, on.d);
    view?.a.forEach((one, i) => on.a[i] && this.unify(one, on.a[i]));
    return settle(made);
  }
  private narrower(shown: Array<[string, Type]>, sc: Scope): Scope {
    return shown.length ? { up: sc, narrow: new Map(shown) } : sc;
  }

  private bind(p: Pattern, value: Type, sc: Scope): void {
    const t = p.t ? this.checked(p.t, value, sc) : value;
    if (p.n) (sc.vars ??= new Map()).set(p.n, t);
    const at = p.subs && prune(t).k === "c" ? (prune(t) as Cls) : null;
    p.subs?.forEach((sub, i) => {
      const part = at?.d.ps?.[i];
      const field = part && this.fieldsOf(at.d).get(part.n);
      this.bind(
        sub,
        field ? subst(this.valueOf(field), this.mapOf(at)) : UNKNOWN,
        sc,
      );
    });
  }

  /* expressions and statements */

  private ev(node: Node, sc: Scope, want: Type | null = null): Type {
    switch (node.k) {
      case "name":
      case "dot": {
        const seen = this.see(node, sc);
        return seen.t;
      }
      case "lit":
        return node.t === "null"
          ? NULL
          : this.builtin(`java.lang.${BOX[node.t] ?? "String"}`);
      case "str":
        for (const part of node.parts) this.ev(part, sc);
        return this.builtin("java.lang.String");
      case "call":
        return this.evCall(node, sc, want);
      case "new":
        return this.evNew(node, sc, want);
      case "lambda":
        return this.evLambda(node, sc, want);
      case "ref":
        return this.evRef(node, sc, want);
      case "bin":
        return this.evBin(node, sc, want);
      case "un": {
        const t = this.ev(node.a, sc);
        if (node.op === "!") return this.builtin("java.lang.Boolean");
        const on = this.solid(t);
        const name = { "-": "unaryMinus", "++": "inc", "--": "dec" }[node.op];
        if (this.unit.kotlin && name && on.k === "c" && !on.d.unit.known) {
          const own = [
            ...this.findFuns(on, name),
            ...this.extensions(name, on, sc),
          ];
          if (own.length)
            return this.call(own, [], undefined, sc, null, node.l);
        }
        return t;
      }
      case "cond": {
        this.ev(node.c, sc);
        const yes = this.narrower(this.shows(node.c, true, sc), { up: sc });
        const a = this.ev(node.a, yes, want);
        const shown = this.shows(node.c, false, sc);
        if (!node.b) {
          if (shown.length && leaves(node.a))
            for (const [path, type] of shown)
              (sc.narrow ??= new Map()).set(path, type);
          return VOID;
        }
        const b = this.ev(node.b, this.narrower(shown, { up: sc }), want);
        if (unknown(a) || unknown(b)) return UNKNOWN;
        return this.join(a, b);
      }
      case "is": {
        const value = this.ev(node.o, sc);
        this.bind(node.p, value, sc);
        return this.builtin("java.lang.Boolean");
      }
      case "cast": {
        const to = this.type(node.t, sc);
        this.ev(node.o, sc, to);
        return to;
      }
      case "index": {
        const on = this.ev(node.o, sc);
        const t = this.solid(on);
        if (t.k === "c" && this.unit.kotlin) {
          const own = [
            ...this.findFuns(t, "get"),
            ...this.extensions("get", t, sc),
          ];
          const args = node.i.map((e) => ({ e }));
          if (own.length)
            return this.call(own, args, undefined, sc, null, node.l);
        }
        for (const i of node.i) this.ev(i, sc);
        return t.k === "a" ? t.of : UNKNOWN;
      }
      case "switch":
        return this.evSwitch(node, sc, want);
      case "array": {
        const own = node.t ? this.type(node.t, sc) : want && prune(want);
        const of = own?.k === "a" ? own.of : null;
        const types = node.items.map((item) =>
          this.ev(item, sc, item.k === "un" && item.op === "size" ? null : of),
        );
        return own?.k === "a" ? own : { k: "a", of: types[0] ?? UNKNOWN };
      }
      case "this":
        return this.selfOf(node.label, sc);
      case "super":
        return UNKNOWN;
      case "classlit": {
        let of: Type;
        if (node.t) of = this.type(node.t, sc);
        else {
          const seen = this.see(node.o!, sc);
          of = seen.decl ? this.aliased(seen.decl, []) : seen.t;
        }
        return this.generic(
          this.unit.kotlin ? "kotlin.reflect.KClass" : "java.lang.Class",
          of,
        );
      }
      case "assign": {
        const a = this.ev(node.a, sc);
        const b = this.ev(node.b, sc, a);
        const path = pathOf(node.a);
        if (path)
          for (let at: Scope | null = sc; at; at = at.up)
            at.narrow?.delete(path);
        const on = this.solid(a);
        if (
          this.unit.kotlin &&
          node.op !== "=" &&
          on.k === "c" &&
          !on.d.unit.known
        ) {
          const name = OPERATORS[node.op[0]!];
          const own = name
            ? [
                ...this.findFuns(on, `${name}Assign`),
                ...this.findFuns(on, name),
              ]
            : [];
          if (own[0]) this.tieFun(own[0].f, "calls", node.l);
        }
        return this.unit.kotlin ? VOID : b;
      }
      case "object":
        return this.evObject(node.d, sc);
      case "fun": {
        const { f } = node;
        f.scope = sc;
        if (!f.id && !this.quiet) this.declareFun(f, null);
        put((sc.funs ??= new Map<string, Fun[]>()), f.name, f);
        if (!this.quiet) this.walkFun(f);
        return VOID;
      }
      case "type": {
        const { d } = node;
        (sc.types ??= new Map()).set(d.name, d);
        d.scope ??= sc;
        if (!this.quiet) {
          this.declareDecl(d, null);
          this.walkDecl(d);
        }
        return VOID;
      }
      case "block": {
        const inside: Scope = node.flat ? sc : { up: sc };
        let last: Type = VOID;
        node.s.forEach((one, i) => {
          last = this.ev(one, inside, i === node.s.length - 1 ? want : null);
        });
        return last;
      }
      case "try": {
        const inside: Scope = { up: sc };
        for (const one of node.res) this.ev(one, inside);
        let found = this.ev(node.body, inside, want);
        for (const { p, body } of node.catches) {
          const t = p.t ? this.type(p.t, sc) : UNKNOWN;
          const vars = new Map([[p.n, p.t?.also ? UNKNOWN : t]]);
          const other = this.ev(body, { up: sc, vars }, want);
          found =
            unknown(found) || unknown(other)
              ? UNKNOWN
              : this.join(found, other);
        }
        if (node.last) this.ev(node.last, sc);
        return found;
      }
      case "jump":
        return this.evJump(node, sc);
      case "var":
        return this.evVar(node, sc);
      case "each": {
        const of = this.elementOf(this.ev(node.of, sc));
        const inside: Scope = { up: sc, vars: new Map() };
        if (node.split) this.split(node.ps, of, inside);
        else {
          const [p] = node.ps as [Param];
          inside.vars!.set(
            p.n,
            p.t && !this.isVar(p.t) ? this.type(p.t, sc) : of,
          );
        }
        this.ev(node.body, inside);
        return VOID;
      }
      case "loop": {
        const inside: Scope = { up: sc };
        for (const part of node.parts) this.ev(part, inside);
        const shown = node.parts[0] ? this.shows(node.parts[0], true, sc) : [];
        this.ev(node.body, this.narrower(shown, inside));
        return VOID;
      }
      case "note":
        this.annotate([node.a], sc);
        return UNKNOWN;
    }
  }

  private isVar(ref: TypeRef): boolean {
    return !this.unit.kotlin && ref.n.length === 1 && ref.n[0] === "var";
  }

  private selfOf(label: string | undefined, sc: Scope): Type {
    for (let at: Scope | null = sc; at; at = at.up) {
      if (at.recv && !label) return at.recv;
      if (at.self && (!label || at.self.d.name === label))
        return (!label && this.narrowed({ k: "this" }, sc)) || at.self;
    }
    return UNKNOWN;
  }

  private evVar(node: Node & { k: "var" }, sc: Scope): Type {
    const vars = (sc.vars ??= new Map<string, Type>());
    if (node.split) {
      const value = node.init ? this.ev(node.init, sc) : UNKNOWN;
      this.split(node.ps, value, sc);
      return VOID;
    }
    const [p] = node.ps as [Param];
    this.annotate(p.notes, sc);
    const declared = p.t && !this.isVar(p.t) ? this.type(p.t, sc) : null;
    // `Foo foo = () -> foo.bar()` names itself before it has a value.
    if (declared) vars.set(p.n, declared);
    const value = node.init
      ? settle(this.ev(node.init, sc, node.by ? null : declared))
      : UNKNOWN;
    if (!declared) vars.set(p.n, node.by ? this.delegated(value) : value);
    return VOID;
  }
  private split(ps: readonly Param[], value: Type, sc: Scope): void {
    const vars = (sc.vars ??= new Map<string, Type>());
    ps.forEach((p, i) => {
      if (p.n !== "_")
        vars.set(p.n, p.t ? this.type(p.t, sc) : this.component(value, i, p.l));
    });
  }

  private evJump(node: Node & { k: "jump" }, sc: Scope): Type {
    if (!node.e) return NOTHING;
    if (node.how === "yield") {
      for (let at: Scope | null = sc; at; at = at.up)
        if (at.gives) {
          at.gives.push(this.ev(node.e, sc));
          return NOTHING;
        }
      this.ev(node.e, sc);
      return NOTHING;
    }
    if (node.how !== "return") {
      this.ev(node.e, sc);
      return NOTHING;
    }
    for (let at: Scope | null = sc; at; at = at.up)
      if (at.ret && (!this.unit.kotlin || node.label || !at.ret.lambda)) {
        const type = this.ev(node.e, sc, at.ret.want);
        at.ret.got.push(type);
        return NOTHING;
      }
    this.ev(node.e, sc);
    return NOTHING;
  }

  private evSwitch(
    node: Node & { k: "switch" },
    sc: Scope,
    want: Type | null,
  ): Type {
    const outer: Scope = { up: sc };
    let subject: Type | null = null;
    let path: string | null = null;
    if (node.s?.k === "var") {
      this.ev(node.s, outer);
      path = node.s.ps[0]!.n;
      subject = outer.vars?.get(path) ?? UNKNOWN;
    } else if (node.s) {
      subject = this.ev(node.s, outer);
      path = pathOf(node.s);
    }
    const on = subject && this.solid(subject);
    const gives: Type[] = [];
    // Statements of one group of a Java switch see the names of the others.
    const shared: Scope = { up: outer, gives };
    let all = shared;
    for (const one of node.cases) {
      const flat = one.body.k === "block" && one.body.flat;
      const inside: Scope = flat ? all : { up: shared };
      if (flat) all = inside;
      for (const label of one.labels) {
        if (label.k === "name" && on?.k === "c" && !this.unit.kotlin) {
          const held = this.findField(on, label.n);
          if (held) {
            this.tieField(held.f, label.l);
            continue;
          }
        }
        this.ev(label, inside);
      }
      for (const pat of one.pats) this.bind(pat, subject ?? UNKNOWN, inside);
      const shown: Array<[string, Type]> = [];
      const [pat] = one.pats;
      if (path && pat?.t && one.pats.length === 1 && !one.labels.length)
        shown.push([
          path,
          this.aside(this.unit, () =>
            this.checked(pat.t!, subject ?? UNKNOWN, inside),
          ),
        ]);
      if (!node.s && one.labels.length === 1)
        shown.push(...this.shows(one.labels[0]!, true, inside));
      const seen = this.narrower(shown, inside);
      if (one.guard) this.ev(one.guard, seen);
      const type = this.ev(one.body, seen, want);
      if (this.unit.kotlin) gives.push(type);
    }
    if (!gives.length || gives.some(unknown)) return UNKNOWN;
    return gives.reduce((left, right) => this.join(left, right));
  }

  private evBin(node: Node & { k: "bin" }, sc: Scope, want: Type | null): Type {
    const { op } = node;
    const yes = this.builtin("java.lang.Boolean");
    if (op === "&&" || op === "||") {
      this.ev(node.a, sc);
      this.ev(node.b, this.narrower(this.shows(node.a, op === "&&", sc), sc));
      return yes;
    }
    const a = this.ev(node.a, sc, op === "?:" ? want : null);
    if (op === "?:") {
      const b = this.ev(node.b, sc, want ?? a);
      return unknown(a) ? UNKNOWN : unknown(b) ? a : this.join(a, b);
    }
    const name = this.unit.kotlin ? OPERATORS[op] : undefined;
    if (name) {
      const [left, right] = op.endsWith("in")
        ? [this.ev(node.b, sc), a]
        : [a, null];
      const on = this.solid(left);
      if (on.k === "c" && !on.d.unit.known) {
        const own = this.findFuns(on, name);
        const found = own.length ? own : this.extensions(name, on, sc);
        if (found.length && !right)
          return this.call(found, [{ e: node.b }], undefined, sc, null, node.l);
        if (found[0]) this.tieFun(found[0].f, "calls", node.l);
      }
      if (right) return yes;
    }
    const b = this.ev(node.b, sc);
    if (/^[<>]=?$|^[!=]==?$|in$/u.test(op)) return yes;
    const [left, right] = [this.solid(a), this.solid(b)];
    if (left.k === "c" && left.d.name === "String" && left.d.unit.known)
      return a;
    if (
      !this.unit.kotlin &&
      op === "+" &&
      right.k === "c" &&
      right.d.name === "String"
    )
      return b;
    if (op === ".." || op === "..<")
      return left.k === "c" && left.d.name === "Integer"
        ? this.builtin("kotlin.ranges.IntRange")
        : UNKNOWN;
    if (
      left.k === "c" &&
      right.k === "c" &&
      left.d.unit.known &&
      right.d.unit.known
    ) {
      const [from, into] = [
        WIDTH.indexOf(left.d.name),
        WIDTH.indexOf(right.d.name),
      ];
      if (from >= 0 && into >= 0) return from < into ? b : a;
      if (["+", "-"].includes(op)) return a;
    }
    return left.k === "x" ? left : UNKNOWN;
  }

  private evCall(
    node: Node & { k: "call" },
    sc: Scope,
    want: Type | null,
  ): Type {
    const { f, a: args, l: line } = node;
    if (f.k === "name") {
      const found = this.callName(f.n, args, f.ta, sc, want, line);
      if (this.unit.kotlin && ["require", "check"].includes(f.n) && args[0])
        for (const [path, type] of this.shows(args[0].e, true, sc))
          (sc.narrow ??= new Map()).set(path, type);
      return found;
    }
    if (f.k === "super" || f.k === "this") {
      // this(...) and super(...), or the values of an enum constant.
      const own = this.selfOf(undefined, sc);
      const on = own.k === "c" ? own.d : null;
      const target =
        f.k === "this" || f.label
          ? on
          : on &&
            (this.bases(on).find(({ d }) => d.form !== "interface")?.d ?? null);
      const at = target && this.selfType(target);
      const given: Candidate[] = (target?.funs ?? [])
        .filter(({ ctor }) => ctor)
        .map((fun) => ({ f: fun, at }));
      if (given.length) {
        this.count(false);
        this.call(given, args, undefined, sc, null, line, null);
      } else this.abroad(args, undefined, sc);
      return VOID;
    }
    if (f.k !== "dot") return this.invoke(this.ev(f, sc), args, sc, want, line);
    if (f.o.k === "super") {
      const label = f.o.label;
      let self: Type = UNKNOWN;
      for (let at: Scope | null = sc; at; at = at.up)
        if (at.self && (!label || at.self.d.name === label)) {
          self = at.self;
          break;
        }
      if (self === UNKNOWN && label) {
        // `Contract.super.method()`: the default of that interface.
        const named = this.lookupType(label, sc);
        if (named?.k === "decl")
          return this.call(
            this.findFuns(this.selfType(named), f.n),
            args,
            f.ta,
            sc,
            want,
            line,
          );
      }
      if (self.k !== "c") return this.lost(args, f.ta, sc, f.n);
      const at = self;
      const found = this.bases(self.d).flatMap((base) =>
        this.findFuns(this.viewOf(base, at), f.n),
      );
      const own = found.filter(
        ({ f: fun }, i) => found.findIndex((other) => other.f === fun) === i,
      );
      if (own.some(({ f: fun }) => !fun.unit.known))
        return this.call(
          own.filter(({ f: fun }) => !fun.unit.known),
          args,
          f.ta,
          sc,
          want,
          line,
        );
      return this.abroad(args, f.ta, sc);
    }
    const before = this.see(f.o, sc);
    if (before.pkg) {
      const pkg = before.pkg.join(".");
      const decl = this.inPackage(pkg, f.n, this.unit);
      if (decl && this.unit.kotlin) {
        this.edge(decl.id, "calls", line);
        return this.construct(decl, [], args, f.ta, sc, want);
      }
      const holder = this.unit.kotlin ? null : this.holderNamed(before.pkg);
      const funs = holder
        ? holder.funs.filter((fun) => fun.name === f.n)
        : before.pkg.length > 1
          ? (this.packages.get(pkg)?.funs.get(f.n) ?? [])
          : [];
      if (funs.length)
        return this.call(
          funs.map((fun) => ({ f: fun, at: null })),
          args,
          f.ta,
          sc,
          want,
          line,
        );
      return this.lost(args, f.ta, sc, f.n);
    }
    if (before.decl && !(before.decl.form === "object" && before.t.k === "c"))
      return this.callStatic(before.decl, f.n, args, f.ta, sc, want, line);
    if (before.t.k === "x" && !this.unit.kotlin && before.t.n.endsWith("Kt")) {
      const holder = this.holderNamed(before.t.n.split("."));
      const funs = holder?.funs.filter((fun) => fun.name === f.n) ?? [];
      if (funs.length)
        return this.call(
          funs.map((fun) => ({ f: fun, at: null })),
          args,
          f.ta,
          sc,
          want,
          line,
        );
    }
    return this.callOn(before.t, f.n, args, f.ta, sc, want, line);
  }
  /** Java names the file of a Kotlin function: `StringsKt.shorten(text)`. */
  private holderNamed(n: readonly string[]): Unit | null {
    const name = n.join(".");
    return (
      this.holders.get(name) ??
      this.holders.get(`${this.unit.pkg}.${name}`) ??
      null
    );
  }

  private evNew(node: Node & { k: "new" }, sc: Scope, want: Type | null): Type {
    if (node.outer) {
      const on = this.solid(this.ev(node.outer, sc));
      const inner = on.k === "c" ? this.nested(on.d, node.t.n[0]!) : null;
      if (inner) {
        this.edge(inner.id, "calls", node.l);
        return this.construct(inner, [], node.a, undefined, sc, want);
      }
    }
    const type = this.type(node.t, sc, "calls");
    let made: Type = type;
    if (type.k === "c") {
      made = this.construct(type.d, type.a, node.a, undefined, sc, want);
      if (node.body) {
        const t = made;
        made = this.evObject(
          node.body,
          sc,
          t.k === "c" ? { ...t, a: t.a.map((one) => settle(one)) } : undefined,
        );
      }
    } else {
      this.abroad(node.a, undefined, sc);
      if (node.body) made = this.evObject(node.body, sc);
    }
    return made;
  }
  /** An object made on the spot, whose members are its own. */
  private evObject(decl: Decl, sc: Scope, base?: Cls): Type {
    decl.scope ??= sc;
    if (base && !decl.bases) decl.bases = [base];
    if (!this.quiet) {
      if (!decl.name)
        for (const fun of decl.funs) if (!fun.id) this.declareFun(fun, null);
      this.walkDecl(decl, Boolean(base));
    }
    return this.selfType(decl);
  }

  private evLambda(
    node: Node & { k: "lambda" },
    sc: Scope,
    want: Type | null,
  ): Type {
    const to = want && this.asFunction(want);
    const vars = new Map<string, Type>();
    const inside: Scope = { up: sc, vars };
    const own: Type[] = [];
    let ps = to?.ps ?? [];
    if (to?.recv) {
      if (node.ps.length > ps.length) ps = [to.recv, ...ps];
      else inside.recv = to.recv;
    }
    node.ps.forEach((p, i) => {
      this.annotate(p.notes, sc);
      const type = p.t ? this.type(p.t, sc) : (ps[i] ?? UNKNOWN);
      if (p.t && ps[i]) this.unify(ps[i], type);
      own.push(type);
      const parts = node.split?.get(i);
      if (parts) this.split(parts, type, inside);
      else vars.set(p.n, type);
    });
    if (node.it && this.unit.kotlin && (!to || ps.length === 1)) {
      vars.set("it", ps[0] ?? UNKNOWN);
      if (ps[0]) own.push(ps[0]);
    }
    const r = to?.r ?? null;
    const ret = { want: r, got: [] as Type[], lambda: true };
    inside.ret = ret;
    const last = this.ev(node.body, inside, r);
    if (node.body.k !== "block" || this.unit.kotlin) ret.got.push(last);
    const given = ret.got.filter((one) => prune(one) !== NOTHING);
    const gives = given.some(unknown)
      ? UNKNOWN
      : given.length
        ? given.reduce((left, right) => this.join(left, right))
        : VOID;
    if (r && gives !== VOID) this.unify(r, gives);
    return want && to ? want : { k: "f", recv: null, ps: own, r: gives };
  }

  private evRef(node: Node & { k: "ref" }, sc: Scope, want: Type | null): Type {
    const to = want && this.asFunction(want);
    const { n: name, l: line } = node;
    const finish = (made: Fnt): Type => {
      if (!to) return made;
      const wanted = to.recv ? [to.recv, ...to.ps] : to.ps;
      wanted.forEach((one, i) => made.ps[i] && this.unify(one, made.ps[i]));
      if (made.r !== VOID) this.unify(to.r, made.r);
      return want;
    };
    const arity = to ? to.ps.length + (to.recv ? 1 : 0) : null;
    const pick = (
      given: Candidate[],
      count: number | null,
      ps: readonly Type[],
    ): Candidate | null => {
      let fits =
        count === null
          ? given
          : given.filter(
              ({ f }) => f.ps.length === count || f.ps.some(({ many }) => many),
            );
      if (fits.length > 1)
        fits = fits.filter(({ f }) =>
          this.takes(f).every(
            (one, i) => !ps[i] || this.isSub(ps[i], one) !== false,
          ),
        );
      return fits.length === 1 ? fits[0]! : null;
    };
    const wanted = to ? (to.recv ? [to.recv, ...to.ps] : to.ps) : [];
    if (!node.o) {
      if (node.t)
        return finish({ k: "f", recv: null, ps: [], r: this.type(node.t, sc) });
      // `::name`: a member, a function of the file or a constructor.
      for (let at: Scope | null = sc; at; at = at.up) {
        const own = [
          ...(at.funs?.get(name) ?? []).map((f) => ({ f, at: null })),
          ...(at.self ? this.findFuns(at.self, name) : []),
        ];
        const found = pick(own, arity, wanted);
        if (found) return finish(this.taken(found, null, line));
        const held = at.self && this.findField(at.self, name);
        if (held) {
          this.tieField(held.f, line);
          return finish({
            k: "f",
            recv: null,
            ps: [],
            r: this.valueOf(held.f),
          });
        }
      }
      for (const level of this.seen(name)) {
        const found = pick(
          level.map((f) => ({ f, at: null })),
          null,
          wanted,
        );
        if (found) return finish(this.taken(found, null, line));
      }
      const type = this.lookupType(name, sc);
      if (type?.k === "decl") {
        this.edge(type.id, "uses", line);
        const self = this.selfType(type);
        const ps =
          type.ps?.map((p) =>
            p.t
              ? this.aside(type.unit, () => this.type(p.t!, this.scopeOf(type)))
              : UNKNOWN,
          ) ?? [];
        return finish({ k: "f", recv: null, ps, r: self });
      }
      return want ?? UNKNOWN;
    }
    if (node.o.k === "super") return want ?? UNKNOWN;
    const seen = this.see(node.o, sc);
    if (name === "new")
      return finish({
        k: "f",
        recv: null,
        ps: [],
        r: seen.decl
          ? {
              ...this.selfType(seen.decl),
              a: seen.decl.tps.map((): Type => ({
                k: "v",
                n: "",
                fixed: false,
              })),
            }
          : seen.t,
      });
    const { decl } = seen;
    if (decl && !(decl.form === "object" && this.unit.kotlin)) {
      const self: Cls = {
        ...this.selfType(decl),
        a: decl.tps.map((): Type => ({ k: "v", n: "", fixed: false })),
      };
      const [first] = wanted;
      if (first && this.isSub(self, first)) this.unify(first, self);
      const given = this.findFuns(self, name);
      const shared = given.filter(({ f }) => isStatic(f));
      const own = given.filter(({ f }) => !isStatic(f));
      const plainOne = pick(shared, arity, wanted);
      const bound = pick(
        own,
        arity === null ? null : arity - 1,
        wanted.slice(1),
      );
      const found =
        plainOne && bound && arity !== null ? null : (plainOne ?? bound);
      if (found) {
        const from =
          first && prune(first).k === "c" && found === bound
            ? this.asSuper(prune(first) as Cls, found.at!.d)
            : null;
        return finish(
          this.taken(
            from ? { ...found, at: from } : found,
            found === bound ? (from ?? self) : null,
            line,
          ),
        );
      }
      const held = given.length ? null : this.findField(self, name);
      if (held) {
        this.tieField(held.f, line);
        return finish({
          k: "f",
          recv: null,
          ps: [self],
          r: subst(this.valueOf(held.f), this.mapOf(held.at)),
        });
      }
      const added = pick(
        this.extensions(name, self, sc),
        arity === null ? null : arity - 1,
        wanted.slice(1),
      );
      if (added) return finish(this.taken(added, self, line));
      this.count(given.length > 0 && given.some(({ f }) => !f.unit.known));
      return want ?? UNKNOWN;
    }
    const on = this.solid(seen.t);
    if (on.k === "c") {
      const found = pick(this.findFuns(on, name), arity, wanted);
      if (found) return finish(this.taken(found, null, line));
      const held = this.findField(on, name);
      if (held) this.tieField(held.f, line);
    }
    return want ?? UNKNOWN;
  }
  private taken({ f, at }: Candidate, first: Type | null, line: number): Fnt {
    this.count(false);
    this.tieFun(f, "uses", line);
    const map = this.mapOf(at);
    for (const one of f.tps)
      if (one.owned) map.set(one.owned, { k: "v", n: one.n, fixed: false });
    const ps = this.takes(f).map((one) => subst(one, map));
    const recv = first ?? (f.recv ? this.receiver(f, this.funScope(f)) : null);
    return {
      k: "f",
      recv: null,
      ps: recv ? [recv, ...ps] : ps,
      r: subst(this.gives(f), map),
    };
  }

  /* declarations */

  private annotate(notes: readonly Note[], sc: Scope): void {
    for (const { t, a } of notes) {
      this.type(t, sc);
      for (const { e } of a) this.ev(e, sc);
    }
  }
  private bounds(tps: readonly TypeParam[], sc: Scope): void {
    for (const { up } of tps) if (up) this.type(up, sc);
  }
  private at(id: string | undefined, work: () => void): void {
    const { from } = this;
    if (id) this.from = id;
    work();
    this.from = from;
  }

  private walkDecl(decl: Decl, placed = false): void {
    const outer = this.outer(decl);
    const scope = this.scopeOf(decl);
    this.at(decl.id, () => {
      this.annotate(decl.notes, outer ?? { up: null });
      this.bounds(decl.tps, scope);
      const header: Scope = scope.tv
        ? { up: outer, tv: scope.tv }
        : { up: outer };
      if (decl.target) this.type(decl.target, header);
      const bases = this.bases(decl);
      if (!placed)
        for (const one of decl.supers) {
          const quiet = this.aside(this.unit, () =>
            prune(this.type(one.t, header)),
          );
          const isContract = quiet.k === "c" && quiet.d.form === "interface";
          const role =
            one.role ??
            (isContract && decl.form !== "interface"
              ? "implements"
              : "extends");
          // An enum constant with a body does not extend its own enum anew.
          if (!(quiet.k === "c" && quiet.d === decl.owner && !decl.name))
            this.type(one.t, header, role);
        }
      this.sites.push(decl);
      const params: Scope = { up: scope, vars: new Map() };
      for (const p of decl.ps ?? []) {
        this.annotate(p.notes, scope);
        const t = p.t ? this.type(p.t, scope) : UNKNOWN;
        params.vars!.set(p.n, p.many ? { k: "a", of: t } : t);
      }
      for (const p of decl.ps ?? [])
        if (p.def) this.ev(p.def, scope, params.vars!.get(p.n)!);
      for (const { a, by, t } of decl.supers) {
        if (a) {
          const base = this.aside(this.unit, () => prune(this.type(t, header)));
          if (base.k === "c")
            this.construct(base.d, base.a, a, undefined, params, null);
          else this.abroad(a, undefined, params);
        }
        if (by) this.ev(by, params);
      }
      const inits = decl.unit.kotlin ? params : scope;
      for (const field of decl.fields) this.walkField(field, inits);
      for (const node of decl.inits) this.ev(node, { up: inits });
      for (const fun of decl.funs) this.walkFun(fun);
      for (const inner of decl.types) this.walkDecl(inner);
      if (decl.companion) this.walkDecl(decl.companion);
      this.fulfil(decl, bases);
      this.sites.pop();
    });
  }

  private walkField(field: Field, up: Scope | null): void {
    this.at(field.id, () => {
      const above = up ?? (field.owner ? this.scopeOf(field.owner) : null);
      const scope: Scope = { up: above, tv: this.typeVars(field.tps, above) };
      this.annotate(field.notes, scope);
      this.bounds(field.tps, scope);
      if (field.recv) scope.recv = this.type(field.recv, scope);
      const t = field.t && this.type(field.t, scope);
      if (field.init) {
        const value = this.ev(field.init, scope, field.by ? null : t);
        if (!t && !field.gives)
          field.gives = settle(field.by ? this.delegated(value) : value);
      }
      const vars = new Map([["field", this.valueOf(field)]]);
      const ret = { want: t, got: [], lambda: false };
      if (field.get) this.ev(field.get, { up: scope, vars, ret }, t);
      if (field.set) this.ev(field.set, { up: scope, vars });
    });
  }

  private walkFun(fun: Fun): void {
    this.at(fun.id, () => {
      const scope = this.funScope(fun);
      this.annotate(fun.notes, scope);
      this.bounds(fun.tps, scope);
      if (fun.recv) this.type(fun.recv, scope);
      for (const p of fun.ps) {
        this.annotate(p.notes, scope);
        if (p.t) this.type(p.t, scope);
      }
      const gives = fun.ret && this.type(fun.ret, scope);
      for (const ref of fun.throws ?? []) this.type(ref, scope);
      const body = this.bodyScope(fun, gives);
      const types = this.takes(fun);
      fun.ps.forEach((p, i) => p.def && this.ev(p.def, body, types[i]!));
      if (fun.extra) this.ev(fun.extra, body);
      if (!fun.body) return;
      const value = this.ev(fun.body, body, fun.short ? gives : null);
      if (fun.short && !fun.ret && !fun.gives) fun.gives = settle(value);
    });
  }

  /** Ties each member to the one it stands in for, in the nearest base. */
  private fulfil(decl: Decl, bases: readonly Cls[]): void {
    const matches = (fun: Fun, at: Cls): Fun | null => {
      const map = this.mapOf(at);
      const mine = this.takes(fun);
      const fits = (this.funsOf(at.d).get(fun.name) ?? []).filter((other) => {
        if (
          other.ps.length !== fun.ps.length ||
          isStatic(other) ||
          other.mods.has("private")
        )
          return false;
        if (Boolean(other.recv) !== Boolean(fun.recv)) return false;
        return this.takes(other).every((one, i) => {
          const [a, b] = [prune(subst(one, map)), prune(mine[i]!)];
          if (a.k === "v" || a === UNKNOWN || b === UNKNOWN) return true;
          if (a.k === "c" && b.k === "c") return a.d === b.d;
          if (a.k === "x" && b.k === "x")
            return a.n.split(".").at(-1) === b.n.split(".").at(-1);
          return a.k === b.k;
        });
      });
      return fits.length === 1 ? fits[0]! : null;
    };
    const search = (fun: Fun, at: Cls, depth = 0): Fun | null => {
      const own = matches(fun, at);
      if (own) return own;
      if (depth > 20) return null;
      for (const base of this.bases(at.d)) {
        const found = search(fun, this.viewOf(base, at), depth + 1);
        if (found) return found;
      }
      return null;
    };
    for (const fun of decl.funs) {
      if (
        fun.ctor ||
        !fun.id ||
        fun.mods.has("static") ||
        fun.mods.has("private")
      )
        continue;
      for (const base of bases) {
        const found = search(fun, base);
        if (found?.id)
          this.at(fun.id, () => this.edge(found.id, "implements", fun.l));
      }
    }
    for (const field of decl.fields)
      if (field.id && !isStatic(field))
        for (const base of bases) {
          const held = this.findField(base, field.name);
          if (held?.f.id)
            this.at(field.id, () =>
              this.edge(held.f.id, "implements", field.l),
            );
        }
  }
}

/* --------------------------------------------------------------- readers */

function read(files: readonly SourceFile[]): Extraction {
  const ledger = new Ledger();
  const own = files.map((file) => parse(file));
  const kotlin = own.some((unit) => unit.kotlin);
  const resolver = new Resolver([...own, ...platform(kotlin)], ledger);
  resolver.run();
  for (const unit of own)
    if (unit.failures)
      ledger.gaps.push(
        `${unit.path}: ${unit.failures} parts could not be read`,
      );
  for (const [language, { all, open }] of resolver.calls)
    if (open)
      ledger.gaps.push(
        `${language}: ${open} of ${all} calls could not be tied to a declaration`,
      );
  return ledger.extraction();
}

const reader = (
  language: string,
  extensions: readonly string[],
): LanguageExtractor => ({
  language,
  reading: "types",
  languageOf: (file) => (file.endsWith(".java") ? "Java" : "Kotlin"),
  extensions,
  extract: async ({ files }) => read(files),
});

/**
 * Java and Kotlin read together, so that a use of one from the other is tied
 * like any other. A use is tied by the type of what it is called on, worked
 * out from declarations, imports and packages; what stays open is counted.
 */
export const jvmExtractor = (): LanguageExtractor =>
  reader("Java and Kotlin", [".java", ".kt", ".kts"]);
export const javaExtractor = (): LanguageExtractor => reader("Java", [".java"]);
export const kotlinExtractor = (): LanguageExtractor =>
  reader("Kotlin", [".kt", ".kts"]);
