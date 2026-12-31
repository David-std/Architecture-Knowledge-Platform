import { localized, t } from "./i18n";
import { asRecord, asRecords, asStrings } from "./review-manifest";

/** One thing to look at before approving a proposal, all of it in words. */
export interface ReviewWarning {
  /** The reason in a few words, to go beside the warning mark. */
  short: string;
  what: string;
  why: string | null;
  next: string | null;
  /** The exact piece of text it is about. */
  excerpt: string | null;
  severity: "ERROR" | "WARNING";
  path: string | null;
  code: string | null;
  /** As the API wrote it. */
  message: string | null;
}

type Words = Pick<ReviewWarning, "short" | "what" | "why" | "next">;

/** What each automatic check found, by its code. */
const ISSUES: Readonly<Record<string, Words>> = localized(() => ({
  CONTENT_TOO_THIN: {
    short: t("Muy poco texto"),
    what: t("El documento dice muy poco para servir como conocimiento."),
    why: t("Quien pregunte no encontrará en él una respuesta."),
    next: t("Pide que se complete, o recházalo si no aporta nada."),
  },
  FRONTMATTER_PARSE: {
    short: t("Ficha ilegible"),
    what: t("La ficha del principio, entre guiones, no se puede leer."),
    why: t("Sin ella no se sabe qué tipo de documento es ni a qué se refiere."),
    next: t("Solicita cambios para que se corrija la ficha."),
  },
  FRONTMATTER_SCHEMA: {
    short: t("Ficha incompleta"),
    what: t("A la ficha del principio le falta un dato o no es válido."),
    why: t("Sin ella no se sabe qué tipo de documento es ni a qué se refiere."),
    next: t("Solicita cambios para que se corrija la ficha."),
  },
  TRUST_ESCALATION_FORBIDDEN: {
    short: t("Se da por comprobado"),
    what: t(
      "El documento se declara a sí mismo «atestiguado», y eso solo lo decide una persona.",
    ),
    why: t("Se citaría con más autoridad de la que tiene."),
    next: t("Solicita cambios para que se quite esa declaración."),
  },
  UNSAFE_ACTIVE_MARKUP: {
    short: t("Código en el texto"),
    what: t("El texto contiene código que podría ejecutarse."),
    why: t("Podría actuar en el equipo de quien abra el documento."),
    next: t("No lo apruebes así: solicita que se quite."),
  },
  ACTIVE_MARKUP_MADE_INERT: {
    short: t("Código en el texto"),
    what: t(
      "La fuente tenía código que podría ejecutarse. Se lee igual, pero ya no hace nada.",
    ),
    why: t(
      "Es normal en apuntes de programación; en otro documento puede ser un intento de engaño.",
    ),
    next: t("Mira el fragmento y comprueba que forma parte de lo que explica."),
  },
  SOURCE_WITHOUT_TEXT: {
    short: t("Sin texto legible"),
    what: t("No se pudo leer ningún texto en el archivo."),
    why: t("Aunque se apruebe, nadie lo encontrará por lo que dice."),
    next: t(
      "Abre el original. Si es importante, añade una copia más nítida o escribe lo que muestra.",
    ),
  },
  SOURCE_READ_WITH_DOUBTS: {
    short: t("Leído con dudas"),
    what: t("Algunas palabras de una imagen se leyeron con poca seguridad."),
    why: t("Un nombre o una cifra mal leídos se citarían como ciertos."),
    next: t("Compara el texto con el original, sobre todo nombres y cifras."),
  },
  SOURCE_PAGES_UNREADABLE: {
    short: t("Páginas sin leer"),
    what: t("Hay páginas con un texto que no se pudo leer."),
    why: t(
      "Se guardan como imagen y no se inventa lo que dicen. Se encuentran por su aspecto, si la búsqueda por imagen está encendida.",
    ),
    next: t(
      "Ábrelas en el original. Si importan, añade una copia más nítida de ellas.",
    ),
  },
  SOURCE_PAGES_READ_WITH_DOUBTS: {
    short: t("Páginas leídas con dudas"),
    what: t("Algunas páginas se leyeron con poca seguridad."),
    why: t("Un nombre o una cifra mal leídos se citarían como ciertos."),
    next: t("Compáralas con el original, sobre todo nombres y cifras."),
  },
  SOURCE_PAGES_WITH_MORE_THAN_TEXT: {
    short: t("Páginas con algo más"),
    what: t(
      "Algunas páginas muestran algo que no está en lo leído: un dibujo, una mancha o letras demasiado borrosas.",
    ),
    why: t("Quien pregunte por eso no lo encontrará en el texto."),
    next: t(
      "Míralas en el original. Si falta algo escrito, corrígelo o añade una copia más nítida.",
    ),
  },
}));

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** In the console's words when it knows the code; else as the API wrote it. */
function issueWarning(issue: Record<string, unknown>): ReviewWarning {
  const code = text(issue.code);
  const message = text(issue.message);
  const pages = text(issue.pages);
  const words =
    code && Object.hasOwn(ISSUES, code)
      ? ISSUES[code]!
      : {
          short: t("Aviso de la comprobación"),
          what: message ?? code ?? t("Problema sin describir"),
          why: null,
          next: null,
        };
  return {
    ...words,
    what: pages ? `${words.what} ${t`Son estas: ${pages}.`}` : words.what,
    excerpt: text(issue.excerpt),
    severity: issue.severity === "ERROR" ? "ERROR" : "WARNING",
    path: text(issue.path),
    code,
    message,
  };
}

/** What the automatic checks say of a proposal. */
export const issueWarnings = (validation: unknown): ReviewWarning[] =>
  asRecords(asRecord(validation).issues).map(issueWarning);

const EDITION =
  /^(Newer|Older) edition of "(.+)" \((.+)\), (\S+) shared text; approving/u;

const inOrder = (pages: string) =>
  pages
    .split(", ")
    .sort((one, two) => Number(one) - Number(two))
    .join(", ");

/** What was added to a draft after it was written, by what its reason says. */
function reasonWords(reason: string): Words | null {
  const relations = /^Proposed (\d+) entity relations/u.exec(reason);
  if (relations)
    return {
      short: t("Relaciones propuestas por un modelo"),
      what:
        relations[1] === "1"
          ? t("Un modelo añadió una relación entre conceptos.")
          : t`Un modelo añadió ${relations[1]} relaciones entre conceptos.`,
      why: t("Al publicarse cambian lo que aparece junto en las respuestas."),
      next: t("Léelas en el texto y solicita que se quiten las equivocadas."),
    };
  if (reason.startsWith("A model that saw the picture described it"))
    return {
      short: t("Imagen descrita por un modelo"),
      what: t("Un modelo miró la imagen y escribió su descripción."),
      why: t("Puede afirmar algo que la imagen no muestra."),
      next: t("Compara la descripción con el original."),
    };
  const rewritten =
    /^A model that saw the pages wrote again what pages ([\d, ]+) say/u.exec(
      reason,
    );
  if (rewritten)
    return {
      short: t("Páginas corregidas por un modelo"),
      what: t`Un modelo miró las páginas ${inOrder(rewritten[1]!)} y escribió lo que dicen, a continuación de lo que se había leído.`,
      why: t("Puede haber entendido mal un nombre o una cifra."),
      next: t("Compáralas con el original, sobre todo nombres y cifras."),
    };
  const described =
    /^A model that saw the pages says what is drawn on pages ([\d, ]+), after/u.exec(
      reason,
    );
  if (described)
    return {
      short: t("Dibujos descritos por un modelo"),
      what: t`Un modelo miró los dibujos de las páginas ${inOrder(described[1]!)} y escribió lo que muestran, a continuación de su texto.`,
      why: t("Puede afirmar algo que la imagen no muestra."),
      next: t("Compara la descripción con el original."),
    };
  const edition = EDITION.exec(reason);
  if (edition)
    return edition[1] === "Newer"
      ? {
          short: t("Edición más nueva"),
          what: t`Parece una edición más nueva de «${edition[2]}»: comparten el ${edition[4]} del texto.`,
          why: t("Al aprobarla, la anterior queda como sustituida."),
          next: t("Comprueba que de verdad la sustituye."),
        }
      : {
          short: t("Edición más antigua"),
          what: t`Parece una edición más antigua de «${edition[2]}»: comparten el ${edition[4]} del texto.`,
          why: t("Al aprobarla, esta queda como sustituida."),
          next: t("Apruébala solo si quieres conservar las dos."),
        };
  return null;
}

/** What a model or a comparison added to the proposal, in words. */
export const reasonWarnings = (reasons: readonly string[]): ReviewWarning[] =>
  [...new Set(reasons)].flatMap((reason) => {
    const words = reasonWords(reason);
    return words
      ? [
          {
            ...words,
            excerpt: null,
            severity: "WARNING" as const,
            path: null,
            code: null,
            message: reason,
          },
        ]
      : [];
  });

/** The reasons of every change of a proposal. */
export const changeReasons = (impact: unknown): string[] =>
  asRecords(asRecord(impact).proposedChanges).flatMap((change) =>
    asStrings(change.reasons),
  );

/** Each different reason once, for where there is room for a few words. */
export const shortWarnings = (warnings: readonly ReviewWarning[]): string[] => [
  ...new Set(warnings.map(({ short }) => short)),
];

const pageList = (pages: number[]): string => {
  const shown = pages.slice(0, 12).join(", ");
  return pages.length > 12 ? `${shown}…` : shown;
};

/**
 * What the models of the space had to add to a proposal and did not: nobody
 * was chosen, it is still coming, it may not be sent there, or it failed.
 */
export function modelWorkWarnings(compilation: unknown): ReviewWarning[] {
  const done = asRecord(compilation);
  const warning = (
    short: string,
    what: string,
    next: string,
    pages: string | null = null,
  ): ReviewWarning => ({
    short,
    what,
    why: null,
    next,
    excerpt: pages ? t`Páginas: ${pages}` : null,
    severity: "WARNING",
    path: null,
    code: null,
    message: null,
  });
  const choose = t(
    "Quien administra puede elegirlo en Administración → Modelos → Lector de imágenes: esta propuesta se completa sola.",
  );
  const comes = t(
    "Espera a que llegue: si la apruebas ahora, se publica sin eso.",
  );
  const compare = t("Compáralo con el original antes de decidir.");
  const found: ReviewWarning[] = [];

  const picture = asRecord(done.imageReading).status;
  const undescribed = t("Imagen sin describir");
  if (picture === "NOT_CONFIGURED")
    found.push(
      warning(
        undescribed,
        t(
          "Nadie ha descrito esta imagen: solo se guardaron las palabras sueltas que se reconocieron en ella.",
        ),
        choose,
      ),
    );
  else if (picture === "WAITING")
    found.push(
      warning(
        undescribed,
        t("La descripción de esta imagen todavía no ha llegado."),
        comes,
      ),
    );
  else if (picture === "WITHHELD")
    found.push(
      warning(
        undescribed,
        t(
          "Esta imagen no se envió a describir: quien la subió puso límites que ese modelo no cumple.",
        ),
        compare,
      ),
    );
  else if (picture === "FAILED")
    found.push(
      warning(
        undescribed,
        t("El modelo no pudo describir esta imagen."),
        compare,
      ),
    );

  const reading = asRecord(done.pageReading);
  const pages = asRecords(reading.pages);
  const numbers = (list: Record<string, unknown>[]) =>
    pageList(
      list
        .map(({ page }) => Number(page))
        .filter(Number.isSafeInteger)
        .sort((one, two) => one - two),
    );
  const unchecked = t("Páginas sin comprobar");
  const isDrawing = ({ found: what }: Record<string, unknown>) =>
    what === "DRAWING";
  if (reading.status === "NOT_CONFIGURED" && pages.length)
    found.push(
      warning(
        unchecked,
        t(
          "El lector dudó de algunas páginas, y no hay un modelo elegido para mirarlas.",
        ),
        choose,
        numbers(pages),
      ),
    );
  else if (reading.status === "WITHHELD" && pages.length)
    found.push(
      warning(
        unchecked,
        t(
          "Las páginas dudosas no se enviaron al modelo: quien subió el documento puso límites que ese modelo no cumple.",
        ),
        compare,
        numbers(pages),
      ),
    );
  else if (reading.status === "WAITING") {
    const waiting = pages.filter(({ outcome }) => !outcome);
    const doubtful = waiting.filter((page) => !isDrawing(page));
    const drawings = waiting.filter(isDrawing);
    const assistant = reading.model === "assistant";
    if (doubtful.length)
      found.push(
        warning(
          t("Páginas en revisión"),
          assistant
            ? t(
                "Las páginas dudosas esperan a un asistente: pídele al tuyo que haga el trabajo pendiente de AKP.",
              )
            : t("El modelo todavía está mirando las páginas dudosas."),
          comes,
          numbers(doubtful),
        ),
      );
    if (drawings.length)
      found.push(
        warning(
          t("Dibujos por describir"),
          assistant
            ? t(
                "Los dibujos de algunas páginas esperan a un asistente: pídele al tuyo que haga el trabajo pendiente de AKP.",
              )
            : t("El modelo todavía está describiendo los dibujos."),
          comes,
          numbers(drawings),
        ),
      );
  }
  const failed = pages.filter(({ outcome }) => outcome === "FAILED");
  if (failed.length)
    found.push(
      warning(
        unchecked,
        t("El modelo no pudo con algunas páginas."),
        compare,
        numbers(failed),
      ),
    );
  if (Number(reading.left) > 0 && reading.status !== "NOT_CONFIGURED")
    found.push(
      warning(
        unchecked,
        t`Hay ${Number(reading.left)} páginas dudosas más de las que se revisan en un documento.`,
        compare,
      ),
    );

  const relations = asRecord(done.relationExtraction).status;
  if (relations === "FAILED" || relations === "UNAVAILABLE")
    found.push(
      warning(
        t("Sin relaciones"),
        t("El modelo que busca las relaciones del documento no respondió."),
        t(
          "Míralo en Administración → Modelos. Puedes aprobarla igual y pedirlas después allí.",
        ),
      ),
    );
  else if (relations === "WAITING")
    found.push(
      warning(
        t("Relaciones en camino"),
        t("Un asistente tiene pendiente buscar las relaciones del documento."),
        comes,
      ),
    );
  return found;
}
