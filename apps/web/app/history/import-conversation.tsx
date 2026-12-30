"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { HISTORY_ERRORS } from "../../lib/history";
import { Drawer } from "../components/drawer";
import { Icon } from "../components/icons";
import { Notice } from "../components/ui";

/**
 * Takes a whole conversation from the file its client keeps: to keep it here,
 * where the same file later brings it up to date, or only to share it apart.
 */
export function ImportConversation({
  vaultId,
  again = false,
}: {
  vaultId: string;
  /** From a conversation there is, to bring what was said since. */
  again?: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const name = file?.name.replace(/\.[a-z0-9]+$/iu, "") || file?.name || "";

  async function send(onlyRead: boolean) {
    if (!file) return;
    setBusy(true);
    setProblem("");
    const answer = await fetch(
      `/api/history/import?${new URLSearchParams({
        vaultId,
        title: name,
        ...(onlyRead ? { onlyRead: "true" } : {}),
      })}`,
      { method: "POST", body: file },
    ).catch(() => null);
    setBusy(false);
    if (answer?.ok && onlyRead) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await answer.blob());
      link.download = `${name}.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      return;
    }
    const body = (await answer?.json().catch(() => null)) as {
      id?: string;
      code?: string;
      state?: "NEW" | "UPDATED" | "UP_TO_DATE";
      added?: number;
    } | null;
    if (answer?.ok && body?.id) {
      document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
      const notice =
        body.state === "UPDATED"
          ? t`Actualizada: ${body.added ?? 0} mensajes nuevos`
          : body.state === "UP_TO_DATE"
            ? t("Ya estaba al día")
            : t("Guardada. Solo la ves tú");
      setFile(null);
      router.push(
        `/history?${new URLSearchParams({ vista: "conversaciones", ver: body.id, notice })}`,
      );
      router.refresh();
    } else
      setProblem(
        HISTORY_ERRORS[body?.code ?? ""] ??
          t("No se pudo leer la conversación."),
      );
  }

  return (
    <Drawer
      label={again ? t("Actualizar") : t("Traer un chat")}
      title={again ? t("Actualizar este chat") : t("Traer un chat")}
      icon={again ? "processing" : "add"}
      className="button"
    >
      <div className="history-import">
        <button
          type="button"
          className="history-file"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Icon name={file ? "record" : "add"} size={22} />
          <span>
            <strong>
              {file ? file.name : t("Elegir el archivo del chat")}
            </strong>
            <small>
              {t("Solo se guarda lo que se dijo, sin claves ni herramientas.")}
            </small>
          </span>
        </button>
        <input
          ref={input}
          type="file"
          hidden
          accept=".json,.jsonl,.md,.txt"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setProblem("");
            event.target.value = "";
          }}
        />
        {problem ? (
          <Notice tone="critical" role="alert" title={problem} />
        ) : null}
        <div className="form-actions">
          <button
            type="button"
            className="button-primary"
            disabled={!file || busy}
            onClick={() => void send(false)}
          >
            {busy
              ? t("Leyéndolo…")
              : again
                ? t("Actualizar")
                : t("Guardar en AKP")}
          </button>
          <button
            type="button"
            className="button"
            disabled={!file || busy}
            onClick={() => void send(true)}
          >
            <Icon name="save" />
            {t("Solo descargar")}
          </button>
        </div>
      </div>
    </Drawer>
  );
}
