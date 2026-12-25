import { t } from "../../lib/i18n";
import {
  documentTypeLabel,
  domainLabel,
  elementKindLabel,
} from "../../lib/knowledge-words";
import type { GraphNode } from "../../lib/whole-graph";

/** What an element is, in words. */
export const kindOf = ({ source, kind, domain }: GraphNode): string =>
  source === "KNOWLEDGE"
    ? documentTypeLabel(kind)
    : source === "ENTITY"
      ? t("Concepto")
      : `${elementKindLabel(kind)} (${domainLabel(domain).toLowerCase()})`;
