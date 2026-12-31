import { expect, it } from "vitest";
import { formText, formTexts } from "./form-text";

it("gives a text with the line ends it was written with", async () => {
  const form = new FormData();
  form.append("body", "one\n\ntwo\n");
  form.append("body", "three");
  // As it arrives: a form is sent with the line ends of Windows.
  const sent = await new Response(form).formData();
  expect(formText(sent, "body")).toBe("one\n\ntwo\n");
  expect(formTexts(sent, "body")).toEqual(["one\n\ntwo\n", "three"]);
  expect(formText(sent, "none")).toBe("");
  const typed = new FormData();
  typed.append("body", "one\r\ntwo\rthree");
  expect(formText(typed, "body")).toBe("one\ntwo\nthree");
});
