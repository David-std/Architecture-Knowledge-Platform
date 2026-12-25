import { can } from "../../lib/can";
import { IfMay } from "../components/if-may";
import { NoBase } from "../components/no-base";
import { t } from "../../lib/i18n";
import { PageImage } from "../components/page-image";
import { FileMark } from "../components/file-mark";
import Link from "next/link";
import { Empty, PageHeader, Status, TechDetails } from "../components/ui";
import { akp, akpOptional, akpVaults } from "../../lib/api";
import { OfBase } from "../components/of-base";
import { artifactFragments, formatBytes } from "../../lib/ingest";
import { joinBrokenLines } from "../../lib/proposal-text";
import { dateText, mediaLabel, sourceState } from "../../lib/knowledge-words";
import { dateTimeLabel, relativeTime } from "../../lib/labels";

interface SourceRow {
  id: string;
  title?: string | null;
  media_type?: string | null;
  sha256: string;
  byte_size?: number | string | null;
  status: string;
  vault_id?: string | null;
  created_at?: unknown;
}

interface ReviewRow {
  id: string;
  status: string;
  impact_manifest?: { sourceId?: unknown } | null;
}

interface SourceDetail {
  source: SourceRow;
  artifacts: Array<{
    document_artifact?: Parameters<typeof artifactFragments>[0];
  }>;
  descendants: Array<{ id: string; title: string }>;
}

/** Fragments of the reading shown beside the list, enough to recognise it. */
const PREVIEW = 6;

const nameOf = (source: SourceRow) => source.title || t("Documento sin título");

export default async function SourcesPage({
  searchParams,
}: {
  searchParams: Promise<{ ver?: string; bases?: string }>;
}) {
  const [{ ver, bases: which }, registry] = await Promise.all([
    searchParams,
    akpVaults<{ id: string; name: string }>(),
  ]);
  if (!registry.vaults.length)
    return (
      <main>
        <PageHeader title={t("Fuentes")} />
        <NoBase scene="counter" />
      </main>
    );
  const all = which === "todas";
  const inUse = registry.chosen ? registry.vaults[0] : undefined;
  const only = inUse && !all ? `?vaultId=${inUse.id}` : "";
  const [{ sources }, reviews] = await Promise.all([
    akp<{ sources: SourceRow[] }>(`/v1/sources${only}`),
    akpOptional<{ reviews: ReviewRow[] }>(`/v1/reviews${only}`),
  ]);
  const pendingReview = new Map(
    (reviews?.reviews ?? [])
      .filter((review) => review.status === "PENDING")
      .map((review) => [String(review.impact_manifest?.sourceId), review.id]),
  );
  const bases = new Map(registry.vaults.map((vault) => [vault.id, vault.name]));
  const groups = [
    {
      id: "sources-pending",
      title: t("Con propuesta por revisar"),
      items: sources.filter((source) => pendingReview.has(source.id)),
    },
    {
      id: "sources-rest",
      title: t("Las demás"),
      items: sources.filter((source) => !pendingReview.has(source.id)),
    },
  ].filter((group) => group.items.length);
  const chosen =
    sources.find((source) => source.id === ver) ?? groups[0]?.items[0];
  const detail = chosen
    ? await akpOptional<SourceDetail>(
        `/v1/operator/sources/${encodeURIComponent(chosen.id)}`,
      )
    : null;

  return (
    <main>
      <PageHeader
        title={t("Fuentes")}
        help={t(
          "Los originales, sin cambios. De cada uno sale una propuesta que alguien revisa.",
        )}
        actions={
          <IfMay permission="source:write">
            <Link className="button" href="/ingest">
              {t("Añadir fuentes")}
            </Link>
          </IfMay>
        }
      />
      <OfBase name={inUse?.name} all={all} href="/sources" />
      {chosen ? (
        <div className="split">
          <div className="split-list">
            {groups.map((group) => (
              <section key={group.id} aria-labelledby={group.id}>
                <h2 id={group.id}>
                  {group.title} <span>{group.items.length}</span>
                </h2>
                <ul>
                  {group.items.map((source) => (
                    <Entry
                      key={source.id}
                      source={source}
                      selected={source.id === chosen.id}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <Preview
            source={{ ...chosen, ...detail?.source }}
            detail={detail}
            base={chosen.vault_id ? bases.get(chosen.vault_id) : undefined}
            review={pendingReview.get(chosen.id)}
            decides={await can("knowledge:review")}
          />
        </div>
      ) : (
        <Empty
          scene="counter"
          action={
            <IfMay permission="source:write">
              <Link className="button-primary" href="/ingest">
                {t("Añadir la primera")}
              </Link>
            </IfMay>
          }
        >
          {t("Todavía no hay fuentes en las bases a las que tienes acceso.")}
        </Empty>
      )}
    </main>
  );
}

function Entry({ source, selected }: { source: SourceRow; selected: boolean }) {
  const added = dateText(source.created_at);
  const state = sourceState(source.status);
  const content = (
    <>
      <FileMark mediaType={source.media_type} />
      <strong>{nameOf(source)}</strong>
      <span className="pick-meta">
        <span>{mediaLabel(source.media_type)}</span>
        {source.status !== "ACTIVE" ? (
          <Status tone={state.tone}>{state.label}</Status>
        ) : null}
        {added ? <time dateTime={added}>{relativeTime(added)}</time> : null}
      </span>
    </>
  );
  return (
    <li>
      <Link
        className="pick pick-wide has-mark"
        href={`/sources?ver=${encodeURIComponent(source.id)}`}
        aria-current={selected ? "true" : undefined}
        scroll={false}
      >
        {content}
      </Link>
      <Link
        className="pick pick-narrow has-mark"
        href={`/sources/${encodeURIComponent(source.id)}`}
      >
        {content}
      </Link>
    </li>
  );
}

function Preview({
  source,
  detail,
  base,
  review,
  decides,
}: {
  decides: boolean;
  source: SourceRow;
  detail: SourceDetail | null;
  base: string | undefined;
  review: string | undefined;
}) {
  const state = sourceState(source.status);
  const added = dateText(source.created_at);
  const fragments = artifactFragments(
    detail?.artifacts[0]?.document_artifact ?? {},
  );
  const href = `/sources/${encodeURIComponent(source.id)}`;
  const size = Number(source.byte_size);
  return (
    <section
      className="split-view source-preview"
      aria-labelledby="source-preview"
    >
      <div className="split-view-head">
        <h2 id="source-preview" className="with-mark">
          <FileMark mediaType={source.media_type} />
          {nameOf(source)}
        </h2>
        <span className="actions">
          <Link className={review ? "button" : "button-primary"} href={href}>
            {t("Leer el original")}
          </Link>
          {review ? (
            <Link
              className="button-primary"
              href={`/reviews/${encodeURIComponent(review)}`}
            >
              {decides ? t("Revisar la propuesta") : t("Leer la propuesta")}
            </Link>
          ) : null}
        </span>
      </div>
      <dl className="split-facts">
        <div>
          <dt>{t("Propuesta")}</dt>
          <dd>
            {review ? (
              <Status tone="attention">{t("Espera revisión")}</Status>
            ) : (
              <Status tone="quiet">{t("Ninguna pendiente")}</Status>
            )}
          </dd>
        </div>
        <div>
          <dt>{t("Original")}</dt>
          <dd>
            <Status tone={state.tone}>{state.label}</Status>
          </dd>
        </div>
        <div>
          <dt>{t("Tipo")}</dt>
          <dd>
            {mediaLabel(source.media_type)}
            {size ? `, ${formatBytes(size)}` : ""}
          </dd>
        </div>
        {base ? (
          <div>
            <dt>{t("Base")}</dt>
            <dd>{base}</dd>
          </div>
        ) : null}
        {added ? (
          <div>
            <dt>{t("Añadida")}</dt>
            <dd>{dateTimeLabel(added)}</dd>
          </div>
        ) : null}
      </dl>
      {detail?.descendants.length ? (
        <p>
          {t("La usan:")}{" "}
          {detail.descendants.map((document, index) => (
            <span key={document.id}>
              {index ? ", " : ""}
              <Link href={`/documents/${encodeURIComponent(document.id)}`}>
                {document.title}
              </Link>
            </span>
          ))}
        </p>
      ) : null}
      <div className="original-and-text">
        {source.media_type?.startsWith("text/") ? null : (
          <Link
            href={href}
            aria-label={t`Leer el original de ${nameOf(source)}`}
          >
            <PageImage key={source.id} sourceId={source.id} />
          </Link>
        )}
        <div>
          <h3>{t("Lo que se leyó")}</h3>
          {fragments.length ? (
            <blockquote className="excerpt">
              {fragments.slice(0, PREVIEW).map((fragment) => (
                <p
                  key={fragment.key}
                  className={
                    fragment.kind === "heading" ? "excerpt-heading" : undefined
                  }
                >
                  {joinBrokenLines(fragment.text)}
                </p>
              ))}
              {fragments.length > PREVIEW ? (
                <p className="muted">{t("El texto continúa.")}</p>
              ) : null}
            </blockquote>
          ) : (
            <p className="muted">
              {t(
                "Todavía no hay texto. La lectura sigue en curso o falló: su estado está en ",
              )}
              <Link href="/jobs">{t("Procesamiento")}</Link>.
            </p>
          )}
        </div>
      </div>
      <TechDetails
        items={[
          [t("Identificador"), source.id],
          [t("Tipo de archivo"), source.media_type],
          [t("Tamaño en bytes"), size ? String(size) : null],
          [t("Huella SHA-256"), source.sha256],
          [t("Estado"), source.status],
        ]}
      />
    </section>
  );
}
