"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { relativeTime } from "../../lib/labels";
import { areaForPath, navigation, parentForPath } from "../../lib/navigation";
import { REVIEW_GROUPS, type ReviewGroup } from "../../lib/review-groups";
import { AccountMenu, type Account } from "./account-menu";
import { Icon } from "./icon";
import { Status } from "./ui";

type NavData = {
  account: Account | null;
  reviews: Record<ReviewGroup, number>;
  bases: Array<{ id: string; name: string; documents: number | null }>;
  nextReview: {
    id: string;
    title: string;
    kind: string;
    sourceId: string | null;
  } | null;
  session: {
    id: string;
    purpose: string;
    participants: number;
    updatedAt: string;
    total: number;
  } | null;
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

type Child = { href: string; label: string; count: number | null };

/** The parts of a section, shown while the person is inside it. */
function childrenOf(href: string, pathname: string, data: NavData | null) {
  if (!data || !`${pathname}/`.startsWith(`${href}/`)) return [];
  if (href === "/reviews")
    return REVIEW_GROUPS.map(({ id, label }): Child => ({
      href: `/reviews?grupo=${id}`,
      label,
      count: data.reviews[id],
    })).filter((child) => child.count);
  if (href === "/knowledge-bases")
    return data.bases.map(({ id, name, documents }): Child => ({
      href: `/knowledge-bases/${id}`,
      label: name,
      count: documents,
    }));
  return [];
}

function Thumbnail({ sourceId }: { sourceId: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="side-thumb" aria-hidden="true">
      {sourceId && failed !== sourceId ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin page image, not a static asset
        <img
          src={`/api/sources/${encodeURIComponent(sourceId)}/pages/1/image`}
          alt=""
          onError={() => setFailed(sourceId)}
        />
      ) : (
        <Icon name="source" size={22} />
      )}
    </span>
  );
}

/** What to pick up next, or the work under way where that is already shown. */
function NextCard({ pathname, data }: { pathname: string; data: NavData }) {
  const { nextReview: next, session, reviews } = data;
  const onQueue = pathname === "/" || pathname.startsWith("/reviews");
  if (next && !onQueue)
    return (
      <Link
        className="side-card"
        href={`/reviews/${next.id}`}
        title={next.title}
      >
        <span className="side-card-top">
          <Thumbnail sourceId={next.sourceId} />
          <span className="side-card-text">
            <strong>{next.title}</strong>
            <small>{next.kind}</small>
          </span>
          <Icon name="open" />
        </span>
        <span className="side-card-foot">
          <Status tone="attention">Por revisar</Status>
          <span>
            {reviews.pendientes}{" "}
            {reviews.pendientes === 1 ? "pendiente" : "pendientes"}
          </span>
        </span>
      </Link>
    );
  if (!session || pathname === `/sessions/${session.id}`) return null;
  return (
    <Link
      className="side-card"
      href={`/sessions/${session.id}`}
      title={session.purpose}
    >
      <span className="side-card-top">
        <span className="side-thumb" aria-hidden="true">
          <Icon name="people" size={22} />
        </span>
        <span className="side-card-text">
          <strong>{session.purpose}</strong>
          <small>
            {session.participants}{" "}
            {session.participants === 1 ? "participante" : "participantes"}
          </small>
        </span>
        <Icon name="open" />
      </span>
      <span className="side-card-foot">
        <Status tone="ok">En marcha</Status>
        <span>hace {relativeTime(session.updatedAt)}</span>
      </span>
    </Link>
  );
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
  const search = useSearchParams();
  const grupo = search.get("grupo");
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

      <nav className="side-nav" aria-label={area.label}>
        {area.groups.map((group, index) => (
          <div className="side-group" key={group.label ?? index}>
            {group.label ? <h2>{group.label}</h2> : null}
            {group.links.map((link) => {
              const parts = childrenOf(link.href, pathname, data);
              const total =
                link.href === "/reviews" ? data?.reviews.pendientes : null;
              return (
                <Fragment key={link.href}>
                  <Link
                    className="side-link"
                    href={link.href}
                    aria-current={current(pathname, link.href)}
                  >
                    <Icon name={link.icon} size={18} />
                    <span>{link.label}</span>
                    {total && !parts.length ? (
                      <span className="side-count">
                        {total}
                        <span className="visually-hidden"> pendientes</span>
                      </span>
                    ) : null}
                  </Link>
                  {parts.length ? (
                    <ul className="side-tree" aria-label={link.label}>
                      {parts.map((part) => (
                        <li key={part.href}>
                          <Link
                            href={part.href}
                            aria-current={
                              part.href === pathname ||
                              (grupo && part.href.endsWith(`=${grupo}`))
                                ? "true"
                                : undefined
                            }
                          >
                            <span>{part.label}</span>
                            {part.count === null ? null : (
                              <span>{part.count}</span>
                            )}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="side-bottom">
        {!admin && data ? <NextCard pathname={pathname} data={data} /> : null}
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
