import { t } from "../../lib/i18n";
import { changeBase } from "../admin/spaces/actions";
import type { BaseCover } from "../../lib/reading-room";
import { CoverPicker } from "./cover-picker";
import { Drawer } from "./drawer";
import { Field } from "./field";

/** The name of a base and who sees it, for whoever administers its space. */
export function BaseForm({
  base,
  from,
}: {
  base: {
    id: string;
    name: string;
    visibility: string;
    cover?: BaseCover | null;
  };
  /** Where the change is made, to stay there. */
  from: "base" | "organization";
}) {
  return (
    <Drawer
      label={t("Cambiar")}
      title={t`Cambiar ${base.name}`}
      icon="draft"
      className={from === "base" ? "button" : "button button-quiet"}
    >
      <form action={changeBase} className="work-form">
        <input type="hidden" name="vaultId" value={base.id} />
        <input type="hidden" name="from" value={from} />
        <Field label={t("Nombre")}>
          <input
            name="name"
            required
            maxLength={200}
            defaultValue={base.name}
          />
        </Field>
        <Field
          label={t("Quién lo ve")}
          help={t(
            "Si la cierras, dejan de verla quienes solo la veían por estar en el espacio, y sus agentes en ella se detienen.",
          )}
        >
          <select name="visibility" defaultValue={base.visibility}>
            <option value="TEAM">{t("El equipo")}</option>
            <option value="PRIVATE">{t("Solo quien yo añada")}</option>
            {base.visibility === "CENTRAL" ? (
              <option value="CENTRAL">{t("Toda la organización")}</option>
            ) : null}
          </select>
        </Field>
        <button type="submit" className="button-primary">
          {t("Guardar")}
        </button>
      </form>
      <CoverPicker base={base} />
    </Drawer>
  );
}
