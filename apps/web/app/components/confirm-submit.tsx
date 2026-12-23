"use client";
import { t } from "../../lib/i18n";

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
  name,
  value,
}: {
  label: string;
  question: string;
  confirmLabel: string;
  /** Sent with the form, when it has more than one way to submit. */
  name?: string;
  value?: string;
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
      <button type="submit" name={name} value={value} disabled={pending}>
        {pending ? t("Un momento…") : confirmLabel}
      </button>
      <button
        type="button"
        ref={cancelRef}
        disabled={pending}
        onClick={() => setAsking(false)}
      >
        {t("Cancelar")}
      </button>
    </div>
  );
}
