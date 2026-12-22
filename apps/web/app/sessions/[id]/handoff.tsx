import { dateTimeLabel, relativeTime } from "../../../lib/labels";
import { quantity } from "../../../lib/work-labels";
import type { HandoffView } from "./session-object";

function agoLabel(value: string): string {
  const time = relativeTime(value);
  return time === "ahora" ? time : `hace ${time}`;
}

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
    ["Hecho", handoff.completed],
    ["Queda pendiente", handoff.remaining],
    ["Bloqueos", handoff.blockers],
    ["Preguntas", handoff.questions],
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
        De {from} a {to}
        <span>
          {latest && handoff.createdAt
            ? `El más reciente, ${agoLabel(handoff.createdAt)}. `
            : ""}
          {dateTimeLabel(handoff.createdAt)}
        </span>
      </p>
      <Summary className="handoff-summary">
        {handoff.summary ?? "Se entregó sin escribir un resumen."}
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
            "elemento de este traspaso no es texto y no se puede mostrar",
            "elementos de este traspaso no son texto y no se pueden mostrar",
          )}
          .
        </p>
      ) : null}
      <p className="handoff-foot">
        {handoff.workKey ? `Trabajo: ${handoff.workKey}. ` : ""}
        Es lo que se escribió al entregarlo: AKP no registra si después se
        resolvió. Movimiento nº {handoff.id}.
      </p>
    </article>
  );
}
