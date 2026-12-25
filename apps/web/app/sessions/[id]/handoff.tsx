import { t } from "../../../lib/i18n";
import { dateTimeLabel, timeAgo } from "../../../lib/labels";
import { quantity } from "../../../lib/work-labels";
import type { HandoffView } from "./session-object";

/** One handoff: from whom, to whom, and what the giver wrote at that moment. */
export function Handoff({
  handoff,
  from,
  to,
  latest,
}: {
  handoff: HandoffView;
  from: string;
  to: string;
  latest: boolean;
}) {
  const lists = [
    [t("Hecho"), handoff.completed],
    [t("Queda pendiente"), handoff.remaining],
    [t("Bloqueos"), handoff.blockers],
    [t("Preguntas"), handoff.questions],
  ] as const;
  const written = lists.filter(([, items]) => items.length > 0);
  const Summary = latest ? "h3" : "p";
  return (
    <article
      className={`handoff ${latest ? "lead" : ""}`}
      id={`traspaso-${handoff.id}`}
      tabIndex={-1}
    >
      <p className="lead-kind">
        {t("De ")}
        {from} a {to}
        <span>
          {latest && handoff.createdAt
            ? t`El más reciente, ${timeAgo(handoff.createdAt)}. `
            : ""}
          {dateTimeLabel(handoff.createdAt)}
        </span>
      </p>
      <Summary className="handoff-summary">
        {handoff.summary ?? t("Se entregó sin escribir un resumen.")}
      </Summary>
      {written.length ? (
        <dl className="handoff-lists">
          {written.map(([label, items]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <ul>
                  {items.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {handoff.unreadable ? (
        <p className="muted">
          {quantity(
            handoff.unreadable,
            t("elemento de este traspaso no es texto y no se puede mostrar"),
            t("elementos de este traspaso no son texto y no se pueden mostrar"),
          )}
          .
        </p>
      ) : null}
      <p className="handoff-foot">
        {handoff.workKey ? t`Trabajo: ${handoff.workKey}. ` : ""}
        {t("Movimiento nº ")}
        {handoff.id}.
      </p>
    </article>
  );
}
