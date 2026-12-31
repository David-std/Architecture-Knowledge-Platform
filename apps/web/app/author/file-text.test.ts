import { expect, it } from "vitest";
import {
  fileParts,
  isRetired,
  nameOf,
  restored,
  retired,
  withBody,
} from "./file-text";

const file =
  '---\nid: RULE-1\ntype: rule\ntitle: "Pagos"\nstatus: ACTIVE\n---\n\n# Pagos\n\nTres intentos.\n';

it("changes the text and keeps what the document says of itself", () => {
  const parts = fileParts(file);
  expect(parts.body).toBe("# Pagos\n\nTres intentos.\n");
  expect(withBody(parts, parts.body)).toBe(file.replace('"Pagos"', '"Pagos"'));
  const next = withBody(parts, "# Cobros $& más\n\nCinco intentos.\n\n");
  expect(next).toContain("id: RULE-1\n");
  expect(next).toContain('title: "Cobros $& más"\n');
  expect(next.endsWith("Cinco intentos.\n")).toBe(true);
  expect(nameOf(next, "a/b.md")).toBe("Cobros $& más");
});

it("leaves a title that was not its heading alone", () => {
  const parts = fileParts(file.replace("# Pagos", "# Otra"));
  expect(withBody(parts, "# Nueva\n\nX")).toContain('title: "Pagos"');
});

it("reads a file without a head, and with the line ends of Windows", () => {
  expect(fileParts("Solo texto")).toEqual({ head: "", body: "Solo texto" });
  expect(nameOf("Solo texto", "a/reglas.md")).toBe("reglas");
  expect(fileParts("---\r\ntype: rule\r\n---\r\n\r\nHola").body).toBe("Hola");
});

it("takes a document out by saying that it no longer holds", () => {
  const out = retired(file);
  expect(out).toContain("id: RULE-1\n");
  expect(out.match(/^status:.*$/gmu)).toEqual(["status: ARCHIVED"]);
  expect(out).toContain("Tres intentos.");
  // Written on Windows too: two of them would make the file unreadable.
  expect(
    retired(file.replaceAll("\n", "\r\n")).match(/^status:/gmu),
  ).toHaveLength(1);
  expect([isRetired(file), isRetired(out)]).toEqual([false, true]);
  expect(isRetired(restored(out))).toBe(false);
  expect(restored(out).match(/^status:.*$/gmu)).toEqual(["status: ACTIVE"]);
  expect(retired("Texto")).toBe("---\nstatus: ARCHIVED\n---\n\nTexto");
});
