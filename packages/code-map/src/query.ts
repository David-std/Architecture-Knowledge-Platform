import type {
  CodeMap,
  EdgeKind,
  MapEdge,
  MapFile,
  MapModule,
  MapSymbol,
} from "./model.js";

/** Somewhere in the code: a file and the lines of it that matter. */
export interface Place {
  file: string;
  lines: number[];
  /** The function or class it happens in. */
  within?: string;
  test?: boolean;
}

export interface SymbolBrief {
  id: string;
  name: string;
  kind: MapSymbol["kind"];
  file: string;
  line: number;
  end: number;
  signature?: string;
  doc?: string;
}

export interface SymbolReport extends SymbolBrief {
  module: string;
  exported: boolean;
  members: SymbolBrief[];
  /** Every place that uses it, directly or through the contract it fulfils. */
  usedBy: Place[];
  /** What it leans on inside the repository. */
  uses: Array<{ symbol: SymbolBrief; kind: EdgeKind }>;
  /** The contract it fulfils: change one and the other must follow. */
  fulfils: SymbolBrief[];
  /** Who else fulfils the same contract, or fulfils this one. */
  fulfilledBy: SymbolBrief[];
}

export interface ImpactReport {
  changed: SymbolBrief[];
  /** Files that use what changes and may have to change with it. */
  direct: Place[];
  /** Files that lean on those, from nearest to farthest. */
  indirect: Array<{ file: string; distance: number; test: boolean }>;
  /** Tests that reach it, the ones to run first at the top. */
  tests: Array<{ file: string; distance: number }>;
  unknown: string[];
}

export interface ClassBox extends SymbolBrief {
  members: SymbolBrief[];
}
export interface ClassDiagram {
  boxes: ClassBox[];
  lines: Array<{ from: string; to: string; kind: EdgeKind }>;
}

export interface MapNode {
  id: string;
  name: string;
  kind: "module" | "folder" | "file" | "symbol";
  detail?: string;
  symbolKind?: MapSymbol["kind"];
  size: number;
  rank: number;
  test?: boolean;
  outside?: boolean;
}
export interface MapView {
  /** What is being looked at: "" is the whole repository. */
  at: string;
  nodes: MapNode[];
  links: Array<{ from: string; to: string; uses: number }>;
}

const words = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z\d])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z\d]+/u)
    .filter(Boolean);

/** Answers about one map. Building it once serves many questions. */
export class CodeMapIndex {
  readonly symbols: ReadonlyMap<string, MapSymbol>;
  readonly files: ReadonlyMap<string, MapFile>;
  readonly modules: ReadonlyMap<string, MapModule>;
  readonly #in = new Map<string, MapEdge[]>();
  readonly #out = new Map<string, MapEdge[]>();
  readonly #inFile = new Map<string, MapSymbol[]>();
  readonly #members = new Map<string, MapSymbol[]>();
  readonly #importers = new Map<string, Set<string>>();

  constructor(readonly map: CodeMap) {
    this.symbols = new Map(map.symbols.map((symbol) => [symbol.id, symbol]));
    this.files = new Map(map.files.map((file) => [file.path, file]));
    this.modules = new Map(map.modules.map((module) => [module.id, module]));
    const push = <Value>(to: Map<string, Value[]>, key: string, value: Value) =>
      void (to.get(key)?.push(value) ?? to.set(key, [value]));
    for (const edge of map.edges) {
      push(this.#in, edge.to, edge);
      push(this.#out, edge.from, edge);
      const [from, to] = [this.fileOf(edge.from), this.fileOf(edge.to)];
      if (from !== to) {
        const known = this.#importers.get(to) ?? new Set<string>();
        known.add(from);
        this.#importers.set(to, known);
      }
    }
    for (const symbol of map.symbols) {
      push(this.#inFile, symbol.file, symbol);
      if (symbol.owner) push(this.#members, symbol.owner, symbol);
    }
  }

  fileOf(id: string): string {
    return this.symbols.get(id)?.file ?? id;
  }

  brief(symbol: MapSymbol): SymbolBrief {
    const { id, name, kind, file, line, end, signature, doc } = symbol;
    return {
      id,
      name,
      kind,
      file,
      line,
      end,
      ...(signature ? { signature } : {}),
      ...(doc ? { doc } : {}),
    };
  }

  /**
   * What someone means by a name: an id, "Class.method", a bare name, or any
   * of them narrowed by a file ("src/auth.ts#login", "src/auth.ts:42").
   * Several come back when the name is shared; they are never merged.
   */
  resolve(reference: string): MapSymbol[] {
    const exact = this.symbols.get(reference);
    if (exact) return [exact];
    const at = /^(.+):(\d+)$/u.exec(reference);
    if (at) {
      const line = Number(at[2]);
      const inside = this.filesLike(at[1]!)
        .flatMap(({ path }) => this.#inFile.get(path) ?? [])
        .filter((symbol) => symbol.line <= line && line <= symbol.end)
        .sort((left, right) => left.end - left.line - (right.end - right.line));
      return inside.slice(0, 1);
    }
    const [name, file] = reference.includes("#")
      ? [reference.split("#")[1]!, reference.split("#")[0]!]
      : [reference, null];
    const last = `.${name}`;
    return this.map.symbols
      .filter(
        (symbol) =>
          (symbol.name === name || symbol.name.endsWith(last)) &&
          (!file || symbol.file === file || symbol.file.endsWith(`/${file}`)),
      )
      .sort((left, right) => right.rank - left.rank);
  }

  filesLike(path: string): MapFile[] {
    const clean = path.replaceAll("\\", "/").replace(/^\.\//u, "");
    const exact = this.files.get(clean);
    return exact
      ? [exact]
      : this.map.files.filter((file) => file.path.endsWith(`/${clean}`));
  }

  /** By name, documentation and place, the most used first among equals. */
  search(text: string, limit = 12): SymbolBrief[] {
    const wanted = [...new Set(words(text))];
    if (!wanted.length) return [];
    const rarity = new Map<string, number>();
    const seen = this.map.symbols.map((symbol) => ({
      symbol,
      name: new Set(words(symbol.name)),
      rest: new Set(words(`${symbol.doc ?? ""} ${symbol.file}`)),
    }));
    for (const word of wanted) {
      const holders = seen.filter(
        ({ name, rest }) => name.has(word) || rest.has(word),
      ).length;
      rarity.set(word, Math.log(1 + seen.length / (1 + holders)));
    }
    return seen
      .map(({ symbol, name, rest }) => {
        let score = 0;
        for (const word of wanted)
          score +=
            rarity.get(word)! * (name.has(word) ? 3 : rest.has(word) ? 1 : 0);
        if (symbol.name.toLowerCase() === text.trim().toLowerCase())
          score += 50;
        if (!score) return { symbol, score };
        score *= this.files.get(symbol.file)?.test ? 0.4 : 1;
        score *= symbol.owner || !symbol.exported ? 0.9 : 1;
        return { symbol, score: score + Math.log1p(symbol.rank) / 4 };
      })
      .filter(({ score }) => score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit)
      .map(({ symbol }) => this.brief(symbol));
  }

  #contracts(symbol: MapSymbol): MapSymbol[] {
    const found = new Map<string, MapSymbol>();
    const queue = [symbol.id];
    for (let id = queue.pop(); id; id = queue.pop())
      for (const edge of this.#out.get(id) ?? []) {
        const target = this.symbols.get(edge.to);
        if (edge.kind !== "implements" || !target || found.has(target.id))
          continue;
        found.set(target.id, target);
        queue.push(target.id);
      }
    return [...found.values()];
  }

  #fulfillers(symbol: MapSymbol): MapSymbol[] {
    return (this.#in.get(symbol.id) ?? [])
      .filter(({ kind }) => kind === "implements")
      .flatMap(({ from }) => this.symbols.get(from) ?? []);
  }

  usesOf(symbols: readonly MapSymbol[]): Place[] {
    const places = new Map<string, Place>();
    for (const symbol of symbols)
      for (const edge of this.#in.get(symbol.id) ?? []) {
        if (edge.kind === "implements") continue;
        const file = this.fileOf(edge.from);
        const within = this.symbols.get(edge.from)?.name;
        const key = `${file}\0${within ?? ""}`;
        const known = places.get(key) ?? {
          file,
          lines: [],
          ...(within ? { within } : {}),
          ...(this.files.get(file)?.test ? { test: true } : {}),
        };
        known.lines = [...new Set([...known.lines, ...edge.lines])].sort(
          (left, right) => left - right,
        );
        places.set(key, known);
      }
    return [...places.values()].sort(
      (left, right) =>
        Number(left.test ?? false) - Number(right.test ?? false) ||
        left.file.localeCompare(right.file) ||
        left.lines[0]! - right.lines[0]!,
    );
  }

  symbol(symbol: MapSymbol): SymbolReport {
    const contracts = this.#contracts(symbol);
    const peers = new Map<string, MapSymbol>();
    for (const contract of [symbol, ...contracts])
      for (const peer of this.#fulfillers(contract))
        if (peer.id !== symbol.id) peers.set(peer.id, peer);
    const mine = new Set([
      symbol.id,
      ...(this.#members.get(symbol.id) ?? []).map(({ id }) => id),
    ]);
    const uses = new Map<string, { symbol: SymbolBrief; kind: EdgeKind }>();
    for (const id of mine)
      for (const edge of this.#out.get(id) ?? []) {
        const target = this.symbols.get(edge.to);
        if (target && !mine.has(target.id) && edge.kind !== "implements")
          uses.set(target.id, { symbol: this.brief(target), kind: edge.kind });
      }
    return {
      ...this.brief(symbol),
      module: this.files.get(symbol.file)?.module ?? ".",
      exported: symbol.exported,
      members: (this.#members.get(symbol.id) ?? []).map((member) =>
        this.brief(member),
      ),
      usedBy: this.usesOf([symbol, ...contracts]),
      uses: [...uses.values()],
      fulfils: contracts.map((contract) => this.brief(contract)),
      fulfilledBy: [...peers.values()].map((peer) => this.brief(peer)),
    };
  }

  /**
   * Everything to look at when these change. References are symbols, or files
   * when a whole file changes.
   */
  impact(references: readonly string[], depth = 3): ImpactReport {
    const changed = new Map<string, MapSymbol>();
    const unknown: string[] = [];
    for (const reference of references) {
      const place = reference.replace(/\/$/u, "");
      const alike = /[#:]/u.test(reference) ? [] : this.filesLike(place);
      const files = alike.length
        ? alike
        : this.map.files.filter(
            ({ path, module }) =>
              module === place || path.startsWith(`${place}/`),
          );
      const found = files.length
        ? files.flatMap(({ path }) => this.#inFile.get(path) ?? [])
        : this.resolve(reference);
      if (!found.length && !files.length) unknown.push(reference);
      for (const symbol of found) changed.set(symbol.id, symbol);
    }
    const around = new Map(changed);
    const places = new Map<string, Place>();
    const note = (place: Place) => {
      const key = `${place.file}\0${place.within ?? ""}`;
      const known = places.get(key);
      if (known)
        known.lines = [...new Set([...known.lines, ...place.lines])].sort(
          (left, right) => left - right,
        );
      else places.set(key, { ...place });
    };
    for (const symbol of changed.values()) {
      // A contract changes with everybody who fulfils it, and with whoever
      // calls any of them.
      const contracts = this.#contracts(symbol);
      const family = [
        ...contracts,
        ...[symbol, ...contracts].flatMap((one) => this.#fulfillers(one)),
      ].filter(({ id }) => !changed.has(id));
      for (const related of family) {
        around.set(related.id, related);
        note({
          file: related.file,
          lines: [related.line],
          within: related.name,
          ...(this.files.get(related.file)?.test ? { test: true } : {}),
        });
      }
      this.usesOf([symbol, ...family]).forEach(note);
    }
    const origin = new Set([...changed.values()].map(({ file }) => file));
    const direct = [...places.values()].sort(
      (left, right) =>
        Number(left.test ?? false) - Number(right.test ?? false) ||
        left.file.localeCompare(right.file) ||
        left.lines[0]! - right.lines[0]!,
    );
    // From symbol to symbol, so that a file that only shares a module with
    // the change is not counted.
    const distance = new Map<string, number>();
    let frontier = [...around.keys()];
    const seen = new Set(frontier);
    for (let step = 1; step <= depth && frontier.length; step += 1) {
      const next: string[] = [];
      for (const id of frontier)
        for (const edge of this.#in.get(id) ?? []) {
          if (seen.has(edge.from)) continue;
          seen.add(edge.from);
          next.push(edge.from);
          const file = this.fileOf(edge.from);
          if (!distance.has(file) && !origin.has(file))
            distance.set(file, step);
        }
      frontier = next;
    }
    const near = new Set(direct.map(({ file }) => file));
    const reached = [...distance]
      .map(([file, steps]) => ({
        file,
        distance: steps,
        test: this.files.get(file)?.test ?? false,
      }))
      .sort(
        (left, right) =>
          left.distance - right.distance || left.file.localeCompare(right.file),
      );
    return {
      changed: [...changed.values()].map((symbol) => this.brief(symbol)),
      direct,
      indirect: reached.filter(({ file, test }) => !test && !near.has(file)),
      tests: [
        ...[...origin]
          .filter((file) => this.files.get(file)?.test)
          .map((file) => ({ file, distance: 0 })),
        ...reached
          .filter(({ test }) => test)
          .map(({ file, distance: steps }) => ({ file, distance: steps })),
      ],
      unknown,
    };
  }

  /** The shortest way from one thing to another through real uses. */
  path(from: MapSymbol, to: MapSymbol): SymbolBrief[] | null {
    const before = new Map<string, string | null>([[from.id, null]]);
    let frontier = [from.id];
    while (frontier.length && !before.has(to.id)) {
      const next: string[] = [];
      for (const id of frontier) {
        const steps = [
          ...(this.#out.get(id) ?? []).map((edge) => edge.to),
          // A call to a contract goes on in whoever fulfils it.
          ...(this.#in.get(id) ?? [])
            .filter(({ kind }) => kind === "implements")
            .map((edge) => edge.from),
          ...(this.#members.get(id) ?? []).map((member) => member.id),
        ];
        for (const step of steps)
          if (!before.has(step) && this.symbols.has(step)) {
            before.set(step, id);
            next.push(step);
          }
      }
      frontier = next;
    }
    if (!before.has(to.id)) return null;
    const way: SymbolBrief[] = [];
    for (let id: string | null | undefined = to.id; id; id = before.get(id))
      way.unshift(this.brief(this.symbols.get(id)!));
    return way;
  }

  /** The most leaned-on symbols of a folder, module or file. */
  important(prefix: string, limit: number): MapSymbol[] {
    const held = this.map.symbols.filter(
      (symbol) =>
        !symbol.owner &&
        this.#under(symbol.file, prefix) &&
        !this.files.get(symbol.file)?.test,
    );
    // What a part offers says more of it than what it keeps to itself.
    const offered = held.filter(({ exported }) => exported);
    return (offered.length ? offered : held)
      .sort((left, right) => right.rank - left.rank)
      .slice(0, limit);
  }

  symbolsOf(file: string): MapSymbol[] {
    return this.#inFile.get(file) ?? [];
  }

  importersOf(file: string): string[] {
    return [...(this.#importers.get(file) ?? [])].sort();
  }

  /** Tests that use something of a place directly. */
  testsOf(prefix: string): string[] {
    const found = new Set<string>();
    for (const [file, users] of this.#importers)
      if (this.#under(file, prefix))
        for (const user of users)
          if (this.files.get(user)?.test) found.add(user);
    return [...found].sort();
  }

  #under(file: string, prefix: string): boolean {
    if (!prefix || prefix === ".") return true;
    if (this.modules.has(prefix))
      return this.files.get(file)?.module === prefix;
    return file === prefix || file.startsWith(`${prefix}/`);
  }

  /** Classes and interfaces of a folder or file and how they relate. */
  classes(prefix: string, limit = 40): ClassDiagram {
    const boxes = this.map.symbols
      .filter(
        ({ kind, file }) =>
          ["class", "interface", "enum"].includes(kind) &&
          this.#under(file, prefix) &&
          !this.files.get(file)?.test,
      )
      .sort((left, right) => right.rank - left.rank)
      .slice(0, limit);
    const owner = new Map<string, string>();
    for (const box of boxes) {
      owner.set(box.id, box.id);
      for (const member of this.#members.get(box.id) ?? [])
        owner.set(member.id, box.id);
    }
    const strength: EdgeKind[] = ["extends", "implements", "calls", "uses"];
    const lines = new Map<string, ClassDiagram["lines"][number]>();
    for (const [id, from] of owner)
      for (const edge of this.#out.get(id) ?? []) {
        const to = owner.get(edge.to);
        if (!to || to === from) continue;
        const key = `${from}\0${to}`;
        const known = lines.get(key);
        if (
          !known ||
          strength.indexOf(edge.kind) < strength.indexOf(known.kind)
        )
          lines.set(key, { from, to, kind: edge.kind });
      }
    return {
      boxes: boxes.map((box) => ({
        ...this.brief(box),
        members: (this.#members.get(box.id) ?? []).map((member) =>
          this.brief(member),
        ),
      })),
      lines: [...lines.values()],
    };
  }

  /**
   * One level of the repository: its modules, then what a module or folder
   * holds, then the symbols of a file. What is outside but touches it comes
   * along, marked, as whole modules.
   */
  view(at: string, options: { tests?: boolean; limit?: number } = {}): MapView {
    const { tests = false, limit = 60 } = options;
    const file = this.files.get(at);
    const inside = new Map<string, MapNode>();
    const nodeOf = new Map<string, string>();
    const base = at && at !== "." ? at : "";
    if (file) {
      for (const symbol of this.symbolsOf(at)) {
        const top = symbol.owner ?? symbol.id;
        nodeOf.set(symbol.id, top);
        if (symbol.owner) continue;
        inside.set(symbol.id, {
          id: symbol.id,
          name: symbol.name,
          kind: "symbol",
          symbolKind: symbol.kind,
          ...((symbol.doc ?? symbol.signature)
            ? { detail: symbol.doc ?? symbol.signature! }
            : {}),
          size: symbol.end - symbol.line + 1,
          rank: symbol.rank,
        });
      }
    } else if (!base) {
      for (const module of this.map.modules)
        inside.set(module.id, {
          id: module.id,
          name: module.id,
          kind: "module",
          ...(module.description ? { detail: module.description } : {}),
          size: module.lines,
          rank: this.map.files
            .filter((one) => one.module === module.id)
            .reduce((sum, one) => sum + one.rank, 0),
        });
    } else {
      let prefix = base;
      const held = this.map.files.filter(
        (one) => this.#under(one.path, base) && (tests || !one.test),
      );
      // A folder that only holds another folder is not a level worth a stop.
      for (;;) {
        const next = new Set(
          held.map(({ path }) => path.slice(prefix.length + 1).split("/")[0]!),
        );
        const [only] = next;
        if (
          next.size !== 1 ||
          held.some(({ path }) => path === `${prefix}/${only}`)
        )
          break;
        prefix = `${prefix}/${only}`;
      }
      for (const one of held) {
        const rest = one.path.slice(prefix.length + 1).split("/");
        const id = `${prefix}/${rest[0]}`;
        const known = inside.get(id) ?? {
          id,
          name: rest[0]!,
          kind: rest.length > 1 ? ("folder" as const) : ("file" as const),
          ...(rest.length === 1 && one.doc ? { detail: one.doc } : {}),
          size: 0,
          rank: 0,
          ...(one.test ? { test: true } : {}),
        };
        known.size += one.lines;
        known.rank += one.rank;
        inside.set(id, known);
        nodeOf.set(one.path, id);
      }
    }
    const kept = new Set(
      [...inside.values()]
        .sort((left, right) => right.rank - left.rank)
        .slice(0, limit)
        .map(({ id }) => id),
    );
    const place = (id: string): string | null => {
      const where = this.fileOf(id);
      const home = this.files.get(where);
      if (!home || (!tests && home.test)) return null;
      if (!base) return home.module;
      const found = file
        ? where === at
          ? (nodeOf.get(id) ?? null)
          : null
        : (nodeOf.get(where) ?? null);
      if (found) return kept.has(found) ? found : null;
      if (file && where === at) return null;
      return file ? `out:${where}` : `out:${home.module}`;
    };
    const uses = new Map<string, number>();
    const outside = new Map<string, number>();
    for (const edge of this.map.edges) {
      const [from, to] = [place(edge.from), place(edge.to)];
      if (!from || !to || from === to) continue;
      if (from.startsWith("out:") && to.startsWith("out:")) continue;
      uses.set(
        `${from}\0${to}`,
        (uses.get(`${from}\0${to}`) ?? 0) + edge.lines.length,
      );
      for (const end of [from, to])
        if (end.startsWith("out:"))
          outside.set(end, (outside.get(end) ?? 0) + edge.lines.length);
    }
    const shown = new Set([
      ...kept,
      ...[...outside]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 10)
        .map(([id]) => id),
    ]);
    const clean = (id: string) => id.replace(/^out:/u, "");
    return {
      at: base,
      nodes: [
        ...[...inside.values()].filter(({ id }) => kept.has(id)),
        ...[...shown]
          .filter((id) => id.startsWith("out:"))
          .map((id) => ({
            id: clean(id),
            name: clean(id),
            kind: file ? ("file" as const) : ("module" as const),
            size: 0,
            rank: 0,
            outside: true,
          })),
      ],
      links: [...uses].flatMap(([key, count]) => {
        const [from, to] = key.split("\0") as [string, string];
        return shown.has(from) && shown.has(to)
          ? [{ from: clean(from), to: clean(to), uses: count }]
          : [];
      }),
    };
  }

  /** What another commit changed, by the hash of each symbol. */
  since(before: CodeMapIndex): {
    added: SymbolBrief[];
    changed: SymbolBrief[];
    removed: SymbolBrief[];
  } {
    const added: SymbolBrief[] = [];
    const changed: SymbolBrief[] = [];
    for (const symbol of this.map.symbols) {
      const old = before.symbols.get(symbol.id);
      if (!old) added.push(this.brief(symbol));
      else if (old.hash !== symbol.hash) changed.push(this.brief(symbol));
    }
    return {
      added,
      changed,
      removed: before.map.symbols
        .filter(({ id }) => !this.symbols.has(id))
        .map((symbol) => before.brief(symbol)),
    };
  }
}
