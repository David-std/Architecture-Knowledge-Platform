import { describe, expect, it } from "vitest";
import { principalNamer } from "./people";

describe("principalNamer", () => {
  const name = principalNamer([
    { id: "aaaaaaaa-1", display_name: "Ana" },
    { id: "bbbbbbbb-2", display_name: "Luis" },
    { id: "cccccccc-3", display_name: "Luis" },
    { id: "dddddddd-4", display_name: " " },
  ]);

  it("uses the name and adds the id only when a name repeats", () => {
    expect(name("aaaaaaaa-1")).toBe("Ana");
    expect(name("bbbbbbbb-2")).toBe("Luis (id bbbbbbbb)");
    expect(name("cccccccc-3")).toBe("Luis (id cccccccc)");
  });

  it("says when only the id is known instead of inventing a name", () => {
    expect(name("dddddddd-4")).toBe(
      "alguien sin nombre conocido (id dddddddd)",
    );
    expect(name("eeeeeeee-5")).toBe(
      "alguien sin nombre conocido (id eeeeeeee)",
    );
    expect(name(null)).toBe("alguien sin identificar");
  });
});
