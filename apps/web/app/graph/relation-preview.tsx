import { t } from "../../lib/i18n";
import { relationLabel } from "../../lib/knowledge-words";

const PLACES = [
  [380, 176],
  [128, 72],
  [626, 66],
  [140, 296],
  [620, 290],
] as const;
const KINDS = ["related_to", "supersedes", "implements", "uses"];

const short = (title: string) =>
  title.length > 25 ? `${title.slice(0, 24).trimEnd()}…` : title;

/**
 * The documents of a base before anything links them: where each one will be,
 * with the links still to come drawn as such.
 */
export function RelationPreview({ titles }: { titles: readonly string[] }) {
  const shown = titles.slice(0, PLACES.length);
  return (
    <figure className="relation-preview">
      <svg
        viewBox="0 0 760 360"
        role="img"
        aria-label={t("Los documentos de la base, todavía sin enlazar")}
      >
        {PLACES.slice(1).map(([x, y], index) => {
          const [cx, cy] = PLACES[0];
          const known = index + 1 < shown.length;
          return (
            <g key={index} className={known ? undefined : "is-far"}>
              <path
                d={`M${cx} ${cy}C${(cx + x) / 2} ${cy} ${(cx + x) / 2} ${y} ${x} ${y}`}
              />
              {known ? (
                <text x={(cx + x) / 2} y={(cy + y) / 2 - 8}>
                  {relationLabel(KINDS[index]!).toLowerCase()}
                </text>
              ) : null}
            </g>
          );
        })}
        {PLACES.map(([x, y], index) => {
          const title = shown[index];
          const middle = index === 0;
          return title ? (
            <g key={index} className={middle ? "is-middle" : "is-known"}>
              <rect x={x - 104} y={y - 23} width="208" height="46" rx="12" />
              <text x={x} y={y + 5}>
                {short(title)}
              </text>
            </g>
          ) : (
            <circle key={index} cx={x} cy={y} r="9" />
          );
        })}
      </svg>
      <figcaption>
        {t(
          "Así se verán cuando algo los enlace. Las líneas discontinuas son un ejemplo.",
        )}
      </figcaption>
    </figure>
  );
}
