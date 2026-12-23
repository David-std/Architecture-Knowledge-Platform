import { localized, t } from "./i18n";
/** What the API says is missing from a result, in the console's words. */
const LIMITS: ReadonlyArray<readonly [start: string, text: string]> = localized(
  () => [
    [
      t("No source-backed material matched"),
      t("Ningún documento con una fuente enlazada responde a esta búsqueda."),
    ],
    [
      t("No supported material matched"),
      t("Nada de lo encontrado se pudo confirmar para esta búsqueda."),
    ],
    [
      t("No source or evidence citation matched"),
      t("Ningún resultado tiene una fuente o un pasaje que se pueda citar."),
    ],
    [
      t("Highest-ranked query-supported material omitted"),
      t(
        "El mejor resultado no cupo entero en el contexto que reciben los agentes.",
      ),
    ],
    [
      t("Highest-ranked query-supported material truncated"),
      t(
        "El mejor resultado se recortó en el contexto que reciben los agentes.",
      ),
    ],
    [
      t("All matched material was omitted"),
      t("Lo encontrado no cupo en el contexto que reciben los agentes."),
    ],
    [
      t("Some source citations are available only"),
      t("Algunas citas solo están en el contexto completo."),
    ],
  ],
);

/** A limit the console does not know is shown as the API wrote it. */
export const packetLimit = (text: string): string =>
  LIMITS.find(([start]) => text.startsWith(start))?.[1] ?? text;
