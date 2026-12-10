import Link from "next/link";
import { akp } from "../../lib/api";
import { createDecision } from "./actions";

type Session = {
  id: string;
  spaceId: string;
  vaultId: string;
  purpose: string;
  workStatus: string;
  contextRevisionSetHash?: string | null;
};

type Principal = {
  id: string;
  kind: string;
  user_id: string | null;
  state: string;
};

type ExternalRef = {
  id: string;
  provider: string;
  objectType: string;
  externalId: string;
  title: string | null;
  workObjectClass: string | null;
};

type SessionState = {
  session: Session;
  principals: Principal[];
  contextRevision: {
    status: string;
    changedDimensions?: string[];
  };
};

type Decision = {
  id: string;
  title: string;
  status: string;
  decisionAuthorityPrincipalId: string;
  reviewId?: string | null;
  reviewStatus?: string | null;
  publishedRevision?: string | null;
  updatedAt: string;
};

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

export default async function DecisionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    sessionId?: string;
    notice?: string;
    error?: string;
  }>;
}) {
  const query = await searchParams;
  const sessionsResponse = await akp<{ sessions: Session[] }>("/v1/sessions");
  const selected =
    sessionsResponse.sessions.find(
      (session) => session.id === query.sessionId,
    ) ?? sessionsResponse.sessions[0];

  if (!selected) {
    return (
      <main>
        <p className="muted">Trabajo del equipo</p>
        <h1>Decisiones de arquitectura</h1>
        <div className="card">
          No hay sesiones de trabajo visibles. Crea o abre una sesión antes de
          iniciar una decisión.
        </div>
      </main>
    );
  }

  const [state, decisionsResponse, refsResponse] = await Promise.all([
    akp<SessionState>(`/v1/sessions/${encodeURIComponent(selected.id)}/state`),
    akp<{ decisions: Decision[] }>(
      `/v1/sessions/${encodeURIComponent(selected.id)}/decisions`,
    ),
    akp<{ refs: ExternalRef[] }>(
      `/v1/sessions/${encodeURIComponent(selected.id)}/external-refs`,
    ),
  ]);
  const humanPrincipals = state.principals.filter(
    (principal) => principal.kind === "HUMAN" && principal.state === "ACTIVE",
  );
  const workObjects = refsResponse.refs.filter(
    (ref) => ref.workObjectClass !== null,
  );

  return (
    <main>
      <p className="muted">
        Trabajo del equipo · cada decisión pasa por consulta y revisión
      </p>
      <h1>Decisiones de arquitectura</h1>

      {query.notice ? <p className="card">{query.notice}</p> : null}
      {query.error ? (
        <p className="card">
          <strong>No se pudo completar la acción:</strong> {query.error}
        </p>
      ) : null}

      <section className="card">
        <h2>Sesión de trabajo</h2>
        <p>
          <strong>{selected.purpose}</strong>{" "}
          <span className="badge">{selected.workStatus}</span>
        </p>
        <p className="muted">
          versión del conocimiento {short(selected.contextRevisionSetHash)} ·{" "}
          {state.contextRevision.status}
        </p>
        <p>
          <span className="muted">Cambiar de sesión: </span>
          {sessionsResponse.sessions.map((session, index) => (
            <span key={session.id}>
              {index > 0 ? " · " : ""}
              <Link href={`/decisions?sessionId=${session.id}`}>
                {session.purpose}
              </Link>
            </span>
          ))}
        </p>
      </section>

      <div className="grid" style={{ marginTop: 18 }}>
        <section className="card">
          <h2>Decisiones en curso</h2>
          {decisionsResponse.decisions.length ? (
            <table>
              <thead>
                <tr>
                  <th>Decisión</th>
                  <th>Estado</th>
                  <th>Quién decide</th>
                  <th>Revisión</th>
                </tr>
              </thead>
              <tbody>
                {decisionsResponse.decisions.map((decision) => (
                  <tr key={decision.id}>
                    <td>
                      <Link
                        href={`/decisions/${decision.id}?sessionId=${selected.id}`}
                      >
                        {decision.title}
                      </Link>
                    </td>
                    <td>{decision.status}</td>
                    <td>
                      <code>
                        {short(decision.decisionAuthorityPrincipalId)}
                      </code>
                    </td>
                    <td>
                      {decision.reviewId ? (
                        <Link href={`/reviews/${decision.reviewId}`}>
                          {decision.reviewStatus ?? "revisión"}
                        </Link>
                      ) : decision.publishedRevision ? (
                        <code>{short(decision.publishedRevision)}</code>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No hay decisiones en esta sesión.</p>
          )}
        </section>

        <section className="card">
          <h2>Nueva decisión</h2>
          <p className="muted">
            La autoridad de decisión debe ser un participante humano. Las
            alternativas sugeridas por agentes no adquieren autoridad hasta que
            esa persona las marque como consideradas.
          </p>
          {humanPrincipals.length ? (
            <form action={createDecision} className="stack">
              <input type="hidden" name="sessionId" value={selected.id} />
              <label>
                Quién decide
                <select name="decisionAuthorityPrincipalId" required>
                  {humanPrincipals.map((principal) => (
                    <option key={principal.id} value={principal.id}>
                      {short(principal.id)} · usuario {short(principal.user_id)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Título
                <input name="title" required maxLength={200} />
              </label>
              <label>
                Problema
                <textarea name="problem" required />
              </label>
              <label>
                Contexto
                <textarea name="context" required />
              </label>
              <label>
                Motivos que la impulsan · uno por línea
                <textarea name="drivers" required />
              </label>
              <label>
                Atributos de calidad · uno por línea
                <textarea name="qualityAttributes" required />
              </label>
              <label>
                Evidencia (referencias) · una por línea
                <textarea name="evidenceRefs" required />
              </label>
              <label>
                Referencias afectadas · una por línea
                <textarea name="affectedRefs" />
              </label>
              <fieldset>
                <legend>Elementos de trabajo afectados</legend>
                {workObjects.length ? (
                  workObjects.map((ref) => (
                    <label key={ref.id}>
                      <input
                        type="checkbox"
                        name="affectedObjectRefIds"
                        value={ref.id}
                      />{" "}
                      {ref.title?.trim() || ref.externalId} ·{" "}
                      {ref.workObjectClass} · {ref.provider}
                    </label>
                  ))
                ) : (
                  <p className="muted">
                    Esta sesión no tiene elementos de trabajo vinculados.
                  </p>
                )}
              </fieldset>
              <label>
                Cómo se comprobará
                <textarea name="verificationPlan" required />
              </label>
              <label>
                Comprobar antes de · fecha ISO 8601, opcional
                <input
                  name="verificationDueAt"
                  placeholder="2026-10-01T12:00:00Z"
                />
              </label>
              <label>
                Fecha límite para decidir · ISO 8601, opcional
                <input
                  name="decisionDeadline"
                  placeholder="2026-10-01T12:00:00Z"
                />
              </label>
              <label>
                Sustituye a la decisión (UUID) · opcional
                <input name="supersedesCandidateId" />
              </label>
              <button type="submit">Crear decisión</button>
            </form>
          ) : (
            <p>No hay personas activas en esta sesión que puedan decidir.</p>
          )}
        </section>
      </div>
    </main>
  );
}
