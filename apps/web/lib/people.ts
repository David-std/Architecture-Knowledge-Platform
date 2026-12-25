import { t } from "./i18n";
/** A person or agent as a session names them. */
export interface NamedPrincipal {
  id: string;
  display_name?: string | null;
}

const shortId = (id: string) => id.slice(0, 8);

/**
 * How to name a principal: its name, or an honest statement that only its id
 * is known. Two people with the same name are told apart by their id.
 */
export function principalNamer(principals: readonly NamedPrincipal[]) {
  const names = new Map<string, string>();
  const uses = new Map<string, number>();
  for (const principal of principals) {
    const name = principal.display_name?.trim();
    if (!name) continue;
    names.set(principal.id, name);
    uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  return (id: string | null | undefined): string => {
    if (!id) return t("alguien sin identificar");
    const name = names.get(id);
    if (!name) return t`alguien sin nombre conocido (id ${shortId(id)})`;
    return uses.get(name)! > 1 ? `${name} (id ${shortId(id)})` : name;
  };
}
