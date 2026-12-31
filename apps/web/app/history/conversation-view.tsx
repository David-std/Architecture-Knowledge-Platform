import { plainTitle, type HistoryConversation } from "../../lib/history";
import { t } from "../../lib/i18n";
import { dateTimeLabel } from "../../lib/labels";
import { readDocument } from "../../lib/proposal-text";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Icon } from "../components/icons";
import { DocumentText } from "../documents/[id]/document-text";
import { ImportConversation } from "./import-conversation";
import { deleteConversation, shareConversation } from "./actions";
import Link from "next/link";

const AT_ONCE = 40;

/** What was said, in order; a long one is read in pages. */
export function ConversationView({
  back,
  conversation,
  mayDelete,
  page,
}: {
  back: string;
  conversation: HistoryConversation;
  mayDelete: boolean;
  page: number;
}) {
  const { messages } = conversation;
  const team = conversation.visibility === "TEAM";
  const pages = Math.ceil(messages.length / AT_ONCE);
  const at = Math.min(Math.max(1, page), pages);
  const link = (to: number) =>
    `/history?${new URLSearchParams({ vista: "conversaciones", ver: conversation.id, pagina: String(to) })}`;
  return (
    <section className="split-view" aria-labelledby="conversation-title">
      <Link className="split-back" href={back}>
        <Icon name="back" size={16} />
        {t("Volver al historial")}
      </Link>
      <div className="split-view-head">
        <div>
          <h2 id="conversation-title">{plainTitle(conversation.title)}</h2>
          <p className="row-meta">
            <span>{conversation.writtenBy.name}</span>
            <time dateTime={conversation.updatedAt}>
              {dateTimeLabel(conversation.updatedAt)}
            </time>
            <span>{t`${messages.length} mensajes`}</span>
            {team ? null : <span>{t("Solo la ves tú")}</span>}
          </p>
        </div>
        <a
          className="button"
          href={`/api/history/conversation/${conversation.id}`}
          download
        >
          <Icon name="save" />
          {t("Exportar")}
        </a>
      </div>
      <ol className="history-talk" start={(at - 1) * AT_ONCE + 1}>
        {messages
          .slice((at - 1) * AT_ONCE, at * AT_ONCE)
          .map(({ by, text }, index) => (
            <li key={index} className={by === "PERSON" ? "is-person" : ""}>
              <span className="muted">
                <Icon name={by === "PERSON" ? "people" : "agent"} size={14} />
                {by === "PERSON" ? t("Persona") : t("Agente")}
              </span>
              <DocumentText document={readDocument(text)} title="" />
            </li>
          ))}
      </ol>
      {pages > 1 ? (
        <nav className="pages" aria-label={t("Páginas")}>
          {at > 1 ? (
            <Link className="button" href={link(at - 1)}>
              {t("Anterior")}
            </Link>
          ) : null}
          <span className="muted">{t`${at} de ${pages}`}</span>
          {at < pages ? (
            <Link className="button" href={link(at + 1)}>
              {t("Siguiente")}
            </Link>
          ) : null}
        </nav>
      ) : null}
      {conversation.mine || mayDelete ? (
        <div className="history-own">
          {conversation.mine ? (
            <>
              <ImportConversation vaultId={conversation.vaultId} again />
              <form action={shareConversation}>
                <input type="hidden" name="id" value={conversation.id} />
                <input
                  type="hidden"
                  name="visibility"
                  value={team ? "ME" : "TEAM"}
                />
                <button type="submit" className="button">
                  {team
                    ? t("Dejarla solo para mí")
                    : t("Compartir con mi equipo")}
                </button>
              </form>
            </>
          ) : null}
          {mayDelete ? (
            <form action={deleteConversation}>
              <input type="hidden" name="id" value={conversation.id} />
              <ConfirmSubmit
                label={t("Eliminar")}
                question={t("No se puede deshacer.")}
                confirmLabel={t("Sí, eliminarla")}
              />
            </form>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
