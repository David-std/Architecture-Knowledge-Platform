"use client";
import { t } from "../../lib/i18n";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { roleLabel } from "../../lib/labels";
import { Icon } from "./icons";

export type Account = { email: string; roles: string[] };

/** The signed-in account, its role and how to leave. */
export function AccountMenu({ account }: { account: Account | null }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  return (
    <div
      className="side-account"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="side-account-button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="side-avatar" aria-hidden="true">
          {(account?.email ?? "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="side-account-text">
          <span>{account?.email ?? t("Tu sesión")}</span>
          <small>
            {account?.roles.map(roleLabel).join(", ") || t("Cuenta y salida")}
          </small>
        </span>
        <Icon name="updown" />
      </button>
      {open ? (
        <div className="side-account-menu">
          <Link href="/account">{t("Mi cuenta")}</Link>
          <Link href="/getting-started">{t("Primeros pasos")}</Link>
          <Link href="/login">{t("Entrar con otra cuenta")}</Link>
          <form action="/api/auth/session" method="post">
            <input type="hidden" name="action" value="logout" />
            <button type="submit">{t("Cerrar sesión")}</button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
