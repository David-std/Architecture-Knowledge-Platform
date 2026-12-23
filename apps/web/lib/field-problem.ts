import { t } from "./i18n";
type Checked = Pick<
  HTMLInputElement,
  "tagName" | "type" | "min" | "max" | "minLength" | "maxLength"
> & { validity: Partial<ValidityState>; validationMessage: string };

/** What a field still needs, in the console's language. */
export function fieldProblem(field: Checked): string {
  const { validity } = field;
  if (validity.valueMissing) {
    if (field.tagName === "SELECT" || field.type === "radio")
      return t("Elige una opción.");
    if (field.type === "checkbox") return t("Marca esta casilla para seguir.");
    return t("Rellena este campo.");
  }
  if (validity.badInput) return t("Escribe solo un número.");
  if (validity.rangeUnderflow) return t`El mínimo es ${field.min}.`;
  if (validity.rangeOverflow) return t`El máximo es ${field.max}.`;
  if (validity.stepMismatch) return t("Ese valor no está permitido.");
  if (validity.tooShort) return t`Escribe al menos ${field.minLength} letras.`;
  if (validity.tooLong)
    return t`Escribe ${field.maxLength} letras como máximo.`;
  if (validity.typeMismatch)
    return field.type === "email"
      ? t("Escribe un correo completo, como nombre@equipo.com.")
      : t("Escribe la dirección completa, con https://.");
  if (validity.patternMismatch)
    return t("No tiene el formato que se pide aquí.");
  return field.validationMessage;
}
