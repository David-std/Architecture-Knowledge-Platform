import { redirect } from "next/navigation";
import { expect, it, vi } from "vitest";
import { submitAuthorReview } from "./actions";

vi.mock("../../lib/api", () => ({ akp: vi.fn(() => redirect("/login")) }));

it("sends to sign in when the session has ended", async () => {
  const form = new FormData();
  form.set("reviewId", "11111111-1111-4111-8111-111111111111");

  await expect(
    submitAuthorReview({ phase: "EDITING" }, form),
  ).rejects.toMatchObject({ digest: expect.stringContaining("/login") });
});
