"use client";
import { localized, t } from "../../lib/i18n";

import { Help } from "../components/help";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePreference } from "../../lib/preferences";
import { Icon } from "../components/icons";
import { Row, Rows, Status, type Tone } from "../components/ui";
import {
  acceptedUploads,
  formatBytes,
  uploadErrorMessage,
  type UploadStatus,
} from "../../lib/ingest";

interface Vault {
  id: string;
  space_id: string;
  name: string;
}

interface Item {
  key: string;
  file: File;
  status: UploadStatus;
  jobId?: string;
  message?: string;
}

const STATUS: Record<UploadStatus, [label: string, tone: Tone]> = localized(
  () => ({
    pending: [t("En espera"), "quiet"],
    uploading: [t("Subiendo…"), "quiet"],
    queued: [t("En cola de procesamiento"), "ok"],
    already: [t("Ya estaba en la base"), "quiet"],
    error: [t("Rechazado"), "critical"],
  }),
);

export function UploadPanel({
  vaults,
  initialVaultId,
  audio,
}: {
  vaults: Vault[];
  initialVaultId?: string;
  /** Whether this server writes down what is said in a recording. */
  audio: boolean;
}) {
  const accepted = acceptedUploads(audio);
  const [vaultId, setVaultId] = useState(
    vaults.some((vault) => vault.id === initialVaultId)
      ? initialVaultId!
      : (vaults[0]?.id ?? ""),
  );
  // The source's own data boundary. It binds every model stage of these
  // files (extraction, screening, classification), not only this upload.
  const [preferLocal] = usePreference("localModelsOnly");
  const [localChoice, setLocalOnly] = useState<boolean | null>(null);
  const localOnly = localChoice ?? preferLocal;
  useEffect(() => setLocalOnly(null), [preferLocal]);
  const [noPaid, setNoPaid] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const update = (key: string, patch: Partial<Item>) =>
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );

  async function uploadAll(files: File[]) {
    const vault = vaults.find((item) => item.id === vaultId);
    if (!vault || !files.length) return;
    const added = files.map((file) => ({
      key: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
      file,
      status: "pending" as const,
    }));
    setItems((current) => [...added, ...current]);
    setBusy(true);
    for (const item of added) {
      update(item.key, { status: "uploading" });
      try {
        const query = new URLSearchParams({
          spaceId: vault.space_id,
          vaultId: vault.id,
          fileName: item.file.name,
        });
        if (localOnly) query.set("modelResidency", "LOCAL_ONLY");
        if (noPaid) query.set("costPolicy", "NO_PAID");
        const response = await fetch(`/api/upload?${query}`, {
          method: "POST",
          body: item.file,
        });
        const result = (await response.json().catch(() => ({}))) as {
          jobId?: string;
          code?: string;
        };
        if (response.status === 202 && result.jobId)
          update(item.key, { status: "queued", jobId: result.jobId });
        else if (response.ok && result.jobId)
          update(item.key, { status: "already", jobId: result.jobId });
        else
          update(item.key, {
            status: "error",
            message: uploadErrorMessage(response.status, result.code),
          });
      } catch {
        update(item.key, {
          status: "error",
          message: uploadErrorMessage(0),
        });
      }
    }
    setBusy(false);
  }

  return (
    <section className="upload" aria-label={t("Subir documentos")}>
      <div className="upload-target">
        <label>
          {t("Base de conocimiento")}
          <select
            value={vaultId}
            onChange={(event) => setVaultId(event.target.value)}
            disabled={busy}
          >
            {vaults.map((vault) => (
              <option key={vault.id} value={vault.id}>
                {vault.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset disabled={busy}>
          <legend>
            <span className="with-help">
              {t("Quién puede leerlos")}
              <Help about={t("qué modelos pueden leerlos")}>
                {t(
                  "Con «solo modelos locales» el texto no sale de este servidor. Vale para la subida y para todo lo que se haga después con esos archivos.",
                )}
              </Help>
            </span>
          </legend>
          <label>
            <input
              type="checkbox"
              checked={localOnly}
              onChange={(event) => setLocalOnly(event.target.checked)}
            />
            {t("Solo modelos locales")}
          </label>
          <label>
            <input
              type="checkbox"
              checked={noPaid}
              onChange={(event) => setNoPaid(event.target.checked)}
            />
            {t("Sin proveedores de pago")}
          </label>
        </fieldset>
      </div>
      <div className="upload-files">
        {" "}
        <div
          className={dragging ? "drop is-over" : "drop"}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void uploadAll([...event.dataTransfer.files]);
          }}
        >
          <Icon name="add" size={28} />
          <p className="drop-title">
            {t("Arrastra aquí los archivos o elígelos")}
          </p>
          <button
            type="button"
            className="button-primary"
            onClick={() => input.current?.click()}
            disabled={busy || !vaultId}
          >
            {t("Elegir archivos")}
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept={accepted.types}
            hidden
            onChange={(event) => {
              void uploadAll([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          <p className="muted">{accepted.label}.</p>
        </div>
        {items.length ? (
          <Rows>
            {items.map((item) => {
              const [label, tone] = STATUS[item.status];
              return (
                <Row
                  key={item.key}
                  title={item.file.name}
                  status={
                    <span role="status">
                      <Status tone={tone}>{label}</Status>
                    </span>
                  }
                  summary={item.message}
                  meta={[formatBytes(item.file.size)]}
                  action={
                    item.jobId ? (
                      <Link
                        className="button"
                        href={`/jobs/${encodeURIComponent(item.jobId)}`}
                      >
                        {t("Ver progreso")}
                      </Link>
                    ) : null
                  }
                />
              );
            })}
          </Rows>
        ) : null}
      </div>
    </section>
  );
}
