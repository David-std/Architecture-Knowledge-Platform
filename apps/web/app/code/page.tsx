import { t } from "../../lib/i18n";
import { akpOptional, akpVaults } from "../../lib/api";
import type { MappedProject } from "../../lib/code-map";
import { CopyValue } from "../components/copy-value";
import Link from "next/link";
import { Scene } from "../components/artwork-cover";
import { Icon } from "../components/icons";
import { PageHeader } from "../components/ui";
import { CodeScreen } from "./code-screen";
import { Repositories, type CodeBase } from "./repositories";

export default async function CodePage() {
  const [answer, { vaults }] = await Promise.all([
    akpOptional<{ projects: MappedProject[] }>("/v1/projects/maps"),
    akpVaults<CodeBase>(),
  ]);
  const projects = answer?.projects ?? [];
  const bases = vaults.map(({ id, name }) => ({ id, name }));
  if (projects.some(({ map }) => map))
    return <CodeScreen projects={projects} bases={bases} />;
  return (
    <main>
      <PageHeader
        title={t("Código")}
        help={t(
          "El mapa de los repositorios del equipo: qué hace cada parte, con qué se conecta y a qué afecta cambiarla. Se guarda el mapa, nunca el código.",
        )}
        actions={<Repositories projects={projects} bases={bases} />}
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
                {t("Entra desde la terminal de tu equipo.")}{" "}
                <Link href="/agents#conectar">
                  {t("Instalar la orden akp")}
                </Link>
              </p>
              <CopyValue value="akp auth login" label={t("la orden")} />
            </li>
            <li>
              <p>{t("Ejecuta esto en la carpeta del repositorio.")}</p>
              <CopyValue value="akp project push" label={t("la orden")} />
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
