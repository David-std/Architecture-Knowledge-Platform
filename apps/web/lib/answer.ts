import type { UnderstoodQuery } from "./search-words";
import { locale, t } from "./i18n";
/** Presentation rules for the results of POST /v1/answer in the Web. */

export type AnswerStatus =
  | "ANSWERED"
  | "ABSTAINED"
  | "NO_CANDIDATES"
  | "WRITER_REJECTED"
  | "WRITER_UNAVAILABLE"
  /** The space made all the paid calls it allows itself in a month. */
  | "LIMIT_REACHED"
  /** This server does not write answers. */
  | "TURNED_OFF"
  | "OVERVIEW_UNAVAILABLE"
  /** Left for the assistant of whoever asked. */
  | "AWAITING_ASSISTANT"
  /** Being written now, asked from here or from another window. */
  | "RUNNING"
  | "ACCESS_DENIED"
  | "FAILED";

export interface AnswerCitation {
  passageId: string;
  documentId: string;
  vaultId: string;
  unitId: string | null;
  path: string;
  /** Title of the cited document, when the Web route attaches it. */
  title?: string;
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
  /** Present when the answer read the knowledge as of an earlier time. */
  asOf?: { requested: string; revision: string; committedAt: string };
  /** Present when the question had slips that were corrected. */
  understood?: UnderstoodQuery;
  /** With OVERVIEW_UNAVAILABLE: why, in the question's language. */
  message?: string;
  /** With an overview answer: the themes it read and how much it covered. */
  overview?: {
    coverage: "ALL" | "PARTIAL";
    note: string;
    themes: {
      themeKey: string;
      title: string | null;
      statementsUsed: number;
    }[];
  };
}

export type AnswerMode = "STANDARD" | "OVERVIEW";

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
      return t("Atestiguado");
    case "HUMAN_REVIEWED":
      return t("Revisado");
    case "MACHINE_SUPPORTED":
      return t("Sin revisar");
    case "UNVERIFIED":
      return t("Sin verificar");
    default:
      return trust;
  }
}

export interface AnswerProblem {
  title: string;
  /** What happened and what to do next. */
  meaning: string;
  action: string;
}

/** What to tell the person when there is no answer text. */
export function answerProblem(
  status: Exclude<AnswerStatus, "ANSWERED">,
): AnswerProblem {
  switch (status) {
    case "ABSTAINED":
      return {
        title: t("No hay una respuesta que se pueda citar"),
        meaning: t(
          "Se encontraron documentos relacionados, pero ninguno respalda una respuesta completa. Por eso no se responde.",
        ),
        action: t(
          "Haz una pregunta más concreta, lee los pasajes encontrados o añade una fuente que trate el tema.",
        ),
      };
    case "NO_CANDIDATES":
      return {
        title: t("No se encontró nada sobre esto"),
        meaning: t(
          "No hay fuentes autorizadas que coincidan con la pregunta en esta base.",
        ),
        action: t(
          "Prueba con otras palabras, elige otra base o añade una fuente que trate el tema.",
        ),
      };
    case "WRITER_REJECTED":
      return {
        title: t("La respuesta se descartó"),
        meaning: t(
          "El modelo redactó un texto sin las citas exigidas. No se muestra porque no se podría comprobar.",
        ),
        action: t(
          "Vuelve a preguntar o lee los pasajes encontrados en Buscar.",
        ),
      };
    case "TURNED_OFF":
      return {
        title: t("Este servidor no redacta respuestas"),
        meaning: t("Quien lo instaló las dejó apagadas."),
        action: t("Puedes leer los pasajes en Buscar."),
      };
    case "LIMIT_REACHED":
      return {
        title: t("Se alcanzó el límite de este mes"),
        meaning: t(
          "Este espacio ya hizo todas las llamadas a modelos de pago que se permite al mes.",
        ),
        action: t(
          "Puedes leer los pasajes en Buscar. Quien administra puede subir el límite en Modelos.",
        ),
      };
    case "WRITER_UNAVAILABLE":
      return {
        title: t("Ahora mismo no se puede redactar la respuesta"),
        meaning: t(
          "El modelo que redacta no está disponible o tardó demasiado. No dice nada sobre si la respuesta existe.",
        ),
        action: t(
          "Vuelve a intentarlo en unos minutos. Si sigue igual, avisa a quien administra: puede que haya caducado la clave o ya no esté el modelo. Mientras tanto puedes leer los pasajes en Buscar.",
        ),
      };
    // The page waits for it instead of showing it.
    case "RUNNING":
    case "AWAITING_ASSISTANT":
    case "OVERVIEW_UNAVAILABLE":
      return {
        title: t("El panorama general no está disponible en esta base"),
        meaning: t("Esta base no tiene temas preparados para responder así."),
        action: t("Puedes hacer la misma pregunta como pregunta puntual."),
      };
    case "ACCESS_DENIED":
      return {
        title: t("No tienes acceso a esta base"),
        meaning: t("La consulta no se hizo."),
        action: t(
          "Elige otra base o pide acceso a quien administra el equipo.",
        ),
      };
    case "FAILED":
      return {
        title: t("No se pudo completar la consulta"),
        meaning: t("Hubo un error y no se obtuvo respuesta."),
        action: t("Inténtalo de nuevo. Tu pregunta sigue escrita."),
      };
  }
}

/** What was asked and how, kept with its answer. */
export interface AskedQuestion {
  question: string;
  vaultName: string;
  mode: AnswerMode;
  language: "es" | "en";
  reviewedOnly: boolean;
  asOfDate: string;
}

/** The options that were not the usual ones, in words, for the answer. */
export function changedOptions(
  asked: Pick<AskedQuestion, "mode" | "language" | "reviewedOnly" | "asOfDate">,
): string[] {
  const asOf = asOfFromDate(asked.asOfDate);
  return [
    ...(asked.mode === "OVERVIEW" ? [t("como panorama general")] : []),
    ...(asked.language === "en" ? [t("con la pregunta en inglés")] : []),
    ...(asOf ? [t`según lo aprobado al ${asOfLabel(asOf)}`] : []),
    ...(asked.reviewedOnly ? [] : [t("incluyendo documentos sin revisar")]),
  ];
}

/**
 * The as-of instant for a date picked in the browser: the end of that day in
 * UTC, so documents approved that day count. Anything but YYYY-MM-DD is
 * ignored (no as-of).
 */
export function asOfFromDate(date: unknown): string | undefined {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(date))
    return undefined;
  const instant = new Date(`${date}T23:59:59.999Z`);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}

/** "1 de marzo de 2026" for an ISO time, in the operator's language. */
export function asOfLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(locale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
