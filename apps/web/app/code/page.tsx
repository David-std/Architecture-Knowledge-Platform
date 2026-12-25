import { headers } from "next/headers";
import { consoleAddress } from "../../lib/pass-through";
import { t } from "../../lib/i18n";
import { akpOptional, akpVaults } from "../../lib/api";
import type { MappedProject, TicketPlace } from "../../lib/code-map";
import { CopyValue } from "../components/copy-value";
import { Scene } from "../components/artwork-cover";
import { InBase } from "../components/base-menu";
import { Icon } from "../components/icons";
import { PageHeader } from "../components/ui";
import { CodeScreen } from "./code-screen";
import { Repositories, type CodeBase } from "./repositories";

export default async function CodePage({
  searchParams,
}: {
  searchParams: Promise<{ proyecto?: string }>;
}) {
  const [query, answer, { vaults, chosen }] = await Promise.all([
    searchParams,
    akpOptional<{ projects: MappedProject[]; ticketPlaces?: TicketPlace[] }>(
      "/v1/projects/maps",
    ),
    akpVaults<CodeBase>(),
  ]);
  const every = answer?.projects ?? [];
  // A link to a repository of another base goes to that base.
  const asked = every.find(({ id, slug }) =>
    [id, slug].includes(query.proyecto ?? ""),
  );
  const base = asked?.vaultId ?? chosen;
  const places = (answer?.ticketPlaces ?? []).filter(
    ({ vaultId }) => !base || vaultId === base,
  );
  const projects = base
    ? every.filter(({ vaultId }) => vaultId === base)
    : every;
  // One base at a time: what is of another is seen from it.
  const bases = vaults
    .filter(({ id }) => !base || id === base)
    .map(({ id, name }) => ({ id, name }));
  if (projects.some(({ map }) => map))
    return (
      <>
        <InBase id={asked?.vaultId} />
        <CodeScreen
          projects={projects}
          managed={projects}
          places={places}
          bases={bases}
        />
      </>
    );
  const sent = await headers();
  const address = consoleAddress(sent, "http://127.0.0.1:3000");
  const windows = /Windows/iu.test(sent.get("user-agent") ?? "");
  const install = windows
    ? `irm ${address}/install.ps1 | iex`
    : `curl -fsSL ${address}/install.sh | sh`;
  return (
    <main>
      <PageHeader
        title={t("Código")}
        help={t(
          "El mapa de los repositorios del equipo: qué hace cada parte, con qué se conecta y a qué afecta cambiarla. Se guarda el mapa, nunca el código.",
        )}
        actions={
          <Repositories places={places} projects={projects} bases={bases} />
        }
      />
      <div className="first-map">
        <figure>
          <Scene name="plan" />
          <figcaption>
            {t(
              "Cada parte del repositorio, con sus archivos y lo que la une a las demás.",
            )}
          </figcaption>
        </figure>
        <section aria-labelledby="first-map">
          <h2 id="first-map">{t("Trae el primer repositorio")}</h2>
          <ol className="setup-steps">
            <li>
              <p>
                {t(
                  "Pega esto en una terminal. Instala la orden akp e inicia sesión:",
                )}
              </p>
              <CopyValue value={install} label={t("la orden")} />
              <p className="muted">
                {t("¿Ya la tienes? Entra con akp auth login.")}
              </p>
            </li>
            <li>
              <p>
                {t(
                  "En la misma terminal, entra en la carpeta del repositorio:",
                )}
              </p>
              <CopyValue
                value={
                  windows
                    ? "cd C:\\ruta\\de\\tu-repositorio"
                    : "cd /ruta/de/tu-repositorio"
                }
                label={t("la orden")}
              />
              <p className="muted">
                {t(
                  "¿No lo tienes en este equipo? Descárgalo antes con git clone y su dirección.",
                )}
              </p>
            </li>
            <li>
              <p>{t("Ahí dentro, envía su mapa:")}</p>
              <CopyValue
                value={`akp project push${base ? ` --base ${base}` : ""}`}
                label={t("la orden")}
              />
            </li>
          </ol>
          <h3>{t("Con el mapa podrás ver")}</h3>
          <ul className="gains">
            <li>
              <Icon name="search" size={18} />
              {t("Qué hace cada parte y quién la usa")}
            </li>
            <li>
              <Icon name="relations" size={18} />
              {t("A qué afecta cambiar un archivo")}
            </li>
            <li>
              <Icon name="base" size={18} />
              {t("Qué documentos hablan de ella")}
            </li>
          </ul>
        </section>
      </div>
    </main>
  );
}
