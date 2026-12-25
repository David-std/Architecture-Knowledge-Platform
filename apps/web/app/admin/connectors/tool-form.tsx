"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { t } from "../../../lib/i18n";
import { TOOLS, type ToolConnection, type ToolId } from "../../../lib/tools";
import { ConfirmSubmit } from "../../components/confirm-submit";
import { Field } from "../../components/field";
import { Notice } from "../../components/ui";
import { allowWriting, changeTool, connectTool } from "./actions";

interface Scope {
  spaceId: string;
  vaultId: string;
}

/** What to do in the tool, with the way there; then the token. */
function Token({
  provider,
  purpose,
  site,
  locked,
}: {
  provider: ToolId;
  purpose: "reading" | "writing";
  site: string | null;
  /** Once checked it does not change under what was chosen with it. */
  locked: boolean;
}) {
  const tool = TOOLS.find(({ id }) => id === provider)!;
  const { href, steps } = tool[purpose];
  return (
    <>
      <ol className="tool-steps">
        <li>
          <a
            className="button"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t`Abrir ${tool.name}`}
          </a>
        </li>
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <Field label={t("Token")}>
        <input
          name="token"
          type="password"
          required
          minLength={8}
          autoComplete="off"
          spellCheck={false}
          readOnly={locked}
        />
      </Field>
      {provider === "jira" ? (
        <>
          <Field label={t("Correo de la cuenta")}>
            <input name="email" type="email" required readOnly={locked} />
          </Field>
          {purpose === "reading" ? (
            <Field label={t("Dirección de tu Jira")}>
              <input
                name="site"
                required
                defaultValue={site ?? ""}
                placeholder="equipo.atlassian.net"
                readOnly={locked}
              />
            </Field>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** Connects a tool, or puts another account or other places in its place. */
export function ConnectForm({
  provider,
  connection,
  scope,
  back,
}: {
  provider: ToolId;
  connection: ToolConnection | null;
  scope: Scope;
  back: string;
}) {
  const tool = TOOLS.find(({ id }) => id === provider)!;
  const router = useRouter();
  const [state, act, pending] = useActionState(connectTool, {});
  // A refusal of the second step keeps what the first one found.
  const [found, setFound] = useState(state.found);
  const [all, setAll] = useState(!connection?.places.length);
  useEffect(() => {
    if (state.found) setFound(state.found);
    if (state.done) router.push(back, { scroll: false });
  }, [state, router, back]);
  const everything = tool.allPlaces && all;
  return (
    <form action={act} className="tool-form">
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="spaceId" value={scope.spaceId} />
      <input type="hidden" name="vaultId" value={scope.vaultId} />
      <input type="hidden" name="id" value={connection?.id ?? ""} />
      <input type="hidden" name="step" value={found ? "keep" : "check"} />
      <Token
        provider={provider}
        purpose="reading"
        site={connection?.site ?? null}
        locked={Boolean(found)}
      />
      {found ? (
        <fieldset className="tool-places">
          <legend>
            {tool.places}
            <small>{found.account}</small>
          </legend>
          {tool.allPlaces ? (
            <label>
              <input
                type="checkbox"
                checked={all}
                onChange={(event) => setAll(event.target.checked)}
              />
              {tool.allPlaces}
            </label>
          ) : null}
          {everything
            ? null
            : found.places.map((place) => (
                <label key={place.id}>
                  <input
                    type="checkbox"
                    name="place"
                    value={place.id}
                    defaultChecked={
                      connection?.places.includes(place.id) ??
                      found.places.length === 1
                    }
                  />
                  {place.name}
                </label>
              ))}
          {found.places.length ? null : (
            <p>
              {t("Esta cuenta no ve ninguno. Revisa los permisos del token.")}
            </p>
          )}
        </fieldset>
      ) : null}
      {state.error ? (
        <Notice tone="critical" role="alert">
          <p>{state.error}</p>
        </Notice>
      ) : null}
      <div className="actions">
        <button type="submit" className="button-primary" disabled={pending}>
          {pending ? t("Comprobando…") : found ? t("Conectar") : t("Continuar")}
        </button>
        {found ? (
          <button type="button" onClick={() => setFound(undefined)}>
            {t("Usar otro token")}
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function WritingForm({
  provider,
  id,
  back,
}: {
  provider: ToolId;
  id: string;
  back: string;
}) {
  const router = useRouter();
  const [state, act, pending] = useActionState(allowWriting, {});
  useEffect(() => {
    if (state.done) router.push(back, { scroll: false });
  }, [state, router, back]);
  return (
    <form action={act} className="tool-form">
      <input type="hidden" name="id" value={id} />
      <Token provider={provider} purpose="writing" site={null} locked={false} />
      {state.error ? (
        <Notice tone="critical" role="alert">
          <p>{state.error}</p>
        </Notice>
      ) : null}
      <div className="actions">
        <button type="submit" className="button-primary" disabled={pending}>
          {pending ? t("Comprobando…") : t("Permitir que escriba")}
        </button>
      </div>
    </form>
  );
}

/** What a connection offers without asking for a token. */
export function ConnectionActions({
  connection,
  name,
}: {
  connection: ToolConnection;
  name: string;
}) {
  const [state, act, pending] = useActionState(changeTool, {});
  const { writing } = connection;
  return (
    <form action={act} className="tool-actions">
      <input type="hidden" name="id" value={connection.id} />
      {writing ? (
        <button
          type="submit"
          name="change"
          value={writing.enabled ? "stop-writing" : "write"}
          disabled={pending}
        >
          {writing.enabled ? t("Dejar de escribir") : t("Volver a escribir")}
        </button>
      ) : null}
      <button
        type="submit"
        name="change"
        value={connection.active ? "pause" : "resume"}
        disabled={pending}
      >
        {connection.active ? t("Pausar") : t("Reanudar")}
      </button>
      <ConfirmSubmit
        label={t("Desconectar")}
        question={t`Se olvida el token de ${name}. Lo que ya trajo se queda en la base.`}
        confirmLabel={t("Desconectar")}
        name="change"
        value="disconnect"
      />
      {state.error ? (
        <Notice tone="critical" role="alert">
          <p>{state.error}</p>
        </Notice>
      ) : null}
    </form>
  );
}
