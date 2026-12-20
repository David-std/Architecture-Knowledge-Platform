import { describe, expect, it } from "vitest";
import {
  overviewCoverageText,
  overviewUnavailableText,
  selectOverviewReports,
} from "../src/overview-answer.js";

const report = (
  themeKey: string,
  level: "BROAD" | "SUB",
  documentIds: string[],
) => ({
  themeKey,
  level,
  parentKey: null,
  title: themeKey,
  statements: documentIds.map((documentId) => ({
    text: `About ${documentId}`,
    support: [{ documentId, unitKey: "u", bodySha256: "h" }],
  })),
});

describe("overview theme selection", () => {
  const reports = [
    report("a", "BROAD", ["d1"]),
    report("b", "BROAD", ["d2", "d3"]),
    report("c", "SUB", ["d3"]),
  ];

  it("reads the themes the question's hits touch, best ranked first", () => {
    const { selected, selection } = selectOverviewReports(reports, [
      { documentId: "d3" },
      { documentId: "d1" },
    ]);
    expect(selection).toBe("MATCHED");
    expect(selected.map((item) => item.themeKey)).toEqual(["b", "c", "a"]);
  });

  it("reads every broad theme when the hits touch none", () => {
    const { selected, selection } = selectOverviewReports(reports, [
      { documentId: "elsewhere" },
    ]);
    expect(selection).toBe("ALL_BROAD");
    expect(selected.map((item) => item.themeKey)).toEqual(["a", "b"]);
  });

  it("caps the themes read", () => {
    expect(
      selectOverviewReports(reports, [{ documentId: "d3" }], 1).selected,
    ).toHaveLength(1);
  });
});

describe("overview texts", () => {
  it("states partial coverage in the question's language", () => {
    const overview = {
      selection: "ALL_BROAD" as const,
      coverage: "PARTIAL" as const,
      themes: [
        {
          themeKey: "a",
          level: "BROAD" as const,
          title: null,
          statementsUsed: 1,
          statementsWithheld: 1,
        },
      ],
      themesNotRead: 2,
    };
    expect(overviewCoverageText(overview, "es")).toMatch(/solo parte.*1 de 3/u);
    expect(overviewCoverageText(overview, "en")).toMatch(/only part.*1 of 3/u);
  });

  it("offers the ordinary mode whenever an overview is unavailable", () => {
    for (const reason of [
      "OVERVIEW_DISABLED",
      "OVERVIEW_THEMES_STALE",
      "OVERVIEW_NO_REPORTS",
    ] as const)
      expect(overviewUnavailableText(reason, "es")).toMatch(
        /pregunta puntual/u,
      );
  });
});
