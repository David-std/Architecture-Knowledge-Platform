import { Flow } from "../../components/flow";
import Link from "next/link";
import { akp } from "../../../lib/api";
import { connectorState, retryText } from "../../../lib/connectors";
import { dateTimeLabel, relativeTime } from "../../../lib/labels";
import { Empty, PageHeader, Status, TechDetails } from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";
import { Pick } from "../pick-list";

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

const DESCRIPTION =
  "Traen a una base los cambios de otras herramientas. Aquí se ve si están al día y qué hacer cuando algo falla.";

export default async function ConnectorsPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; ver?: string }>;
}) {
  const query = await searchParams;
  const [vaultResponse, health] = await Promise.all([
    akp<{ vaults: Vault[] }>("/v1/vaults"),
    akp<HealthResponse>("/v1/operator/health"),
  ]);
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];

  if (!selected) {
    return (
      <main className="admin-page">
        <PageHeader title="Conectores" help={DESCRIPTION} />
        <Empty>{NO_BASES}</Empty>
      </main>
    );
  }

  const connectors = health.connectors
    .filter((connector) => connector.vault_id === selected.id)
    .map((connector) => ({ connector, state: connectorState(connector) }));
  const late = connectors.filter(({ state }) => state.problems.length).length;
  const shown =
    connectors.find(({ connector }) => connector.id === query.ver) ??
    connectors.find(({ state }) => state.problems.length) ??
    connectors[0];
  const here = `/admin/connectors?vaultId=${selected.id}`;

  return (
    <main className="admin-page">
      <PageHeader
        title="Conectores"
        help={DESCRIPTION}
        state={
          <>
            <BaseSwitcher
              bases={vaultResponse.vaults}
              selected={selected}
              path="/admin/connectors"
            />
            {connectors.length ? (
              <Status tone={late ? "attention" : "ok"}>
                {late
                  ? `${late} de ${connectors.length} ${late === 1 ? "necesita" : "necesitan"} atención`
                  : "Nada que resolver"}
              </Status>
            ) : null}
          </>
        }
      />

      {!shown ? (
        <Empty
          action={
            <Link className="button" href="/ingest">
              Añadir fuentes a mano
            </Link>
          }
        >
          Esta base no tiene conectores. Los registra quien opera el servidor.
        </Empty>
      ) : connectors.length === 1 ? (
        <ConnectorView {...shown} />
      ) : (
        <div className={query.ver ? "split is-reading" : "split"}>
          <div className="split-list">
            <section aria-labelledby="connectors">
              <h2 id="connectors">
                Conectores <span>{connectors.length}</span>
              </h2>
              <ul>
                {connectors.map(({ connector, state }) => (
                  <Pick
                    key={connector.id}
                    href={`${here}&ver=${connector.id}`}
                    selected={connector.id === shown.connector.id}
                    title={connector.connector_key}
                  >
                    <Status tone={state.tone}>{state.label}</Status>
                    {connector.last_event_at ? (
                      <time dateTime={connector.last_event_at}>
                        {relativeTime(connector.last_event_at)}
                      </time>
                    ) : null}
                  </Pick>
                ))}
              </ul>
            </section>
          </div>
          <div className="split-view">
            <Link className="split-back" href={here}>
              Volver a la lista
            </Link>
            <ConnectorView {...shown} />
          </div>
        </div>
      )}
    </main>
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
        label="Por dónde llegan los cambios"
        steps={[
          {
            icon: "connector",
            name: connector.source_system,
            note: "Donde cambian las cosas",
          },
          {
            icon: "processing",
            name: "Conector",
            note: connector.pending_events
              ? `${connector.pending_events} sin aplicar`
              : "Al día",
            stopped: state.tone !== "ok",
          },
          {
            icon: "base",
            name: "AKP",
            note: `${connector.active_objects} ${connector.active_objects === 1 ? "elemento" : "elementos"}`,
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
                <strong>Qué hacer.</strong> {problem.next}
              </p>
            </div>
          ))
        ) : (
          <p>{state.summary}</p>
        )}
      </div>
      <dl className="connector-facts">
        <dt>Herramienta</dt>
        <dd>{connector.source_system}</dd>
        <dt>Último cambio</dt>
        <dd>
          {connector.last_event_at
            ? dateTimeLabel(connector.last_event_at)
            : "Todavía no consta ninguno"}
        </dd>
        <dt>Sin aplicar</dt>
        <dd>{connector.pending_events}</dd>
        {retry ? (
          <>
            <dt>Próximo intento</dt>
            <dd>{retry}</dd>
          </>
        ) : null}
        <dt>Elementos disponibles</dt>
        <dd>{connector.active_objects}</dd>
        {connector.uncertain_acl_objects ? (
          <>
            <dt>Ocultos por permisos</dt>
            <dd>{connector.uncertain_acl_objects}</dd>
          </>
        ) : null}
      </dl>
      <ConnectorDetails connector={connector} />
    </section>
  );
}

const yesNo = (value: boolean | undefined) => (value ? "sí" : "no");

function ConnectorDetails({ connector }: { connector: Connector }) {
  const { descriptor } = connector;
  const pull = connector.connector_mode === "PROVIDER_PULL";
  return (
    <TechDetails
      items={[
        ["Conector", connector.id],
        ["Error del último cambio", connector.last_error_code],
        ["Error de la última lectura", connector.provider_last_error_code],
      ]}
    >
      <dl className="facts">
        <dt>Cambios</dt>
        <dd>
          pendientes {connector.pending_events}, en espera de uno anterior{" "}
          {connector.gap_events}, reintentos {connector.retry_events},
          rechazados {connector.rejected_events}, intentos en total{" "}
          {connector.total_apply_attempts}
        </dd>
        <dt>Último punto aplicado</dt>
        <dd>
          {String(connector.applied_sequence)}, anotado el{" "}
          {dateTimeLabel(connector.checkpoint_updated_at)}
        </dd>
        {pull ? (
          <>
            <dt>Lectura de la herramienta</dt>
            <dd>
              {connector.provider_health ?? "Sin datos"}, última correcta:{" "}
              {dateTimeLabel(connector.provider_last_success_at)}
            </dd>
            <dt>Punto de lectura</dt>
            <dd>
              {connector.provider_checkpoint_kind ?? "Sin datos"}{" "}
              {connector.provider_checkpoint_value ? (
                <code>{connector.provider_checkpoint_value}</code>
              ) : null}
            </dd>
          </>
        ) : null}
        <dt>Estado</dt>
        <dd>
          <code>{connector.state}</code>, avisos automáticos{" "}
          <code>{connector.webhook_status}</code>
        </dd>
        <dt>Cómo recibe cambios</dt>
        <dd>
          Lectura por partes: {yesNo(descriptor.incremental?.cursor)}. Avisos
          automáticos: {yesNo(descriptor.incremental?.webhook)}.
        </dd>
        <dt>Fidelidad de los permisos</dt>
        <dd>
          <code>{descriptor.permissionFidelity ?? "—"}</code>,{" "}
          {connector.uncertain_acl_objects} con permisos dudosos
        </dd>
        <dt>Copia del contenido</dt>
        <dd>
          <code>{descriptor.replication ?? "—"}</code>, alojado en{" "}
          <code>{descriptor.dataResidency ?? "—"}</code>, confianza{" "}
          <code>{descriptor.contentTrust ?? "—"}</code>
        </dd>
        <dt>Borrados</dt>
        <dd>
          <code>{descriptor.deletionPropagation ?? "—"}</code>,{" "}
          {connector.tombstones} registrados, {connector.withheld_objects ?? 0}{" "}
          retenidos
        </dd>
        <dt>Plazo de actualización</dt>
        <dd>
          {descriptor.freshnessSlaSeconds
            ? `${descriptor.freshnessSlaSeconds} segundos`
            : "Sin plazo declarado"}
        </dd>
      </dl>
    </TechDetails>
  );
}
