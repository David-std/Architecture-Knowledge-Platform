/** Presentation rules for POST /v1/answer results in the Web. */

export type AnswerStatus =
  | "ANSWERED"
  | "ABSTAINED"
  | "NO_CANDIDATES"
  | "WRITER_REJECTED"
  | "WRITER_UNAVAILABLE"
  | "ACCESS_DENIED"
  | "FAILED";

export interface AnswerCitation {
  passageId: string;
  documentId: string;
  vaultId: string;
  unitId: string | null;
  path: string;
  revision: string;
  startUtf16: number;
  endUtf16: number;
  passageSha256: string;
  trust: string;
  lifecycle: string;
  /** Advisory screening of the cited revision for attempts to control agents. */
  screening?: {
    outcome: "CLEAR" | "FLAGGED" | "NOT_SCREENED";
    reason?: string;
  };
  /** Exact cited text, attached by the Web route when the revision matches. */
  text?: string;
}

export interface AnswerResult {
  status: AnswerStatus;
  answer: string | null;
  claims: { text: string; citation: AnswerCitation }[];
  evidence: AnswerCitation[];
  warnings?: string[];
  timings?: { totalMs: number; writerCalls: number };
}

export interface NumberedSource extends AnswerCitation {
  number: number;
}

const spanKey = (c: AnswerCitation) =>
  `${c.documentId}:${c.revision}:${c.startUtf16}:${c.endUtf16}`;

/**
 * Gives every distinct cited span one number, in first-citation order, and
 * maps each claim to it. Sources that were retrieved but not cited are not
 * numbered: the panel shows what the answer rests on.
 */
export function numberCitations(result: AnswerResult): {
  claims: { text: string; source: number }[];
  sources: NumberedSource[];
} {
  const numbers = new Map<string, NumberedSource>();
  const claims = result.claims.map((claim) => {
    const key = spanKey(claim.citation);
    let source = numbers.get(key);
    if (!source) {
      source = { ...claim.citation, number: numbers.size + 1 };
      numbers.set(key, source);
    }
    return { text: claim.text, source: source.number };
  });
  return { claims, sources: [...numbers.values()] };
}

const REVIEWED = new Set(["HUMAN_REVIEWED", "ATTESTED"]);

/** Whether a screener or reviewer flagged the cited document. */
export function isFlagged(
  citation: Pick<AnswerCitation, "screening">,
): boolean {
  return citation.screening?.outcome === "FLAGGED";
}

export function isReviewed(trust: string): boolean {
  return REVIEWED.has(trust);
}

export function trustLabel(trust: string): string {
  switch (trust) {
    case "ATTESTED":
      return "Atestiguado";
    case "HUMAN_REVIEWED":
      return "Revisado";
    case "MACHINE_SUPPORTED":
      return "Sin revisar";
    case "UNVERIFIED":
      return "Sin verificar";
    default:
      return trust;
  }
}

/** What to tell the person when there is no answer text. */
export function statusMessage(status: AnswerStatus): string {
  switch (status) {
    case "ANSWERED":
      return "";
    case "ABSTAINED":
      return "Las fuentes encontradas no respaldan una respuesta completa, así que no se responde. Prueba a reformular o a incluir fuentes sin revisar.";
    case "NO_CANDIDATES":
      return "No hay fuentes autorizadas que coincidan con la pregunta en esta base de conocimiento.";
    case "WRITER_REJECTED":
      return "El modelo devolvió una respuesta que no cumple el formato citado; se descarta en lugar de mostrarla sin citas.";
    case "WRITER_UNAVAILABLE":
      return "El modelo que redacta las respuestas no está disponible o tardó demasiado. Revisa Integraciones › Modelos.";
    case "ACCESS_DENIED":
      return "No tienes acceso a esta base de conocimiento.";
    case "FAILED":
      return "No se pudo completar la consulta. Inténtalo de nuevo.";
  }
}
