import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorActionState } from "./authoring-types";
import { AuthoringForm } from "./authoring-form";

const states = vi.hoisted(() => ({ queue: [] as unknown[] }));
vi.mock("./actions", () => ({
  saveAuthorDraft: "/save",
  submitAuthorReview: "/submit",
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [states.queue.shift(), "/action", false],
}));

const editing: AuthorActionState = { phase: "EDITING" };
const saved: AuthorActionState = {
  phase: "SAVED",
  reviewId: "11111111-1111-4111-8111-111111111111",
  headCommit: "a".repeat(40),
  message: "Borrador guardado y validado.",
};
const render = (save: AuthorActionState, submit: AuthorActionState) => {
  states.queue = [save, submit];
  return renderToStaticMarkup(
    h(AuthoringForm, {
      vaults: [{ id: "v", space_id: "s", vault_key: "pagos", name: "Pagos" }],
    }),
  );
};

describe("the states of a proposal", () => {
  beforeEach(() => {
    states.queue = [];
  });

  it("starts as text that nobody has received and says what is missing", () => {
    const html = render(editing, editing);
    expect(html).toContain('<li aria-current="step">1. Escribir</li>');
    expect(html).toContain("Guardar borrador</button>");
    expect(html).toContain("el código (id), el título, el contenido");
    expect(html).not.toContain("Enviar a revisión</button>");
  });

  it("shows a saved draft as not sent, with sending as the next step", () => {
    const html = render(saved, editing);
    expect(html).toContain("Borrador sin enviar");
    expect(html).toContain("Enviar a revisión</button>");
    expect(html).toContain('name="reviewId" value="11111111');
    expect(html).not.toContain("Guardar borrador</button>");
    expect(html).not.toContain("is-approved");
  });

  it("shows a sent proposal as waiting, never as approved", () => {
    const html = render(saved, { phase: "SUBMITTED", reviewId: "r-1" });
    expect(html).toContain("Espera aprobación");
    expect(html).toContain('href="/reviews/r-1"');
    expect(html).not.toContain("Enviar a revisión</button>");
    expect(html).not.toContain("is-approved");
  });

  it("keeps the saved draft visible when sending fails", () => {
    const html = render(saved, { phase: "ERROR", message: "X" });
    expect(html).toContain("No se pudo enviar: X");
    expect(html).toContain("Enviar a revisión</button>");
  });
});
