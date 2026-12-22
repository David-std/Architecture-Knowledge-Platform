import { describe, expect, it } from "vitest";
import {
  artifactFragments,
  formatBytes,
  locatorPage,
  uploadErrorMessage,
} from "./ingest";

describe("upload wording", () => {
  it("explains each refusal in the person's terms", () => {
    expect(uploadErrorMessage(415, "UPLOAD_MEDIA_NOT_ACCEPTED")).toContain(
      "no coincide",
    );
    expect(uploadErrorMessage(413)).toContain("tamaño");
    expect(uploadErrorMessage(403, "PATH_SCOPE_DENIED")).toContain("permiso");
    expect(uploadErrorMessage(503, "RAW_STORE_UNAVAILABLE")).toContain(
      "operador",
    );
    expect(formatBytes(2_500_000)).toBe("2.4 MB");
  });
});

describe("artifactFragments", () => {
  it("orders fragments by page, then by extraction order, and drops empty ones", () => {
    const fragments = artifactFragments({
      headings: [{ id: "h1", text: "Overview", locator: { page: 1 } }],
      paragraphs: [
        { id: "p2", text: "Second page text", locator: { page: 2 } },
        { id: "p1", text: "First page text", locator: { page: 1 } },
        { id: "empty", text: "   ", locator: { page: 1 } },
        { id: "nopage", text: "Unlocated text" },
      ],
      tables: [
        {
          id: "t1",
          headers: ["Service", "Owner"],
          rows: [["api", "platform"]],
          locator: { page: 2, sheet: "Inventory" },
        },
      ],
    });
    expect(fragments.map((item) => item.key)).toEqual([
      "h1",
      "p1",
      "p2",
      "t1",
      "nopage",
    ]);
    expect(fragments[3]).toMatchObject({
      kind: "table",
      text: "Service | Owner\napi | platform",
      label: "Inventory",
      page: 2,
    });
  });

  it("puts each heading before its own text when lines are known", () => {
    const at = (text: string, start_line: number) => ({
      text,
      locator: { start_line },
    });
    expect(
      artifactFragments({
        headings: [at("Title", 1), at("Context", 5)],
        paragraphs: [at("Status", 3), at("Why", 7)],
      }).map((item) => item.text),
    ).toEqual(["Title", "Status", "Context", "Why"]);
  });

  it("reads only positive integer pages", () => {
    expect(locatorPage({ page: 3 })).toBe(3);
    expect(locatorPage({ page: 0 })).toBeNull();
    expect(locatorPage({ page: "3" })).toBeNull();
    expect(locatorPage(undefined)).toBeNull();
  });
});
