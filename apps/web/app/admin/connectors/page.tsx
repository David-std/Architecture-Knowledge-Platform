import Link from "next/link";
import { akp } from "../../../lib/api";
import { connectorState, retryText } from "../../../lib/connectors";
import { dateTimeLabel } from "../../../lib/labels";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { BaseSwitcher, NO_BASES } from "../base-switcher";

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
  searchParams: Promise<{ vaultId?: string }>;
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
        <PageHeader title="Conectores" description={DESCRIPTION} />
        <Empty>{NO_BASES}</Empty>
      </main>
    );
  }

  const connectors = health.connectors
    .filter((connector) => connector.vault_id === selected.id)
    .map((connector) => ({ connector, state: connectorState(connector) }));
  const late = connectors.filter(({ state }) => state.problems.length).length;
  const yesNo = (value: boolean | undefined) => (value ? "sí" : "no");

  return (
    <main className="admin-page">
      <PageHeader
        title="Conectores"
        description={DESCRIPTION}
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

      <Section id="connectors" title={`Conectados a ${selected.name}`}>
        {connectors.length ? (
          <Rows>
            {connectors.map(({ connector, state }) => (
              <Row
                key={connector.id}
                title={<span>{connector.connector_key}</span>}
                status={<Status tone={state.tone}>{state.label}</Status>}
                summary={state.problems.length ? null : state.summary}
                meta={[
                  `Trae cambios de ${connector.source_system}`,
                  connector.last_event_at
                    ? `Último cambio el ${dateTimeLabel(connector.last_event_at)}`
                    : "Todavía no consta ningún cambio aplicado",
                  `${connector.active_objects} ${Number(connector.active_objects) === 1 ? "elemento disponible" : "elementos disponibles"}`,
                ]}
                detail={
                  <>
                    {state.problems.map((problem, index) => (
                      <dl className="facts" key={problem.what}>
                        <dt>Qué falla</dt>
                        <dd>
                          <strong>{problem.what}</strong>
                        </dd>
                        <dt>Qué supone</dt>
                        <dd>{problem.means}</dd>
                        {index === 0 && retryText(connector) ? (
                          <>
                            <dt>Próximo intento</dt>
                            <dd>{retryText(connector)}</dd>
                          </>
                        ) : null}
                        <dt>Qué hacer</dt>
                        <dd>{problem.next}</dd>
                      </dl>
                    ))}
                    <ConnectorDetails connector={connector} yesNo={yesNo} />
                  </>
                }
              />
            ))}
          </Rows>
        ) : (
          <Empty
            action={
              <Link className="button" href="/ingest">
                Añadir fuentes a mano
              </Link>
            }
          >
            Esta base no tiene conectores. Los registra quien opera el servidor.
          </Empty>
        )}
      </Section>
    </main>
  );
}

function ConnectorDetails({
  connector,
  yesNo,
}: {
  connector: Connector;
  yesNo: (value: boolean | undefined) => string;
}) {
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
