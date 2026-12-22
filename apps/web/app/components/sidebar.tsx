"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { relativeTime } from "../../lib/labels";
import { areaForPath, navigation, parentForPath } from "../../lib/navigation";
import { AccountMenu, type Account } from "./account-menu";
import { Icon } from "./icon";

type NavData = {
  account: Account | null;
  pendingReviews: number;
  nextReview: { id: string; title: string } | null;
  sessions: Array<{ id: string; purpose: string; updated_at: string }>;
};

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2L21 7.2L12 12.4L3 7.2L12 2Z" fill="#a83a16" />
      <path d="M3 7.2L12 12.4V22L3 16.8V7.2Z" fill="#231f1b" />
      <path d="M12 12.4L21 7.2V16.8L12 22V12.4Z" fill="#c9882f" />
    </svg>
  );
}

function current(pathname: string, href: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  return parentForPath(pathname)?.href === href ? "true" : undefined;
}

/** Reads the live parts again on every page change and return to the tab. */
export function useNavData(pathname: string): NavData | null {
  const [data, setData] = useState<NavData | null>(null);
  useEffect(() => {
    if (pathname === "/login") return;
    let active = true;
    const load = () =>
      fetch("/api/nav")
        .then((response) =>
          response.ok && !response.redirected ? response.json() : null,
        )
        .then((body: NavData | null) => {
          if (active && body) setData(body);
        })
        .catch(() => undefined);
    void load();
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, [pathname]);
  return data;
}

export function Sidebar({
  pathname,
  data,
}: {
  pathname: string;
  data: NavData | null;
}) {
  const admin = areaForPath(pathname) === "admin";
  const area = navigation.find(
    (item) => item.id === (admin ? "admin" : "daily"),
  )!;
  const next = data?.nextReview;
  const showNext = next && !admin && !/^\/(reviews.*)?$/u.test(pathname);
  return (
    <>
      <div className="side-top">
        {admin ? (
          <Link className="side-back" href="/">
            <Icon name="back" />
            Administrar
          </Link>
        ) : (
          <Link className="side-brand" href="/" aria-label="AKP, ir al inicio">
            <Mark />
            AKP
          </Link>
        )}
        <Link
          className="side-square"
          href="/ingest"
          aria-label="Añadir fuentes"
          title="Añadir fuentes"
          aria-current={current(pathname, "/ingest")}
        >
          <Icon name="add" />
        </Link>
      </div>

      <Link
        className="side-search"
        href="/search"
        aria-current={current(pathname, "/search")}
      >
        <Icon name="search" />
        Buscar
        <kbd>Ctrl K</kbd>
      </Link>
      {admin ? null : (
        <Link
          className="side-ask"
          href="/ask"
          aria-current={current(pathname, "/ask")}
        >
          <Icon name="ask" />
          Preguntar
        </Link>
      )}

      <nav aria-label={area.label}>
        {area.groups.map((group, index) => (
          <div className="side-group" key={group.label ?? index}>
            {group.label ? <h2>{group.label}</h2> : null}
            {group.links.map((link) => (
              <Link
                key={link.href}
                className="side-link"
                href={link.href}
                aria-current={current(pathname, link.href)}
              >
                <Icon name={link.icon} size={18} />
                <span>{link.label}</span>
                {link.href === "/reviews" && data?.pendingReviews ? (
                  <span className="side-count">
                    {data.pendingReviews}
                    <span className="visually-hidden"> pendientes</span>
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        ))}
      </nav>

      {!admin && data?.sessions.length ? (
        <nav className="side-group" aria-label="Sesiones en marcha">
          <h2>En marcha</h2>
          {data.sessions.map((session) => (
            <Link
              key={session.id}
              className="side-item"
              href={`/sessions/${session.id}`}
              aria-current={
                pathname === `/sessions/${session.id}` ? "page" : undefined
              }
            >
              <span>{session.purpose}</span>
              <small>{relativeTime(session.updated_at)}</small>
            </Link>
          ))}
        </nav>
      ) : null}

      <div className="side-bottom">
        {showNext ? (
          <Link className="side-next" href={`/reviews/${next.id}`}>
            <small>Siguiente por revisar</small>
            <strong>{next.title}</strong>
            <Icon name="open" />
          </Link>
        ) : null}
        {admin ? null : (
          <Link className="side-link" href="/admin/team">
            <Icon name="settings" size={18} />
            <span>Administrar</span>
          </Link>
        )}
        <AccountMenu account={data?.account ?? null} />
      </div>
    </>
  );
}
