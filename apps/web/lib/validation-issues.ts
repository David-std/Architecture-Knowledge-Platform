import { localized, t } from "./i18n";
/** What each automatic check found, by its code. */
const ISSUES: Readonly<Record<string, string>> = localized(() => ({
  CONTENT_TOO_THIN: t(
    "El documento dice muy poco para servir como conocimiento.",
  ),
  FRONTMATTER_PARSE: t(
    "La ficha del principio, entre guiones, no se puede leer.",
  ),
  FRONTMATTER_SCHEMA: t(
    "A la ficha del principio le falta un dato o no es válido.",
  ),
  TRUST_ESCALATION_FORBIDDEN: t(
    "El documento se declara a sí mismo «atestiguado», y eso solo lo decide una persona.",
  ),
  UNSAFE_ACTIVE_MARKUP: t("El texto contiene código que podría ejecutarse."),
}));

/** In the console's words when it knows the code; else as the API wrote it. */
export function issueText(issue: {
  code?: string | undefined;
  message?: string | undefined;
}): string {
  return issue.code && Object.hasOwn(ISSUES, issue.code)
    ? ISSUES[issue.code]!
    : (issue.message ?? issue.code ?? t("Problema sin describir"));
}
