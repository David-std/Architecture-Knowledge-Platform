"use client";
import { t } from "../lib/i18n";

import Link from "next/link";
import { useEffect } from "react";
import { Notice, PageHeader, TechDetails } from "./components/ui";

const RELOADED_AT = "akp-reloaded-at";

/** The console was updated while this tab was open: its files are gone. */
function isStaleTab(error: Error): boolean {
  return /ChunkLoadError|Failed to load chunk|Failed to find Server Action/u.test(
    `${error.name} ${error.message}`,
  );
}

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const stale = isStaleTab(error);

  useEffect(() => {
    if (!stale) return;
    try {
      // One automatic reload a minute at most, so a real fault stays visible.
      const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    } catch {
      return;
    }
    window.location.reload();
  }, [stale]);

  return (
    <main>
      <PageHeader title={t("No se pudo cargar esta página")} />
      <Notice tone="critical" role="alert">
        <p>
          {stale
            ? t(
                "AKP se actualizó mientras tenías esta pestaña abierta. Recárgala para seguir.",
              )
            : t(
                "El servidor no respondió como se esperaba. Tus datos guardados no han cambiado y aquí no se muestra información antigua.",
              )}
        </p>
      </Notice>
      <div className="actions">
        <button
          type="button"
          className="button-primary"
          onClick={() => (stale ? window.location.reload() : reset())}
        >
          {stale ? t("Recargar") : t("Reintentar")}
        </button>
        <Link className="button" href="/">
          {t("Ir a Inicio")}
        </Link>
        <Link className="button" href="/admin/health">
          {t("Ver el estado del sistema")}
        </Link>
      </div>
      <TechDetails
        summary={t("Referencia para soporte")}
        items={[[t("Referencia"), error.digest]]}
      />
    </main>
  );
}
