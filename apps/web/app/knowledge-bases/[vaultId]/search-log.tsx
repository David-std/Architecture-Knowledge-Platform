import { t } from "../../../lib/i18n";
import { Icon, type IconName } from "../../components/icons";

/** What one search did, in the figures the API gives of it. */
export interface SearchWork {
  totalMs: number;
  checkMs: number;
  readMs: number;
  candidates: number;
  confirmedByRules: number;
  confirmed: number;
  /** Confirmed by the rules and taken back when they were read. */
  heldBack: number;
  read: number;
  moved: number;
}

const seconds = (ms: number) =>
  ms < 100 ? `${Math.max(0, ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

/**
 * How a search works, step by step: before the first question, what each step
 * is for; after it, what it did and how long it took.
 */
export function SearchLog({
  ran,
}: {
  ran?: { work: SearchWork; channels: readonly string[]; warnings: string[] };
}) {
  const work = ran?.work;
  const channels = new Set(ran?.channels);
  const ways = [
    [
      t("Palabras"),
      ["lexical", "lexical-complete", "exact", "alias"].some((name) =>
        channels.has(name),
      ),
    ],
    [t("Significado"), channels.has("vector")],
    [t("Relaciones"), channels.has("graph") || channels.has("entity_graph")],
  ] as const;
  const steps: Array<{
    icon: IconName;
    name: string;
    about: string;
    ms?: number;
    more?: React.ReactNode;
  }> = [
    {
      icon: "search",
      name: t("Buscar"),
      about: work
        ? work.candidates === 1
          ? t("Encontró un pasaje que podría servir.")
          : t`Encontró ${work.candidates} pasajes que podrían servir.`
        : t("Por las palabras, por el significado y por las relaciones."),
      ...(work
        ? {
            ms: Math.max(0, work.totalMs - work.checkMs - work.readMs),
            more: (
              <ul className="ways">
                {ways.map(([name, used]) => (
                  <li key={name} className={used ? "is-used" : undefined}>
                    <Icon name={used ? "approved" : "less"} size={12} />
                    {name}
                    <span className="visually-hidden">
                      {used ? t(", se usó") : t(", no se usó")}
                    </span>
                  </li>
                ))}
              </ul>
            ),
          }
        : {}),
    },
    {
      icon: "quality",
      name: t("Comprobar"),
      about: work
        ? t`Las reglas vieron la respuesta en ${work.confirmedByRules} de ellos.`
        : t(
            "Unas reglas miran qué pasajes contienen de verdad lo que se pide.",
          ),
      ...(work ? { ms: work.checkMs } : {}),
    },
    {
      icon: "record",
      name: t("Leer los primeros"),
      about: work
        ? work.read
          ? t`Leyó ${work.read} con la pregunta delante: movió ${work.moved} de sitio, retiró ${work.heldBack} confirmaciones y confirmó ${work.confirmed - work.confirmedByRules + work.heldBack} más.`
          : t("Este servidor no tiene activada la lectura.")
        : t(
            "Un modelo pequeño los lee con la pregunta, los ordena, confirma los que responden y duda de los que no.",
          ),
      ...(work?.read ? { ms: work.readMs } : {}),
    },
    {
      icon: "approved",
      name: t("Entregar"),
      about: work
        ? work.confirmed
          ? t`${work.confirmed} confirmados; el resto va marcado como sin confirmar.`
          : t(
              "Ninguno confirmado: van todos marcados así, para que quien responda lo sepa.",
            )
        : t("En un solo orden, y cada uno dice si está confirmado."),
    },
  ];
  return (
    <aside className="search-log" aria-labelledby="search-log">
      <h2 id="search-log">
        {t("Por dentro")}
        {work ? <span>{seconds(work.totalMs)}</span> : null}
      </h2>
      <ol>
        {steps.map(({ icon, name, about, ms, more }) => (
          <li key={name}>
            <span className="log-mark">
              <Icon name={icon} size={16} />
            </span>
            <strong>{name}</strong>
            {ms === undefined ? null : <small>{seconds(ms)}</small>}
            <p>{about}</p>
            {ms === undefined || !work ? null : (
              <span className="log-bar" aria-hidden="true">
                <span
                  style={{
                    width: `${Math.min(100, Math.max(2, (100 * ms) / Math.max(1, work.totalMs)))}%`,
                  }}
                />
              </span>
            )}
            {more}
          </li>
        ))}
      </ol>
      {ran?.warnings.length ? (
        <p className="muted">
          {t("Avisos: ")}
          {ran.warnings.join(", ")}
        </p>
      ) : null}
    </aside>
  );
}
