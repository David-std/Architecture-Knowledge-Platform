import { redirect } from "next/navigation";
import { expect, it, vi } from "vitest";
import { sendAuthorDocument } from "./actions";

vi.mock("../../lib/api", () => ({ akp: vi.fn(() => redirect("/login")) }));

it("sends to sign in when the session has ended", async () => {
  const form = new FormData();
  for (const name of [
    "spaceId",
    "vaultId",
    "summary",
    "path",
    "reason",
    "content",
  ])
    form.set(name, "x");

  await expect(
    sendAuthorDocument({ phase: "EDITING" }, form),
  ).rejects.toMatchObject({ digest: expect.stringContaining("/login") });
});
