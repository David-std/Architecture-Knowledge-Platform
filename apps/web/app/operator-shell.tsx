"use client";
import { t } from "../lib/i18n";

import { Brand } from "./components/brand";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { BaseMemory } from "./components/base-menu";
import { parentForPath } from "../lib/navigation";
import { Icon } from "./components/icons";
import { takeRememberedPage } from "../lib/return-to";
import { Sidebar, useNavData } from "./components/sidebar";

export function OperatorShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const parent = parentForPath(pathname);
  const data = useNavData(pathname);
  const [menuOpen, setMenuOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => dialogRef.current?.close(), [pathname]);

  // Someone who had to sign in on the way to a page goes on to it.
  useEffect(() => {
    if (pathname !== "/") return;
    const page = takeRememberedPage();
    if (page) router.replace(page);
  }, [pathname, router]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        router.push("/search");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router]);

  useEffect(() => {
    document.body.classList.toggle("menu-open", menuOpen);
    return () => document.body.classList.remove("menu-open");
  }, [menuOpen]);

  if (
    ["/login", "/crear-cuenta", "/invitacion", "/contrasena"].includes(pathname)
  )
    return (
      <div className="shell-auth">
        <div id="main-content" tabIndex={-1}>
          {children}
        </div>
      </div>
    );

  return (
    <div className="shell">
      <Suspense>
        <BaseMemory />
      </Suspense>
      <a className="skip-link" href="#main-content">
        {t("Saltar al contenido principal")}
      </a>

      <header className="shell-topbar">
        <Link className="side-brand" href="/">
          <Brand />
          <span className="visually-hidden">{t(", ir al inicio")}</span>
        </Link>
        <Link className="button" href="/search">
          <Icon name="search" />
          {t("Buscar")}
        </Link>
        <button
          ref={menuButtonRef}
          type="button"
          aria-controls="mobile-navigation"
          aria-expanded={menuOpen}
          onClick={() => {
            dialogRef.current?.showModal();
            setMenuOpen(true);
          }}
        >
          <Icon name="menu" />
          <span>{t("Menú")}</span>
        </button>
      </header>

      <aside className="shell-side" aria-label={t("Navegación principal")}>
        <Sidebar pathname={pathname} data={data} />
      </aside>

      <div className="shell-content">
        {parent ? (
          <nav aria-label={t("Volver")}>
            <Link className="shell-back" href={parent.href}>
              <Icon name="back" size={14} />
              {parent.label}
            </Link>
          </nav>
        ) : null}
        <div id="main-content" tabIndex={-1}>
          {children}
        </div>
      </div>

      <dialog
        ref={dialogRef}
        id="mobile-navigation"
        className="shell-dialog"
        aria-label={t("Navegación")}
        // Choosing closes it, also when only the part of a page changes.
        onClick={(event) => {
          if ((event.target as Element).closest("a"))
            dialogRef.current?.close();
        }}
        onClose={() => {
          setMenuOpen(false);
          menuButtonRef.current?.focus();
        }}
      >
        <button
          type="button"
          className="shell-dialog-close"
          onClick={() => dialogRef.current?.close()}
        >
          {t("Cerrar")}
        </button>
        <Sidebar pathname={pathname} data={data} />
      </dialog>
    </div>
  );
}
