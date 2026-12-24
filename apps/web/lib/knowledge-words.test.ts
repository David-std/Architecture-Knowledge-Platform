import { describe, expect, it } from "vitest";
import {
  dateText,
  derivationLabel,
  documentTypeLabel,
  mediaLabel,
  nameFromPath,
  relationLabel,
  sourceState,
  validityState,
} from "./knowledge-words";

describe("knowledge words", () => {
  it("names known codes and says unknown ones with their own name", () => {
    expect(documentTypeLabel("rule")).toBe("Regla");
    expect(documentTypeLabel("runbook")).toBe("Runbook");
    expect(relationLabel("CALLS")).toBe("llama a");
    expect(relationLabel("team_specific")).toBe("Team specific");
    expect(sourceState("SUPERSEDED").label).toBe("Sustituida por otra versión");
    expect(derivationLabel("MODEL_INFERRED")).toBe("Propuesta por un modelo");
  });

  it("does not call a document current when nothing says so", () => {
    expect(validityState("ACTIVE", "CURRENT").label).toBe("Vigente");
    expect(validityState("ACTIVE").label).toBe("Vigente");
    expect(validityState("ACTIVE", "STALE_PENDING_REVIEW").label).toBe(
      "Puede estar anticuado",
    );
    expect(validityState("SUPERSEDED", "CURRENT").tone).toBe("critical");
  });

  it("says what a file is without its MIME type", () => {
    expect(mediaLabel("application/pdf")).toBe("PDF");
    expect(mediaLabel("text/plain; charset=utf-8")).toBe("Texto");
    expect(mediaLabel(undefined)).toBe("Archivo de otro tipo");
  });

  it("treats the empty object some lists send as a missing date", () => {
    expect(dateText({})).toBeNull();
    expect(dateText("not a date")).toBeNull();
    expect(dateText("2026-12-22T16:44:26.452Z")).toBe(
      "2026-12-22T16:44:26.452Z",
    );
  });

  it("reads a name from a path and never returns nothing", () => {
    expect(nameFromPath("managed/reglas/reintentos-repartidos.md")).toBe(
      "Reintentos repartidos",
    );
    expect(nameFromPath("---.md")).toBe("---.md");
  });
});
