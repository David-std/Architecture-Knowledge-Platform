import { describe, expect, it } from "vitest";
import { repositoryAddress } from "../src/akp/commands/code.js";

describe("repositoryAddress", () => {
  it.each([
    ["git@github.com:team/Pay-API.git", "https://github.com/team/Pay-API"],
    ["https://github.com/team/api.git", "https://github.com/team/api"],
    [
      "ssh://git@gitlab.example.com:2222/a/b/api.git",
      "https://gitlab.example.com/a/b/api",
    ],
  ])("opens %s", (remote, address) => {
    expect(repositoryAddress(remote)).toBe(address);
  });

  it("never sends a user or token left in the remote", () => {
    expect(
      repositoryAddress("https://someone:s3cret@github.com/team/api.git"),
    ).toBe("https://github.com/team/api");
  });

  it.each([null, "", "C:/work/api", "../api", "/srv/git/api.git"])(
    "has none for %s",
    (remote) => {
      expect(repositoryAddress(remote)).toBeNull();
    },
  );
});
