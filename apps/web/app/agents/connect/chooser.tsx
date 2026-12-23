"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type {
  Assistant,
  Platform,
  SetupStep,
  Way,
} from "../../../lib/assistants";
import { MARKS, type MarkName } from "../../../lib/assistant-marks";
import { t } from "../../../lib/i18n";
import { Icon } from "../../components/icons";
import { Notice } from "../../components/ui";
import { newConnection } from "./actions";

const EVERY = 4000;
/** An approval has ten minutes; after that nobody is waiting. */
const FOR = 10 * 60_000;

function Mark({ name }: { name: MarkName }) {
  return (
    <span className={`setup-mark is-${name}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
        <path d={MARKS[name]} />
      </svg>
    </span>
  );
}

function CopyBlock({ value, command }: { value: string; command: boolean }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!state) return;
    const back = setTimeout(() => setState(""), 2500);
    return () => clearTimeout(back);
  }, [state]);
  return (
    <div className="setup-copy">
      <code className={command ? "is-command" : undefined}>{value}</code>
      <button
        type="button"
        className="button-primary"
        onClick={() =>
          navigator.clipboard.writeText(value).then(
            () => setState("done"),
            () => setState("failed"),
          )
        }
      >
        <Icon name={state === "done" ? "approved" : "copy"} />
        <span aria-live="polite">
          {state === "done"
            ? t("Copiado")
            : state === "failed"
              ? t("No se pudo copiar")
              : command
                ? t("Copiar la orden")
                : t("Copiar")}
        </span>
      </button>
    </div>
  );
}

function Steps({
  steps,
  platform,
}: {
  steps: SetupStep[];
  platform: Platform;
}) {
  return (
    <ol className="setup-steps">
      {steps.map(({ text, copy }) => {
        const value =
          copy &&
          (typeof copy.value === "string" ? copy.value : copy.value[platform]);
        return (
          <li key={text}>
            <p>{text}</p>
            {copy && value ? (
              <CopyBlock key={value} value={value} command={copy.command} />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** The steps of one way, and what is missing when it cannot work yet. */
function WaySteps({
  way,
  platform,
  published,
}: {
  way: Way;
  platform: Platform;
  published: boolean;
}) {
  return (
    <>
      {way.fromInternet && !published ? (
        <Notice tone="attention" title={t("Necesita que AKP esté en internet")}>
          <p>
            {t(
              "Se conecta desde la nube y no puede llegar a esta dirección. Cuando AKP tenga un dominio con HTTPS, estos pasos servirán tal cual.",
            )}
          </p>
        </Notice>
      ) : null}
      <Steps steps={way.steps} platform={platform} />
    </>
  );
}

/** Waits for the assistant to sign in, and says so without reloading. */
function Check({ known, talks }: { known: string[]; talks: boolean }) {
  const [found, setFound] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    if (!waiting || found) return;
    const until = Date.now() + FOR;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const look = async () => {
      if (Date.now() > until) return setWaiting(false);
      if (!document.hidden) {
        const connection = await newConnection(known).catch(() => null);
        if (stopped) return;
        if (connection) return setFound(connection.clientName);
      }
      timer = setTimeout(look, EVERY);
    };
    timer = setTimeout(look, EVERY);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [known, waiting, found]);
  return (
    <div className={`setup-check${found ? " is-done" : ""}`} role="status">
      <span className="setup-check-mark" aria-hidden="true">
        <Icon name={found ? "approved" : "waiting"} size={18} />
      </span>
      {found ? (
        <>
          <p>
            <strong>{t`${found} ya está conectado`}</strong>
            <span>
              {talks
                ? t("Prueba a pedirle: «usa akp y dime qué bases tengo».")
                : t("Ya puede trabajar en tu nombre.")}
            </span>
          </p>
          <Link className="button" href="/agents">
            {t("Ver las conectadas")}
          </Link>
        </>
      ) : waiting ? (
        <p>
          <strong>{t("Esperando a tu asistente")}</strong>
          <span>
            {t(
              "Cuando apruebes la conexión, lo verás aquí. No hace falta recargar.",
            )}
          </span>
        </p>
      ) : (
        <>
          <p>
            <strong>{t("Todavía no se ha conectado nadie")}</strong>
            <span>{t("Repasa los pasos y vuelve a comprobarlo.")}</span>
          </p>
          <button type="button" onClick={() => setWaiting(true)}>
            {t("Comprobar de nuevo")}
          </button>
        </>
      )}
    </div>
  );
}

export function AssistantChooser({
  assistants,
  published,
  detected,
  known,
}: {
  assistants: Assistant[];
  /** Whether the address of this console is reached from the internet. */
  published: boolean;
  detected: Platform;
  /** The connections there were when the page was opened. */
  known: string[];
}) {
  const [chosen, setChosen] = useState(assistants[0]!.id);
  const [platform, setPlatform] = useState(detected);
  const [open, setOpen] = useState<string | null>(null);
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const assistant = assistants.find(({ id }) => id === chosen)!;
  const choose = (id: string) => {
    setChosen(id);
    setOpen(null);
  };
  const move = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[
      event.key
    ];
    if (!step) return;
    event.preventDefault();
    const at = assistants.findIndex(({ id }) => id === chosen);
    const next =
      assistants[(at + step + assistants.length) % assistants.length]!.id;
    choose(next);
    tabs.current.get(next)?.focus();
  };
  const [first, ...others] = assistant.ways;
  const perPlatform = first.steps.some(
    ({ copy }) => copy && typeof copy.value !== "string",
  );
  return (
    <div className="setup">
      <div
        className="setup-list"
        role="tablist"
        aria-label={t("Tu asistente")}
        aria-orientation="vertical"
        onKeyDown={move}
      >
        {assistants.map(({ id, name, mark, where }) => (
          <button
            key={id}
            ref={(node) => {
              if (node) tabs.current.set(id, node);
              else tabs.current.delete(id);
            }}
            type="button"
            role="tab"
            id={`setup-${id}`}
            aria-selected={id === chosen}
            aria-controls="setup-panel"
            tabIndex={id === chosen ? 0 : -1}
            onClick={() => choose(id)}
          >
            <Mark name={mark} />
            <span className="setup-name">
              <strong>{name}</strong>
              <span>{where}</span>
            </span>
          </button>
        ))}
      </div>
      <div
        className="setup-panel"
        role="tabpanel"
        id="setup-panel"
        aria-labelledby={`setup-${chosen}`}
      >
        <div className="setup-head">
          <Mark name={assistant.mark} />
          <h2>{assistant.name}</h2>
          {perPlatform ? (
            <span
              className="setup-platforms"
              role="group"
              aria-label={t("Tu sistema")}
            >
              {(["windows", "unix"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={platform === id}
                  onClick={() => setPlatform(id)}
                >
                  {id === "windows" ? "Windows" : t("macOS y Linux")}
                </button>
              ))}
            </span>
          ) : null}
        </div>
        <h3 className="setup-way">{first.title}</h3>
        <WaySteps way={first} platform={platform} published={published} />
        {others.map((way) => (
          <section className="setup-other" key={way.id}>
            <button
              type="button"
              aria-expanded={open === way.id}
              aria-controls={`setup-way-${way.id}`}
              onClick={() => setOpen(open === way.id ? null : way.id)}
            >
              <span>
                <strong>{way.title}</strong>
                <span>
                  {way.fromInternet && !published
                    ? t("Cuando AKP esté en internet")
                    : t("Otra forma de conectarlo")}
                </span>
              </span>
              <Icon name="next" />
            </button>
            <div id={`setup-way-${way.id}`} hidden={open !== way.id}>
              <WaySteps way={way} platform={platform} published={published} />
            </div>
          </section>
        ))}
        <Check known={known} talks={chosen !== "terminal"} />
      </div>
    </div>
  );
}
