import { CopyValue } from "../../components/copy-value";
import { NoAccess } from "../../components/if-may";
import { NoBase } from "../../components/no-base";
import { t } from "../../../lib/i18n";
import { Flow } from "../../components/flow";
import Link from "next/link";
import { Icon } from "../../components/icons";
import { akpOptional, akpVaults } from "../../../lib/api";
import { connectorState, retryText } from "../../../lib/connectors";
import {
  TOOLS,
  toolOf,
  toolState,
  type Tool,
  type ToolConnection,
} from "../../../lib/tools";
import { dateTimeLabel, relativeTime } from "../../../lib/labels";
import { Empty, PageHeader, Status, TechDetails } from "../../components/ui";
import { BaseSwitcher } from "../base-switcher";
import { ConnectForm, ConnectionActions, WritingForm } from "./tool-form";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

type Connector = {
  id: string;
  space_id: string;
  vault_id: string;
  connector_key: string;
  source_system: string;
  state: string;
  descriptor: {
    objectTypes?: string[];
    permissionFidelity?: string;
    replication?: string;
    dataResidency?: string;
    deletionPropagation?: string;
    freshnessSlaSeconds?: number;
    contentTrust?: string;
    incremental?: { cursor?: boolean; webhook?: boolean };
  };
  last_event_at?: string | null;
  checkpoint_updated_at?: string | null;
  connector_mode?: string;
  provider_checkpoint_kind?: string | null;
  provider_checkpoint_value?: string | null;
  provider_health?: string | null;
  provider_last_success_at?: string | null;
  provider_last_error_code?: string | null;
  applied_sequence: number | string;
  webhook_status: string;
  pending_events: number;
  gap_events: number;
  retry_events: number;
  rejected_events: number;
  total_apply_attempts: number;
  last_error_code?: string | null;
  active_objects: number;
  uncertain_acl_objects: number;
  tombstones: number;
  withheld_objects?: number;
};

type HealthResponse = {
  connectors: Connector[];
};

export default async function ConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    vaultId?: string;
    ver?: string;
    conectar?: string;
    cuenta?: string;
    escribir?: string;
    modo?: string;
  }>;
}) {
  const query = await searchParams;
  const { vaults } = await akpVaults<Vault>();
  const selected =
    vaults.find((vault) => vault.id === query.vaultId) ?? vaults[0];
  if (!selected)
    return (
      <main className="admin-page">
        <PageHeader title={t("Conexiones")} />
        <NoBase scene="bridges" />
      </main>
    );

  const [view, health] = await Promise.all([
    akpOptional<{ available: boolean; connections: ToolConnection[] }>(
      `/v1/tool-connections?spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`,
    ),
    akpOptional<HealthResponse>("/v1/operator/health"),
  ]);
  const here = `/admin/connectors?vaultId=${selected.id}`;
  const connections = view?.connections ?? [];
  const opened = connections.find(
    ({ id }) => id === (query.cuenta ?? query.escribir),
  );
  const tool = toolOf(opened?.provider ?? query.conectar);
  const scope = { spaceId: selected.space_id, vaultId: selected.id };

  const form =
    view && tool && (opened || query.conectar) ? (
      <div className="tool-open" id="conectar">
        <div className="tool-open-head">
          <h3>
            {query.escribir
              ? t`Escribir en ${tool.name}`
              : opened
                ? t`Cambiar la conexión con ${tool.name}`
                : t`Conectar ${tool.name} con ${selected.name}`}
          </h3>
          <Link
            className="button button-quiet"
            href={here}
            scroll={false}
            aria-label={t("Cerrar")}
          >
            <Icon name="close" />
          </Link>
        </div>
        {opened ? null : (
          <nav className="tool-ways" aria-label={t("Cómo conectarla")}>
            <Link
              href={`${here}&conectar=${tool.id}`}
              scroll={false}
              aria-current={query.modo === "mcp" ? undefined : "true"}
            >
              <strong>{t("Con AKP, por token")}</strong>
              <span>
                {t(
                  "Los tickets llegan a la base y los ve todo el equipo. Lo que se escribe pasa por sus políticas y queda registrado.",
                )}
              </span>
            </Link>
            <Link
              href={`${here}&conectar=${tool.id}&modo=mcp`}
              scroll={false}
              aria-current={query.modo === "mcp" ? "true" : undefined}
            >
              <strong>{t("Directo a tu asistente, por MCP")}</strong>
              <span>
                {t(
                  "Cada persona entra con su cuenta. Hace más cosas, pero AKP no aprueba ni registra lo que se cambie ahí.",
                )}
              </span>
            </Link>
          </nav>
        )}
        {query.modo === "mcp" && !opened ? (
          <ol className="tool-steps">
            <li>
              {t("Añade esta dirección a tu asistente, como la de AKP:")}
              <CopyValue label={t("la dirección")} value={tool.mcp.address} />
            </li>
            <li>{t`Entra con tu cuenta de ${tool.name} cuando te lo pida.`}</li>
            <li>
              {t(
                "Deja también conectado AKP: el asistente ya sabe qué hacer en cada uno.",
              )}
            </li>
            <li>
              <a
                className="button"
                href={tool.mcp.guide}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t`Ver la guía de ${tool.name}`}
              </a>
            </li>
          </ol>
        ) : query.escribir && opened ? (
          <WritingForm
            key={`write-${opened.id}`}
            provider={tool.id}
            id={opened.id}
            back={here}
          />
        ) : (
          <ConnectForm
            key={`${tool.id}-${opened?.id ?? "new"}`}
            provider={tool.id}
            connection={opened ?? null}
            scope={scope}
            back={here}
          />
        )}
      </div>
    ) : null;

  // Those that send their own signed changes; the rest are above.
  const others = (health?.connectors ?? [])
    .filter(
      (connector) =>
        connector.vault_id === selected.id &&
        connector.connector_mode !== "PROVIDER_PULL",
    )
    .map((connector) => ({ connector, state: connectorState(connector) }));

  return (
    <main className="admin-page">
      <PageHeader
        title={t("Conexiones")}
        help={t(
          "Traen a una base los tickets de otras herramientas y, si lo permites, escriben en ellos lo que el equipo apruebe.",
        )}
        actions={
          <BaseSwitcher
            bases={vaults}
            selected={selected}
            path="/admin/connectors"
          />
        }
      />
      {view ? (
        <ul className="tools">
          {TOOLS.map((each) => {
            const own = connections.filter(
              ({ provider }) => provider === each.id,
            );
            return (
              <li
                key={each.id}
                className={
                  form && tool?.id === each.id ? "tool is-open" : "tool"
                }
              >
                <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
                  <path d={each.mark} fill="currentColor" />
                </svg>
                <div>
                  <h2>{each.name}</h2>
                  {own.length ? null : <p className="muted">{each.brings}</p>}
                  {own.map((connection) => (
                    <ConnectedTool
                      key={connection.id}
                      connection={connection}
                      tool={each}
                      here={here}
                    />
                  ))}
                </div>
                {form && tool?.id === each.id ? null : (
                  <Link
                    className={own.length ? "button" : "button button-primary"}
                    href={`${here}&conectar=${each.id}`}
                    scroll={false}
                  >
                    {own.length ? t("Añadir otra cuenta") : t("Conectar")}
                  </Link>
                )}
                {tool?.id === each.id ? form : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <NoAccess scene="bridges">
          {t("Aquí entra quien administra la base.")}
        </NoAccess>
      )}
      {others.map((other) => (
        <ConnectorView key={other.connector.id} {...other} />
      ))}
    </main>
  );
}

/** One account of a tool: whose it is, what it reads and how it is doing. */
function ConnectedTool({
  connection,
  tool,
  here,
}: {
  connection: ToolConnection;
  tool: Tool;
  here: string;
}) {
  const state = toolState(connection);
  return (
    <section
      className="tool-account"
      aria-label={connection.account ?? tool.name}
    >
      <p className="tool-who">
        <strong>{connection.account ?? t("Cuenta del servidor")}</strong>
        <Status tone={state.tone}>{state.label}</Status>
      </p>
      {state.problem ? <p>{state.problem}</p> : null}
      {connection.connected ? (
        <dl className="tool-facts">
          <dt>{tool.places}</dt>
          <dd>
            {connection.places.length
              ? connection.places.length > 6 || tool.id === "linear"
                ? connection.places.length
                : connection.places.join(", ")
              : (tool.allPlaces ?? "—")}
          </dd>
          <dt>{t("Tickets")}</dt>
          <dd>{connection.objects}</dd>
          {connection.lastSuccessAt ? (
            <>
              <dt>{t("Última lectura")}</dt>
              <dd>
                <time dateTime={connection.lastSuccessAt}>
                  {relativeTime(connection.lastSuccessAt)}
                </time>
              </dd>
            </>
          ) : null}
          <dt>{t("Escritura")}</dt>
          <dd>
            {connection.writing?.enabled
              ? (connection.writing.account ?? t("Permitida"))
              : t("Solo lee")}
          </dd>
        </dl>
      ) : null}
      <div className="actions">
        <Link
          className="button"
          href={`${here}&cuenta=${connection.id}`}
          scroll={false}
        >
          {connection.connected
            ? t("Cambiar cuenta o selección")
            : t("Volver a conectar")}
        </Link>
        {connection.connected ? (
          <Link
            className="button"
            href={`${here}&escribir=${connection.id}`}
            scroll={false}
          >
            {connection.writing
              ? t("Cambiar cuenta de escritura")
              : t("Permitir que escriba")}
          </Link>
        ) : null}
        {connection.connected ? (
          <ConnectionActions connection={connection} name={tool.name} />
        ) : null}
      </div>
    </section>
  );
}

/** One connector whole: what is wrong and what to do, then its figures. */
function ConnectorView({
  connector,
  state,
}: {
  connector: Connector;
  state: ReturnType<typeof connectorState>;
}) {
  const retry = retryText(connector);
  return (
    <section className="connector" aria-labelledby="connector-title">
      <Flow
        label={t("Por dónde llegan los cambios")}
        steps={[
          {
            icon: "connector",
            name: connector.source_system,
            note: t("Donde cambian las cosas"),
          },
          {
            icon: "processing",
            name: t("Conector"),
            note: connector.pending_events
              ? t`${connector.pending_events} sin aplicar`
              : t("Al día"),
            stopped: state.tone !== "ok",
          },
          {
            icon: "base",
            name: "AKP",
            note: `${connector.active_objects} ${connector.active_objects === 1 ? t("elemento") : t("elementos")}`,
          },
        ]}
      />
      <div className="connector-main">
        <Status tone={state.tone}>{state.label}</Status>
        <h2 id="connector-title">{connector.connector_key}</h2>
        {state.problems.length ? (
          state.problems.map((problem) => (
            <div className="connector-problem" key={problem.what}>
              <p className="connector-what">{problem.what}</p>
              <p>{problem.means}</p>
              <p>
                <strong>{t("Qué hacer.")}</strong> {problem.next}
              </p>
            </div>
          ))
        ) : (
          <p>{state.summary}</p>
        )}
      </div>
      <dl className="connector-facts">
        <dt>{t("Herramienta")}</dt>
        <dd>{connector.source_system}</dd>
        <dt>{t("Último cambio")}</dt>
        <dd>
          {connector.last_event_at
            ? dateTimeLabel(connector.last_event_at)
            : t("Todavía no consta ninguno")}
        </dd>
        <dt>{t("Sin aplicar")}</dt>
        <dd>{connector.pending_events}</dd>
        {retry ? (
          <>
            <dt>{t("Próximo intento")}</dt>
            <dd>{retry}</dd>
          </>
        ) : null}
        <dt>{t("Elementos disponibles")}</dt>
        <dd>{connector.active_objects}</dd>
        {connector.uncertain_acl_objects ? (
          <>
            <dt>{t("Ocultos por permisos")}</dt>
            <dd>{connector.uncertain_acl_objects}</dd>
          </>
        ) : null}
      </dl>
      <ConnectorDetails connector={connector} />
    </section>
  );
}

const yesNo = (value: boolean | undefined) => (value ? t("sí") : "no");

function ConnectorDetails({ connector }: { connector: Connector }) {
  const { descriptor } = connector;
  const pull = connector.connector_mode === "PROVIDER_PULL";
  return (
    <TechDetails
      items={[
        [t("Conector"), connector.id],
        [t("Error del último cambio"), connector.last_error_code],
        [t("Error de la última lectura"), connector.provider_last_error_code],
      ]}
    >
      <dl className="facts">
        <dt>{t("Cambios")}</dt>
        <dd>
          {t("pendientes ")}
          {connector.pending_events}
          {t(", en espera de uno anterior")} {connector.gap_events}
          {t(", reintentos ")}
          {connector.retry_events}
          {t(", rechazados ")}
          {connector.rejected_events}
          {t(", intentos en total")} {connector.total_apply_attempts}
        </dd>
        <dt>{t("Último punto aplicado")}</dt>
        <dd>
          {String(connector.applied_sequence)}
          {t(", anotado el")} {dateTimeLabel(connector.checkpoint_updated_at)}
        </dd>
        {pull ? (
          <>
            <dt>{t("Lectura de la herramienta")}</dt>
            <dd>
              {connector.provider_health ?? t("Sin datos")}
              {t(", última correcta:")}{" "}
              {dateTimeLabel(connector.provider_last_success_at)}
            </dd>
            <dt>{t("Punto de lectura")}</dt>
            <dd>
              {connector.provider_checkpoint_kind ?? t("Sin datos")}{" "}
              {connector.provider_checkpoint_value ? (
                <code>{connector.provider_checkpoint_value}</code>
              ) : null}
            </dd>
          </>
        ) : null}
        <dt>{t("Estado")}</dt>
        <dd>
          <code>{connector.state}</code>
          {t(", avisos automáticos")} <code>{connector.webhook_status}</code>
        </dd>
        <dt>{t("Cómo recibe cambios")}</dt>
        <dd>
          {t("Lectura por partes: ")}
          {yesNo(descriptor.incremental?.cursor)}
          {t(". Avisos automáticos: ")}
          {yesNo(descriptor.incremental?.webhook)}.
        </dd>
        <dt>{t("Fidelidad de los permisos")}</dt>
        <dd>
          <code>{descriptor.permissionFidelity ?? "—"}</code>,{" "}
          {connector.uncertain_acl_objects}
          {t(" con permisos dudosos")}
        </dd>
        <dt>{t("Copia del contenido")}</dt>
        <dd>
          <code>{descriptor.replication ?? "—"}</code>
          {t(", alojado en")} <code>{descriptor.dataResidency ?? "—"}</code>
          {t(", confianza")} <code>{descriptor.contentTrust ?? "—"}</code>
        </dd>
        <dt>{t("Borrados")}</dt>
        <dd>
          <code>{descriptor.deletionPropagation ?? "—"}</code>,{" "}
          {connector.tombstones}
          {t(" registrados, ")}
          {connector.withheld_objects ?? 0} {t("retenidos")}
        </dd>
        <dt>{t("Plazo de actualización")}</dt>
        <dd>
          {descriptor.freshnessSlaSeconds
            ? t`${descriptor.freshnessSlaSeconds} segundos`
            : t("Sin plazo declarado")}
        </dd>
      </dl>
    </TechDetails>
  );
}
