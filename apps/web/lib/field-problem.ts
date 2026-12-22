type Checked = Pick<
  HTMLInputElement,
  "tagName" | "type" | "min" | "max" | "minLength" | "maxLength"
> & { validity: Partial<ValidityState>; validationMessage: string };

/** What a field still needs, in the console's language. */
export function fieldProblem(field: Checked): string {
  const { validity } = field;
  if (validity.valueMissing) {
    if (field.tagName === "SELECT" || field.type === "radio")
      return "Elige una opción.";
    if (field.type === "checkbox") return "Marca esta casilla para seguir.";
    return "Rellena este campo.";
  }
  if (validity.badInput) return "Escribe solo un número.";
  if (validity.rangeUnderflow) return `El mínimo es ${field.min}.`;
  if (validity.rangeOverflow) return `El máximo es ${field.max}.`;
  if (validity.stepMismatch) return "Ese valor no está permitido.";
  if (validity.tooShort) return `Escribe al menos ${field.minLength} letras.`;
  if (validity.tooLong) return `Escribe ${field.maxLength} letras como máximo.`;
  if (validity.typeMismatch)
    return field.type === "email"
      ? "Escribe un correo completo, como nombre@equipo.com."
      : "Escribe la dirección completa, con https://.";
  if (validity.patternMismatch) return "No tiene el formato que se pide aquí.";
  return field.validationMessage;
}
