import Link from "next/link";
import { t } from "../../lib/i18n";
import { dateTimeLabel, timeAgo } from "../../lib/labels";
import { briefActions } from "../../lib/roles";
import { ConfirmSubmit } from "../components/confirm-submit";
import { CopyValue } from "../components/copy-value";
import { Icon } from "../components/icons";
import { Section, Status, TechDetails } from "../components/ui";
import { revokeConnection } from "./actions";

export type Connection = {
  id: string;
  kind: "AGENT" | "PERSON";
  clientName: string;
  allowedActions: string[];
  vaultIds: string[] | null;
  lifetimeDays: number;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
};

/** The programs that signed in as agents of the person, or as the person. */
export function Connections({
  connections,
  baseName,
}: {
  connections: Connection[];
  baseName: (id: string) => string;
}) {
  const active = connections.filter(
    (connection) =>
      !connection.revokedAt && Date.parse(connection.expiresAt) > Date.now(),
  );
  return (
    <Section
      id="connections"
      title={t("Aplicaciones conectadas")}
      help={t(
        "Entran una vez y siguen conectadas mientras las uses. Si dejas de usarlas, se desconectan solas.",
      )}
      action={
        <span className="actions">
          <Link className="button button-primary" href="/agents/connect">
            {t("Conectar un asistente")}
          </Link>
          <Link className="button" href="/conectar">
            {t("Tengo un código")}
          </Link>
        </span>
      }
    >
      {active.length ? (
        <ul className="boxes">
          {active.map((connection) => (
            <li key={connection.id} className="box app">
              <span className="flow-icon">
                <Icon name="agent" />
              </span>
              <div>
                <h3>{connection.clientName}</h3>
                <p className="muted">
                  {t("Usada ")}
                  {timeAgo(connection.lastUsedAt)}
                </p>
                {connection.vaultIds ? (
                  <p className="muted">
                    {t("Solo en ")}
                    {connection.vaultIds.map(baseName).join(", ")}
                  </p>
                ) : null}
                {connection.kind === "AGENT" ? null : (
                  <Status tone="attention">{t("Con tus permisos")}</Status>
                )}
              </div>
              <div className="actions">
                <form action={revokeConnection}>
                  <input
                    type="hidden"
                    name="connectionId"
                    value={connection.id}
                  />
                  <ConfirmSubmit
                    label={t("Desconectar")}
                    question={t`¿Desconectar «${connection.clientName}»? Dejará de funcionar al momento.`}
                    confirmLabel={t("Sí, desconectar")}
                  />
                </form>
                <TechDetails
                  summary={t("Qué puede hacer")}
                  items={[
                    [
                      t("Puede"),
                      connection.kind === "AGENT"
                        ? briefActions(connection.allowedActions)
                        : t("Lo mismo que tú"),
                    ],
                    [
                      t("Llega a"),
                      connection.vaultIds
                        ? connection.vaultIds.map(baseName).join(", ")
                        : t("Todas tus bases"),
                    ],
                    [
                      t("Si no se usa, termina el"),
                      dateTimeLabel(connection.expiresAt),
                    ],
                    [t("Creada el"), dateTimeLabel(connection.createdAt)],
                    [t("Identificador"), connection.id],
                    [t("Permisos"), connection.allowedActions.join(", ")],
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="connect-empty">
          <p>
            {t(
              "Todavía no has conectado ninguna. Desde la terminal de tu equipo:",
            )}
          </p>
          <CopyValue label={t("la orden")} value="akp auth login" />
        </div>
      )}
    </Section>
  );
}
