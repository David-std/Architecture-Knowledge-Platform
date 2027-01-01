"use client";
import {
  startTransition,
  useActionState,
  useEffect,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { HISTORY_ERRORS } from "../../lib/history";
import { t } from "../../lib/i18n";
import { Notice } from "../components/ui";
import { proposeDecision } from "./actions";

/** Sends it to review; when it is refused, what was written stays there. */
export function ProposeForm({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [state, send, sending] = useActionState(proposeDecision, {});
  useEffect(() => {
    // Something else was approved meanwhile: it is asked for beside the rest.
    if (state.code === "HISTORY_NOT_COMPARED") router.refresh();
  }, [state, router]);
  return (
    <form
      className="work-form"
      aria-busy={sending}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (!sending) startTransition(() => send(form));
      }}
    >
      {state.code ? (
        <Notice
          tone="critical"
          role="alert"
          title={
            HISTORY_ERRORS[state.code] ?? t("No se pudo completar la acción")
          }
        />
      ) : null}
      {children}
    </form>
  );
}
