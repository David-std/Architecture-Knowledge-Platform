import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthorActionState } from "./authoring-types";
import { AuthoringForm } from "./authoring-form";

const states = vi.hoisted(() => ({ queue: [] as unknown[] }));
vi.mock("./actions", () => ({
  sendAuthorDocument: "/send",
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [states.queue.shift(), "/action", false],
}));

const render = (state: AuthorActionState) => {
  states.queue = [state];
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

  it("starts as text that nobody has received, one step from its review", () => {
    const html = render({ phase: "EDITING" });
    expect(html).toContain('<li aria-current="step">1. Escribir</li>');
    expect(html).toContain("Enviar a revisión</button>");
    expect(html).toContain("Formulario");
    expect(html).not.toContain("borrador guardado");
  });

  it("shows a sent proposal as waiting, never as approved", () => {
    const html = render({ phase: "SUBMITTED", reviewId: "r-1" });
    expect(html).toContain("Espera aprobación");
    expect(html).toContain('href="/reviews/r-1"');
    expect(html).not.toContain("Enviar a revisión</button>");
    expect(html).not.toContain("is-approved");
  });

  it("says that it was not sent and keeps the form", () => {
    const html = render({ phase: "ERROR", message: "X" });
    expect(html).toContain("No se pudo enviar: X");
    expect(html).toContain("Enviar a revisión</button>");
  });
});
