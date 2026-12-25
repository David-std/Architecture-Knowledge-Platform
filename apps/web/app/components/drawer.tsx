"use client";
import { t } from "../../lib/i18n";

import {
  createContext,
  useContext,
  useId,
  useRef,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./icons";

const InsideDrawer = createContext(false);

/**
 * Technical data beside the page instead of inside it: a quiet button opens
 * a sheet at the side, so looking something up never moves what was read.
 * One drawer inside another reads as a section of the first.
 */
export function Drawer({
  label,
  title = label,
  icon = "record",
  className = "drawer-open",
  children,
}: {
  label: string;
  title?: string;
  icon?: IconName;
  /** A button of the page, when it opens a form and not technical data. */
  className?: string;
  children: ReactNode;
}) {
  const nested = useContext(InsideDrawer);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  if (nested)
    return (
      <section className="drawer-group">
        <h3>{title}</h3>
        {children}
      </section>
    );

  return (
    <>
      <button
        type="button"
        className={className}
        aria-haspopup="dialog"
        onClick={() => dialogRef.current?.showModal()}
      >
        <Icon name={icon} />
        {label}
      </button>
      <dialog
        ref={dialogRef}
        className="drawer"
        aria-labelledby={titleId}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className="drawer-sheet">
          <header>
            <h2 id={titleId}>{title}</h2>
            <button
              type="button"
              className="side-square"
              aria-label={t("Cerrar")}
              onClick={() => dialogRef.current?.close()}
            >
              <Icon name="close" />
            </button>
          </header>
          {/* Focusable, for the keyboard to scroll what does not fit. */}
          <div className="drawer-body" tabIndex={0}>
            <InsideDrawer.Provider value={true}>
              {children}
            </InsideDrawer.Provider>
          </div>
        </div>
      </dialog>
    </>
  );
}
