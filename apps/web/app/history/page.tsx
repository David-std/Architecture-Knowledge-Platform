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
import { EntryForm } from "./entry-form";
import { EntryView } from "./entry-view";
import { HistoryVersions } from "./history-versions";
import { ProposeView } from "./propose-view";
import { ImportConversation } from "./import-conversation";

const AT_ONCE = 60;

type Item = HistoryEntrySummary | HistoryConversationSummary;

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{
    vista?: string;
    ver?: string;
    buscar?: string;
    proponer?: string;
    versiones?: string;
    politica?: string;
    pagina?: string;
    antes?: string;
    anotar?: string;
    corregir?: string;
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
        mayDelete?: boolean;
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
      actions={
        base ? (
          <>
            <Link className="button" href="/history?anotar=1">
              <Icon name="draft" />
              {t("Anotar")}
            </Link>
            <ImportConversation vaultId={base.id} />
          </>
        ) : null
      }
    />
  );
  if (!base)
    return (
      <main>
        {header}
        <NoBase scene="ways" />
      </main>
    );
  if (query.anotar || (query.corregir && read?.entry?.mine))
    return (
      <>
        <InBase id={of} />
        <EntryForm
          vaultId={base.id}
          entry={query.anotar ? undefined : read?.entry}
          back={read?.entry ? `/history?ver=${read.entry.id}` : "/history"}
        />
      </>
    );
  const list = await akpOptional<{
    entries?: HistoryEntrySummary[];
    conversations?: HistoryConversationSummary[];
  }>(
    `/v1/${route}?${new URLSearchParams({
      vaultId: base.id,
      limit: String(AT_ONCE + 1),
      ...(words ? { q: words } : {}),
      ...(query.antes ? { before: query.antes } : {}),
    })}`,
  );
  const all: Item[] = list?.entries ?? list?.conversations ?? [];
  const items = all.slice(0, AT_ONCE);
  const last = items.at(-1);
  const older =
    last && all.length > AT_ONCE
      ? "happenedAt" in last
        ? last.happenedAt
        : last.updatedAt
      : null;
  const first = items[0]?.id;
  const shown =
    read ??
    (first
      ? await akpOptional<{
          entry?: HistoryEntry;
          conversation?: HistoryConversation;
          mayDelete?: boolean;
        }>(`/v1/${route}/${first}`)
      : null);
  const open = shown?.entry?.id ?? shown?.conversation?.id;
  const href = (change: Record<string, string>) =>
    `/history?${new URLSearchParams({
      ...(talks ? { vista: "conversaciones" } : {}),
      ...(words ? { buscar: words } : {}),
      ...(query.antes ? { antes: query.antes } : {}),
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
        <form action="/history" role="search">
          {talks ? (
            <input type="hidden" name="vista" value="conversaciones" />
          ) : null}
          <input
            type="search"
            name="buscar"
            defaultValue={words}
            key={words}
            aria-label={t("Buscar en el historial")}
            placeholder={t("Buscar en el historial")}
          />
        </form>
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
            {older || query.antes ? (
              <nav className="pages" aria-label={t("Páginas")}>
                {query.antes ? (
                  <Link className="button" href={href({ antes: "" })}>
                    {t("Lo más reciente")}
                  </Link>
                ) : null}
                {older ? (
                  <Link className="button" href={href({ antes: older })}>
                    {t("Ver anteriores")}
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </div>
          {shown?.entry && query.versiones ? (
            <HistoryVersions
              entry={shown.entry}
              back={href({ ver: shown.entry.id })}
            />
          ) : shown?.entry ? (
            <EntryView
              back={href({})}
              entry={shown.entry}
              mayPropose={mayPropose}
              mayDelete={Boolean(shown.mayDelete)}
              versions={href({ ver: shown.entry.id, versiones: "1" })}
            />
          ) : shown?.conversation ? (
            <ConversationView
              back={href({})}
              conversation={shown.conversation}
              mayDelete={Boolean(shown.mayDelete)}
              page={Number(query.pagina) || 1}
            />
          ) : null}
        </div>
      )}
    </main>
  );
}
