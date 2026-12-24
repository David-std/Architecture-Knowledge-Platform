"use client";
import { localized, t } from "../../lib/i18n";

import { artworkUrl, lightAt } from "../../lib/artwork";
import { Brand } from "./brand";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { timeAgo } from "../../lib/labels";
import { areaForPath, navigation, parentForPath } from "../../lib/navigation";
import { REVIEW_GROUPS, type ReviewGroup } from "../../lib/review-groups";
import { usePreference, type Preference } from "../../lib/preferences";
import { AccountMenu, type Account } from "./account-menu";
import { Icon, type IconName } from "./icons";
import { Language } from "./language";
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
  sessions: Array<{ id: string; purpose: string }>;
  session: {
    id: string;
    purpose: string;
    participants: number;
    updatedAt: string;
    total: number;
  } | null;
};

function current(pathname: string, href: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  // Sessions have their own section, though they are reached from the start.
  if (pathname.startsWith("/sessions/")) return undefined;
  return parentForPath(pathname)?.href === href ? "true" : undefined;
}

/** Reads the live parts again on every page change and return to the tab. */
export function useNavData(pathname: string): NavData | null {
  const [data, setData] = useState<NavData | null>(null);
  useEffect(() => {
    if (pathname === "/login" || pathname === "/invitacion") return;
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
      <img src={artworkUrl(lightAt(new Date().getHours()))} alt="" />
      <span className="side-cover-text">
        <strong>{base.name}</strong>
        <small>
          {base.documents === null
            ? t("Base de conocimiento")
            : `${base.documents} ${base.documents === 1 ? t("documento") : t("documentos")}`}
        </small>
      </span>
      {base.people.length ? (
        <span className="side-members">
          <span className="visually-hidden">
            {t("Con acceso: ")}
            {base.people.join(", ")}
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

/** Always in reach, under the destinations and never among what scrolls. */
function Pins() {
  return (
    <section className="side-options" aria-labelledby="side-pins">
      <h2 id="side-pins">{t("Tus ajustes")}</h2>
      <ul className="side-pins">
        <Pin
          preference="reviewedOnly"
          title={t("Solo lo revisado")}
          steps={["base", "approved", "ask"]}
          when={t("al preguntar")}
          on={t("al preguntar")}
          off={t("incluye sin revisar")}
        />
        <Pin
          preference="localModelsOnly"
          title={t("Solo en local")}
          steps={["source", "model", "review"]}
          when={t("al añadir archivos")}
          on={t("al añadir archivos")}
          off={t("según cada modelo")}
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
  const actions = `${activity.atLeast ? t("Al menos ") : ""}${activity.total} ${activity.total === 1 ? t("acción") : t("acciones")}`;
  const who = `${activity.actors} ${activity.actors === 1 ? t("autor") : t("autores")}`;
  return (
    <Link className="side-day" href="/admin/audit">
      <span className="side-day-head">
        <span>{t("Últimas 24 horas")}</span>
        <small aria-hidden="true">{t("hora UTC")}</small>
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
        <span className="visually-hidden">{t("Abrir la auditoría")}</span>
      </span>
    </Link>
  );
}

type Child = { href: string; label: string; count: number | null };

type SectionLink =
  (typeof navigation)[number]["groups"][number]["links"][number];

/** Sessions have no list page: the section exists while there are any. */
const SESSIONS: SectionLink = localized(() => ({
  href: "/sessions",
  label: t("Sesiones de trabajo"),
  icon: "people",
}));

/** The parts a section can be opened into; none if it is a single page. */
function childrenOf(link: SectionLink, data: NavData | null): Child[] {
  const all: Child = { href: link.href, label: t("Todas"), count: null };
  if (link.parts)
    return [all, ...link.parts.map((part) => ({ ...part, count: null }))];
  if (link.href === "/reviews" && data)
    return [
      { ...all, label: t("Resumen") },
      ...REVIEW_GROUPS.filter(
        // Sent back is the exception; the other two are always there.
        ({ id }) => id !== "devueltas" || data.reviews[id],
      ).map(({ id, label }) => ({
        href: `/reviews?grupo=${id}`,
        label,
        count: data.reviews[id],
      })),
    ];
  if (link.href === "/knowledge-bases" && data?.bases.length)
    return [
      all,
      ...data.bases.map(({ id, name, documents }) => ({
        href: `/knowledge-bases/${id}`,
        label: name,
        count: documents,
      })),
    ];
  if (link === SESSIONS)
    return (data?.sessions ?? []).map(({ id, purpose }) => ({
      href: `/sessions/${id}`,
      label: purpose,
      count: null,
    }));
  return [];
}

/**
 * A section with parts. Pressing it only shows or hides them; the page
 * changes when one is chosen, and that one is what is marked. Closed, the
 * section itself is marked while the person is somewhere inside.
 */
function Section({
  link,
  parts,
  pathname,
  waiting,
}: {
  link: SectionLink;
  parts: Child[];
  pathname: string;
  /** Proposals to decide, said on the closed section. */
  waiting: number;
}) {
  const id = useId();
  const grupo = useSearchParams().get("grupo");
  const here = grupo ? `${pathname}?grupo=${grupo}` : pathname;
  // Its own page, one of them, or what hangs from one of them.
  const chosen =
    parts.find((part) => part.href === here) ??
    parts.find((part) => current(pathname, part.href));
  const inside = Boolean(chosen) || pathname.startsWith(`${link.href}/`);
  // Arriving opens it and leaving closes it; in between the person decides.
  const [state, setState] = useState({ inside, open: inside });
  if (state.inside !== inside) setState({ inside, open: inside });
  const { open } = state;
  return (
    <>
      <button
        type="button"
        className="side-link side-section"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-current={inside && !(open && chosen) ? "true" : undefined}
        onClick={() => setState({ inside, open: !open })}
      >
        <Icon name={link.icon} size={18} />
        <span>{link.label}</span>
        {!open && waiting ? (
          <span className="side-count">
            {waiting}
            <span className="visually-hidden">{t(" pendientes")}</span>
          </span>
        ) : null}
        <Icon name="next" size={14} />
      </button>
      {open ? (
        <ul id={id} className="side-tree" aria-label={link.label}>
          {parts.map((part) => (
            <li key={part.href}>
              <Link
                href={part.href}
                data-tip={part.label.length > 24 ? part.label : undefined}
                aria-current={
                  part !== chosen
                    ? undefined
                    : part.href === here
                      ? "page"
                      : "true"
                }
              >
                <span>{part.label}</span>
                {part.count === null ? null : <span>{part.count}</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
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
          <Status tone="attention">{t("Por revisar")}</Status>
          <span>
            {reviews.pendientes}{" "}
            {reviews.pendientes === 1 ? t("pendiente") : "pendientes"}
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
            {session.participants === 1
              ? t("participante")
              : t("participantes")}
          </small>
        </span>
        <Icon name="open" />
      </span>
      <span className="side-card-foot">
        <Status tone="ok">{t("En marcha")}</Status>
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
  return (
    <>
      <div className="side-top">
        {admin ? (
          <Link className="side-back" href="/">
            <Icon name="back" />
            {t("Administrar")}
          </Link>
        ) : (
          <Link className="side-brand" href="/">
            <Brand />
            <span className="visually-hidden">{t(", ir al inicio")}</span>
          </Link>
        )}
        <Language />
        <Link
          className="side-square"
          href="/ingest"
          aria-label={t("Añadir fuentes")}
          data-tip={t("Añadir fuentes")}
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
        {t("Buscar")}
        <kbd>Ctrl K</kbd>
      </Link>
      {admin ? null : (
        <Link
          className="side-ask"
          href="/ask"
          aria-current={current(pathname, "/ask")}
        >
          <Icon name="ask" />
          {t("Preguntar")}
        </Link>
      )}

      <div className="side-nav">
        <nav aria-label={area.label}>
          {area.groups.map((group, index) => (
            <div className="side-group" key={group.label ?? index}>
              {group.label ? <h2>{group.label}</h2> : null}
              {(!admin && index === 0 && data?.sessions.length
                ? [...group.links, SESSIONS]
                : group.links
              ).map((link) => {
                const parts = childrenOf(link, data);
                return parts.length ? (
                  <Section
                    key={link.href}
                    link={link}
                    parts={parts}
                    pathname={pathname}
                    waiting={
                      link.href === "/reviews"
                        ? (data?.reviews.pendientes ?? 0)
                        : 0
                    }
                  />
                ) : (
                  <Link
                    key={link.href}
                    className="side-link"
                    href={link.href}
                    aria-current={current(pathname, link.href)}
                  >
                    <Icon name={link.icon} size={18} />
                    <span>{link.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      <div className="side-bottom">
        {admin ? <DayChart /> : null}
        {!admin && data ? <NextCard pathname={pathname} data={data} /> : null}
        {admin ? null : <Pins />}
        <div className="side-foot">
          <AccountMenu account={data?.account ?? null} />
          {admin ? null : (
            <Link
              className="side-square"
              href="/admin/team"
              aria-label={t("Administrar")}
              data-tip={t("Administrar")}
            >
              <Icon name="settings" size={18} />
            </Link>
          )}
        </div>
      </div>
    </>
  );
}
