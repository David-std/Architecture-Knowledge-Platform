"use client";
import { localized, t } from "../../lib/i18n";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  addDays,
  addMonths,
  dayLabel,
  instant,
  MONTHS,
  monthWeeks,
} from "../../lib/calendar";
import { Icon } from "./icons";

const WEEKDAYS = localized(
  () =>
    [
      ["L", t("lunes")],
      ["M", t("martes")],
      ["X", t("miércoles")],
      ["J", t("jueves")],
      ["V", t("viernes")],
      ["S", t("sábado")],
      ["D", t("domingo")],
    ] as const,
);

const STEPS: Readonly<Record<string, (day: string) => string>> = {
  ArrowLeft: (day) => addDays(day, -1),
  ArrowRight: (day) => addDays(day, 1),
  ArrowUp: (day) => addDays(day, -7),
  ArrowDown: (day) => addDays(day, 7),
  PageUp: (day) => addMonths(day, -1),
  PageDown: (day) => addMonths(day, 1),
};

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}/u.test(value);

/**
 * A day chosen on a calendar in the console's own language. Empty has a
 * meaning of its own, so it is named instead of left blank.
 */
export function DateField({
  label,
  empty,
  max = "9999-12-31",
  min = "0001-01-01",
  time,
  name,
  defaultValue = "",
  help,
  onChange,
}: {
  label: string;
  /** What no date means here: "Hoy", "Ahora". */
  empty: string;
  max?: string;
  min?: string;
  /** For values that are an instant: the UTC time sent with the day. */
  time?: "start" | "end";
  /** Sends the value with the form it is in. */
  name?: string;
  defaultValue?: string;
  help?: ReactNode;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const within = (next: string) => (next > max ? max : next < min ? min : next);
  const [day, setDay] = useState(() => within(today));
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const monthId = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const focusDay = (next: string) => {
    const allowed = within(next);
    setDay(allowed);
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${allowed}"]`)
        ?.focus(),
    );
  };
  const choose = (next: string) => {
    setValue(next);
    onChange?.(next);
    setOpen(false);
    buttonRef.current?.focus();
  };
  const month = `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

  return (
    <div
      className="date-field"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      {name ? (
        <input type="hidden" name={name} value={instant(value, time)} />
      ) : null}
      <button
        type="button"
        className="field-control"
        ref={buttonRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) focusDay(isDay(value) ? value.slice(0, 10) : today);
        }}
      >
        {/* The space keeps the two words apart when they are read aloud. */}
        <span className="field-name">{label}</span>{" "}
        <span>{value ? dayLabel(value) : empty}</span>
        <Icon name="calendar" size={16} />
      </button>
      {help}
      {open ? (
        <div
          className="calendar"
          role="dialog"
          aria-label={t`${label}: elegir un día`}
        >
          <div className="calendar-head">
            <button
              type="button"
              aria-label={t("Mes anterior")}
              disabled={day.slice(0, 7) <= min.slice(0, 7)}
              onClick={() => setDay(within(addMonths(day, -1)))}
            >
              <Icon name="previous" size={16} />
            </button>
            <strong id={monthId} aria-live="polite">
              {month}
            </strong>
            <button
              type="button"
              aria-label={t("Mes siguiente")}
              disabled={day.slice(0, 7) >= max.slice(0, 7)}
              onClick={() => setDay(within(addMonths(day, 1)))}
            >
              <Icon name="next" size={16} />
            </button>
          </div>
          <table
            aria-labelledby={monthId}
            onKeyDown={(event) => {
              const step = STEPS[event.key];
              if (!step) return;
              event.preventDefault();
              focusDay(step(day));
            }}
          >
            <thead>
              <tr>
                {WEEKDAYS.map(([short, long]) => (
                  <th key={long} scope="col" abbr={long}>
                    {short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {monthWeeks(day).map((week, index) => (
                <tr key={index}>
                  {week.map((cell, column) => (
                    <td key={cell ?? `vacio-${column}`}>
                      {cell ? (
                        <button
                          type="button"
                          data-day={cell}
                          tabIndex={cell === day ? 0 : -1}
                          disabled={cell > max || cell < min}
                          aria-label={dayLabel(cell)}
                          aria-pressed={cell === value.slice(0, 10)}
                          onClick={() => choose(cell)}
                        >
                          {Number(cell.slice(8))}
                        </button>
                      ) : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            className="calendar-empty"
            aria-pressed={!value}
            onClick={() => choose("")}
          >
            {empty}
          </button>
        </div>
      ) : null}
    </div>
  );
}
