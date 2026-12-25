"use client";
import { t } from "../../lib/i18n";

import { useEffect, useId, useState } from "react";
import {
  lastPart,
  parentOf,
  shorten,
  shortenPath,
  symbolMark,
  symbolWord,
  fileMark,
  type FileAnswer,
  type SearchAnswer,
} from "../../lib/code-map";
import { Icon } from "../components/icons";
import { useAnswer } from "./use-answer";

interface Found {
  id: string;
  mark: string;
  name: string;
  about: string;
  title: string;
}

/** Finds a symbol or a file by its name, or by what it is about. */
export function CodeSearch({
  project,
  label,
  onPick,
}: {
  project: string;
  label: string;
  onPick: (id: string) => void;
}) {
  const listId = useId();
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const wait = window.setTimeout(() => setAsked(text.trim()), 180);
    return () => window.clearTimeout(wait);
  }, [text]);

  const symbols = useAnswer<SearchAnswer>(
    project,
    "search",
    asked.length > 1 ? { q: asked, limit: "24" } : null,
  );
  const files = useAnswer<FileAnswer>(
    project,
    "file",
    /[./]\w/u.test(asked) ? { path: asked } : null,
  );
  const found: Found[] = [];
  if (asked.length > 1) {
    const paths = new Set(
      (files.data?.files ?? [files.data?.file])
        .flatMap((file) => file?.path ?? [])
        .slice(0, 6),
    );
    const wanted = asked.toLowerCase();
    for (const { file } of symbols.data?.symbols ?? [])
      if (paths.size < 6 && lastPart(file).toLowerCase().includes(wanted))
        paths.add(file);
    for (const path of paths)
      found.push({
        id: path,
        mark: fileMark(path),
        name: lastPart(path),
        about: shortenPath(parentOf(path) || "/", 44),
        title: path,
      });
    for (const one of (symbols.data?.symbols ?? []).slice(0, 10))
      found.push({
        id: one.id,
        mark: symbolMark(one.kind),
        name: shorten(one.name, 40),
        about: `${symbolWord(one.kind)}, ${shortenPath(one.file, 34)}`,
        title: one.id,
      });
  }
  const waiting = text.trim() !== asked || symbols.waiting;
  const shown = open && text.trim().length > 1;
  const active = Math.min(at, found.length - 1);
  const pick = (one: Found | undefined) => {
    if (!one) return;
    setText("");
    setOpen(false);
    onPick(one.id);
  };

  return (
    <div
      className="code-search"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Icon name="search" />
      <input
        type="search"
        role="combobox"
        aria-label={label}
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          shown && active >= 0 ? `${listId}-${active}` : undefined
        }
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={text}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setText(event.target.value);
          setAt(0);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setAt((active + step + found.length) % Math.max(1, found.length));
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (!waiting) pick(found[active]);
          } else if (event.key === "Escape") setOpen(false);
        }}
      />
      {shown ? (
        found.length ? (
          <ul id={listId} role="listbox" aria-label={label}>
            {found.map((one, index) => (
              <li
                key={one.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                title={one.title}
                ref={(row) => {
                  if (index === active)
                    row?.scrollIntoView({ block: "nearest" });
                }}
                // Before the field loses focus and the list closes.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(one)}
              >
                <span className="code-mark" aria-hidden="true">
                  {one.mark}
                </span>
                <span>
                  <strong>{one.name}</strong>
                  <small>{one.about}</small>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p id={listId} role="status">
            {waiting ? t("Buscando…") : t("Nada se llama así.")}
          </p>
        )
      ) : null}
    </div>
  );
}
