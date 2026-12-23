import { describe, expect, it } from "vitest";
import {
  areaForPath,
  navigation,
  parentForPath,
  shortcuts,
} from "./navigation";

describe("operator navigation", () => {
  it("keeps all primary destinations reachable exactly once", () => {
    const routes = [
      ...navigation.flatMap((area) =>
        area.groups.flatMap((group) =>
          group.links.flatMap((link) => [
            link.href,
            ...(link.parts ?? []).map((part) => part.href),
          ]),
        ),
      ),
      ...shortcuts.map((link) => link.href),
    ];
    expect(new Set(routes).size).toBe(routes.length);
    for (const route of [
      "/ingest",
      "/jobs",
      "/getting-started",
      "/ask",
      "/search",
    ])
      expect(routes).toContain(route);
    expect(routes).toContain("/admin/audit");
  });

  it("resolves the list and the parent of detail routes", () => {
    for (const route of [
      "/getting-started",
      "/reviews/review-id",
      "/sources/source-id",
      "/jobs/job-id",
      "/sessions/session-id",
    ])
      expect(areaForPath(route)).toBe("daily");
    expect(areaForPath("/admin/team-policies")).toBe("admin");
    expect(areaForPath("/evals")).toBe("admin");
    expect(parentForPath("/admin/team-policies")).toBeNull();
    expect(parentForPath("/reviews/review-id")).toEqual({
      href: "/reviews",
      label: "Revisiones",
    });
    expect(parentForPath("/work/object-id")).toEqual({
      href: "/",
      label: "Inicio",
    });
    expect(parentForPath("/knowledge/document-id")).toEqual({
      href: "/search",
      label: "Buscar",
    });
  });

  it("keeps login outside the product areas", () => {
    expect(areaForPath("/login")).toBeNull();
    expect(parentForPath("/login")).toBeNull();
  });
});
