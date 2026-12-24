"use client";
import { t } from "../../lib/i18n";

import { useId, useRef, useState, type ReactNode } from "react";

/**
 * A question mark that explains what is beside it, on hover, focus or touch.
 * For what may be unclear, so the page itself only says what it is for.
 */
export function Help({
  about,
  words,
  children,
}: {
  /** What it explains, read aloud with the button. */
  about: string;
  /** Words of the page that explain themselves, instead of the mark. */
  words?: string;
  children: ReactNode;
}) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const closing = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);

  const show = () => {
    window.clearTimeout(closing.current);
    const bubble = bubbleRef.current;
    const button = buttonRef.current;
    if (!bubble || !button || bubble.matches(":popover-open")) return;
    bubble.showPopover();
    const at = button.getBoundingClientRect();
    const size = bubble.getBoundingClientRect();
    const below = at.bottom + 8;
    const fits = below + size.height < window.innerHeight - 8;
    bubble.style.top = `${fits ? below : Math.max(8, at.top - size.height - 8)}px`;
    bubble.style.left = `${Math.max(
      12,
      Math.min(
        at.left + at.width / 2 - size.width / 2,
        window.innerWidth - size.width - 12,
      ),
    )}px`;
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(closing.current);
    if (bubbleRef.current?.matches(":popover-open"))
      bubbleRef.current.hidePopover();
    setOpen(false);
  };
  // Time to move the pointer from the mark onto the text.
  const hideSoon = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(hide, 140);
  };

  return (
    <span
      className={words ? "help is-words" : "help"}
      // Words are read with the pointer over them: they answer when pressed.
      onPointerEnter={words ? undefined : show}
      onPointerLeave={words ? undefined : hideSoon}
    >
      <button
        ref={buttonRef}
        type="button"
        className={words ? "help-words" : "help-mark"}
        aria-label={words ? undefined : t`Ayuda: ${about}`}
        aria-describedby={open ? id : undefined}
        aria-expanded={words ? open : undefined}
        onFocus={words ? undefined : show}
        onBlur={hide}
        onClick={(event) => {
          // Inside a label, the click must not reach the field.
          event.preventDefault();
          if (words && open) hide();
          else show();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open) return;
          event.stopPropagation();
          hide();
        }}
      >
        {words ?? "?"}
      </button>
      <span
        ref={bubbleRef}
        id={id}
        role="tooltip"
        popover="manual"
        className="help-bubble"
      >
        {children}
      </span>
    </span>
  );
}
