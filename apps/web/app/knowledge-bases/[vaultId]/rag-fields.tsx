import { t } from "../../../lib/i18n";
import { Help } from "../../components/help";
import {
  NUMBER_RANGES,
  type RagField,
  type RagNumberField,
} from "../../../lib/rag-settings";

export type Option = readonly [value: string, label: string];

interface FieldProps {
  field: RagField;
  label: string;
  value: string;
  help?: string | undefined;
  error?: string | undefined;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** What a setting does, then its control; help and error are announced. */
function Field({
  field,
  label,
  help,
  error,
  children,
}: Omit<FieldProps, "value" | "onChange"> & {
  children: (describedBy: string | undefined) => React.ReactNode;
}) {
  const describedBy = error ? `${field}-error` : undefined;
  return (
    <div className="setting">
      <div className="setting-text">
        <label htmlFor={field}>{label}</label>
        {help ? <Help about={label}>{help}</Help> : null}
      </div>
      <div>
        {children(describedBy)}
        {error ? (
          <p id={`${field}-error`} className="setting-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function SelectField({
  options,
  ...props
}: FieldProps & { options: readonly Option[] }) {
  return (
    <Field {...props}>
      {(describedBy) => (
        <select
          id={props.field}
          value={props.value}
          disabled={props.disabled}
          aria-describedby={describedBy}
          onChange={(event) => props.onChange(event.target.value)}
        >
          {options.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** How much one press changes; the rest move by one. */
const STEP: Partial<Record<RagNumberField, number>> = {
  weight_exact: 0.5,
  weight_lexical: 0.5,
  weight_vector: 0.5,
  documentLengthPrior: 0.1,
  contextChars: 4000,
};

/**
 * A number with its two buttons. Left empty it follows the server, whose
 * value shows in its place. It is a text input, so a decimal comma is
 * accepted and a typo stays visible.
 */
export function NumberField(
  props: FieldProps & { field: RagNumberField; placeholder: string },
) {
  const { field, label, value, placeholder, disabled = false } = props;
  const { min, max } = NUMBER_RANGES[field];
  const now = Number((value || placeholder).replace(",", "."));
  const by = (direction: 1 | -1) => () => {
    const from = Number.isFinite(now) ? now : min;
    const next = from + direction * (STEP[field] ?? 1);
    props.onChange(
      String(Math.min(max, Math.max(min, Math.round(next * 100) / 100))),
    );
  };
  return (
    <Field {...props} help={props.help ?? t`De ${min} a ${max}.`}>
      {(describedBy) => (
        <div className="stepper">
          <button
            type="button"
            aria-label={t`Menos: ${label}`}
            disabled={disabled || now <= min}
            onClick={by(-1)}
          >
            −
          </button>
          <input
            id={field}
            type="text"
            inputMode="decimal"
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            aria-invalid={props.error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => props.onChange(event.target.value)}
          />
          <button
            type="button"
            aria-label={t`Más: ${label}`}
            disabled={disabled || now >= max}
            onClick={by(1)}
          >
            +
          </button>
          {value ? (
            <button
              type="button"
              className="stepper-reset"
              disabled={disabled}
              onClick={() => props.onChange("")}
            >
              {t("Usar el del servidor")}
            </button>
          ) : (
            <small>{t("Valor del servidor")}</small>
          )}
        </div>
      )}
    </Field>
  );
}
