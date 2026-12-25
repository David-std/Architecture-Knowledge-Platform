"use client";
import { t } from "../../lib/i18n";

import { useId, useRef, useState, type ReactNode } from "react";
import { addToList } from "../../lib/list-field";
import type { KnownReference } from "../../lib/known-references";
import { suggest } from "../../lib/suggest";
import { Icon } from "./icons";

/**
 * Several short answers, added one at a time. They are sent as one value, a
 * line each, which is how the forms' actions read them.
 */
export function ListField({
  label,
  name,
  required = false,
  placeholder,
  suggestions = [],
  known = [],
  help,
}: {
  label: string;
  name: string;
  required?: boolean;
  placeholder?: string;
  /** Usual answers, one press away. */
  suggestions?: readonly string[];
  /** What the platform already has, found while typing. */
  known?: readonly KnownReference[];
  help?: ReactNode;
}) {
  const [items, setItems] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const add = (value: string) => {
    setItems((current) => addToList(current, value));
    setText("");
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  };
  // What was typed and not added still counts: nobody expects to lose it.
  const value = addToList(items, text).join("\n");
  const found = known.length ? suggest(known, text, items) : [];
  const listed = open && found.length > 0;
  const nameOf = (item: string) =>
    known.find((each) => each.value === item)?.label ?? item;
  const left = suggestions.filter((entry) => !items.includes(entry));

  return (
    <div className="list-field">
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        {help}
      </div>
      <input type="hidden" name={name} value={value} />
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item}>
              <span>{nameOf(item)}</span>
              <button
                type="button"
                aria-label={t`Quitar ${nameOf(item)}`}
                onClick={() => {
                  setItems(items.filter((entry) => entry !== item));
                  inputRef.current?.focus();
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="list-field-add">
        <input
          ref={inputRef}
          id={id}
          value={text}
          placeholder={placeholder}
          required={required && !items.length}
          {...(known.length
            ? {
                role: "combobox",
                "aria-expanded": listed,
                "aria-controls": `${id}-lista`,
                "aria-autocomplete": "list" as const,
                "aria-activedescendant":
                  listed && active >= 0 ? `${id}-${active}` : undefined,
                autoComplete: "off",
              }
            : {})}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (!found.length) return;
              event.preventDefault();
              setOpen(true);
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive(
                (active +
                  step +
                  (active < 0 && step < 0 ? 1 : 0) +
                  found.length) %
                  found.length,
              );
              return;
            }
            if (event.key === "Escape" && listed) {
              event.stopPropagation();
              setOpen(false);
              return;
            }
            if (event.key !== "Enter") return;
            event.preventDefault();
            const chosen = listed && active >= 0 ? found[active] : undefined;
            add(chosen ? chosen.value : text);
          }}
        />
        <button type="button" disabled={!text.trim()} onClick={() => add(text)}>
          {t("Añadir")}
        </button>
        {listed ? (
          <ul className="known-list" id={`${id}-lista`} role="listbox">
            {found.map((item, index) => (
              <li
                key={item.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                // Before the field loses focus and closes the list.
                onPointerDown={(event) => {
                  event.preventDefault();
                  add(item.value);
                }}
              >
                <span>{item.label}</span>
                <small>{item.kind}</small>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {left.length ? (
        <div className="list-field-usual">
          {left.map((entry) => (
            <button type="button" key={entry} onClick={() => add(entry)}>
              <Icon name="add" size={12} />
              {entry}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
