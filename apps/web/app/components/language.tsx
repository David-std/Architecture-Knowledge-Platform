"use client";

import { LOCALE_COOKIE, LOCALES, locale, t } from "../../lib/i18n";
import { Icon } from "./icons";

/** The language of the console, kept in this browser for a year. */
export function Language() {
  return (
    <label className="language" data-tip={t("Idioma")}>
      <Icon name="globe" size={17} />
      <span className="visually-hidden">{t("Idioma")}</span>
      <select
        value={locale()}
        onChange={(event) => {
          document.cookie = `${LOCALE_COOKIE}=${event.target.value}; path=/; max-age=31536000; samesite=lax`;
          // Every text changes, also those a page already holds.
          window.location.reload();
        }}
      >
        {LOCALES.map((value) => (
          <option key={value} value={value} lang={value}>
            {value.toUpperCase()}
          </option>
        ))}
      </select>
    </label>
  );
}
