import Link from "next/link";
import { akpOptional, akpVaults } from "../../lib/api";
import { can } from "../../lib/can";
import {
  HISTORY_ERRORS,
  plainTitle,
  type HistoryConversation,
  type HistoryConversationSummary,
  type HistoryEntry,
  type HistoryEntrySummary,
} from "../../lib/history";
import { t } from "../../lib/i18n";
import { relativeTime } from "../../lib/labels";
import { InBase } from "../components/base-menu";
import { Drawer } from "../components/drawer";
import { Icon } from "../components/icons";
import { NoBase } from "../components/no-base";
import { Empty, Notice, PageHeader } from "../components/ui";
import { ConversationView } from "./conversation-view";
import { EntryView } from "./entry-view";
import { ProposeView } from "./propose-view";
import { ImportConversation } from "./import-conversation";

type Item = HistoryEntrySummary | HistoryConversationSummary;

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{
    vista?: string;
    ver?: string;
    buscar?: string;
    proponer?: string;
    politica?: string;
    pagina?: string;
    notice?: string;
    error?: string;
  }>;
}) {
  const query = await searchParams;
  const { vaults, chosen } = await akpVaults<{
    id: string;
    name: string;
    space_id: string;
  }>();
  const talks = query.vista === "conversaciones";
  const words = query.buscar?.trim() ?? "";
  const route = talks ? "history-conversations" : "history";
  const read = query.ver
    ? await akpOptional<{
        entry?: HistoryEntry;
        conversation?: HistoryConversation;
      }>(`/v1/${route}/${encodeURIComponent(query.ver)}`)
    : null;
  const of = read?.entry?.vaultId ?? read?.conversation?.vaultId;
  const base = vaults.find(({ id }) => id === (of ?? chosen)) ?? vaults[0];
  const header = (
    <PageHeader
      title={t("Historial")}
      help={t(
        "Lo que se hizo en el proyecto y por qué: lo escriben tus agentes mientras trabajan y lo encuentran los de todo tu equipo. Nada de esto está aprobado.",
      )}
      actions={base ? <ImportConversation vaultId={base.id} /> : null}
    />
  );
  if (!base)
    return (
      <main>
        {header}
        <NoBase scene="ways" />
      </main>
    );
  const list = await akpOptional<{
    entries?: HistoryEntrySummary[];
    conversations?: HistoryConversationSummary[];
  }>(
    `/v1/${route}?${new URLSearchParams({
      vaultId: base.id,
      limit: "60",
      ...(words && !talks ? { q: words } : {}),
    })}`,
  );
  const items: Item[] = list?.entries ?? list?.conversations ?? [];
  const first = items[0]?.id;
  const shown =
    read ??
    (first
      ? await akpOptional<{
          entry?: HistoryEntry;
          conversation?: HistoryConversation;
        }>(`/v1/${route}/${first}`)
      : null);
  const open = shown?.entry?.id ?? shown?.conversation?.id;
  const href = (change: Record<string, string>) =>
    `/history?${new URLSearchParams({
      ...(talks ? { vista: "conversaciones" } : {}),
      ...(words && !talks ? { buscar: words } : {}),
      ...change,
    })}`;
  const mayPropose = await can("knowledge:propose", base.space_id);
  const policy = /^\d+$/u.test(query.politica ?? "")
    ? Number(query.politica)
    : null;
  const error = query.error ? (
    <Notice
      tone="critical"
      role="alert"
      title={HISTORY_ERRORS[query.error] ?? t("No se pudo completar la acción")}
    />
  ) : null;
  if (
    read?.entry &&
    mayPropose &&
    (query.proponer ||
      (policy !== null && read.entry.content.decisions[policy]))
  )
    return (
      <>
        <InBase id={of} />
        {error}
        <ProposeView entry={read.entry} policy={policy} />
      </>
    );
  return (
    <main>
      <InBase id={of} />
      {header}
      {query.notice ? (
        <Notice tone="ok" role="status" title={query.notice} />
      ) : null}
      {error}
      <div className="kept-bar history-bar">
        <nav className="view-switch" aria-label={t("Qué ver")}>
          <Link href="/history" aria-current={talks ? undefined : "true"}>
            {t("Entradas")}
          </Link>
          <Link
            href="/history?vista=conversaciones"
            aria-current={talks ? "true" : undefined}
          >
            {t("Conversaciones")}
          </Link>
        </nav>
        {talks ? null : (
          <Drawer label={t("Exportar")} icon="save" className="button-quiet">
            <ul className="history-export">
              {(
                [
                  ["", t("Todo el historial de la base")],
                  ["&mine=true", t("Solo lo mío y lo de mis agentes")],
                ] as const
              ).map(([more, label]) => (
                <li key={label}>
                  <a
                    className="button"
                    href={`/api/history/all?vaultId=${base.id}${more}`}
                    download
                  >
                    <Icon name="save" />
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </Drawer>
        )}
        {talks ? null : (
          <form action="/history" role="search">
            <input
              type="search"
              name="buscar"
              defaultValue={words}
              key={words}
              aria-label={t("Buscar en el historial")}
              placeholder={t("Buscar en el historial")}
            />
          </form>
        )}
      </div>
      {!items.length && !shown ? (
        words ? (
          <p className="muted">{t("No hay nada con eso en el historial.")}</p>
        ) : (
          <Empty scene="ways">
            {talks
              ? t(
                  "Aquí puedes guardar una conversación entera con un agente. Solo la ves tú hasta que la compartas.",
                )
              : t(
                  "Todavía no hay nada escrito. Tus agentes conectados anotarán aquí lo que hagan, con sus resultados y sus decisiones.",
                )}
          </Empty>
        )
      ) : (
        <div className={`split has-log${query.ver ? " is-reading" : ""}`}>
          <div className="split-list log">
            <ul>
              {items.map((one) => (
                <li key={one.id}>
                  <Link
                    className="pick"
                    href={href({ ver: one.id })}
                    aria-current={one.id === open ? "true" : undefined}
                    scroll={false}
                  >
                    <strong>{plainTitle(one.title)}</strong>
                    <span className="pick-meta">
                      <span className="kept-kind">
                        <Icon
                          name={
                            one.writtenBy.kind === "AGENT" ? "agent" : "people"
                          }
                          size={14}
                        />
                        {one.writtenBy.name}
                      </span>
                      <time
                        dateTime={
                          "happenedAt" in one ? one.happenedAt : one.updatedAt
                        }
                      >
                        {relativeTime(
                          "happenedAt" in one ? one.happenedAt : one.updatedAt,
                        )}
                      </time>
                      {"decisions" in one && one.decisions ? (
                        <span>
                          {one.decisions === 1
                            ? t("1 decisión")
                            : t`${one.decisions} decisiones`}
                        </span>
                      ) : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          {shown?.entry ? (
            <EntryView
              back={href({})}
              entry={shown.entry}
              mayPropose={mayPropose}
            />
          ) : shown?.conversation ? (
            <ConversationView
              back={href({})}
              conversation={shown.conversation}
              page={Number(query.pagina) || 1}
            />
          ) : null}
        </div>
      )}
    </main>
  );
}
