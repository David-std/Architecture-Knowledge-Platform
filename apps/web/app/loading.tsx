import { t } from "../lib/i18n";
/** The three faces of the mark, put together while the page arrives. */
export default function Loading() {
  return (
    <main aria-busy="true" className="page-loading">
      <svg width="44" height="44" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2L21 7.2L12 12.4L3 7.2L12 2Z" fill="#a83a16" />
        <path d="M3 7.2L12 12.4V22L3 16.8V7.2Z" fill="#231f1b" />
        <path d="M12 12.4L21 7.2V16.8L12 22V12.4Z" fill="#c9882f" />
      </svg>
      <p className="muted" role="status">
        {t("Cargando…")}
      </p>
    </main>
  );
}
