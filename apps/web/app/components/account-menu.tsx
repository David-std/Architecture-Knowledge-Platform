"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { roleLabel } from "../../lib/labels";
import { Icon } from "./icon";

type Me = { email: string | null; roles: string[] };

/** The signed-in account, its role and how to leave. */
export function AccountMenu() {
  const [me, setMe] = useState<Me | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/me")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Me | null) => {
        if (active) setMe(body);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const roles = me?.roles.map(roleLabel).join(", ");
  return (
    <div
      className="shell-account"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      {open ? (
        <div className="shell-account-menu" id="account-menu">
          {me?.email ? <p>{me.email}</p> : null}
          <Link href="/login">Entrar con otra cuenta</Link>
          <form action="/api/auth/session" method="post">
            <input type="hidden" name="action" value="logout" />
            <button type="submit">Cerrar sesión</button>
          </form>
        </div>
      ) : null}
      <button
        ref={buttonRef}
        type="button"
        className="shell-account-button"
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="shell-account-text">
          <span>{me?.email ?? "Tu sesión"}</span>
          <small>{roles || "Cuenta y salida"}</small>
        </span>
        <Icon name="updown" />
      </button>
    </div>
  );
}
