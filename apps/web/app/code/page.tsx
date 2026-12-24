import { t } from "../../lib/i18n";
import { akpOptional } from "../../lib/api";
import type { MappedProject } from "../../lib/code-map";
import { CopyValue } from "../components/copy-value";
import { Empty, PageHeader } from "../components/ui";
import { CodeScreen } from "./code-screen";

export default async function CodePage() {
  const answer = await akpOptional<{ projects: MappedProject[] }>(
    "/v1/projects/maps",
  );
  const projects = (answer?.projects ?? []).filter(({ map }) => map);
  if (projects.length) return <CodeScreen projects={projects} />;
  return (
    <main>
      <PageHeader
        title={t("Código")}
        help={t(
          "El mapa de los repositorios del equipo: qué hace cada parte, con qué se conecta y a qué afecta cambiarla. Se guarda el mapa, nunca el código.",
        )}
      />
      <Empty>{t("Ejecuta esto en la carpeta de un repositorio:")}</Empty>
      <div className="code-command">
        <CopyValue value="akp project push" label={t("la orden")} />
      </div>
    </main>
  );
}
