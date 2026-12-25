import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons";

export interface FlowStep {
  icon: IconName;
  name: ReactNode;
  note?: ReactNode;
  /** Where things are stopped, if they are. */
  stopped?: boolean;
}

/**
 * How something travels through AKP, step by step. A dot goes along it a few
 * times and rests; it does not get past a step that is stopped.
 */
export function Flow({ label, steps }: { label: string; steps: FlowStep[] }) {
  const stop = steps.findIndex((step) => step.stopped);
  return (
    <ol className="flow" aria-label={label}>
      {steps.map((step, index) => (
        <li
          key={index}
          className={
            step.stopped
              ? "is-stopped"
              : stop >= 0 && index > stop
                ? "is-waiting"
                : undefined
          }
          style={{ "--step": index } as React.CSSProperties}
        >
          <span className="flow-icon">
            <Icon name={step.icon} size={20} />
          </span>
          <strong>{step.name}</strong>
          {step.note ? <small>{step.note}</small> : null}
        </li>
      ))}
    </ol>
  );
}
