"use client";
import { t } from "../../lib/i18n";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { artworkUrl, lightAt } from "../../lib/artwork";
import { addressFor, baseOfAddress, rememberBase } from "../../lib/chosen-base";
import { Icon } from "./icons";

export interface MenuBase {
  id: string;
  name: string;
  organization: string | null;
  /** Who has access, for whoever may know it. */
  people: string[];
}
const MANY = 8;

/** Going to a page about a base makes it the one in use. */
export function BaseMemory() {
  const about = baseOfAddress(usePathname(), useSearchParams().get("vaultId"));
  useEffect(() => {
    if (about) rememberBase(about);
  }, [about]);
  return null;
}

/**
 * What this page shows is of that base, which becomes the one in use: the
 * menu never names one while another is on the screen.
 */
export function InBase({ id }: { id: string | null | undefined }) {
  useEffect(() => {
    if (id) rememberBase(id);
  }, [id]);
  return null;
}

/** The base in use, and the way to another. Every page starts from it. */
export function BaseMenu({ bases }: { bases: readonly MenuBase[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [base] = bases;

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  if (!base) return null;
  const face = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin illustration the operator can replace */}
      <img src={artworkUrl(lightAt(new Date().getHours()))} alt="" />
      <span className="side-cover-text">
        {base.organization ? <small>{base.organization}</small> : null}
        <strong title={base.name}>{base.name}</strong>
      </span>
      {base.people.length ? (
        <span className="side-members">
          <span className="visually-hidden">
            {t("Con acceso: ")}
            {base.people.join(", ")}
          </span>
          {base.people.slice(0, 3).map((name) => (
            <span key={name} aria-hidden="true" data-tip={name}>
              {name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          {base.people.length > 3 ? (
            <span aria-hidden="true">+{base.people.length - 3}</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
  if (bases.length === 1)
    return (
      <Link className="side-cover" href={`/knowledge-bases/${base.id}`}>
        {face}
      </Link>
    );

  const choose = (next: string) => {
    setOpen(false);
    setWords("");
    if (next === base.id) return;
    rememberBase(next);
    const address = addressFor(pathname, window.location.search, next);
    if (address) router.push(address);
    else router.refresh();
  };
  const wanted = words.trim().toLocaleLowerCase();
  const groups = new Map<string, MenuBase[]>();
  for (const one of [...bases].sort((a, b) => a.name.localeCompare(b.name))) {
    if (
      wanted &&
      !`${one.name} ${one.organization ?? ""}`
        .toLocaleLowerCase()
        .includes(wanted)
    )
      continue;
    const group = one.organization ?? "";
    groups.set(group, [...(groups.get(group) ?? []), one]);
  }
  return (
    <div
      ref={root}
      className="side-base"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className="side-cover"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((now) => !now)}
      >
        {face}
        <Icon name="updown" />
        <span className="visually-hidden">{t(", cambiar de base")}</span>
      </button>
      {open ? (
        <div id={id} className="side-bases">
          {bases.length > MANY ? (
            <input
              type="search"
              autoFocus
              value={words}
              aria-label={t("Buscar una base")}
              placeholder={t("Buscar una base")}
              onChange={(event) => setWords(event.target.value)}
            />
          ) : null}
          <div>
            {[...groups].map(([organization, held]) => (
              <section key={organization}>
                {organization ? <h3>{organization}</h3> : null}
                <ul>
                  {held.map((one) => (
                    <li key={one.id}>
                      <button
                        type="button"
                        aria-current={one.id === base.id ? "true" : undefined}
                        onClick={() => choose(one.id)}
                      >
                        <span title={one.name}>{one.name}</span>
                        {one.id === base.id ? <Icon name="approved" /> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <Link href="/knowledge-bases" onClick={() => setOpen(false)}>
            {t("Ver todas las bases")}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
