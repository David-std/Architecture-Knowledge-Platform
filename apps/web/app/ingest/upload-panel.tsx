"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  ACCEPTED_UPLOADS,
  ACCEPTED_UPLOADS_LABEL,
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

const STATUS_LABEL: Record<UploadStatus, string> = {
  pending: "En espera",
  uploading: "Subiendo…",
  queued: "En cola de procesamiento",
  error: "Rechazado",
};

export function UploadPanel({
  vaults,
  initialVaultId,
}: {
  vaults: Vault[];
  initialVaultId?: string;
}) {
  const [vaultId, setVaultId] = useState(
    vaults.some((vault) => vault.id === initialVaultId)
      ? initialVaultId!
      : (vaults[0]?.id ?? ""),
  );
  // The source's own data boundary. It binds every model stage of these
  // files (extraction, screening, classification), not only this upload.
  const [localOnly, setLocalOnly] = useState(false);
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
    <section className="upload-panel" aria-label="Subir documentos">
      <label className="upload-vault">
        Base de conocimiento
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
      <fieldset className="upload-boundary" disabled={busy}>
        <legend>Modelos que pueden leer estos archivos</legend>
        <label>
          <input
            type="checkbox"
            checked={localOnly}
            onChange={(event) => setLocalOnly(event.target.checked)}
          />
          Solo modelos locales (el texto no sale de este equipo)
        </label>
        <label>
          <input
            type="checkbox"
            checked={noPaid}
            onChange={(event) => setNoPaid(event.target.checked)}
          />
          Sin proveedores de pago
        </label>
      </fieldset>
      <div
        className={dragging ? "upload-drop is-dragging" : "upload-drop"}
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
        <p>Arrastra archivos aquí o</p>
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy || !vaultId}
        >
          Elegir archivos
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPTED_UPLOADS}
          hidden
          onChange={(event) => {
            void uploadAll([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <p className="upload-help">{ACCEPTED_UPLOADS_LABEL}.</p>
      </div>
      {items.length ? (
        <ul className="upload-list">
          {items.map((item) => (
            <li key={item.key} className={`is-${item.status}`}>
              <span className="upload-name">{item.file.name}</span>
              <span className="upload-size">{formatBytes(item.file.size)}</span>
              <span className="upload-status" role="status">
                {STATUS_LABEL[item.status]}
                {item.message ? `: ${item.message}` : ""}
              </span>
              {item.jobId ? (
                <Link href={`/jobs/${encodeURIComponent(item.jobId)}`}>
                  Ver progreso
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
