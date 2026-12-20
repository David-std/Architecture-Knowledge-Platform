import Link from "next/link";
import { akp } from "../../../lib/api";
import { decideTicketWrite } from "./actions";

type Vault = { id: string; space_id: string; vault_key: string; name: string };

type Intent = {
  id: string;
  provider: string;
  ticketKey: string;
  actionType: "COMMENT" | "TRANSITION" | "CLOSE";
  reason: string;
  status: string;
  policyDecision: string;
  commentBody: string | null;
  agentPrincipalId: string | null;
  executionMode: string | null;
  outcomeCode: string | null;
  observed: Record<string, unknown> | null;
  providerRequest: Record<string, unknown> | null;
  providerStatusCode: number | null;
  evidenceRefs: unknown[];
  createdAt: string;
};

const ACTION_LABEL: Record<Intent["actionType"], string> = {
  COMMENT: "Comentario de handoff",
  TRANSITION: "Pasar a en curso",
  CLOSE: "Cerrar ticket",
};

/**
 * What an intent does on its provider. GitHub has no workflow states: AKP
 * marks its work with labels, closes an issue only after approval and never
 * closes or merges a pull request.
 */
function actionLabel(intent: Intent): string {
  if (intent.provider !== "github") return ACTION_LABEL[intent.actionType];
  const pullRequest = intent.observed?.kind === "PULL_REQUEST";
  if (intent.actionType === "TRANSITION") {
    return pullRequest
      ? "Etiquetar el pull request como en curso"
      : "Etiquetar el issue como en curso";
  }
  if (intent.actionType === "CLOSE") {
    return pullRequest
      ? "Etiquetar el pull request como terminado (AKP no lo cierra ni lo fusiona)"
      : "Cerrar el issue como completado";
  }
  return pullRequest
    ? "Comentario de handoff en el pull request"
    : "Comentario de handoff en el issue";
}

export default async function TicketWriteBackPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; result?: string }>;
}) {
  const query = await searchParams;
  const vaultResponse = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const selected =
    vaultResponse.vaults.find((vault) => vault.id === query.vaultId) ??
    vaultResponse.vaults[0];
  if (!selected) {
    return (
      <main>
        <h1>Escritura en tickets</h1>
        <div className="card">No hay vaults visibles para esta identidad.</div>
      </main>
    );
  }
  const scope = `spaceId=${encodeURIComponent(selected.space_id)}&vaultId=${encodeURIComponent(selected.id)}`;
  let pending: Intent[] = [];
  let recent: Intent[] = [];
  let unavailable: string | null = null;
  try {
    [pending, recent] = await Promise.all([
      akp<{ intents: Intent[] }>(
        `/v1/ticket-write-back/intents?${scope}&status=PENDING_APPROVAL`,
      ).then((body) => body.intents),
      akp<{ intents: Intent[] }>(
        `/v1/ticket-write-back/intents?${scope}&limit=50`,
      ).then((body) => body.intents),
    ]);
  } catch (error) {
    unavailable = error instanceof Error ? error.message : "REQUEST_FAILED";
  }

  return (
    <main>
      <p className="muted">
        Jira, Linear y GitHub: comentarios, transiciones, etiquetas y cierres
        que AKP propone
      </p>
      <h1>Escritura en tickets</h1>
      {query.result ? (
        <p className="card">
          Resultado: <code>{query.result}</code>
        </p>
      ) : null}
      <div className="card">
        <strong>Vault</strong>
        <p>
          {vaultResponse.vaults.map((vault, index) => (
            <span key={vault.id}>
              {index > 0 ? " · " : ""}
              <Link href={`/admin/ticket-write-back?vaultId=${vault.id}`}>
                {vault.name}
              </Link>
            </span>
          ))}
        </p>
        <p className="muted">
          AKP solo escribe con un conector habilitado y una credencial de
          escritura propia. Cerrar un ticket requiere siempre una aprobación
          humana; antes de escribir, AKP relee el ticket y registra un conflicto
          si cambió. En GitHub, AKP nunca cierra ni fusiona un pull request ni
          sube código.
        </p>
      </div>
      {unavailable ? (
        <div className="card">
          Requiere permiso de administración sobre todo el vault.{" "}
          <code>{unavailable.slice(0, 200)}</code>
        </div>
      ) : (
        <>
          <h2>Pendientes de aprobación ({pending.length})</h2>
          {pending.length ? (
            pending.map((intent) => (
              <section className="card" key={intent.id}>
                <strong>
                  {actionLabel(intent)} · {intent.provider} {intent.ticketKey}
                </strong>
                <p className="muted">
                  {intent.reason} · agente{" "}
                  <code>{intent.agentPrincipalId?.slice(0, 8) ?? "—"}</code> ·
                  evidencias {intent.evidenceRefs.length} · {intent.createdAt}
                </p>
                {intent.commentBody ? <pre>{intent.commentBody}</pre> : null}
                <form action={decideTicketWrite}>
                  <input type="hidden" name="intentId" value={intent.id} />
                  <input type="hidden" name="vaultId" value={selected.id} />
                  <label>
                    Motivo{" "}
                    <input
                      name="reason"
                      required
                      maxLength={2000}
                      placeholder="Por qué apruebas o rechazas"
                    />
                  </label>{" "}
                  <button type="submit" name="decision" value="APPROVE">
                    Aprobar
                  </button>{" "}
                  <button type="submit" name="decision" value="REJECT">
                    Rechazar
                  </button>
                </form>
              </section>
            ))
          ) : (
            <p className="card">No hay escrituras pendientes.</p>
          )}
          <h2>Historial</h2>
          {recent.length ? (
            <div className="card">
              <table>
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Acción</th>
                    <th>Estado</th>
                    <th>Resultado</th>
                    <th>Petición al proveedor</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((intent) => (
                    <tr key={intent.id}>
                      <td>
                        {intent.provider} {intent.ticketKey}
                        <br />
                        <small>{intent.createdAt}</small>
                      </td>
                      <td>
                        {actionLabel(intent)}
                        <br />
                        <small>
                          {intent.reason} · política {intent.policyDecision}
                        </small>
                      </td>
                      <td>
                        {intent.status}
                        <br />
                        <small>{intent.executionMode ?? "—"}</small>
                      </td>
                      <td>
                        <code>{intent.outcomeCode ?? "—"}</code>
                        {intent.providerStatusCode ? (
                          <small> HTTP {intent.providerStatusCode}</small>
                        ) : null}
                      </td>
                      <td>
                        {intent.providerRequest ? (
                          <small>
                            {String(intent.providerRequest.method)}{" "}
                            {String(intent.providerRequest.url)}
                          </small>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="card">Sin escrituras registradas.</p>
          )}
        </>
      )}
    </main>
  );
}
