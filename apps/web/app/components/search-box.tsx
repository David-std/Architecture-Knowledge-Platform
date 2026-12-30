"use client";
import type { SearchSuggestions } from "../../lib/search-words";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { Icon } from "./icons";

type Suggestion = SearchSuggestions["suggestions"][number];

/** Long enough not to ask at every letter, short enough not to be waited for. */
const PAUSE_MS = 140;

/**
 * A search box that offers below how what is being written may go on, with
 * its slips corrected, and documents by their name. What is written is
 * searched as it is when nothing is chosen.
 */
export function SearchBox({
  id,
  name,
  initial,
  placeholder,
  vaultId,
}: {
  id: string;
  name: string;
  initial: string;
  placeholder: string;
  /** Otherwise, the one chosen in the form. */
  vaultId?: string;
}) {
  const router = useRouter();
  const list = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial);
  /** What the person wrote, which the arrows leave and come back to. */
  const [written, setWritten] = useState(initial);
  const [offered, setOffered] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // Another search can start outside of the box, from a link of the results.
  const [searched, setSearched] = useState(initial);
  if (searched !== initial) {
    setSearched(initial);
    setText(initial);
    setWritten(initial);
    setOffered([]);
  }

  useEffect(() => {
    const cancel = new AbortController();
    if (!open || written.trim().length < 2) return () => cancel.abort();
    const timer = setTimeout(() => {
      const chosen =
        vaultId ??
        new FormData(field.current?.form ?? undefined).get("vaultId");
      fetch("/api/search-suggestions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: chosen, text: written }),
        signal: cancel.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((found: SearchSuggestions | null) => {
          setOffered(found?.suggestions ?? []);
          setActive(-1);
        })
        // Nothing is offered while it cannot be asked; the search still works.
        .catch(() => undefined);
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      cancel.abort();
    };
  }, [open, written, vaultId]);

  const listed = open && offered.length > 0 && written.trim().length > 1;
  const move = (to: number) => {
    setActive(to);
    const next = offered[to];
    setText(next?.kind === "WORDS" ? next.text : written);
  };
  const choose = (suggestion: Suggestion) => {
    setOpen(false);
    if (suggestion.kind === "DOCUMENT") {
      router.push(`/documents/${encodeURIComponent(suggestion.documentId)}`);
      return;
    }
    setText(suggestion.text);
    setWritten(suggestion.text);
    // The form sends what the field holds, so it has to hold it already.
    if (field.current) field.current.value = suggestion.text;
    field.current?.form?.requestSubmit();
  };

  return (
    <div className="search-box">
      <input
        ref={field}
        id={id}
        name={name}
        type="search"
        value={text}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={listed}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={
          listed && active >= 0 ? `${list}-${active}` : undefined
        }
        autoComplete="off"
        // The slips are corrected here, with the words of the documents.
        spellCheck={false}
        onBlur={() => setOpen(false)}
        onChange={({ target }) => {
          setText(target.value);
          setWritten(target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!offered.length) return;
            event.preventDefault();
            setOpen(true);
            // One more place than suggestions: what was written.
            const places = offered.length + 1;
            const step = event.key === "ArrowDown" ? 1 : -1;
            move(((active + 1 + step + places) % places) - 1);
          } else if (event.key === "Escape" && listed) {
            event.preventDefault();
            setOpen(false);
            move(-1);
          } else if (event.key === "Enter") {
            const chosen = listed ? offered[active] : undefined;
            if (chosen?.kind === "DOCUMENT") {
              event.preventDefault();
              choose(chosen);
            } else setOpen(false);
          }
        }}
      />
      <ul
        className="known-list"
        id={list}
        role="listbox"
        aria-label={t("Sugerencias de búsqueda")}
        hidden={!listed}
      >
        {offered.map((suggestion, index) => (
          <li
            key={`${suggestion.kind}:${suggestion.kind === "DOCUMENT" ? suggestion.documentId : suggestion.text}`}
            id={`${list}-${index}`}
            role="option"
            aria-selected={index === active}
            // Before the field loses focus and closes the list.
            onPointerDown={(event) => {
              if (event.button) return;
              event.preventDefault();
              choose(suggestion);
            }}
          >
            <Icon
              name={suggestion.kind === "DOCUMENT" ? "source" : "search"}
              size={15}
            />
            <span>{suggestion.text}</span>
            {suggestion.kind === "DOCUMENT" ? (
              <small>{t("Documento")}</small>
            ) : suggestion.corrected ? (
              <small>{t("Corregido")}</small>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
