"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { areaForPath, navigation, parentForPath } from "../lib/navigation";
import { AccountMenu } from "./components/account-menu";
import { Icon } from "./components/icon";

function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2L21 7.2L12 12.4L3 7.2L12 2Z" fill="#e0703f" />
      <path d="M3 7.2L12 12.4V22L3 16.8V7.2Z" fill="#f3ebe0" />
      <path d="M12 12.4L21 7.2V16.8L12 22V12.4Z" fill="#c9882f" />
    </svg>
  );
}

function current(pathname: string, href: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  return parentForPath(pathname)?.href === href ? "true" : undefined;
}

type Area = (typeof navigation)[number];

function AreaLinks({
  area,
  pathname,
  onNavigate,
}: {
  area: Area;
  pathname: string;
  onNavigate?: () => void;
}) {
  return area.groups.map((group) => (
    <div className="shell-group" key={group.label}>
      <h2>{group.label}</h2>
      {group.links.map((link) => (
        <Link
          key={link.href}
          className="shell-link"
          href={link.href}
          aria-current={current(pathname, link.href)}
          onClick={() => onNavigate?.()}
        >
          {link.label}
        </Link>
      ))}
    </div>
  ));
}

export function OperatorShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const areaId = areaForPath(pathname) ?? "work";
  const area = navigation.find((item) => item.id === areaId) ?? navigation[0];
  const parent = parentForPath(pathname);
  const [menuOpen, setMenuOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => dialogRef.current?.close(), [pathname]);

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

  if (pathname === "/login")
    return (
      <div className="shell-auth">
        <div id="main-content" tabIndex={-1}>
          {children}
        </div>
      </div>
    );

  const closeMenu = () => dialogRef.current?.close();

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">
        Saltar al contenido principal
      </a>

      <header className="shell-topbar">
        <Link className="shell-brand" href="/" aria-label="AKP, ir al inicio">
          <Mark size={24} />
          <span>AKP</span>
        </Link>
        <Link href="/search">
          <Icon name="search" />
          Buscar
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
          <span>Menú</span>
        </button>
      </header>

      <nav className="shell-rail" aria-label="Áreas">
        <Link className="shell-mark" href="/" aria-label="AKP, ir al inicio">
          <Mark />
        </Link>
        {navigation.map((item) => (
          <Link
            key={item.id}
            className="shell-area"
            href={item.home}
            aria-current={item.id === areaId ? "true" : undefined}
          >
            <Icon name={item.id} size={20} />
            {item.label}
          </Link>
        ))}
      </nav>

      <aside className="shell-panel" aria-label="Navegación del área">
        <p className="shell-area-title">{area.label}</p>
        <Link className="shell-search" href="/search">
          <Icon name="search" />
          Buscar
          <kbd>Ctrl K</kbd>
        </Link>
        <nav aria-label={area.label}>
          <AreaLinks area={area} pathname={pathname} />
        </nav>
        <AccountMenu />
      </aside>

      <div className="shell-content">
        {parent ? (
          <nav aria-label="Volver">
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
        aria-label="Navegación"
        onClose={() => {
          setMenuOpen(false);
          menuButtonRef.current?.focus();
        }}
      >
        <div className="shell-dialog-head">
          <strong>Navegación</strong>
          <button type="button" onClick={closeMenu}>
            Cerrar
          </button>
        </div>
        {navigation.map((item) => (
          <details
            key={`${item.id}-${pathname}`}
            className="shell-dialog-area"
            open={item.id === areaId}
          >
            <summary>{item.label}</summary>
            <nav aria-label={item.label}>
              <AreaLinks
                area={item}
                pathname={pathname}
                onNavigate={closeMenu}
              />
            </nav>
          </details>
        ))}
        <AccountMenu />
      </dialog>
    </div>
  );
}
