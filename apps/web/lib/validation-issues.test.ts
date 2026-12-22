import { describe, expect, it } from "vitest";
import { issueText } from "./validation-issues";

describe("issueText", () => {
  it("names known problems and keeps the text of any other", () => {
    expect(
      issueText({ code: "CONTENT_TOO_THIN", message: "Too small" }),
    ).toMatch(/^El documento dice muy poco/u);
    expect(issueText({ code: "NEW_RULE", message: "Too new" })).toBe("Too new");
    expect(issueText({ code: "constructor" })).toBe("constructor");
  });
});
