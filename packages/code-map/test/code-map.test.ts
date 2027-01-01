import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCodeMap,
  CodeMapIndex,
  firstSentence,
  impactText,
  overviewText,
  purposesRequest,
  readCodeMap,
  readPurposes,
  symbolText,
  typescriptExtractor,
  type CodeMap,
} from "../src/index.js";

const FILES: Record<string, string> = {
  "package.json": '{"name":"shop","private":true}',
  "apps/web/package.json":
    '{"name":"@shop/web","description":"What customers see","scripts":{"start":"node ."},"dependencies":{"@shop/core":"*","fastify":"^5.1.0"}}',
  "apps/web/src/main.ts": `import fastify from "fastify";
import { OrderStore, type Store, save } from "@shop/core";
export function start(store: Store = new OrderStore()) {
  fastify();
  return save(store, "one");
}
`,
  "packages/core/package.json": '{"name":"@shop/core"}',
  "packages/core/src/index.ts": `/** Orders and where they are kept. */

export * from "./store.js";
`,
  "packages/core/src/store.ts": `/** Where orders are kept. Anyone may fulfil it. */
export interface Store {
  put(id: string): void;
}
export class OrderStore implements Store {
  /** Keeps one order. */
  put(id: string): void {
    void id;
  }
}
export class Unrelated {
  put(id: string): void {
    void id;
  }
}
/** Saves an order. The rest is detail. */
export function save(store: Store, id: string) {
  store.put(id);
}
export const Size = ["S", "M"] as const;
export type Size = (typeof Size)[number];
`,
  "packages/core/test/store.test.ts": `import { save, type Size, type Store } from "../src/index.js";
const fake: Store = { put: () => undefined };
save(fake, "two");
export const size: Size = "S";
`,
  "packages/core/src/mail.ts": `export class Mail {
  send(to: string): void;
  send(to: string, copy: string): void;
  send(to: string, copy?: string): void {
    void [to, copy];
  }
}
export interface Sender {
  send(to: string): void;
}
export function notify(send: Sender["send"]) {
  const sender: Sender = { send };
  new Mail().send("a", "b");
  return sender;
}
`,
  "packages/core/src/shape.ts": `import type { Store } from "./store.js";
export class Quiet {
  put(id: string): void {
    void id;
  }
}
export const quiet = (use: (store: Store) => void) => use(new Quiet());
`,
  "tools/deploy.go": "package main\n",
};

let root: string;
let map: CodeMap;
let index: CodeMapIndex;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "akp-code-map-"));
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
  git("init");
  git("add", ".");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "one",
  );
  map = await buildCodeMap({ root, extractors: [typescriptExtractor()] });
  index = new CodeMapIndex(map);
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const one = (name: string) => index.resolve(name)[0]!;

describe("the map of a repository", () => {
  it("knows its modules, what runs, and what they use", () => {
    expect(map.modules.map(({ id, kind }) => [id, kind])).toEqual([
      ["apps/web", "application"],
      ["packages/core", "package"],
    ]);
    expect(index.modules.get("apps/web")).toMatchObject({
      description: "What customers see",
      dependsOn: [{ id: "packages/core" }],
    });
    expect(map.technologies).toContainEqual({
      name: "fastify",
      version: "5.1.0",
      kind: "framework",
      modules: ["apps/web"],
    });
    expect(map.dirty).toBe(false);
  });

  it("says which code it could not read", () => {
    expect(map.gaps.join()).toContain("Go (1 files)");
  });

  it("keeps the first sentence of what authors wrote, and no source", () => {
    expect(one("save").doc).toBe("Saves an order.");
    expect(index.files.get("packages/core/src/index.ts")?.doc).toBe(
      "Orders and where they are kept.",
    );
    expect(JSON.stringify(map)).not.toContain("void id");
  });

  it("ties a call through a contract to whoever fulfils it, not to a namesake", () => {
    const put = index.symbol(one("OrderStore.put"));
    expect(put.fulfils.map(({ name }) => name)).toEqual(["Store.put"]);
    expect(put.usedBy).toEqual([
      { file: "packages/core/src/store.ts", lines: [18], within: "save" },
    ]);
    expect(put.fulfilledBy.map(({ file }) => file).sort()).toEqual([
      "packages/core/src/shape.ts",
      "packages/core/test/store.test.ts",
    ]);
    expect(index.symbol(one("Unrelated.put")).usedBy).toEqual([]);
  });

  it("counts a type and a value of one name as one thing", () => {
    expect(index.resolve("Size")).toHaveLength(1);
    expect(index.symbol(one("Size")).usedBy.map(({ file }) => file)).toContain(
      "packages/core/test/store.test.ts",
    );
  });

  it("ties what fulfils a contract by its shape when it is handed over", () => {
    const { fulfils, usedBy } = index.symbol(one("Quiet.put"));
    expect(fulfils.map(({ name }) => name)).toEqual(["Store.put"]);
    expect(usedBy.map(({ within }) => within)).toEqual(["save"]);
  });

  it("keeps an overloaded method whole", () => {
    const send = one("Mail.send");
    expect(index.resolve("Mail.send")).toHaveLength(1);
    expect([send.line, send.end, send.also]).toEqual([2, 6, [3, 4]]);
    expect(index.symbol(send).usedBy).toEqual([
      { file: "packages/core/src/mail.ts", lines: [13], within: "notify" },
    ]);
  });

  it("sees a member filled with a value from elsewhere", () => {
    expect(index.symbol(one("Sender.send")).usedBy).toContainEqual(
      expect.objectContaining({ lines: [12] }),
    );
  });

  it("offers every candidate of a shared name instead of choosing", () => {
    expect(index.resolve("put").length).toBeGreaterThan(2);
    expect(index.resolve("store.ts#OrderStore.put")).toHaveLength(1);
    expect(index.resolve("src/store.ts:7")[0]?.name).toBe("OrderStore.put");
  });

  it("lists everything to review before a change", () => {
    const impact = index.impact(["Store.put"]);
    expect(new Set(impact.direct.map(({ file }) => file))).toEqual(
      new Set([
        "packages/core/src/shape.ts",
        "packages/core/src/store.ts",
        "packages/core/test/store.test.ts",
      ]),
    );
    expect(impact.indirect.map(({ file }) => file)).toEqual([
      "apps/web/src/main.ts",
    ]);
    expect(impact.tests.map(({ file }) => file)).toEqual([
      "packages/core/test/store.test.ts",
    ]);
    expect(index.impact(["nothing"]).unknown).toEqual(["nothing"]);
  });

  it("finds the way from one function to another through a contract", () => {
    expect(
      index.path(one("start"), one("OrderStore.put"))?.map(({ name }) => name),
    ).toEqual(["start", "OrderStore", "OrderStore.put"]);
  });

  it("shows one level at a time with what touches it", () => {
    expect(index.view("").links).toEqual([
      { from: "apps/web", to: "packages/core", uses: expect.any(Number) },
    ]);
    const core = index.view("packages/core");
    expect(core.nodes.map(({ name }) => name)).toEqual([
      "index.ts",
      "mail.ts",
      "shape.ts",
      "store.ts",
      "apps/web",
    ]);
    const file = index.view("packages/core/src/store.ts");
    expect(file.links).toContainEqual({
      from: "packages/core/src/store.ts#OrderStore",
      to: "packages/core/src/store.ts#Store",
      uses: expect.any(Number),
    });
  });

  it("draws who implements whom", () => {
    const { lines } = index.classes("packages/core");
    expect(lines).toContainEqual({
      from: "packages/core/src/store.ts#OrderStore",
      to: "packages/core/src/store.ts#Store",
      kind: "implements",
    });
  });

  it("tells two commits apart", () => {
    const later = structuredClone(map);
    later.symbols.find(({ name }) => name === "save")!.hash = "other";
    later.symbols = later.symbols.filter(({ name }) => name !== "Unrelated");
    const changes = new CodeMapIndex(later).since(index);
    expect(changes.changed.map(({ name }) => name)).toEqual(["save"]);
    expect(changes.removed.map(({ name }) => name)).toEqual(["Unrelated"]);
  });
});

describe("what an assistant reads", () => {
  it("always says the place to open", () => {
    expect(symbolText(index, one("save").id)).toContain(
      "apps/web/src/main.ts: start 5",
    );
    expect(impactText(index, ["save"])).toContain("tests to run:");
  });

  it("fits the overview in what the reader can spend", () => {
    const long = overviewText(index, new Map(), 20_000);
    const short = overviewText(index, new Map(), 100);
    expect(short.length).toBeLessThan(long.length);
    expect(short).toContain("packages/core");
  });

  it("puts the team's words before the code's own", () => {
    const purposes = readPurposes(
      "# Parts\n\n## `apps/web`\n\nThe shop window.\nNever talks to the database.\n\nMore.\n\n## Other\n\nNot this.\n",
      true,
    );
    expect(purposes.get("apps/web")?.text).toBe(
      "The shop window. Never talks to the database.",
    );
    expect(overviewText(index, purposes)).toContain("The shop window.");
    const request = purposesRequest(index, "shop", purposes);
    expect(request).toContain("projects/shop/responsibilities.md");
    expect(request).not.toContain("- apps/web:");
  });

  it("warns when a language is read by names only", () => {
    const loose = structuredClone(map);
    loose.languages[0]!.reading = "names";
    const text = symbolText(new CodeMapIndex(loose), one("save").id);
    expect(text).toContain("some uses may be missing");
  });
});

describe("a map from somebody's computer", () => {
  const spoiled = (change: (copy: CodeMap) => void) => {
    const copy = structuredClone(map);
    change(copy);
    return readCodeMap(copy);
  };

  it("is accepted whole", () => {
    expect(readCodeMap(JSON.parse(JSON.stringify(map)))).toHaveProperty(
      "commit",
      map.commit,
    );
  });

  it.each([
    [
      "a path of the disk",
      "files",
      (copy: CodeMap) => (copy.files[0]!.path = "C:/Users/me/x.ts"),
    ],
    [
      "a way out of the repository",
      "files",
      (copy: CodeMap) => (copy.files[0]!.path = "../x.ts"),
    ],
    [
      "a symbol of no file",
      "symbols",
      (copy: CodeMap) => (copy.symbols[0]!.file = "none.ts"),
    ],
    [
      "an edge to nothing",
      "edges",
      (copy: CodeMap) => (copy.edges[0]!.to = "none"),
    ],
    [
      "a long signature",
      "symbols",
      (copy: CodeMap) => (copy.symbols[0]!.signature = "x".repeat(9_999)),
    ],
    [
      "another version",
      "version",
      (copy: CodeMap) => ((copy as { version: number }).version = 9),
    ],
  ])("is refused with %s", (_, part, change) => {
    expect(spoiled(change)).toEqual({ refused: part });
  });

  it("makes the map of a repository with a great many uses", async () => {
    const file = "tools/deploy.go";
    const edges = Array.from({ length: 200_000 }, (_, position) => ({
      from: `${file}#a${position}`,
      to: file,
      kind: "calls" as const,
      lines: [1],
    }));
    const big = await buildCodeMap({
      root,
      extractors: [
        {
          language: "Go",
          reading: "names",
          extensions: [".go"],
          extract: async () => ({
            symbols: [],
            edges,
            libraries: new Map(),
            docs: new Map(),
            gaps: [],
          }),
        },
      ],
    });
    expect(big.edges).toHaveLength(200_000);
  });

  it("keeps to the first paragraph of a comment of Windows", () => {
    expect(
      firstSentence("/**\r\n * What it is:\r\n *\r\n * and the rest\r\n */"),
    ).toBe("What it is:");
  });
});
