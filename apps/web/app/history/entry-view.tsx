import Link from "next/link";
import {
  plainTitle,
  proposalOf,
  type HistoryDecision,
  type HistoryEntry,
} from "../../lib/history";
import { t } from "../../lib/i18n";
import { dateTimeLabel } from "../../lib/labels";
import { readDocument } from "../../lib/proposal-text";
import { reviewState } from "../../lib/work-labels";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Drawer } from "../components/drawer";
import { Icon } from "../components/icons";
import { Status } from "../components/ui";
import { DocumentText } from "../documents/[id]/document-text";
import { deleteEntry, shareEntry } from "./actions";

function Part({ title, text }: { title: string; text?: string | undefined }) {
  return text ? (
    <section className="history-part">
      <h3>{title}</h3>
      <DocumentText document={readDocument(text)} title="" />
    </section>
  ) : null;
}

/** A decision in a line; its reasons wait at the side. */
function Decision({
  entry,
  one,
  index,
  mayPropose,
}: {
  entry: HistoryEntry;
  one: HistoryDecision;
  index: number;
  mayPropose: boolean;
}) {
  const decision = proposalOf(entry, index, "decision");
  const policy = proposalOf(entry, index, "policy");
  const latest = policy ?? decision;
  return (
    <li>
      <Icon name={one.decidedBy === "PERSON" ? "people" : "agent"} size={18} />
      <div>
        <p>{one.decision}</p>
        <div className="row-meta">
          <span>
            {one.decidedBy === "PERSON"
              ? t("La tomó la persona")
              : t("La tomó el agente")}
          </span>
          {latest ? (
            <Link href={`/reviews/${latest.reviewId}`}>
              <Status tone={reviewState(latest.status).tone}>
                {latest.kind === "policy" ? t("Política") : t("Decisión")}:{" "}
                {reviewState(latest.status).label.toLowerCase()}
              </Status>
            </Link>
          ) : null}
          {mayPropose && decision?.status === "APPROVED" && !policy ? (
            <Link
              href={`/history?${new URLSearchParams({ ver: entry.id, politica: String(index) })}`}
            >
              {t("Proponer como política")}
            </Link>
          ) : null}
        </div>
      </div>
      <Drawer
        label={t("Por qué")}
        title={t("Por qué se decidió")}
        icon="help"
        className="button-quiet"
      >
        <div className="why">
          <blockquote>
            <p>{one.decision}</p>
            <footer>
              <Icon
                name={one.decidedBy === "PERSON" ? "people" : "agent"}
                size={16}
              />
              {one.decidedBy === "PERSON"
                ? t("La tomó la persona")
                : t("La tomó el agente")}
              <time dateTime={entry.happenedAt}>
                {dateTimeLabel(entry.happenedAt)}
              </time>
            </footer>
          </blockquote>
          <section>
            <h3>{t("La razón")}</h3>
            <DocumentText document={readDocument(one.why)} title="" />
          </section>
          {one.leftAside.length ? (
            <section>
              <h3>{t("Se dejó de lado")}</h3>
              <ul className="why-aside">
                {one.leftAside.map(({ option, why }) => (
                  <li key={option}>
                    <Icon name="close" size={16} />
                    <div>
                      <strong>{option}</strong>
                      <p>{why}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </Drawer>
    </li>
  );
}

/** One entry whole: what was decided first, and then how it was reached. */
export function EntryView({
  back,
  entry,
  mayPropose,
  mayDelete,
  versions,
}: {
  /** The list, where there is no room for both. */
  back: string;
  entry: HistoryEntry;
  mayPropose: boolean;
  /** Its writer, or who administers the base when the team sees it. */
  mayDelete: boolean;
  /** Where what it said before is read. */
  versions: string;
}) {
  const { content } = entry;
  const team = entry.visibility === "TEAM";
  const offers = mayPropose && team;
  const waiting = content.decisions.some(
    (_, index) => !proposalOf(entry, index, "decision"),
  );
  return (
    <section className="split-view history-entry" aria-labelledby="entry-title">
      <Link className="split-back" href={back}>
        <Icon name="back" size={16} />
        {t("Volver al historial")}
      </Link>
      <div className="split-view-head">
        <div>
          <h2 id="entry-title">{plainTitle(entry.title)}</h2>
          <div className="row-meta">
            <Status tone="quiet">{t("Sin revisar")}</Status>
            <span className="kept-kind">
              <Icon
                name={entry.writtenBy.kind === "AGENT" ? "agent" : "people"}
                size={14}
              />
              {entry.writtenBy.name}
            </span>
            <time dateTime={entry.happenedAt}>
              {dateTimeLabel(entry.happenedAt)}
            </time>
            {team ? null : <span>{t("Solo la ves tú")}</span>}
            {entry.corrections ? (
              <Link href={versions}>{t("Corregida")}</Link>
            ) : null}
          </div>
        </div>
        <a className="button" href={`/api/history/entry/${entry.id}`} download>
          <Icon name="save" />
          {t("Exportar")}
        </a>
      </div>
      {content.decisions.length ? (
        <section className="history-part">
          <div className="history-part-head">
            <h3>{t("Decisiones")}</h3>
            {waiting && offers ? (
              <Link
                className="button"
                href={`/history?${new URLSearchParams({ ver: entry.id, proponer: "1" })}`}
              >
                <Icon name="review" />
                {t("Llevar a revisión")}
              </Link>
            ) : null}
          </div>
          <ul className="history-decisions">
            {content.decisions.map((one, index) => (
              <Decision
                key={index}
                entry={entry}
                one={one}
                index={index}
                mayPropose={offers}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <Part title={t("Qué se pidió")} text={content.asked} />
      <Part title={t("Qué se hizo")} text={content.done} />
      <Part title={t("Resultados")} text={content.results} />
      <Part title={t("Queda pendiente")} text={content.pending} />
      <footer className="history-foot">
        {content.references.length ? (
          <ul aria-label={t("Referencias")}>
            {content.references.map(({ value }) => (
              <li key={value}>
                {/^https?:\/\//u.test(value) ? (
                  <a href={value} target="_blank" rel="noreferrer noopener">
                    {value}
                  </a>
                ) : (
                  <code>{value}</code>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="history-own">
          {entry.consulted.length ? (
            <Drawer
              label={t`Qué consultó en AKP (${entry.consulted.length})`}
              icon="search"
              className="button-quiet"
            >
              <ul className="history-consulted">
                {entry.consulted.map(({ question, found }, index) => (
                  <li key={index}>
                    <strong>{question}</strong>
                    {found.length ? (
                      found.map(({ documentId, title }) => (
                        <Link
                          key={documentId}
                          href={`/documents/${documentId}`}
                        >
                          {title}
                        </Link>
                      ))
                    ) : (
                      <span className="muted">{t("No encontró nada")}</span>
                    )}
                  </li>
                ))}
              </ul>
            </Drawer>
          ) : null}
          {entry.conversationId ? (
            <Link
              className="button-quiet"
              href={`/history?vista=conversaciones&ver=${entry.conversationId}`}
            >
              {t("Ver la conversación")}
            </Link>
          ) : null}
          {entry.mine ? (
            <Link
              className="button-quiet"
              href={`/history?${new URLSearchParams({ ver: entry.id, corregir: "1" })}`}
            >
              {t("Corregir")}
            </Link>
          ) : null}
          {entry.mine ? (
            <form action={shareEntry}>
              <input type="hidden" name="id" value={entry.id} />
              <input
                type="hidden"
                name="visibility"
                value={team ? "ME" : "TEAM"}
              />
              <button type="submit" className="button-quiet">
                {team
                  ? t("Dejarla solo para mí")
                  : t("Compartir con mi equipo")}
              </button>
            </form>
          ) : null}
          {mayDelete ? (
            <form action={deleteEntry}>
              <input type="hidden" name="id" value={entry.id} />
              <ConfirmSubmit
                label={t("Eliminar")}
                question={t("No se puede deshacer.")}
                confirmLabel={t("Sí, eliminarla")}
              />
            </form>
          ) : null}
        </div>
      </footer>
    </section>
  );
}
