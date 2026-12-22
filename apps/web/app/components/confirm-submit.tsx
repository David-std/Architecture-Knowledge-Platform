"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button for an action that cannot be undone: the first press asks,
 * the second one submits the surrounding form.
 */
export function ConfirmSubmit({
  label,
  question,
  confirmLabel,
}: {
  label: string;
  question: string;
  confirmLabel: string;
}) {
  const [asking, setAsking] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  const { pending } = useFormStatus();

  useEffect(() => {
    if (asking) cancelRef.current?.focus();
    else if (wasAsking.current) openRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking)
    return (
      <button type="button" ref={openRef} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <div
      className="confirm-submit"
      role="group"
      aria-label={question}
      onKeyDown={(event) => {
        if (event.key === "Escape") setAsking(false);
      }}
    >
      <p>{question}</p>
      <button type="submit" disabled={pending}>
        {pending ? "Un momento…" : confirmLabel}
      </button>
      <button
        type="button"
        ref={cancelRef}
        disabled={pending}
        onClick={() => setAsking(false)}
      >
        Cancelar
      </button>
    </div>
  );
}
