"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  addDays,
  addMonths,
  dayLabel,
  MONTHS,
  monthWeeks,
} from "../../lib/calendar";
import { Icon } from "./icons";

const WEEKDAYS = [
  ["L", "lunes"],
  ["M", "martes"],
  ["X", "miércoles"],
  ["J", "jueves"],
  ["V", "viernes"],
  ["S", "sábado"],
  ["D", "domingo"],
] as const;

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
  max,
  name,
  defaultValue = "",
  onChange,
}: {
  label: string;
  /** What no date means here: "Hoy", "Ahora". */
  empty: string;
  max: string;
  /** Sends the value with the form it is in. */
  name?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(max);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const valueId = useId();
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
    const allowed = next > max ? max : next;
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
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        type="button"
        className="field-control"
        ref={buttonRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        onClick={() => {
          setOpen(!open);
          if (!open) focusDay(isDay(value) ? value.slice(0, 10) : max);
        }}
      >
        <span className="field-name" id={labelId}>
          {label}
        </span>
        <span id={valueId}>{value ? dayLabel(value) : empty}</span>
        <Icon name="calendar" size={16} />
      </button>
      {open ? (
        <div
          className="calendar"
          role="dialog"
          aria-label={`${label}: elegir un día`}
        >
          <div className="calendar-head">
            <button
              type="button"
              aria-label="Mes anterior"
              onClick={() => setDay(addMonths(day, -1))}
            >
              <Icon name="previous" size={16} />
            </button>
            <strong id={monthId} aria-live="polite">
              {month}
            </strong>
            <button
              type="button"
              aria-label="Mes siguiente"
              disabled={day.slice(0, 7) >= max.slice(0, 7)}
              onClick={() => {
                const next = addMonths(day, 1);
                setDay(next > max ? max : next);
              }}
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
                          disabled={cell > max}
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
