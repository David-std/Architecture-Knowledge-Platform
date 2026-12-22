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
  const describedBy =
    [error ? `${field}-error` : "", help ? `${field}-ayuda` : ""]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="setting">
      <div className="setting-text">
        <label htmlFor={field}>{label}</label>
        {help ? <p id={`${field}-ayuda`}>{help}</p> : null}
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

export function TextField({
  placeholder,
  inputMode,
  ...props
}: FieldProps & { placeholder: string; inputMode?: "decimal" }) {
  return (
    <Field {...props}>
      {(describedBy) => (
        <input
          id={props.field}
          type="text"
          inputMode={inputMode}
          value={props.value}
          placeholder={placeholder}
          disabled={props.disabled}
          aria-invalid={props.error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => props.onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

/** A text input, so a decimal comma is accepted and a typo stays visible. */
export function NumberField(
  props: FieldProps & { field: RagNumberField; placeholder: string },
) {
  const { min, max } = NUMBER_RANGES[props.field];
  return (
    <TextField
      {...props}
      placeholder={
        props.field === "embeddingDimensions"
          ? props.placeholder
          : `Valor del servidor: ${props.placeholder}`
      }
      inputMode="decimal"
      help={props.help ?? `De ${min} a ${max}.`}
    />
  );
}
