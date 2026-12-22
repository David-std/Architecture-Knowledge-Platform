/** What the API says is missing from a result, in the console's words. */
const LIMITS: ReadonlyArray<readonly [start: string, text: string]> = [
  [
    "No source-backed material matched",
    "Ningún documento con una fuente enlazada responde a esta búsqueda.",
  ],
  [
    "No supported material matched",
    "Nada de lo encontrado se pudo confirmar para esta búsqueda.",
  ],
  [
    "No source or evidence citation matched",
    "Ningún resultado tiene una fuente o un pasaje que se pueda citar.",
  ],
  [
    "Highest-ranked query-supported material omitted",
    "El mejor resultado no cupo entero en el contexto que reciben los agentes.",
  ],
  [
    "Highest-ranked query-supported material truncated",
    "El mejor resultado se recortó en el contexto que reciben los agentes.",
  ],
  [
    "All matched material was omitted",
    "Lo encontrado no cupo en el contexto que reciben los agentes.",
  ],
  [
    "Some source citations are available only",
    "Algunas citas solo están en el contexto completo.",
  ],
];

/** A limit the console does not know is shown as the API wrote it. */
export const packetLimit = (text: string): string =>
  LIMITS.find(([start]) => text.startsWith(start))?.[1] ?? text;
