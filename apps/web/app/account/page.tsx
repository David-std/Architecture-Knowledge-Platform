import { t } from "../../lib/i18n";
import { akp } from "../../lib/api";
import { browserName } from "../../lib/browser-name";
import { dateTimeLabel, timeAgo } from "../../lib/labels";
import {
  ORGANIZATION_ROLE,
  organizationResult,
  type Organization,
} from "../../lib/organizations";
import { Field } from "../components/field";
import { Notice, PageHeader, Section } from "../components/ui";
import { changeName, changePassword, closeOthers } from "./actions";

interface Account {
  email: string;
  displayName: string;
  createdAt: string;
  hasPassword: boolean;
  passwordUpdatedAt: string | null;
  sessions: Array<{
    id: string;
    createdAt: string;
    lastSeenAt: string;
    userAgent: string | null;
    current: boolean;
  }>;
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const [{ result: code }, { account }, { organizations }] = await Promise.all([
    searchParams,
    akp<{ account: Account }>("/v1/account"),
    akp<{ organizations: Organization[] }>("/v1/organizations"),
  ]);
  const result = organizationResult(code);
  const others = account.sessions.filter(({ current }) => !current).length;
  return (
    <main>
      <PageHeader title={t("Mi cuenta")} />
      {result ? (
        <Notice
          tone={result.tone}
          role={result.tone === "ok" ? "status" : "alert"}
        >
          <p>{result.text}</p>
        </Notice>
      ) : null}
      <div className="account-page">
        <section className="account-card" aria-label={t("Quién eres")}>
          <span className="account-face" aria-hidden="true">
            {account.displayName.slice(0, 1).toUpperCase()}
          </span>
          <h2>{account.displayName}</h2>
          <p className="muted">{account.email}</p>
          <dl className="aside-facts">
            <dt>{t("Desde")}</dt>
            <dd>{dateTimeLabel(account.createdAt)}</dd>
            {organizations.map((organization) => (
              <div key={organization.id}>
                <dt>{organization.name}</dt>
                <dd>{ORGANIZATION_ROLE[organization.role]}</dd>
              </div>
            ))}
          </dl>
        </section>
        <div>
          <Section id="account-name" title={t("Tu nombre")}>
            <form action={changeName} className="work-form">
              <Field
                label={t("Cómo te ven los demás")}
                help={t(
                  "Aparece en lo que propones, apruebas y comentas. El correo lo cambia quien lleva el servidor.",
                )}
              >
                <input
                  name="displayName"
                  required
                  maxLength={200}
                  autoComplete="name"
                  defaultValue={account.displayName}
                />
              </Field>
              <button type="submit">{t("Guardar")}</button>
            </form>
          </Section>
          <Section id="account-password" title={t("Contraseña")}>
            {account.hasPassword ? (
              <form action={changePassword} className="work-form">
                <Field label={t("La de ahora")}>
                  <input
                    name="currentPassword"
                    type="password"
                    required
                    autoComplete="current-password"
                  />
                </Field>
                <Field
                  label={t("La nueva")}
                  help={t(
                    "Al menos 12 caracteres. Una frase que recuerdes sirve mejor que muchos símbolos.",
                  )}
                >
                  <input
                    name="newPassword"
                    type="password"
                    required
                    minLength={12}
                    autoComplete="new-password"
                  />
                </Field>
                <Field label={t("La nueva, otra vez")}>
                  <input
                    name="again"
                    type="password"
                    required
                    minLength={12}
                    autoComplete="new-password"
                  />
                </Field>
                <button type="submit">{t("Cambiar la contraseña")}</button>
              </form>
            ) : (
              <p>{t("Entras con la cuenta de tu empresa: se cambia allí.")}</p>
            )}
          </Section>
          <Section
            id="account-sessions"
            title={t("Dónde tienes la sesión abierta")}
            action={
              others ? (
                <form action={closeOthers}>
                  <button type="submit">{t("Cerrar las demás")}</button>
                </form>
              ) : null
            }
          >
            <ul className="rows">
              {account.sessions.map((session) => (
                <li key={session.id} className="row">
                  <div className="row-main">
                    <strong>{browserName(session.userAgent)}</strong>
                    <p className="row-meta">
                      <span>
                        {session.current
                          ? t("Es esta")
                          : t`Usada ${timeAgo(session.lastSeenAt)}`}
                      </span>
                      <span>{t`Abierta ${timeAgo(session.createdAt)}`}</span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </div>
    </main>
  );
}
