import { describe, expect, it } from "vitest";
import {
  buildS2PartialLexicalTsqueryParameter,
  S2_PARTIAL_LEXICAL_QUERY_PROFILE,
} from "../src/s2-partial-lexical-candidate-query.js";
import { s2NativeLexicalContentTerms } from "../src/s2-native-lexical-window.js";

describe("G17 bounded PostgreSQL partial-lexical query VALUE, evaluation-only", () => {
  it("preserves original Spanish accents for PostgreSQL simple FTS", () => {
    const result = buildS2PartialLexicalTsqueryParameter(
      "¿Cuándo empezó el Perú a utilizar calibración óptica?",
    );
    expect(result).toMatchObject({
      status: "READY",
      profile: S2_PARTIAL_LEXICAL_QUERY_PROFILE,
      sourceAuthorizationChecked: false,
      evidenceAdmitted: false,
      productionEnabled: false,
      maximumSqlCandidates: 200,
      minimumDistinctNativeTermMatchesAfterSql: 2,
    });
    if (result.status !== "READY") throw new Error("EXPECTED_READY");
    expect(result.tsqueryParameter).toContain("perú");
    expect(result.tsqueryParameter).toContain("calibración");
    expect(result.tsqueryParameter).toContain("óptica");
    expect(result.tsqueryParameter).not.toContain("cuándo");
    expect(result.tsqueryParameter).not.toContain(" | el ");
    expect(result.tokenCount).toBe(5);
  });
  it("agrees with native content-stopword filtering without losing accented SQL terms", () => {
    const query = "Según el informe, ¿qué cámaras registró el observatorio?";
    const native = new Set(s2NativeLexicalContentTerms(query));
    const result = buildS2PartialLexicalTsqueryParameter(query);
    expect(native.has("camaras")).toBe(true);
    expect(native.has("segun")).toBe(false);
    expect(result.status).toBe("READY");
    if (result.status !== "READY") throw new Error("EXPECTED_READY");
    expect(result.tsqueryParameter).toContain("cámaras");
    expect(result.tsqueryParameter).not.toContain("según");
  });
  it("generates only sanitized operator-separated lexemes, never SQL text", () => {
    const result = buildS2PartialLexicalTsqueryParameter(
      "cuánto motor ); DROP TABLE vaults; -- ' OR privileged :*! rover",
    );
    expect(result.status).toBe("READY");
    if (result.status !== "READY") throw new Error("EXPECTED_READY");
    expect(result.tsqueryParameter).toMatch(
      /^[\p{L}\p{N}]+(?: \| [\p{L}\p{N}]+)*$/u,
    );
    expect(result.tsqueryParameter).not.toContain(";");
    expect(result.tsqueryParameter).not.toContain("'");
    expect(result.tsqueryParameter).not.toContain("*");
    expect(result.tsqueryParameter).not.toContain("--");
    expect(result.tsqueryParameter).not.toContain(")");
    expect(result.sourceAuthorizationChecked).toBe(false);
  });
  it("rejects overlength or excessively broad unique questions", () => {
    expect(
      buildS2PartialLexicalTsqueryParameter("word ".repeat(500)),
    ).toMatchObject({
      status: "NO_QUERY",
      reason: "QUESTION_TOO_LONG",
    });
    const wide = Array.from({ length: 35 }, (_, i) => `term${i}`).join(" ");
    expect(buildS2PartialLexicalTsqueryParameter(wide)).toMatchObject({
      status: "NO_QUERY",
      reason: "TOO_MANY_TERMS",
    });
  });
  it("rejects questions containing only stopwords or non-word characters", () => {
    expect(
      buildS2PartialLexicalTsqueryParameter("¿qué es y cómo?"),
    ).toMatchObject({
      status: "NO_QUERY",
      reason: "NO_CONTENT_TERMS",
    });
    expect(buildS2PartialLexicalTsqueryParameter("🛰️ 🛰️ ‼")).toMatchObject({
      status: "NO_QUERY",
      reason: "NO_CONTENT_TERMS",
    });
  });
  it("does not permit an invalid non-string question to produce an SQL parameter", () => {
    expect(
      buildS2PartialLexicalTsqueryParameter(null as unknown as string),
    ).toMatchObject({ status: "NO_QUERY", reason: "INVALID_QUESTION" });
  });
  it("deduplicates terms without changing authored order", () => {
    const result = buildS2PartialLexicalTsqueryParameter(
      "Orion orion ORION sensor sensor",
    );
    expect(result.status).toBe("READY");
    if (result.status !== "READY") throw new Error("EXPECTED_READY");
    expect(result.tsqueryParameter).toBe("orion | sensor");
    expect(result.tokenCount).toBe(2);
  });
  it("allows a single specific term with a feasible one-term downstream gate", () => {
    const result = buildS2PartialLexicalTsqueryParameter("termómetro");
    expect(result).toMatchObject({
      status: "READY",
      tokenCount: 1,
      minimumDistinctNativeTermMatchesAfterSql: 1,
    });
  });
  it("rejects long query lexemes instead of expanding unlimited FTS candidate work", () => {
    const result = buildS2PartialLexicalTsqueryParameter(
      "m".repeat(100) + " medición corta",
    );
    expect(result.status).toBe("READY");
    if (result.status !== "READY") throw new Error("EXPECTED_READY");
    expect(result.tsqueryParameter).toBe("medición | corta");
  });
  it("is deterministic and carries no source identity, rank evidence, or model approval", () => {
    const a = buildS2PartialLexicalTsqueryParameter(
      "¿Cuál vehículo posee cámara?",
    );
    const b = buildS2PartialLexicalTsqueryParameter(
      "¿Cuál vehículo posee cámara?",
    );
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      sourceAuthorizationChecked: false,
      evidenceAdmitted: false,
      productionEnabled: false,
    });
    expect(JSON.stringify(a)).not.toContain("vault");
    expect(JSON.stringify(a)).not.toContain("sourceSha256");
  });
});
