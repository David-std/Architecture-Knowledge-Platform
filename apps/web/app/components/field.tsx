import { t } from "../../lib/i18n";
import { cloneElement, useId, type ReactElement, type ReactNode } from "react";
import { Help } from "./help";

/** A field with its name above; what may be unclear waits behind the mark. */
export function Field({
  label,
  help,
  optional = false,
  className,
  children,
}: {
  label: string;
  help?: ReactNode;
  optional?: boolean;
  className?: string;
  /** The one control this names. */
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  const control = children.props.id ?? id;
  return (
    <div className={className ? `field ${className}` : "field"}>
      <div className="field-label">
        <label htmlFor={control}>{label}</label>
        {optional ? <small>{t("Opcional")}</small> : null}
        {help ? <Help about={label}>{help}</Help> : null}
      </div>
      {cloneElement(children, { id: control })}
    </div>
  );
}
