import { describe, expect, it } from "vitest";
import {
  byFile,
  byModule,
  crumbsOf,
  groupDigits,
  fileMark,
  languageShares,
  moduleTitle,
  neighboursOf,
  questionRoute,
  readWhere,
  shorten,
  shortenPath,
  whereHref,
  withDatabases,
  type PlaceAnswer,
} from "./code-map";

const MODULES = [".", "apps/api", "packages/api-client", "scripts"];

describe("the map of the code", () => {
  it("keeps where someone is in the address, and reads it back", () => {
    const where = {
      project: "akp",
      at: "apps/api/src",
      view: "impacto" as const,
      seen: "apps/api/src/auth.ts#actorOf",
      changing: ["apps/api/src/auth.ts", "actorOf"],
    };
    const href = whereHref(where);
    expect(readWhere(new URL(href, "http://x").searchParams, "")).toEqual(
      where,
    );
    expect(whereHref({ ...where, view: "mapa" })).not.toContain("cambia=");
    expect(readWhere(new URLSearchParams("vista=otra"), "akp")).toEqual({
      project: "akp",
      at: "",
      view: "mapa",
      seen: null,
      changing: [],
    });
  });

  it("asks only for what each question takes", () => {
    const values = new URLSearchParams("ref=a&ref=b%23c&at=x&tests=true");
    expect(questionRoute("my app", "impact", values)).toBe(
      "/v1/projects/my%20app/map/impact?ref=a&ref=b%23c",
    );
    expect(questionRoute("akp", "map", new URLSearchParams())).toBe(
      "/v1/projects/akp/map",
    );
  });

  it("shortens in the middle and keeps the end of a path", () => {
    expect(shorten("registerAuthenticationRoutes", 16)).toBe(
      "regist…ionRoutes",
    );
    expect(shortenPath("apps/api/src/routes/audit.ts", 24)).toBe(
      "apps/…/routes/audit.ts",
    );
    expect(shortenPath("a/b.ts", 24)).toBe("a/b.ts");
    expect(
      shortenPath("apps/api/a-very-long-name-of-a-file.ts", 20),
    ).toHaveLength(20);
  });

  it("says the levels above a place, the module as one", () => {
    expect(crumbsOf("", MODULES)).toEqual([]);
    expect(crumbsOf("apps/api/src/auth.ts", MODULES)).toEqual([
      { at: "apps/api", label: "apps/api" },
      { at: "apps/api/src", label: "src" },
      { at: "apps/api/src/auth.ts", label: "auth.ts" },
    ]);
    expect(crumbsOf("vitest.config.ts", MODULES)).toEqual([
      { at: "vitest.config.ts", label: "vitest.config.ts" },
    ]);
  });

  it("names a module by its last part unless another shares it", () => {
    expect(moduleTitle("packages/api-client", MODULES)).toBe("api-client");
    expect(moduleTitle("apps/api", [...MODULES, "libs/api"])).toBe("apps/api");
    expect(moduleTitle(".", MODULES)).toBe("Raíz");
  });

  it("joins the uses of a file and groups files by module", () => {
    const files = byFile([
      { file: "apps/api/a.ts", lines: [9], within: "one" },
      { file: "apps/api/a.ts", lines: [3, 9], within: "two" },
      { file: "tool.ts", lines: [1] },
    ]);
    expect(files[0]).toEqual({
      file: "apps/api/a.ts",
      lines: [3, 9],
      within: ["one", "two"],
    });
    expect(byModule(files, MODULES).map(({ module }) => module)).toEqual([
      ".",
      "apps/api",
    ]);
  });

  it("tells what is used from who uses it", () => {
    const links = [
      { from: "a", to: "b", uses: 2 },
      { from: "a", to: "c", uses: 5 },
      { from: "c", to: "a", uses: 1 },
    ];
    expect(neighboursOf("a", links)).toEqual({
      uses: [
        { id: "c", uses: 5 },
        { id: "b", uses: 2 },
      ],
      usedBy: [{ id: "c", uses: 1 }],
    });
  });

  it("draws a database under the modules that use it", () => {
    const answer = {
      nodes: [{ id: "apps/api", name: "apps/api", kind: "module" }],
      links: [],
      here: {
        technologies: [
          { name: "pg", kind: "database", modules: ["apps/api", "gone"] },
          { name: "next", kind: "framework", modules: ["apps/api"] },
        ],
      },
    } as unknown as PlaceAnswer;
    const { nodes, links } = withDatabases(answer);
    expect(nodes.map(({ id }) => id)).toEqual(["apps/api", "database:pg"]);
    expect(links).toEqual([{ from: "apps/api", to: "database:pg", uses: 1 }]);
  });

  it("knows a language by its files and its part of the lines", () => {
    expect(
      ["a/b.test.tsx", "main.go", "Main.java", "Dockerfile", ".env"].map(
        fileMark,
      ),
    ).toEqual(["TSX", "GO", "JAVA", "DO", "EN"]);
    expect(
      languageShares([
        { name: "JavaScript", lines: 10 },
        { name: "TypeScript", lines: 30 },
      ]),
    ).toEqual([
      { name: "TypeScript", share: 75 },
      { name: "JavaScript", share: 25 },
    ]);
    expect(groupDigits(13382)).toBe("13\u202f382");
  });
});
