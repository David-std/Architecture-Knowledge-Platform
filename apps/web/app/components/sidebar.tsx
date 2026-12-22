"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { timeAgo } from "../../lib/labels";
import { areaForPath, navigation, parentForPath } from "../../lib/navigation";
import { REVIEW_GROUPS, type ReviewGroup } from "../../lib/review-groups";
import { usePreference, type Preference } from "../../lib/preferences";
import { AccountMenu, type Account } from "./account-menu";
import { Icon, type IconName } from "./icons";
import { Switch } from "./switch";
import { Status } from "./ui";

type NavData = {
  account: Account | null;
  reviews: Record<ReviewGroup, number>;
  bases: Array<{
    id: string;
    name: string;
    documents: number | null;
    people: string[];
  }>;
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

/** The base the person is in, or their first one, with who shares it. */
function BaseCover({ pathname, data }: { pathname: string; data: NavData }) {
  const base =
    data.bases.find((item) => pathname.endsWith(item.id)) ?? data.bases[0];
  if (!base) return null;
  return (
    <Link className="side-cover" href={`/knowledge-bases/${base.id}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin illustration the operator can replace */}
      <img src="/api/artwork" alt="" />
      <span className="side-cover-text">
        <strong>{base.name}</strong>
        <small>
          {base.documents === null
            ? "Base de conocimiento"
            : `${base.documents} ${base.documents === 1 ? "documento" : "documentos"}`}
        </small>
      </span>
      {base.people.length ? (
        <span className="side-members">
          <span className="visually-hidden">
            Con acceso: {base.people.join(", ")}
          </span>
          {base.people.slice(0, 3).map((name, index) => (
            <span key={index} aria-hidden="true" data-tip={name}>
              {name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          {base.people.length > 3 ? (
            <span aria-hidden="true">+{base.people.length - 3}</span>
          ) : null}
        </span>
      ) : null}
    </Link>
  );
}

/** A personal option with the steps it changes, on and off. */
function Pin({
  preference,
  title,
  steps,
  when,
  on,
  off,
}: {
  preference: Preference;
  title: string;
  steps: [IconName, IconName, IconName];
  when: string;
  on: string;
  off: string;
}) {
  const [checked, setChecked] = usePreference(preference);
  const id = `pin-${preference}`;
  return (
    <li className={checked ? "side-pin" : "side-pin is-off"}>
      <span className="side-pin-head">
        <strong>{title}</strong>
        <Switch
          checked={checked}
          onChange={setChecked}
          label={`${title}, ${when}`}
          describedBy={id}
        />
      </span>
      <span className="side-pin-foot">
        <span className="side-steps" aria-hidden="true">
          {steps.map((step, index) => (
            <span key={index} data-step={index}>
              <Icon name={step} size={14} />
            </span>
          ))}
        </span>
        <small id={id} aria-live="polite">
          {checked ? on : off}
        </small>
      </span>
    </li>
  );
}

function Pins() {
  return (
    <section className="side-group" aria-labelledby="side-pins">
      <h2 id="side-pins">Tus ajustes</h2>
      <ul className="side-pins">
        <Pin
          preference="reviewedOnly"
          title="Solo lo revisado"
          steps={["base", "approved", "ask"]}
          when="al preguntar"
          on="al preguntar"
          off="incluye sin revisar"
        />
        <Pin
          preference="localModelsOnly"
          title="Solo en local"
          steps={["source", "model", "review"]}
          when="al añadir archivos"
          on="al añadir archivos"
          off="según cada modelo"
        />
      </ul>
    </section>
  );
}

type Activity = {
  hours: number[];
  total: number;
  atLeast: boolean;
  actors: number;
  endsAt: string;
};

/** The last day of recorded actions, hour by hour, for administrators. */
function DayChart() {
  const [activity, setActivity] = useState<Activity | null>(null);
  useEffect(() => {
    let active = true;
    fetch("/api/nav?parte=actividad")
      .then((response) =>
        response.ok && !response.redirected ? response.json() : null,
      )
      .then((body: { activity: Activity | null } | null) => {
        if (active) setActivity(body?.activity ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  if (!activity) return null;
  const top = Math.max(...activity.hours, 1);
  const end = new Date(activity.endsAt).getUTCHours();
  const hourAt = (index: number) =>
    String((end - 23 + index + 24) % 24).padStart(2, "0");
  const actions = `${activity.atLeast ? "Al menos " : ""}${activity.total} ${activity.total === 1 ? "acción" : "acciones"}`;
  const who = `${activity.actors} ${activity.actors === 1 ? "autor" : "autores"}`;
  return (
    <Link
      className="side-day"
      href="/admin/audit"
      aria-label={`Últimas 24 horas: ${actions}, ${who}. Abrir la auditoría`}
    >
      <span className="side-day-head">
        <span>Últimas 24 horas</span>
        <small>hora UTC</small>
      </span>
      <span className="side-bars" aria-hidden="true">
        {activity.hours.map((value, index) => (
          <span
            key={index}
            className={value ? "" : "is-empty"}
            style={{ height: value ? `${10 + (value / top) * 90}%` : "3px" }}
            title={`${hourAt(index)}:00, ${value}`}
          />
        ))}
      </span>
      <span className="side-hours" aria-hidden="true">
        {[0, 6, 12, 18, 23].map((index) => (
          <span key={index}>{hourAt(index)}</span>
        ))}
      </span>
      <span className="side-day-foot">
        <span>{actions}</span>
        <span>{who}</span>
      </span>
    </Link>
  );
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
        data-tip={next.title}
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
      data-tip={session.purpose}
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
        <span>{timeAgo(session.updatedAt)}</span>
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
          data-tip="Añadir fuentes"
          aria-current={current(pathname, "/ingest")}
        >
          <Icon name="add" />
        </Link>
      </div>

      {!admin && data ? <BaseCover pathname={pathname} data={data} /> : null}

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

      <div className="side-nav">
        <nav aria-label={area.label}>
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
        {admin ? null : <Pins />}
      </div>

      <div className="side-bottom">
        {admin ? <DayChart /> : null}
        {!admin && data ? <NextCard pathname={pathname} data={data} /> : null}
        <div className="side-foot">
          <AccountMenu account={data?.account ?? null} />
          {admin ? null : (
            <Link
              className="side-square"
              href="/admin/team"
              aria-label="Administrar"
              data-tip="Administrar"
            >
              <Icon name="settings" size={18} />
            </Link>
          )}
        </div>
      </div>
    </>
  );
}
