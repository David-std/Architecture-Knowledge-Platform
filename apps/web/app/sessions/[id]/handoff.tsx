import { TechDetails } from "../../components/ui";
import { dateTimeLabel } from "../../../lib/labels";
import { quantity } from "../../../lib/work-labels";
import type { HandoffView } from "./session-object";

/** One handoff: from whom, to whom, and what the giver wrote at that moment. */
export function Handoff({
  handoff,
  from,
  to,
  latest = false,
}: {
  handoff: HandoffView;
  from: string;
  to: string;
  latest?: boolean;
}) {
  const lists = [
    ["Hecho", handoff.completed],
    ["Queda pendiente", handoff.remaining],
    ["Bloqueos", handoff.blockers],
    ["Preguntas", handoff.questions],
  ] as const;
  const written = lists.filter(([, items]) => items.length > 0);
  return (
    <article className="handoff" id={`traspaso-${handoff.id}`} tabIndex={-1}>
      <p className="handoff-head">
        <strong>
          De {from} a {to}
        </strong>
        <span>
          {latest ? "El más reciente, " : ""}
          {dateTimeLabel(handoff.createdAt)}
        </span>
      </p>
      {handoff.workKey ? (
        <p className="handoff-work">
          Trabajo: <span>{handoff.workKey}</span>
        </p>
      ) : null}
      {handoff.summary ? (
        <p>{handoff.summary}</p>
      ) : (
        <p>Se entregó sin escribir un resumen.</p>
      )}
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
      <TechDetails
        summary="Identificador"
        items={[["Movimiento", handoff.id]]}
      />
    </article>
  );
}
