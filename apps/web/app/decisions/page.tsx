import { t } from "../../lib/i18n";
import { InBase } from "../components/base-menu";
import { Flow } from "../components/flow";
import {
  knownReferences,
  workObjectReferences,
} from "../../lib/known-references";
import { Help } from "../components/help";
import { DateField } from "../components/date-field";
import { ListField } from "../components/list-field";
import { Field } from "../components/field";
import { Scene } from "../components/artwork-cover";
import { Icon } from "../components/icons";
import Link from "next/link";
import { Empty, PageHeader, Status } from "../components/ui";
import { akp, akpVaults } from "../../lib/api";
import { codeLabel, relativeTime } from "../../lib/labels";
import { principalNamer } from "../../lib/people";
import { providersLabel } from "../../lib/team-policies";
import {
  decisionState,
  objectClassLabel,
  sessionState,
} from "../../lib/work-labels";
import { ActionResult } from "./action-result";
import { ContextNotice } from "./context-notice";
import { createDecision, openSession } from "./actions";
import { Drawer } from "../components/drawer";
import { NoBase } from "../components/no-base";
import { Record, Records } from "../work/records";
import { DecisionPreview } from "./decision-preview";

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
  display_name?: string | null;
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
  participants?: Array<{ user_id: string; role: string }>;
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

/** States in which someone still has to do something. */
const OPEN_STATES = [
  "DRAFT",
  "CONSULTATION",
  "READY_FOR_REVIEW",
  "PENDING_REVIEW",
];

function SessionForm({
  vault,
}: {
  vault: { id: string; name: string; space_id: string };
}) {
  return (
    <form action={openSession} className="work-form">
      <input type="hidden" name="vaultId" value={vault.id} />
      <input type="hidden" name="spaceId" value={vault.space_id} />
      <Field label={t("Para qué es")}>
        <input
          name="purpose"
          required
          maxLength={400}
          placeholder={t("Elegir la cola de los pagos")}
        />
      </Field>
      <button type="submit" className="button-primary">
        {t("Abrir la sesión")}
      </button>
    </form>
  );
}

export default async function DecisionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    sessionId?: string;
    ver?: string;
    nueva?: string;
    notice?: string;
    error?: string;
  }>;
}) {
  const query = await searchParams;
  const [sessionsResponse, { vaults, chosen }] = await Promise.all([
    akp<{ sessions: Session[] }>("/v1/sessions"),
    akpVaults<{ id: string; name: string; space_id: string }>(),
  ]);
  const baseName = (id: string) =>
    vaults.find((vault) => vault.id === id)?.name ?? "";
  // A decision takes its evidence from the base of its session.
  const ofBase = sessionsResponse.sessions.filter(
    ({ vaultId }) => !chosen || vaultId === chosen,
  );
  const selected =
    sessionsResponse.sessions.find(
      (session) => session.id === query.sessionId,
    ) ?? ofBase[0];
  if (!selected) {
    return (
      <main>
        <PageHeader
          title={t("Decisiones de arquitectura")}
          help={t(
            "Cada decisión pasa por consulta y revisión antes de publicarse.",
          )}
        />
        <ActionResult error={query.error} />
        {vaults[0] ? (
          <Empty
            scene="ways"
            action={
              <Drawer
                label={t("Abrir una sesión")}
                icon="add"
                className="button-primary"
              >
                <SessionForm vault={vaults[0]} />
              </Drawer>
            }
          >
            {t`Una decisión se toma dentro de una sesión de trabajo, y en ${vaults[0].name} no tienes ninguna.`}
          </Empty>
        ) : (
          <NoBase scene="ways" />
        )}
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
  const known = [
    ...workObjectReferences(refsResponse.refs),
    ...(await knownReferences(selected.vaultId)),
  ];
  const humanPrincipals = state.principals.filter(
    (principal) => principal.kind === "HUMAN" && principal.state === "ACTIVE",
  );
  const workObjects = refsResponse.refs.filter(
    (ref) => ref.workObjectClass !== null,
  );

  const principalName = principalNamer(state.principals);
  const ofVault = vaults.find(({ id }) => id === selected.vaultId);
  const roleOf = (principal: Principal) =>
    state.participants?.find((person) => person.user_id === principal.user_id)
      ?.role;
  const work = sessionState(selected.workStatus);
  const { decisions } = decisionsResponse;
  const open = decisions.filter((decision) =>
    OPEN_STATES.includes(decision.status),
  );
  const groups = [
    { id: "decisions-open", title: t("En curso"), items: open },
    {
      id: "decisions-closed",
      title: t("Cerradas"),
      items: decisions.filter((decision) => !open.includes(decision)),
    },
  ].filter((group) => group.items.length);
  // A failed creation comes back here, so its form is what the person needs.
  const creating =
    !decisions.length || query.nueva === "1" || Boolean(query.error);
  const reading = creating
    ? undefined
    : (decisions.find((decision) => decision.id === query.ver) ??
      groups[0]?.items[0]);
  const listHref = `/decisions?sessionId=${selected.id}`;
  const detailHref = (decision: Decision) =>
    `/decisions/${decision.id}?sessionId=${selected.id}`;

  return (
    <main>
      <InBase id={selected.vaultId} />
      <PageHeader
        title={t("Decisiones de arquitectura")}
        help={t(
          "Cada decisión pasa por consulta y revisión antes de publicarse.",
        )}
        actions={
          humanPrincipals.length && !creating ? (
            <Link className="button" href={`${listHref}&nueva=1`}>
              {t("Nueva decisión")}
            </Link>
          ) : null
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice
        status={state.contextRevision.status}
        sessionId={selected.id}
        back={listHref}
      />

      <div className="split has-log">
        <div className="split-list log">
          <h2 className="log-title" id="decision-log">
            <Icon name="record" size={18} />
            {t("Registro de decisiones")}
            <span>{decisions.length}</span>
          </h2>
          <section aria-labelledby="decision-session">
            <h3 id="decision-session">{t("Sesión de trabajo")}</h3>
            <div className="decision-session">
              <Link href={`/sessions/${selected.id}`}>{selected.purpose}</Link>
              <span className="muted">{baseName(selected.vaultId)}</span>
              <Status tone={work.tone}>{work.label}</Status>
              {ofBase.length > 1 ? (
                <details>
                  <summary>
                    {t("Cambiar de sesión (")}
                    {ofBase.length})
                  </summary>
                  <ul>
                    {ofBase.map((session) => (
                      <li key={session.id}>
                        <Link
                          className="pick"
                          href={`/decisions?sessionId=${session.id}`}
                          aria-current={
                            session.id === selected.id ? "true" : undefined
                          }
                        >
                          {session.purpose}
                          <span className="pick-meta">
                            {sessionState(session.workStatus).label}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {ofVault ? (
                <Drawer label={t("Abrir otra sesión")} icon="add">
                  <SessionForm vault={ofVault} />
                </Drawer>
              ) : null}
            </div>
          </section>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={group.id}>
              <h3 id={group.id}>
                {group.title} <span>{group.items.length}</span>
              </h3>
              <ul>
                {group.items.map((decision) => {
                  const about = decisionState(decision.status);
                  const content = (
                    <>
                      <strong>{decision.title}</strong>
                      <span className="pick-meta">
                        <Status tone={about.tone}>{about.label}</Status>
                        <time dateTime={decision.updatedAt}>
                          {relativeTime(decision.updatedAt)}
                        </time>
                      </span>
                    </>
                  );
                  return (
                    <li key={decision.id}>
                      <Link
                        className="pick pick-wide"
                        href={`${listHref}&ver=${decision.id}`}
                        aria-current={
                          decision.id === reading?.id ? "true" : undefined
                        }
                        scroll={false}
                      >
                        {content}
                      </Link>
                      <Link
                        className="pick pick-narrow"
                        href={detailHref(decision)}
                      >
                        {content}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {decisions.length ? null : (
            <div className="log-empty">
              <Scene name="ways" />
              <p>
                {t(
                  "Ninguna todavía. Aquí quedará cada una, con su estado y su fecha.",
                )}
              </p>
            </div>
          )}
        </div>

        {reading ? (
          <DecisionPreview
            sessionId={selected.id}
            decision={reading}
            principalName={principalName}
            href={detailHref(reading)}
          />
        ) : creating ? (
          <section
            className="split-view is-form"
            id="nueva-decision"
            aria-labelledby="new-decision"
          >
            <div className="split-view-head">
              <div>
                <h2 id="new-decision">{t("Nueva decisión")}</h2>
              </div>
              {decisions.length ? (
                <Link className="button" href={listHref}>
                  {t("Cancelar")}
                </Link>
              ) : null}
            </div>
            <Flow
              label={t("Qué recorre una decisión")}
              steps={[
                { icon: "draft", name: t("Plantearla"), note: t("Ahora") },
                { icon: "decision", name: t("Alternativas") },
                { icon: "people", name: t("Consultas") },
                { icon: "approved", name: t("Elegir") },
                { icon: "review", name: t("Revisión") },
              ]}
            />
            {humanPrincipals.length ? (
              <form action={createDecision} className="work-form is-split">
                <input type="hidden" name="sessionId" value={selected.id} />
                <Field
                  label={t("Quién decide")}
                  help={t(
                    "Solo una persona puede decidir. Lo que sugiera un agente no cuenta hasta que ella lo marque como considerado.",
                  )}
                  className="is-wide"
                >
                  <select name="decisionAuthorityPrincipalId" required>
                    {humanPrincipals.map((principal) => {
                      const role = roleOf(principal);
                      return (
                        <option key={principal.id} value={principal.id}>
                          {principalName(principal.id)}
                          {role ? t`, ${codeLabel(role)} de la sesión` : ""}
                        </option>
                      );
                    })}
                  </select>
                </Field>
                <Field label={t("Título")} className="is-wide">
                  <input name="title" required maxLength={200} />
                </Field>
                <Field label={t("Problema")}>
                  <textarea name="problem" required />
                </Field>
                <Field label={t("Contexto")}>
                  <textarea name="context" required />
                </Field>
                <ListField
                  name="drivers"
                  required
                  label={t("Motivos")}
                  placeholder={t("Por qué hay que decidir ahora")}
                />
                <ListField
                  name="qualityAttributes"
                  required
                  label={t("Qué tiene que cuidar")}
                  placeholder={t("Otra cualidad")}
                  suggestions={[
                    t("Seguridad"),
                    t("Rendimiento"),
                    t("Coste"),
                    t("Facilidad de cambio"),
                    t("Disponibilidad"),
                    t("Privacidad"),
                  ]}
                />
                <ListField
                  name="evidenceRefs"
                  required
                  label={t("Evidencia")}
                  placeholder={t("Busca o pega un enlace")}
                  known={known}
                  help={
                    <Help about={t("evidencia")}>
                      {t(
                        "En qué se apoya: un ticket, una medición, un documento o un enlace.",
                      )}
                    </Help>
                  }
                />
                <Field label={t("Cómo se sabrá que funcionó")}>
                  <textarea name="verificationPlan" required />
                </Field>
                <fieldset className="is-wide">
                  <legend>{t("Elementos de trabajo afectados")}</legend>
                  {workObjects.length ? (
                    workObjects.map((ref) => (
                      <label key={ref.id}>
                        <input
                          type="checkbox"
                          name="affectedObjectRefIds"
                          value={ref.id}
                        />
                        {ref.title?.trim() || ref.externalId} (
                        {objectClassLabel(ref.workObjectClass).toLowerCase()}
                        {t(" en")} {providersLabel([ref.provider])})
                      </label>
                    ))
                  ) : (
                    <p className="muted">
                      {t(
                        "Esta sesión no tiene elementos de trabajo vinculados.",
                      )}
                    </p>
                  )}
                </fieldset>
                <details className="is-wide">
                  <summary>{t("Plazos y otros datos")}</summary>
                  <div className="work-form is-split">
                    <DateField
                      label={t("Comprobar antes de")}
                      empty={t("Sin plazo")}
                      name="verificationDueAt"
                      time="end"
                      min={new Date().toISOString().slice(0, 10)}
                    />
                    <DateField
                      label={t("Decidir antes de")}
                      empty={t("Sin plazo")}
                      name="decisionDeadline"
                      time="end"
                      min={new Date().toISOString().slice(0, 10)}
                    />
                    <ListField
                      name="affectedRefs"
                      label={t("También afecta a")}
                      placeholder={t("Servicio, repositorio o documento")}
                      known={known}
                    />
                    {decisions.length ? (
                      <Field label={t("Sustituye a")} optional>
                        <select name="supersedesCandidateId" defaultValue="">
                          <option value="">{t("Ninguna")}</option>
                          {decisions.map((decision) => (
                            <option key={decision.id} value={decision.id}>
                              {decision.title}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}
                  </div>
                </details>
                <button type="submit" className="button-primary">
                  {t("Crear decisión")}
                </button>
              </form>
            ) : (
              <Empty>
                {t(
                  "No hay personas activas en esta sesión que puedan decidir. Añade a una para plantear una decisión.",
                )}
              </Empty>
            )}
          </section>
        ) : null}
      </div>

      <Records>
        <Record
          title={t("Sesión")}
          items={[
            [t("Sesión"), selected.id],
            [t("Versión del conocimiento"), selected.contextRevisionSetHash],
          ]}
        />
        <Record
          title={t("Personas que pueden decidir")}
          items={humanPrincipals.map((principal) => [
            principalName(principal.id),
            principal.user_id
              ? t`${principal.id} (usuario ${principal.user_id})`
              : principal.id,
          ])}
        />
        <Record
          title={t("Decisiones")}
          items={decisions.flatMap((decision): Array<[string, string]> => [
            [decision.title, decision.id],
            [
              t`${decision.title}, identidad de quien decide`,
              decision.decisionAuthorityPrincipalId,
            ],
            ...(decision.publishedRevision
              ? [
                  [
                    t`${decision.title}, versión publicada`,
                    decision.publishedRevision,
                  ] as [string, string],
                ]
              : []),
          ])}
        />
      </Records>
    </main>
  );
}
