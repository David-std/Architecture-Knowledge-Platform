"use client";

import { useEffect, useState } from "react";
import { fieldProblem } from "../../lib/field-problem";

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** What the message takes, under the bar of the page. */
const ROOM_ABOVE = 110;

/**
 * Says what a form still needs beside the field, in the console's own words,
 * in place of the browser's bubble. The checks stay the browser's.
 */
export function FieldProblems() {
  const [problem, setProblem] = useState<{
    text: string;
    top?: number;
    bottom?: number;
    left: number;
  } | null>(null);

  useEffect(() => {
    let field: Field | null = null;
    const clear = () => {
      if (!field) return;
      field.removeAttribute("aria-invalid");
      field = null;
      setProblem(null);
    };
    const invalid = (event: Event) => {
      event.preventDefault();
      // Every invalid field reports; only the first one is asked about.
      if (field) return;
      const target = event.target as Field;
      field = target;
      // After every invalid field has reported, so focus stays on the first.
      setTimeout(() => {
        target.focus();
        target.scrollIntoView({ block: "nearest" });
        target.setAttribute("aria-invalid", "true");
        const box = target.getBoundingClientRect();
        setProblem({
          text: fieldProblem(target as HTMLInputElement),
          // Over the field: what comes next, often its button, stays free.
          ...(box.top > ROOM_ABOVE
            ? { bottom: innerHeight - box.top + 6 }
            : { top: box.bottom + 6 }),
          left: Math.max(8, Math.min(box.left, innerWidth - 296)),
        });
        // Scrolling into view may still be settling; listen from here on.
        requestAnimationFrame(() =>
          addEventListener("scroll", clear, { capture: true, once: true }),
        );
      });
    };
    const left = (event: Event) => {
      if (event.target === field) clear();
    };
    // Another attempt starts by asking again about the first field.
    const attempt = (event: Event) => {
      if ((event.target as Element).closest?.("button")) clear();
    };
    document.addEventListener("invalid", invalid, true);
    document.addEventListener("click", attempt, true);
    document.addEventListener("input", clear, true);
    document.addEventListener("focusout", left, true);
    return () => {
      document.removeEventListener("invalid", invalid, true);
      document.removeEventListener("click", attempt, true);
      document.removeEventListener("input", clear, true);
      document.removeEventListener("focusout", left, true);
    };
  }, []);

  return (
    <div
      className="field-problem"
      role="alert"
      style={
        problem
          ? { top: problem.top, bottom: problem.bottom, left: problem.left }
          : undefined
      }
    >
      {problem?.text}
    </div>
  );
}
