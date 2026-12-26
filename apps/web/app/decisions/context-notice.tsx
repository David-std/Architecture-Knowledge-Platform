import { t } from "../../lib/i18n";
import { Notice } from "../components/ui";
import { refreshSession } from "../sessions/[id]/actions";
import { contextState } from "../../lib/work-labels";

/** Warns when the knowledge a session started from is no longer the current. */
export function ContextNotice({
  status,
  sessionId,
  back,
}: {
  status: string;
  sessionId: string;
  /** The page to return to. */
  back: string;
}) {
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
      {status === "CHANGED" ? (
        <form action={refreshSession}>
          <input type="hidden" name="sessionId" value={sessionId} />
          <input type="hidden" name="back" value={back} />
          <button type="submit">
            {t("Seguir con el conocimiento de ahora")}
          </button>
        </form>
      ) : null}
    </Notice>
  );
}
