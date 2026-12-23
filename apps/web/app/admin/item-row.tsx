"use client";
import { t } from "../../lib/i18n";

import { useId, useState, type ReactNode } from "react";

/**
 * One item of an aligned table: its cells on one line and, on request, a
 * second line across the table with the rest of what is known about it.
 */
export function ItemRow({
  cells,
  action,
  toggle,
  name,
  columns,
  children,
}: {
  /** The `td` elements before the last one. */
  cells: ReactNode;
  /** What can be done to the item, ahead of the toggle. */
  action?: ReactNode;
  toggle: string;
  /** Tells the toggles of the table apart for assistive technology. */
  name: string;
  columns: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <tbody className={open ? "item is-open" : "item"}>
      <tr>
        {cells}
        <td className="item-end">
          <div>
            {action}
            <button
              type="button"
              className="item-toggle"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen((value) => !value)}
            >
              {toggle}
              <span className="visually-hidden">
                {t(" de ")}
                {name}
              </span>
            </button>
          </div>
        </td>
      </tr>
      <tr id={id} className="item-more" hidden={!open}>
        <td colSpan={columns}>{children}</td>
      </tr>
    </tbody>
  );
}
