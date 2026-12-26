import Link from "next/link";
import { akpOptional } from "../../lib/api";
import { t } from "../../lib/i18n";
import type { SceneName } from "../../lib/scenes";
import { Empty } from "./ui";

/** A page that needs a base, before there is any for whoever looks. */
export async function NoBase({ scene }: { scene: SceneName }) {
  const me = await akpOptional<{ actor: { roles: string[] } | null }>(
    "/v1/operator/me",
  );
  return me?.actor?.roles.includes("ADMIN") ? (
    <Empty
      scene={scene}
      action={
        <Link className="button-primary" href="/admin/spaces">
          {t("Crear una base")}
        </Link>
      }
    >
      {t("Todavía no hay ninguna base. Crea la primera y añádele documentos.")}
    </Empty>
  ) : (
    <Empty
      scene={scene}
      action={
        <Link className="button" href="/getting-started">
          {t("Ver primeros pasos")}
        </Link>
      }
    >
      {t(
        "Todavía no tienes acceso a ninguna base. Pídeselo a quien administra el equipo.",
      )}
    </Empty>
  );
}
