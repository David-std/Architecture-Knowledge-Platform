import { t } from "../../lib/i18n";
import { Notice } from "../components/ui";
import { contextState } from "../../lib/work-labels";

/** Warns when the knowledge a session started from is no longer the current. */
export function ContextNotice({ status }: { status: string }) {
  const context = contextState(status);
  if (context.tone !== "attention") return null;
  return (
    <Notice
      tone="attention"
      title={
        status === "CHANGED"
          ? t("El conocimiento cambió desde que empezó la sesión")
          : context.label
      }
    >
      <p>{context.meaning}</p>
    </Notice>
  );
}
