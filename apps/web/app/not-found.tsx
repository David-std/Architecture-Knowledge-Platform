import { t } from "../lib/i18n";
import Link from "next/link";
import { Notice, PageHeader } from "./components/ui";

export default function NotFound() {
  return (
    <main>
      <PageHeader title={t("Aquí no hay nada que mostrar")} />
      <Notice>
        <p>
          {t(
            "Lo que buscas no existe, se quitó o tu acceso no llega hasta ello. Si te pasaron el enlace, pide a quien administra la base que revise tu acceso.",
          )}
        </p>
      </Notice>
      <div className="actions">
        <Link className="button-primary" href="/">
          {t("Ir a Inicio")}
        </Link>
        <Link className="button" href="/search">
          {t("Buscar")}
        </Link>
      </div>
    </main>
  );
}
